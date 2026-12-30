import path from 'path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/backend/infrastructure/logger', () => ({
    getMainLogger: () => ({ info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

import { ensureDemoClipFiles } from '@/backend/services/DemoClipHelper';
import { WatchHistoryServiceImpl } from '@/backend/services/WatchHistoryService';
import type { WatchHistoryRecord } from '@/backend/services/repositories/WatchHistoryRepository';
import {
    DEMO_CLIP_AUDIO_FILENAME,
    DEMO_CLIP_CUES,
    DEMO_CLIP_DIR_NAME,
    DEMO_CLIP_DURATION_SECONDS,
    DEMO_CLIP_SAMPLE_RATE,
    DEMO_CLIP_SRT_CONTENT,
    DEMO_CLIP_SRT_FILENAME,
    generateDemoWavBuffer,
} from '@/common/constants/demoClip';
import { parsePcm16WavHeader } from '@/common/utils/audio/wav';

function createMemoryFsGateway() {
    const directories = new Set<string>();
    const binaryFiles = new Map<string, Uint8Array>();
    const textFiles = new Map<string, string>();

    const gateway = {
        ensureDirectory: vi.fn(async (dirPath: string) => {
            directories.add(dirPath);
        }),
        fileExists: vi.fn(async (filePath: string) => (
            binaryFiles.has(filePath) || textFiles.has(filePath)
        )),
        writeBinaryFile: vi.fn(async (filePath: string, data: Uint8Array) => {
            binaryFiles.set(filePath, new Uint8Array(data));
        }),
        writeTextFile: vi.fn(async (filePath: string, content: string) => {
            textFiles.set(filePath, content);
        }),
    };

    return { gateway, directories, binaryFiles, textFiles };
}

describe('demoClip & DemoClipHelper', () => {
    it('generateDemoWavBuffer 生成可被 WAV 解析器识别的 16kHz 单声道 16-bit PCM 有效音频', () => {
        const wav = generateDemoWavBuffer();
        const header = parsePcm16WavHeader(wav);

        expect(header).not.toBeNull();
        expect(header!.sampleRate).toBe(DEMO_CLIP_SAMPLE_RATE);
        expect(header!.dataOffset).toBe(44);
        expect(header!.dataLength).toBe(DEMO_CLIP_DURATION_SECONDS * DEMO_CLIP_SAMPLE_RATE * 2);
        expect(wav.byteLength).toBe(44 + header!.dataLength);

        // 音频应包含真实的非零提示音波形，而非全零静音
        let nonZeroSamples = 0;
        for (let offset = header!.dataOffset; offset < wav.byteLength; offset += 2) {
            if (wav.readInt16LE(offset) !== 0) {
                nonZeroSamples += 1;
            }
        }
        expect(nonZeroSamples).toBeGreaterThan(1000);
    });

    it.each([
        { input: 3, expectedDuration: 3 },
        { input: 0, expectedDuration: DEMO_CLIP_DURATION_SECONDS },
        { input: -2, expectedDuration: DEMO_CLIP_DURATION_SECONDS },
        { input: Number.NaN, expectedDuration: DEMO_CLIP_DURATION_SECONDS },
    ])('generateDemoWavBuffer($input) 输出符合预期的时长字节数', ({ input, expectedDuration }) => {
        const wav = generateDemoWavBuffer(input);
        const header = parsePcm16WavHeader(wav);

        expect(header).not.toBeNull();
        expect(header!.dataLength).toBe(expectedDuration * DEMO_CLIP_SAMPLE_RATE * 2);
    });

    it('内置英文 SRT 字幕包含全部 5 句学习对话及合法时间轴', () => {
        expect(DEMO_CLIP_CUES).toHaveLength(5);
        const arrowLines = DEMO_CLIP_SRT_CONTENT
            .split('\n')
            .filter((line) => /^\d{2}:\d{2}:\d{2},\d{3} --> \d{2}:\d{2}:\d{2},\d{3}$/.test(line));
        expect(arrowLines).toHaveLength(5);
        for (const cue of DEMO_CLIP_CUES) {
            expect(DEMO_CLIP_SRT_CONTENT).toContain(cue.text);
        }
    });

    it('ensureDemoClipFiles 首次调用在 <mediaRoot>/demo/ 下写入 WAV 与 SRT，再次调用幂等复用', async () => {
        const { gateway, directories, binaryFiles, textFiles } = createMemoryFsGateway();
        const mediaRoot = path.join('/virtual-library', 'cuminlang');
        const expectedDir = path.join(mediaRoot, DEMO_CLIP_DIR_NAME);
        const expectedVideoPath = path.join(expectedDir, DEMO_CLIP_AUDIO_FILENAME);
        const expectedSrtPath = path.join(expectedDir, DEMO_CLIP_SRT_FILENAME);

        const first = await ensureDemoClipFiles({ mediaRoot, fileSystemGateway: gateway });

        expect(first).toEqual({
            demoDir: expectedDir,
            videoPath: expectedVideoPath,
            srtPath: expectedSrtPath,
            createdAudio: true,
            createdSrt: true,
        });
        expect(directories.has(expectedDir)).toBe(true);
        expect(parsePcm16WavHeader(binaryFiles.get(expectedVideoPath)!)).not.toBeNull();
        expect(textFiles.get(expectedSrtPath)).toBe(DEMO_CLIP_SRT_CONTENT);

        // 模拟用户已有自定义内容，验证第二次调用完全幂等不覆写
        textFiles.set(expectedSrtPath, 'custom-srt');
        gateway.writeBinaryFile.mockClear();
        gateway.writeTextFile.mockClear();

        const second = await ensureDemoClipFiles({ mediaRoot, fileSystemGateway: gateway });

        expect(second).toEqual({
            demoDir: expectedDir,
            videoPath: expectedVideoPath,
            srtPath: expectedSrtPath,
            createdAudio: false,
            createdSrt: false,
        });
        expect(gateway.writeBinaryFile).not.toHaveBeenCalled();
        expect(gateway.writeTextFile).not.toHaveBeenCalled();
        expect(textFiles.get(expectedSrtPath)).toBe('custom-srt');
    });

    it('ensureDemoClipFiles 仅缺失单一文件时只补写缺失项', async () => {
        const { gateway, binaryFiles, textFiles } = createMemoryFsGateway();
        const mediaRoot = path.join('/virtual-library', 'cuminlang');
        const demoDir = path.join(mediaRoot, DEMO_CLIP_DIR_NAME);
        const videoPath = path.join(demoDir, DEMO_CLIP_AUDIO_FILENAME);
        const srtPath = path.join(demoDir, DEMO_CLIP_SRT_FILENAME);

        binaryFiles.set(videoPath, new Uint8Array([1, 2, 3]));

        const result = await ensureDemoClipFiles({ mediaRoot, fileSystemGateway: gateway });

        expect(result.createdAudio).toBe(false);
        expect(result.createdSrt).toBe(true);
        expect(gateway.writeBinaryFile).not.toHaveBeenCalled();
        expect(gateway.writeTextFile).toHaveBeenCalledTimes(1);
        expect(textFiles.get(srtPath)).toBe(DEMO_CLIP_SRT_CONTENT);
    });

    it('WatchHistoryServiceImpl.openDemoClip 幂等落盘、授权路径、入库并挂载 SRT', async () => {
        const { gateway, binaryFiles, textFiles } = createMemoryFsGateway();
        const mediaRoot = path.resolve('/virtual-library', 'cuminlang');
        const records: WatchHistoryRecord[] = [];
        const allowedFiles = new Set<string>();

        const fullFsGateway = {
            ...gateway,
            directoryExists: vi.fn(async () => false),
            pathIsMissing: vi.fn(async (targetPath: string) => (
                !binaryFiles.has(targetPath) && !textFiles.has(targetPath)
            )),
        };
        const storageDirectoryProvider = {
            provideDirectory: vi.fn(async () => mediaRoot),
            ensurePathAccessPermissionIfExists: vi.fn(async () => undefined),
        };
        const watchHistoryRepository = {
            findByBasePathFileNameType: vi.fn(async (basePath: string, fileName: string, projectType: number) => (
                records.filter((r) => r.base_path === basePath && r.file_name === fileName && r.project_type === projectType)
            )),
            findByBasePathFileName: vi.fn(async (basePath: string, fileName: string) => (
                records.filter((r) => r.base_path === basePath && r.file_name === fileName)
            )),
            findById: vi.fn(async (id: string) => records.find((r) => r.id === id) ?? null),
            insert: vi.fn(async (input: {
                id: string;
                base_path: string;
                file_name: string;
                project_type: number;
                current_position: number;
            }) => {
                const record: WatchHistoryRecord = {
                    ...input,
                    srt_file: null,
                    created_at: new Date(),
                    updated_at: new Date(),
                } as unknown as WatchHistoryRecord;
                records.push(record);
                return record;
            }),
            updateById: vi.fn(async () => undefined),
            updateByBasePathFileName: vi.fn(async (basePath: string, fileName: string, patch: { srt_file?: string }) => {
                for (const record of records) {
                    if (record.base_path === basePath && record.file_name === fileName && patch.srt_file !== undefined) {
                        record.srt_file = patch.srt_file;
                    }
                }
            }),
        };
        const mediaPathRegistry = {
            allowFile: vi.fn((filePath: string) => {
                allowedFiles.add(filePath);
            }),
        };

        const service = new WatchHistoryServiceImpl(
            storageDirectoryProvider as never,
            {} as never,
            {} as never,
            watchHistoryRepository as never,
            {} as never,
            fullFsGateway as never,
            {} as never,
            mediaPathRegistry as never,
        );

        const first = await service.openDemoClip();
        const second = await service.openDemoClip();

        expect(first.videoId).toBeTruthy();
        expect(second).toEqual(first);
        expect(records).toHaveLength(1);
        expect(records[0].srt_file).toBe(path.resolve(first.srtPath));
        expect(allowedFiles.has(first.videoPath)).toBe(true);
        expect(allowedFiles.has(first.srtPath)).toBe(true);
    });
});
