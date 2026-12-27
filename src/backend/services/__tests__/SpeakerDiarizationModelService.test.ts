import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
    app: {
        isPackaged: false,
        getPath: () => '/tmp/dashplayer-diarization-model-userdata',
        getVersion: () => '6.1.0',
    },
    ipcMain: undefined,
    ipcRenderer: undefined,
}));

import FileSystemGatewayImpl from '@/backend/infrastructure/storage/FileSystemGatewayImpl';
import {
    DIARIZATION_TOTAL_BYTES,
    SpeakerDiarizationModelServiceImpl,
    toInstallationStatus,
} from '@/backend/services/SpeakerDiarizationModelService';
import {
    DIARIZATION_EMBEDDING_BYTES,
    DIARIZATION_EMBEDDING_DIRECTORY,
    DIARIZATION_EMBEDDING_DOWNLOAD_URL,
    DIARIZATION_EMBEDDING_FILE,
    DIARIZATION_EMBEDDING_SHA256,
    DIARIZATION_SEGMENTATION_DIRECTORY,
    DIARIZATION_SEGMENTATION_FILE,
    LEGACY_DIARIZATION_EMBEDDING_DIRECTORY,
    LEGACY_DIARIZATION_EMBEDDING_FILE,
    resolveInstalledDiarizationEmbeddingPath,
} from '@/backend/services/models/speakerDiarizationModel';
import type RendererGateway from '@/backend/services/gateways/renderer/RendererGateway';
import type FileSystemGateway from '@/backend/services/gateways/storage/FileSystemGateway';
import type StorageDirectoryProvider from '@/backend/services/gateways/storage/StorageDirectoryProvider';

/**
 * 构造服务实例，支持按需覆盖文件系统桩行为。
 */
const build = (options?: {
    modelsRoot?: string;
    existingPaths?: ReadonlySet<string>;
    removedDirectories?: string[];
    fileSystemGateway?: FileSystemGateway;
}) => {
    const modelsRoot = options?.modelsRoot ?? '/tmp/models';
    const existingPaths = options?.existingPaths ?? new Set<string>();
    const removedDirectories = options?.removedDirectories ?? [];
    const fileSystemGateway = options?.fileSystemGateway ?? ({
        pathIsMissing: async (target: string) => !existingPaths.has(target),
        directoryExists: async () => false,
        removeDirectoryIfExists: async (target: string) => {
            removedDirectories.push(target);
        },
        removeFileIfExists: async () => undefined,
        ensureDirectory: async () => undefined,
        listDirectoryNames: async () => [],
        getFileSize: async () => 0,
        moveFile: async () => undefined,
    } as unknown as FileSystemGateway);

    return new SpeakerDiarizationModelServiceImpl(
        { fireAndForget: vi.fn() } as unknown as RendererGateway,
        { provideDirectory: async () => modelsRoot } as unknown as StorageDirectoryProvider,
        fileSystemGateway,
    );
};

describe('SpeakerDiarizationModelServiceImpl', () => {
    let tempDirectory: string | null = null;

    afterEach(async () => {
        vi.restoreAllMocks();
        if (tempDirectory) {
            await fs.rm(tempDirectory, { recursive: true, force: true });
            tempDirectory = null;
        }
    });

    it('两个模型都缺失时状态为未就绪，并暴露新版英语 VoxCeleb 模型坐标与多源下载地址', async () => {
        const service = build();

        const status = await service.getStatus();

        expect(status.ready).toBe(false);
        expect(status.segmentationReady).toBe(false);
        expect(status.embeddingReady).toBe(false);
        expect(status.segmentationUrls.length).toBeGreaterThanOrEqual(2);
        expect(status.segmentationUrls[0]).toContain('github.com/k2-fsa/sherpa-onnx/releases/download/');
        expect(status.embeddingUrls.length).toBeGreaterThanOrEqual(2);
        expect(status.embeddingUrls[0]).toBe(DIARIZATION_EMBEDDING_DOWNLOAD_URL);
        expect(status.embeddingUrls[0]).toContain('wespeaker_en_voxceleb_resnet34_LM.onnx');
        expect(DIARIZATION_EMBEDDING_BYTES).toBe(26530589);
        expect(DIARIZATION_TOTAL_BYTES).toBe(26530589);
        expect(DIARIZATION_EMBEDDING_SHA256).toBe('ce2c5db3fb2c438f1d58de35577c951bc27ea0d41ef74968de4a480a1a59e39b');
    });

    it('新版英语 VoxCeleb 模型与分割模型同时就绪时状态为 ready', async () => {
        const modelsRoot = '/tmp/models';
        const service = build({
            modelsRoot,
            existingPaths: new Set([
                path.join(modelsRoot, DIARIZATION_SEGMENTATION_DIRECTORY, DIARIZATION_SEGMENTATION_FILE),
                path.join(modelsRoot, DIARIZATION_EMBEDDING_DIRECTORY, DIARIZATION_EMBEDDING_FILE),
            ]),
        });

        const status = await service.getStatus();

        expect(status.segmentationReady).toBe(true);
        expect(status.embeddingReady).toBe(true);
        expect(status.ready).toBe(true);
    });

    it('新版未安装但旧版 3D-Speaker 存量模型存在时，getStatus 回退视为声纹模型就绪', async () => {
        const modelsRoot = '/tmp/models';
        const service = build({
            modelsRoot,
            existingPaths: new Set([
                path.join(modelsRoot, DIARIZATION_SEGMENTATION_DIRECTORY, DIARIZATION_SEGMENTATION_FILE),
                path.join(modelsRoot, LEGACY_DIARIZATION_EMBEDDING_DIRECTORY, LEGACY_DIARIZATION_EMBEDDING_FILE),
            ]),
        });

        const status = await service.getStatus();

        expect(status.segmentationReady).toBe(true);
        expect(status.embeddingReady).toBe(true);
        expect(status.ready).toBe(true);
    });

    it('download 始终按新版英语 VoxCeleb 坐标下载并执行 SHA-256 强校验（即使旧版存量模型存在）', async () => {
        tempDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'cuminlang-diarization-model-'));
        const segmentationFile = path.join(tempDirectory, DIARIZATION_SEGMENTATION_DIRECTORY, DIARIZATION_SEGMENTATION_FILE);
        const legacyEmbeddingFile = path.join(tempDirectory, LEGACY_DIARIZATION_EMBEDDING_DIRECTORY, LEGACY_DIARIZATION_EMBEDDING_FILE);
        await fs.mkdir(path.dirname(segmentationFile), { recursive: true });
        await fs.mkdir(path.dirname(legacyEmbeddingFile), { recursive: true });
        await fs.writeFile(segmentationFile, 'seg');
        await fs.writeFile(legacyEmbeddingFile, 'legacy');

        const requestedUrls: string[] = [];
        vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: string | URL | Request, init?: RequestInit) => {
            const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
            requestedUrls.push(url);
            if (init?.method === 'HEAD') {
                return new Response(null, { status: 200 });
            }
            return new Response(new Uint8Array([1, 2, 3, 4]), {
                status: 200,
                headers: { 'content-length': '4' },
            });
        });

        const service = build({
            modelsRoot: tempDirectory,
            fileSystemGateway: new FileSystemGatewayImpl(),
        });

        await expect(service.download()).rejects.toThrow('SHA256 不一致');
        expect(requestedUrls.some((url) => url.includes('wespeaker_en_voxceleb_resnet34_LM.onnx'))).toBe(true);
    });

    it('删除模型同时清理分割目录、新版声纹目录与旧版声纹目录', async () => {
        const modelsRoot = '/tmp/models';
        const removedDirectories: string[] = [];
        const service = build({ modelsRoot, removedDirectories });

        const result = await service.deleteModel();

        expect(result.success).toBe(true);
        expect(result.message).toContain('说话人分割模型');
        expect(result.message).toContain('声纹嵌入模型');
        expect(removedDirectories).toEqual([
            path.join(modelsRoot, DIARIZATION_SEGMENTATION_DIRECTORY),
            path.join(modelsRoot, DIARIZATION_EMBEDDING_DIRECTORY),
            path.join(modelsRoot, LEGACY_DIARIZATION_EMBEDDING_DIRECTORY),
        ]);
    });

    it('无下载任务时取消返回未取消', async () => {
        const service = build();

        await expect(service.cancelDownload()).resolves.toEqual({ cancelled: false });
    });
});

describe('resolveInstalledDiarizationEmbeddingPath', () => {
    const modelsRoot = '/tmp/models';
    const primaryPath = path.join(modelsRoot, DIARIZATION_EMBEDDING_DIRECTORY, DIARIZATION_EMBEDDING_FILE);
    const legacyPath = path.join(modelsRoot, LEGACY_DIARIZATION_EMBEDDING_DIRECTORY, LEGACY_DIARIZATION_EMBEDDING_FILE);

    it('新版与旧版共存时优先返回新版英语 VoxCeleb 模型路径', () => {
        const installed = new Set([primaryPath, legacyPath]);
        expect(resolveInstalledDiarizationEmbeddingPath(modelsRoot, (p) => installed.has(p))).toBe(primaryPath);
    });

    it('仅旧版存在时回退返回旧版 3D-Speaker 模型路径', () => {
        const installed = new Set([legacyPath]);
        expect(resolveInstalledDiarizationEmbeddingPath(modelsRoot, (p) => installed.has(p))).toBe(legacyPath);
    });

    it('新旧版本都不存在时返回 null', () => {
        expect(resolveInstalledDiarizationEmbeddingPath(modelsRoot, () => false)).toBeNull();
    });
});

describe('toInstallationStatus', () => {
    it('就绪时缺失文件为空', () => {
        const status = toInstallationStatus({
            segmentationReady: true,
            embeddingReady: true,
            ready: true,
            segmentationUrls: ['https://a'],
            embeddingUrls: ['https://b'],
        });

        expect(status.ready).toBe(true);
        expect(status.missingFiles).toEqual([]);
        expect(status.downloadUrls).toEqual(['https://a', 'https://b']);
    });

    it('未就绪时列出两个缺失项', () => {
        const status = toInstallationStatus({
            segmentationReady: true,
            embeddingReady: false,
            ready: false,
            segmentationUrls: [],
            embeddingUrls: [],
        });

        expect(status.ready).toBe(false);
        expect(status.missingFiles).toEqual(['segmentation', 'embedding']);
    });

    it('两阶段下载中途取消后不会继续下载第二阶段，且 getStatus 暴露 downloading 状态', async () => {
        const service = build();
        const seg = (service as unknown as {
            segmentation: { download: () => Promise<{ success: boolean; message: string }>; cancelDownload: () => Promise<{ cancelled: boolean }> };
            embedding: { download: () => Promise<{ success: boolean; message: string }>; cancelDownload: () => Promise<{ cancelled: boolean }> };
        });
        let finishSeg!: (res: { success: boolean; message: string }) => void;
        vi.spyOn(seg.segmentation, 'download').mockImplementation(
            () => new Promise((resolve) => {
                finishSeg = resolve;
            }),
        );
        vi.spyOn(seg.segmentation, 'cancelDownload').mockResolvedValue({ cancelled: true });
        const embDownload = vi.spyOn(seg.embedding, 'download').mockResolvedValue({ success: true, message: 'ok' });

        const dlPromise = service.download().catch((error: unknown) => error);
        const midStatus = await service.getStatus();
        expect(midStatus.downloading).toBe(true);

        const cancelPromise = service.cancelDownload();
        finishSeg({ success: true, message: 'ok' });

        await expect(cancelPromise).resolves.toEqual({ cancelled: true });
        const outcome = await dlPromise;
        expect(outcome).toBeInstanceOf(Error);
        expect(embDownload).not.toHaveBeenCalled();
    });
});
