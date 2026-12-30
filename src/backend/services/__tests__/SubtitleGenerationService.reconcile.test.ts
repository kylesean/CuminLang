import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/backend/infrastructure/logger', () => ({
    getMainLogger: () => ({ info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

import type DpTaskService from '@/backend/services/DpTaskService';
import type FfmpegService from '@/backend/services/FfmpegService';
import type SharedMediaWavProvider from '@/backend/services/SharedMediaWavProvider';
import type SubtitleAssetMigrationService from '@/backend/services/SubtitleAssetMigrationService';
import {
    ASR_BATCH_SIZE,
    buildRecognitionChunkPlan,
    SubtitleGenerationServiceImpl,
} from '@/backend/services/SubtitleGenerationService';
import type TranscriptionEngineSelector from '@/backend/services/TranscriptionEngineSelector';
import type WatchHistoryService from '@/backend/services/WatchHistoryService';
import type AsrCacheRepository from '@/backend/services/repositories/AsrCacheRepository';
import type { SettingsStore } from '@/backend/services/gateways/SettingsStore';
import type SpeechRecognitionGateway from '@/backend/services/gateways/media/SpeechRecognitionGateway';
import type {
    SpeechRecognitionBatchRequest,
    SpeechRecognitionResult,
} from '@/backend/services/gateways/media/SpeechRecognitionGateway';
import type RendererGateway from '@/backend/services/gateways/renderer/RendererGateway';
import type FileSystemGateway from '@/backend/services/gateways/storage/FileSystemGateway';
import type StorageDirectoryProvider from '@/backend/services/gateways/storage/StorageDirectoryProvider';
import type LocalModelService from '@/backend/services/models/LocalModelService';
import { CancelByUserError } from '@/backend/utils/errors/errors';
import { DpTaskState } from '@/common/contracts/dp-task';
import type { SubtitleResolution } from '@/common/contracts/subtitle-resolution';

const VIDEO_PATH = '/media/talk.mp4';
const AUTHOR_SRT_PATH = '/media/talk.en.srt';
const LOCAL_SRT_PATH = '/media/talk.local.srt';
const EDITED_SRT_PATH = '/media/talk.edited.srt';

const AUTHOR_SRT_CONTENT = [
    '1',
    '00:00:00,500 --> 00:00:03,800',
    'Thank you, President Jahanian.',
    '',
].join('\n');

function createHarness(options?: {
    files?: Record<string, string>;
    autoRefineSetting?: string;
    modelReady?: boolean;
    activeSubtitlePath?: string;
    videoPath?: string;
    duration?: number;
    asrCacheRepo?: AsrCacheRepository;
    sharedMediaWavProvider?: SharedMediaWavProvider;
    tempDir?: string;
    transcribe?: (request: { audioPath: string }) => Promise<SpeechRecognitionResult>;
    transcribeBatch?: (request: SpeechRecognitionBatchRequest) => Promise<SpeechRecognitionResult[]>;
}) {
    const videoPath = options?.videoPath ?? VIDEO_PATH;
    const files = new Map<string, string>(
        Object.entries(options?.files ?? {}).map(([key, value]) => [path.normalize(key), value]),
    );
    const finishedResolvers: Array<() => void> = [];
    const onAllFinished = new Promise<void>((resolve) => {
        finishedResolvers.push(resolve);
    });
    const notifyDone = () => {
        finishedResolvers.splice(0).forEach((resolve) => resolve());
    };
    const nextFinished = (): Promise<void> => new Promise<void>((resolve) => {
        finishedResolvers.push(resolve);
    });

    let nextTaskId = 42;
    const dpTaskService = {
        create: vi.fn(async () => nextTaskId++),
        registerTask: vi.fn(),
        checkCancel: vi.fn(),
        process: vi.fn(),
        update: vi.fn((payload: { status?: DpTaskState }) => {
            if (payload.status === DpTaskState.CANCELLED) {
                notifyDone();
            }
        }),
        cancel: vi.fn(),
        finish: vi.fn(() => {
            notifyDone();
        }),
        fail: vi.fn(() => {
            notifyDone();
        }),
    } as unknown as DpTaskService;

    const watchHistoryService = {
        videoPath: vi.fn(async () => videoPath),
        playerSubtitle: vi.fn(async (): Promise<SubtitleResolution> => ({
            subtitlePath: options?.activeSubtitlePath ?? AUTHOR_SRT_PATH,
            mismatchSuspected: false,
        })),
        attachSrt: vi.fn(async () => undefined),
    } as unknown as WatchHistoryService;

    const createRecognitionWavChunks = vi.fn(async (args: {
        ranges: Array<{ start: number; end: number }>;
        outputFolder: string;
    }) => args.ranges.map((range, idx) => path.join(args.outputFolder, `chunk_${idx}_${range.start}.wav`)));
    const ffmpegService = {
        duration: vi.fn(async () => options?.duration ?? 10),
        createRecognitionWavChunks,
    } as unknown as FfmpegService;

    const speechGateway: SpeechRecognitionGateway = {
        transcribe: vi.fn(options?.transcribe ?? (async () => ({
            text: 'Thank you President Johanyan.',
            tokens: [
                { text: ' Thank', start: 0.4 },
                { text: ' you', start: 0.7 },
                { text: ' President', start: 1.0 },
                { text: ' Johanyan.', start: 1.6 },
            ],
        }))),
        ...(options?.transcribeBatch ? { transcribeBatch: vi.fn(options.transcribeBatch) } : {}),
        cancelActive: vi.fn(),
    };

    const engineSelector = {
        currentEngine: vi.fn(() => 'parakeet' as const),
        select: vi.fn(() => speechGateway),
    } as unknown as TranscriptionEngineSelector;

    const storageDirectoryProvider = {
        provideDirectory: vi.fn(async () => options?.tempDir ?? '/tmp/app'),
    } as unknown as StorageDirectoryProvider;

    const fileSystemGateway = {
        ensureDirectory: vi.fn(async () => undefined),
        fileExists: vi.fn(async (target: string) => files.has(path.normalize(target))),
        readTextFile: vi.fn(async (target: string) => {
            const content = files.get(path.normalize(target));
            if (content === undefined) {
                throw new Error(`Missing file: ${target}`);
            }
            return content;
        }),
        writeTextFile: vi.fn(async (target: string, content: string) => {
            files.set(path.normalize(target), content);
        }),
        copyFile: vi.fn(async (source: string, target: string) => {
            const content = files.get(path.normalize(source));
            if (content === undefined) {
                throw new Error(`Missing source file: ${source}`);
            }
            files.set(path.normalize(target), content);
        }),
        moveFile: vi.fn(async (source: string, target: string) => {
            const normalizedSource = path.normalize(source);
            const content = files.get(normalizedSource);
            if (content === undefined) {
                throw new Error(`Missing source file: ${source}`);
            }
            files.delete(normalizedSource);
            files.set(path.normalize(target), content);
        }),
        removeFileIfExists: vi.fn(async (target: string) => {
            files.delete(path.normalize(target));
        }),
        listFileNames: vi.fn(async (dir: string) => {
            const normalizedDir = path.normalize(dir);
            const prefix = normalizedDir.endsWith(path.sep) ? normalizedDir : `${normalizedDir}${path.sep}`;
            return Array.from(files.keys())
                .filter((filePath) => filePath.startsWith(prefix) && !filePath.slice(prefix.length).includes(path.sep))
                .map((filePath) => filePath.slice(prefix.length));
        }),
        removeDirectoryIfExists: vi.fn(async (dir: string) => {
            const normalizedDir = path.normalize(dir);
            const prefix = normalizedDir.endsWith(path.sep) ? normalizedDir : `${normalizedDir}${path.sep}`;
            for (const key of [...files.keys()]) {
                if (key === normalizedDir || key.startsWith(prefix)) {
                    files.delete(key);
                }
            }
        }),
    } as unknown as FileSystemGateway;

    const migrateTrackAssets = vi.fn(async () => ({
        savedSentencesMoved: 1,
        studyNotesMoved: 0,
        practiceRecordsMoved: 0,
        savedSentencesSkipped: 0,
        studyNotesSkipped: 0,
        practiceRecordsSkipped: 0,
        unmatchedCount: 0,
    }));
    const assetMigrationService = { migrateTrackAssets } as unknown as SubtitleAssetMigrationService;

    const fireAndForget = vi.fn();
    const rendererGateway = { fireAndForget, call: vi.fn() } as unknown as RendererGateway;

    const settingsStore = {
        get: vi.fn((key: string) => (
            key === 'subtitle.autoRefineWithLocalAsr'
                ? (options?.autoRefineSetting ?? 'true')
                : ''
        )),
    } as unknown as SettingsStore;

    const parakeetModelService = {
        getStatus: vi.fn(async () => ({ ready: options?.modelReady ?? true })),
    } as unknown as LocalModelService;

    const whisperCppModelService = {
        getStatus: vi.fn(async () => ({ ready: false })),
    } as unknown as LocalModelService;

    const service = new SubtitleGenerationServiceImpl(
        dpTaskService,
        watchHistoryService,
        ffmpegService,
        engineSelector,
        storageDirectoryProvider,
        fileSystemGateway,
        assetMigrationService,
        rendererGateway,
        settingsStore,
        parakeetModelService,
        whisperCppModelService,
        options?.asrCacheRepo,
        options?.sharedMediaWavProvider,
    );

    return {
        service,
        files,
        onAllFinished,
        nextFinished,
        dpTaskService,
        watchHistoryService,
        ffmpegService,
        createRecognitionWavChunks,
        fileSystemGateway,
        migrateTrackAssets,
        fireAndForget,
        speechGateway,
    };
}

describe('SubtitleGenerationService reconciliation & auto-refine', () => {
    it('重生成时执行音文对账、保留高精度人名并迁移学习资产到 .local.srt', async () => {
        const harness = createHarness({
            files: { [AUTHOR_SRT_PATH]: AUTHOR_SRT_CONTENT },
            activeSubtitlePath: AUTHOR_SRT_PATH,
        });

        await harness.service.start('video-1', { regenerate: true });
        await harness.onAllFinished;

        expect(harness.dpTaskService.fail).not.toHaveBeenCalled();
        const writtenLocalSrt = harness.files.get(path.normalize(LOCAL_SRT_PATH));
        expect(writtenLocalSrt).toBeDefined();
        expect(writtenLocalSrt).toContain('Jahanian');
        expect(harness.migrateTrackAssets).toHaveBeenCalledWith(expect.objectContaining({
            oldSentences: expect.arrayContaining([
                expect.objectContaining({ contentEn: 'Thank you, President Jahanian.' }),
            ]),
            newSentences: expect.arrayContaining([
                expect.objectContaining({ contentEn: expect.stringContaining('Jahanian') }),
            ]),
        }));
        expect(harness.watchHistoryService.attachSrt).toHaveBeenCalledWith(VIDEO_PATH, path.normalize(LOCAL_SRT_PATH));
        expect(harness.fireAndForget).not.toHaveBeenCalled();
    });

    it.each< {
        name: string;
        autoRefineSetting: string;
        modelReady: boolean;
        files: Record<string, string>;
        resolution: SubtitleResolution;
    } >([
        {
            name: '关闭后台自动精修设置时跳过',
            autoRefineSetting: 'false',
            modelReady: true,
            files: { [AUTHOR_SRT_PATH]: AUTHOR_SRT_CONTENT },
            resolution: { subtitlePath: AUTHOR_SRT_PATH, mismatchSuspected: false, origin: 'author' as const },
        },
        {
            name: '当前激活轨已为 L3 人工编辑轨时跳过',
            autoRefineSetting: 'true',
            modelReady: true,
            files: { [AUTHOR_SRT_PATH]: AUTHOR_SRT_CONTENT, [EDITED_SRT_PATH]: AUTHOR_SRT_CONTENT },
            resolution: { subtitlePath: EDITED_SRT_PATH, mismatchSuspected: false, origin: 'user_edited' as const },
        },
        {
            name: '即使当前激活轨为 L1，只要同目录存在 .edited.srt 也绝不触发',
            autoRefineSetting: 'true',
            modelReady: true,
            files: { [AUTHOR_SRT_PATH]: AUTHOR_SRT_CONTENT, [EDITED_SRT_PATH]: AUTHOR_SRT_CONTENT },
            resolution: { subtitlePath: AUTHOR_SRT_PATH, mismatchSuspected: false, origin: 'author' as const },
        },
        {
            name: '同目录已存在 .local.srt 时跳过',
            autoRefineSetting: 'true',
            modelReady: true,
            files: { [AUTHOR_SRT_PATH]: AUTHOR_SRT_CONTENT, [LOCAL_SRT_PATH]: AUTHOR_SRT_CONTENT },
            resolution: { subtitlePath: AUTHOR_SRT_PATH, mismatchSuspected: false, origin: 'author' as const },
        },
        {
            name: '本地识别模型尚未下载就绪时跳过',
            autoRefineSetting: 'true',
            modelReady: false,
            files: { [AUTHOR_SRT_PATH]: AUTHOR_SRT_CONTENT },
            resolution: { subtitlePath: AUTHOR_SRT_PATH, mismatchSuspected: false, origin: 'author' as const },
        },
    ])('scheduleAutoRefine 守护条件：$name', async ({ autoRefineSetting, modelReady, files, resolution }) => {
        const harness = createHarness({ autoRefineSetting, modelReady, files });

        await harness.service.scheduleAutoRefine('video-1', resolution);

        expect(harness.dpTaskService.create).not.toHaveBeenCalled();
        expect(harness.speechGateway.transcribe).not.toHaveBeenCalled();
    });

    it('仅含外部字幕且本地模型就绪时，后台静默生成 .local.srt 并推送热切换事件且会话内只触发一次', async () => {
        const harness = createHarness({
            autoRefineSetting: 'true',
            modelReady: true,
            files: { [AUTHOR_SRT_PATH]: AUTHOR_SRT_CONTENT },
            activeSubtitlePath: AUTHOR_SRT_PATH,
        });

        await harness.service.scheduleAutoRefine('video-1', {
            subtitlePath: AUTHOR_SRT_PATH,
            mismatchSuspected: false,
            origin: 'auto_asr',
        });
        await harness.onAllFinished;

        // 同一视频在同一会话中第二次调度必须幂等跳过
        await harness.service.scheduleAutoRefine('video-1', {
            subtitlePath: AUTHOR_SRT_PATH,
            mismatchSuspected: false,
            origin: 'auto_asr',
        });

        expect(harness.dpTaskService.fail).not.toHaveBeenCalled();
        expect(harness.dpTaskService.create).toHaveBeenCalledTimes(1);
        expect(harness.files.has(path.normalize(LOCAL_SRT_PATH))).toBe(true);
        expect(harness.fireAndForget).toHaveBeenCalledWith('subtitle/track-refined', {
            videoId: 'video-1',
            subtitlePath: path.normalize(LOCAL_SRT_PATH),
        });
    });

    it('后台静默精修异常失败后不锁死同一视频，下次调度允许重新尝试', async () => {
        const harness = createHarness({
            autoRefineSetting: 'true',
            modelReady: true,
            files: { [AUTHOR_SRT_PATH]: AUTHOR_SRT_CONTENT },
            activeSubtitlePath: AUTHOR_SRT_PATH,
        });
        vi.mocked(harness.speechGateway.transcribe)
            .mockRejectedValueOnce(new Error('transient asr failure'))
            .mockResolvedValueOnce({
                text: 'Thank you President Johanyan.',
                tokens: [
                    { text: ' Thank', start: 0.4 },
                    { text: ' you', start: 0.7 },
                    { text: ' President', start: 1.0 },
                    { text: ' Johanyan.', start: 1.6 },
                ],
            });

        await harness.service.scheduleAutoRefine('video-1', {
            subtitlePath: AUTHOR_SRT_PATH,
            mismatchSuspected: false,
            origin: 'auto_asr',
        });
        await vi.waitFor(() => {
            expect(harness.dpTaskService.fail).toHaveBeenCalledTimes(1);
        });

        await harness.service.scheduleAutoRefine('video-1', {
            subtitlePath: AUTHOR_SRT_PATH,
            mismatchSuspected: false,
            origin: 'auto_asr',
        });
        await vi.waitFor(() => {
            expect(harness.files.has(path.normalize(LOCAL_SRT_PATH))).toBe(true);
        });
        expect(harness.dpTaskService.create).toHaveBeenCalledTimes(2);
    });

    it.each([
        { label: '短片单分片', duration: 10, expectedChunks: 1 },
        { label: '临界短尾并入单片', duration: 28, expectedChunks: 1 },
        { label: '两分片带对称重叠', duration: 50, expectedChunks: 2 },
        { label: '18 分钟长视频全覆盖', duration: 1102.3, expectedChunks: 46 },
    ])('buildRecognitionChunkPlan 规划分片：$label ($duration 秒)', ({ duration, expectedChunks }) => {
        const plan = buildRecognitionChunkPlan(duration);

        expect(plan.ranges).toHaveLength(expectedChunks);
        expect(plan.cutPoints).toEqual(Array.from({ length: expectedChunks }, (_, idx) => idx * 24));
        expect(plan.ranges[0].start).toBe(0);
        expect(plan.ranges[plan.ranges.length - 1].end).toBe(duration);
        expect(plan.ranges.every((range) => range.end - range.start <= 30.0001)).toBe(true);
        // 验证每个内部分片交接点在左右分片均有至少 1.5s 上下文重叠
        const overlapsValid = plan.cutPoints.slice(1).every((cut, idx) => {
            const left = plan.ranges[idx];
            const right = plan.ranges[idx + 1];
            return left.end >= cut + 1.5 - 1e-9 && right.start <= cut - 1.5 + 1e-9;
        });
        expect(overlapsValid).toBe(true);
    });

    it('资产迁移抛出异常时不再静默，向前端发送 ui/show-toast 警告提示', async () => {
        const harness = createHarness({
            files: { [AUTHOR_SRT_PATH]: AUTHOR_SRT_CONTENT },
            activeSubtitlePath: AUTHOR_SRT_PATH,
        });
        harness.migrateTrackAssets.mockRejectedValueOnce(new Error('sqlite locked'));

        await harness.service.start('video-1', { regenerate: true });
        await harness.onAllFinished;

        expect(harness.dpTaskService.fail).not.toHaveBeenCalled();
        expect(harness.fireAndForget).toHaveBeenCalledWith('ui/show-toast', expect.objectContaining({
            variant: 'warning',
            title: expect.stringContaining('迁移失败'),
        }));
    });

    it('资产迁移存在低置信度未命中条目时，向前端发送 ui/show-toast 警告提示', async () => {
        const harness = createHarness({
            files: { [AUTHOR_SRT_PATH]: AUTHOR_SRT_CONTENT },
            activeSubtitlePath: AUTHOR_SRT_PATH,
        });
        harness.migrateTrackAssets.mockResolvedValueOnce({
            savedSentencesMoved: 0,
            studyNotesMoved: 0,
            practiceRecordsMoved: 0,
            savedSentencesSkipped: 1,
            studyNotesSkipped: 1,
            practiceRecordsSkipped: 0,
            unmatchedCount: 2,
        });

        await harness.service.start('video-1', { regenerate: true });
        await harness.onAllFinished;

        expect(harness.fireAndForget).toHaveBeenCalledWith('ui/show-toast', expect.objectContaining({
            variant: 'warning',
            message: expect.stringContaining('2'),
        }));
    });
});

describe('SubtitleGenerationService cache, progressive preview, checkpoint & safe backup', () => {
    let tempDir: string | null = null;

    afterEach(async () => {
        if (tempDir) {
            await fs.rm(tempDir, { recursive: true, force: true });
            tempDir = null;
        }
    });

    const createRealVideo = async (fileName: string, content = 'video-media-payload-content'): Promise<string> => {
        if (!tempDir) {
            tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cuminlang-subgen-'));
        }
        const videoPath = path.join(tempDir, fileName);
        await fs.writeFile(videoPath, content);
        return videoPath;
    };

    const createMemoryAsrCache = () => {
        const store = new Map<string, { srtContent: string; engine: string }>();
        const repo: AsrCacheRepository = {
            findByFingerprint: vi.fn(async (fp: string) => store.get(fp) ?? null),
            upsert: vi.fn(async (entry) => {
                store.set(entry.audioFingerprint, {
                    srtContent: entry.srtContent,
                    engine: entry.engine,
                });
            }),
            pruneOldest: vi.fn(async () => 0),
        };
        return { repo, store };
    };

    it('内容寻址缓存：首次识别写入 dp_asr_cache，同名/改名重复导入时 0 秒命中跳过识别', async () => {
        const originalVideo = await createRealVideo('talk-v1.mp4', 'identical-video-bytes-for-cache');
        const renamedVideo = await createRealVideo('talk-renamed.mp4', 'identical-video-bytes-for-cache');
        const { repo, store } = createMemoryAsrCache();

        const firstHarness = createHarness({
            videoPath: originalVideo,
            activeSubtitlePath: '',
            asrCacheRepo: repo,
        });
        await firstHarness.service.start('video-1');
        await firstHarness.onAllFinished;

        expect(firstHarness.dpTaskService.fail).not.toHaveBeenCalled();
        expect(firstHarness.speechGateway.transcribe).toHaveBeenCalledTimes(1);
        expect(repo.upsert).toHaveBeenCalledTimes(1);
        expect(repo.pruneOldest).toHaveBeenCalledTimes(1);
        expect(store.size).toBe(1);

        // 重命名后的同内容视频触发普通生成：直接命中缓存，不抽片不调用识别引擎。
        const secondHarness = createHarness({
            videoPath: renamedVideo,
            activeSubtitlePath: '',
            asrCacheRepo: repo,
        });
        await secondHarness.service.start('video-2');
        await secondHarness.onAllFinished;

        const renamedLocalSrt = path.join(path.dirname(renamedVideo), 'talk-renamed.local.srt');
        expect(secondHarness.dpTaskService.fail).not.toHaveBeenCalled();
        expect(secondHarness.createRecognitionWavChunks).not.toHaveBeenCalled();
        expect(secondHarness.speechGateway.transcribe).not.toHaveBeenCalled();
        expect(secondHarness.files.get(renamedLocalSrt)).toBe(
            firstHarness.files.get(path.join(path.dirname(originalVideo), 'talk-v1.local.srt')),
        );
        expect(secondHarness.watchHistoryService.attachSrt).toHaveBeenCalledWith(renamedVideo, renamedLocalSrt);
    });

    it('显式 regenerate 绕过缓存读取、重跑识别，并在覆盖旧 .local.srt 前保留单版本 .local.srt.bak 备份', async () => {
        const videoPath = await createRealVideo('talk-regen.mp4', 'regen-video-payload');
        const localSrtPath = path.join(path.dirname(videoPath), 'talk-regen.local.srt');
        const backupPath = `${localSrtPath}.bak`;
        const { repo } = createMemoryAsrCache();

        const firstHarness = createHarness({
            videoPath,
            activeSubtitlePath: '',
            asrCacheRepo: repo,
        });
        await firstHarness.service.start('video-1');
        await firstHarness.onAllFinished;
        const firstContent = firstHarness.files.get(localSrtPath)!;
        expect(firstContent).toBeDefined();

        // 显式重生成，返回新词稿，应绕过缓存并将旧 .local.srt 备份到 .local.srt.bak。
        const regenHarness = createHarness({
            videoPath,
            files: { [localSrtPath]: firstContent },
            activeSubtitlePath: localSrtPath,
            asrCacheRepo: repo,
            transcribe: async () => ({
                text: 'Brand new transcript line.',
                tokens: [
                    { text: ' Brand', start: 0.2 },
                    { text: ' new', start: 0.6 },
                    { text: ' transcript', start: 1.0 },
                    { text: ' line.', start: 1.5 },
                ],
            }),
        });
        await regenHarness.service.start('video-1', { regenerate: true });
        await regenHarness.onAllFinished;

        expect(regenHarness.speechGateway.transcribe).toHaveBeenCalledTimes(1);
        expect(regenHarness.files.get(backupPath)).toBe(firstContent);
        expect(regenHarness.files.get(localSrtPath)).toContain('Brand new transcript line.');
    });

    it('多分片生成推送渐进预览 .local.srt.partial 与 subtitle/track-progress，完成后清理 .partial', async () => {
        const videoPath = await createRealVideo('multi.mp4', 'multi-chunk-payload');
        const localSrtPath = path.join(path.dirname(videoPath), 'multi.local.srt');
        const partialSrtPath = `${localSrtPath}.partial`;
        const observedPartialDuringRun: Array<string | undefined> = [];

        let chunkCall = 0;
        const harness = createHarness({
            videoPath,
            duration: 60, // 3 分片（0..25.5, 22.5..49.5, 46.5..60）
            activeSubtitlePath: '',
            transcribe: async () => {
                const idx = chunkCall++;
                if (idx > 0) {
                    observedPartialDuringRun.push(harness.files.get(partialSrtPath));
                }
                return {
                    text: `Chunk ${idx} speech.`,
                    tokens: [
                        // 避开片首 1.5s 重叠窗，确保词级时间戳落在该分片有效区间内。
                        { text: ` Chunk`, start: 3.0 },
                        { text: ` ${idx}`, start: 3.4 },
                        { text: ' speech.', start: 3.8 },
                    ],
                };
            },
        });

        await harness.service.start('video-multi');
        await harness.onAllFinished;

        expect(harness.dpTaskService.fail).not.toHaveBeenCalled();
        expect(observedPartialDuringRun[0]).toContain('Chunk 0 speech.');
        expect(observedPartialDuringRun[1]).toContain('Chunk 1 speech.');
        expect(harness.fireAndForget).toHaveBeenCalledWith('subtitle/track-progress', {
            videoId: 'video-multi',
            partialSubtitlePath: partialSrtPath,
            completedChunks: 1,
            totalChunks: 3,
        });
        expect(harness.fireAndForget).toHaveBeenCalledWith('subtitle/track-progress', {
            videoId: 'video-multi',
            partialSubtitlePath: partialSrtPath,
            completedChunks: 2,
            totalChunks: 3,
        });
        // 最终写盘后 .partial 与 checkpoint 目录均已清理。
        expect(harness.files.has(partialSrtPath)).toBe(false);
        expect(harness.files.get(localSrtPath)).toContain('Chunk 2 speech.');
    });

    it('用户取消保留 checkpoint 与 .local.srt.partial，下次启动自动跳过已完成分片续跑', async () => {
        const videoPath = await createRealVideo('resume.mp4', 'resumable-video-payload');
        const localSrtPath = path.join(path.dirname(videoPath), 'resume.local.srt');
        const partialSrtPath = `${localSrtPath}.partial`;

        let callCount = 0;
        const harness = createHarness({
            videoPath,
            duration: 60, // 3 分片
            activeSubtitlePath: '',
            transcribe: async () => {
                callCount += 1;
                if (callCount === 1) {
                    return {
                        text: 'First chunk done.',
                        tokens: [
                            { text: ' First', start: 0.5 },
                            { text: ' chunk', start: 1.0 },
                            { text: ' done.', start: 1.5 },
                        ],
                    };
                }
                if (callCount === 2) {
                    throw new CancelByUserError();
                }
                return {
                    text: `Resumed call ${callCount}.`,
                    tokens: [
                        { text: ' Resumed', start: 3.0 },
                        { text: ` call`, start: 3.4 },
                        { text: ` ${callCount}.`, start: 3.8 },
                    ],
                };
            },
        });

        await harness.service.start('video-resume');
        await harness.onAllFinished;

        // 取消后必须保留 checkpoint.json 与 .local.srt.partial。
        const checkpointKey = Array.from(harness.files.keys()).find((key) => key.endsWith(`${path.sep}checkpoint.json`));
        expect(checkpointKey).toBeDefined();
        expect(harness.files.get(partialSrtPath)).toContain('First chunk done.');
        expect(harness.dpTaskService.update).toHaveBeenCalledWith(expect.objectContaining({
            status: DpTaskState.CANCELLED,
        }));

        // 第二次启动：跳过已完成的分片 0，仅抽片与识别分片 1 和 2（共 2 片）。
        const secondDone = harness.nextFinished();
        await harness.service.start('video-resume');
        await secondDone;

        expect(harness.dpTaskService.fail).not.toHaveBeenCalled();
        expect(harness.createRecognitionWavChunks).toHaveBeenCalledTimes(2);
        const secondChunkArgs = harness.createRecognitionWavChunks.mock.calls[1][0];
        expect(secondChunkArgs.ranges).toHaveLength(2);
        // 首次 1 完成 + 1 取消，续跑仅识别剩余 2 片 -> 共 4 次调用。
        expect(harness.speechGateway.transcribe).toHaveBeenCalledTimes(4);
        const finalSrt = harness.files.get(localSrtPath)!;
        expect(finalSrt).toContain('First chunk done.');
        expect(finalSrt).toContain('Resumed call 3.');
        expect(finalSrt).toContain('Resumed call 4.');
        // 全部完成后清理 checkpoint 目录与 .partial。
        expect(harness.files.has(partialSrtPath)).toBe(false);
        expect(harness.files.has(checkpointKey!)).toBe(false);
    });

    it('普通非取消异常时清理 checkpoint 临时目录与 .local.srt.partial', async () => {
        const videoPath = await createRealVideo('fail.mp4', 'failing-video-payload');
        const localSrtPath = path.join(path.dirname(videoPath), 'fail.local.srt');
        const partialSrtPath = `${localSrtPath}.partial`;

        let callCount = 0;
        const harness = createHarness({
            videoPath,
            duration: 60,
            activeSubtitlePath: '',
            transcribe: async () => {
                callCount += 1;
                if (callCount === 1) {
                    return {
                        text: 'Chunk zero.',
                        tokens: [
                            { text: ' Chunk', start: 0.5 },
                            { text: ' zero.', start: 1.0 },
                        ],
                    };
                }
                throw new Error('decoder fatal crash');
            },
        });

        await harness.service.start('video-fail');
        await harness.onAllFinished;

        expect(harness.dpTaskService.fail).toHaveBeenCalledTimes(1);
        expect(harness.files.has(partialSrtPath)).toBe(false);
        expect(Array.from(harness.files.keys()).some((key) => key.endsWith('/checkpoint.json'))).toBe(false);
    });

    it('网关支持 transcribeBatch 时按 ASR_BATCH_SIZE 分批调用、实时推送批内进度并每批落盘 .partial 与 checkpoint', async () => {
        const videoPath = await createRealVideo('batch-long.mp4', 'batch-long-video-payload');
        const localSrtPath = path.join(path.dirname(videoPath), 'batch-long.local.srt');
        const partialSrtPath = `${localSrtPath}.partial`;
        const batchSizes: number[] = [];
        let observedPartialBeforeBatch2: string | undefined;
        let observedCheckpointBeforeBatch2: string | undefined;

        let globalChunkIdx = 0;
        const harness = createHarness({
            videoPath,
            duration: 240, // 10 分片：批 1（8 片）+ 批 2（2 片）
            activeSubtitlePath: '',
            transcribeBatch: async (request) => {
                batchSizes.push(request.audioPaths.length);
                if (batchSizes.length === 2) {
                    observedPartialBeforeBatch2 = harness.files.get(partialSrtPath);
                    const cpKey = Array.from(harness.files.keys()).find((k) => k.endsWith(`${path.sep}checkpoint.json`));
                    observedCheckpointBeforeBatch2 = cpKey ? harness.files.get(cpKey) : undefined;
                }
                const results: SpeechRecognitionResult[] = [];
                for (let i = 0; i < request.audioPaths.length; i++) {
                    request.onFileProgress?.(i, request.audioPaths.length);
                    const chunkNum = globalChunkIdx++;
                    results.push({
                        text: `BatchChunk ${chunkNum} done.`,
                        tokens: [
                            { text: ' BatchChunk', start: 3.0 },
                            { text: ` ${chunkNum}`, start: 3.4 },
                            { text: ' done.', start: 3.8 },
                        ],
                    });
                }
                request.onFileProgress?.(request.audioPaths.length, request.audioPaths.length);
                return results;
            },
        });

        await harness.service.start('video-batch');
        await harness.onAllFinished;

        expect(harness.dpTaskService.fail).not.toHaveBeenCalled();
        expect(batchSizes).toEqual([ASR_BATCH_SIZE, 2]);
        expect(harness.speechGateway.transcribeBatch).toHaveBeenCalledTimes(2);
        expect(harness.speechGateway.transcribe).not.toHaveBeenCalled();

        // 批 1 结束后、批 2 开始前已落盘 .partial 与 checkpoint.json
        expect(observedPartialBeforeBatch2).toContain('BatchChunk 0 done.');
        expect(observedPartialBeforeBatch2).toContain('BatchChunk 7 done.');
        expect(observedCheckpointBeforeBatch2).toBeDefined();
        const savedCheckpoint = JSON.parse(observedCheckpointBeforeBatch2!) as { completed: Record<string, unknown> };
        expect(Object.keys(savedCheckpoint.completed)).toHaveLength(ASR_BATCH_SIZE);

        expect(harness.fireAndForget).toHaveBeenCalledWith('subtitle/track-progress', {
            videoId: 'video-batch',
            partialSubtitlePath: partialSrtPath,
            completedChunks: ASR_BATCH_SIZE,
            totalChunks: 10,
        });
        // 批内 onFileProgress 实时推进 dpTaskService.process 的 current/total
        expect(harness.dpTaskService.process).toHaveBeenCalledWith(
            expect.any(Number),
            expect.objectContaining({
                progressMeta: expect.objectContaining({
                    code: 'transcribingChunk',
                    params: { current: 5, total: 10 },
                }),
            }),
        );

        const finalSrt = harness.files.get(localSrtPath)!;
        expect(finalSrt).toContain('BatchChunk 0 done.');
        expect(finalSrt).toContain('BatchChunk 9 done.');
        expect(harness.files.has(partialSrtPath)).toBe(false);
    });

    it('批量模式下中途取消保留前批 checkpoint 与 .partial，续跑跳过已完成批次且尾批单片回退 transcribe', async () => {
        const videoPath = await createRealVideo('batch-resume.mp4', 'batch-resume-payload');
        const localSrtPath = path.join(path.dirname(videoPath), 'batch-resume.local.srt');
        const partialSrtPath = `${localSrtPath}.partial`;

        let batchAttempt = 0;
        const harness = createHarness({
            videoPath,
            duration: 216, // 9 分片：批 1（8 片）+ 批 2（1 片，回退单文件 transcribe）
            activeSubtitlePath: '',
            transcribeBatch: async (request) => {
                batchAttempt += 1;
                return request.audioPaths.map((_wav, idx) => ({
                    text: `BatchOne ${idx}.`,
                    tokens: [
                        { text: ' BatchOne', start: 3.0 },
                        { text: ` ${idx}.`, start: 3.5 },
                    ],
                }));
            },
            transcribe: async () => {
                if (batchAttempt === 1) {
                    batchAttempt += 1;
                    throw new CancelByUserError();
                }
                return {
                    text: 'TailChunk resumed.',
                    tokens: [
                        { text: ' TailChunk', start: 3.0 },
                        { text: ' resumed.', start: 3.5 },
                    ],
                };
            },
        });

        await harness.service.start('video-batch-resume');
        await harness.onAllFinished;

        // 批 1 完成后在第 9 片取消：保留 8 片的 checkpoint 与 .partial
        const checkpointKey = Array.from(harness.files.keys()).find((k) => k.endsWith(`${path.sep}checkpoint.json`));
        expect(checkpointKey).toBeDefined();
        expect(harness.files.get(partialSrtPath)).toContain('BatchOne 7.');
        expect(harness.dpTaskService.update).toHaveBeenCalledWith(expect.objectContaining({
            status: DpTaskState.CANCELLED,
        }));

        // 续跑：跳过前 8 片，仅抽取并识别第 9 片（单片直接走 transcribe，不再重复调用 transcribeBatch）
        const secondDone = harness.nextFinished();
        await harness.service.start('video-batch-resume');
        await secondDone;

        expect(harness.dpTaskService.fail).not.toHaveBeenCalled();
        expect(harness.speechGateway.transcribeBatch).toHaveBeenCalledTimes(1);
        expect(harness.speechGateway.transcribe).toHaveBeenCalledTimes(2);
        const secondExtractArgs = harness.createRecognitionWavChunks.mock.calls[1][0];
        expect(secondExtractArgs.ranges).toHaveLength(1);
        const finalSrt = harness.files.get(localSrtPath)!;
        expect(finalSrt).toContain('BatchOne 0.');
        expect(finalSrt).toContain('TailChunk resumed.');
        expect(harness.files.has(partialSrtPath)).toBe(false);
        expect(harness.files.has(checkpointKey!)).toBe(false);
    });

    const buildPcm16kMonoWav = (durationSeconds: number, withExtraListChunk = false): Buffer => {
        const sampleRate = 16000;
        const totalSamples = Math.round(durationSeconds * sampleRate);
        const pcmData = Buffer.alloc(totalSamples * 2);
        for (let i = 0; i < totalSamples; i++) {
            pcmData.writeInt16LE(i % 32000, i * 2);
        }
        const extraChunk = withExtraListChunk
            ? Buffer.concat([Buffer.from('LIST', 'ascii'), Buffer.from([4, 0, 0, 0]), Buffer.from('INFO', 'ascii')])
            : Buffer.alloc(0);
        const riffSize = 4 + 24 + extraChunk.length + 8 + pcmData.length;
        const header = Buffer.alloc(12 + 24);
        header.write('RIFF', 0, 'ascii');
        header.writeUInt32LE(riffSize, 4);
        header.write('WAVE', 8, 'ascii');
        header.write('fmt ', 12, 'ascii');
        header.writeUInt32LE(16, 16);
        header.writeUInt16LE(1, 20);
        header.writeUInt16LE(1, 22);
        header.writeUInt32LE(sampleRate, 24);
        header.writeUInt32LE(sampleRate * 2, 28);
        header.writeUInt16LE(2, 32);
        header.writeUInt16LE(16, 34);
        const dataHeader = Buffer.alloc(8);
        dataHeader.write('data', 0, 'ascii');
        dataHeader.writeUInt32LE(pcmData.length, 4);
        return Buffer.concat([header, extraChunk, dataHeader, pcmData]);
    };

    it('注入 SharedMediaWavProvider 且全片 WAV 有效时，直接在 Node 按偏移切分片且跳过 ffmpeg 分片转码', async () => {
        const videoPath = await createRealVideo('shared-slice.mp4', 'shared-wav-video');
        const fullWavPath = path.join(path.dirname(videoPath), 'shared-full.wav');
        await fs.writeFile(fullWavPath, buildPcm16kMonoWav(60, true));

        const release = vi.fn(async () => undefined);
        const acquireWav = vi.fn(async () => ({ wavPath: fullWavPath, release }));
        const sharedMediaWavProvider = { acquireWav } as unknown as SharedMediaWavProvider;

        const observedSizes: number[] = [];
        const harness = createHarness({
            videoPath,
            duration: 60, // 3 分片：0..25.5 (25.5s), 22.5..49.5 (27s), 46.5..60 (13.5s)
            activeSubtitlePath: '',
            tempDir: path.join(path.dirname(videoPath), 'tmp-slices'),
            sharedMediaWavProvider,
            transcribe: async (request) => {
                const raw = await fs.readFile(request.audioPath);
                expect(raw.toString('ascii', 0, 4)).toBe('RIFF');
                expect(raw.toString('ascii', 8, 12)).toBe('WAVE');
                expect(raw.readUInt32LE(24)).toBe(16000);
                expect(raw.readUInt16LE(22)).toBe(1);
                observedSizes.push(raw.readUInt32LE(40));
                return {
                    text: 'Sliced chunk speech.',
                    tokens: [
                        { text: ' Sliced', start: 3.0 },
                        { text: ' chunk', start: 3.4 },
                        { text: ' speech.', start: 3.8 },
                    ],
                };
            },
        });

        await harness.service.start('video-shared-slice');
        await harness.onAllFinished;

        expect(harness.dpTaskService.fail).not.toHaveBeenCalled();
        expect(acquireWav).toHaveBeenCalledWith(videoPath);
        expect(release).toHaveBeenCalledTimes(1);
        expect(harness.createRecognitionWavChunks).not.toHaveBeenCalled();
        expect(observedSizes).toEqual([
            25.5 * 16000 * 2,
            27 * 16000 * 2,
            13.5 * 16000 * 2,
        ]);
    });

    it('共享 WAV 格式异常或不存在时自动释放句柄并回退到 ffmpeg createRecognitionWavChunks', async () => {
        const videoPath = await createRealVideo('shared-fallback.mp4', 'shared-wav-fallback');
        const badWavPath = path.join(path.dirname(videoPath), 'invalid.wav');
        await fs.writeFile(badWavPath, Buffer.from('not-a-valid-wav'));

        const release = vi.fn(async () => undefined);
        const acquireWav = vi.fn(async () => ({ wavPath: badWavPath, release }));
        const sharedMediaWavProvider = { acquireWav } as unknown as SharedMediaWavProvider;

        const harness = createHarness({
            videoPath,
            duration: 50,
            activeSubtitlePath: '',
            tempDir: path.join(path.dirname(videoPath), 'tmp-fallback'),
            sharedMediaWavProvider,
        });

        await harness.service.start('video-shared-fallback');
        await harness.onAllFinished;

        expect(harness.dpTaskService.fail).not.toHaveBeenCalled();
        expect(release).toHaveBeenCalledTimes(1);
        expect(harness.createRecognitionWavChunks).toHaveBeenCalledTimes(1);
    });
});
