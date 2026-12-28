import fs from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import path from 'path';
import { inject, injectable, optional } from 'inversify';
import { getMainLogger } from '@/backend/infrastructure/logger';
import TYPES from '@/backend/ioc/types';
import type DpTaskService from '@/backend/services/DpTaskService';
import type FfmpegService from '@/backend/services/FfmpegService';
import type SharedMediaWavProvider from '@/backend/services/SharedMediaWavProvider';
import type SubtitleAssetMigrationService from '@/backend/services/SubtitleAssetMigrationService';
import type WatchHistoryService from '@/backend/services/WatchHistoryService';
import type TranscriptionEngineSelector from '@/backend/services/TranscriptionEngineSelector';
import type AsrCacheRepository from '@/backend/services/repositories/AsrCacheRepository';
import type { SettingsStore } from '@/backend/services/gateways/SettingsStore';
import type SpeechRecognitionGateway from '@/backend/services/gateways/media/SpeechRecognitionGateway';
import type {
    SpeechRecognitionResult,
    SpeechRecognitionToken,
} from '@/backend/services/gateways/media/SpeechRecognitionGateway';
import type RendererGateway from '@/backend/services/gateways/renderer/RendererGateway';
import type FileSystemGateway from '@/backend/services/gateways/storage/FileSystemGateway';
import type StorageDirectoryProvider from '@/backend/services/gateways/storage/StorageDirectoryProvider';
import { StorageDirectoryTarget } from '@/backend/services/gateways/storage/StorageDirectoryProvider';
import type LocalModelService from '@/backend/services/models/LocalModelService';
import MatchSrt from '@/backend/utils/MatchSrt';
import { ObjUtil } from '@/backend/utils/ObjUtil';
import { CancelByUserError } from '@/backend/utils/errors/errors';
import { computeAudioFingerprint } from '@/backend/utils/media/audioFingerprint';
import { reconcileAudioAndTextSubtitles } from '@/backend/utils/subtitle/AudioTextReconciler';
import EnglishSubtitleSegmenter from '@/backend/utils/subtitle/EnglishSubtitleSegmenter';
import { DpTaskState } from '@/common/contracts/dp-task';
import type { SubtitleResolution, SubtitleTrackOrigin } from '@/common/contracts/subtitle-resolution';
import MediaUtil from '@/common/utils/MediaUtil';
import {
    isAuthoritativeSubtitlePath,
    parseAss,
    parseSrt,
    type SrtLine,
} from '@/common/utils/subtitle';
import { toSrtContent } from '@/common/utils/subtitle/parser';
import { resegmentIntoMeaningGroups } from '@/common/utils/subtitle/meaning-group-segmenter';
import {
    inspectSubtitleTrackDiagnostics,
    LOCAL_ASR_TRACK_SUFFIX,
    USER_EDITED_TRACK_SUFFIX,
} from '@/common/utils/subtitle/track-diagnostics';

/** 单个识别分片的核心时长（秒）：严格控制在 24s 内（含前后重叠总长 ≤ 30s），避免 parakeet-tdt 长窗口出现 TDT 静音崩塌或 Vulkan 显存暴涨。 */
const CHUNK_SECONDS = 24;
/** 相邻分片在切分点两侧各延展的重叠时长（秒）：确保双侧均具备 1.5s 声学上下文以供词级锚点平滑衔接。 */
const CHUNK_OVERLAP_SECONDS = 1.5;
/** 尾片小于该阈值时直接并入上一分片（仍满足 ≤ 30s），避免为极短残片额外起一次识别进程。 */
const MIN_TAIL_CHUNK_SECONDS = 4.5;
/** 断点续跑 checkpoint 文件结构版本。 */
const CHECKPOINT_VERSION = 1;
/** checkpoint 文件名（存于视频稳定临时目录内）。 */
const CHECKPOINT_FILE_NAME = 'checkpoint.json';
/** 内容寻址 ASR 缓存保留上限，避免 SQLite 无限膨胀。 */
const ASR_CACHE_MAX_ENTRIES = 200;
/** 单进程批量推理分片上限：兼顾 ~8x 摊薄模型加载开销、每批落盘 `.partial` 渐进预览与快速取消响应。 */
export const ASR_BATCH_SIZE = 8;
/** 期望用于内存偏移切分的标准 WAV 音频参数（16kHz 单声道 16-bit PCM）。 */
const EXPECTED_WAV_SAMPLE_RATE = 16000;
const EXPECTED_WAV_CHANNELS = 1;
const EXPECTED_WAV_BITS_PER_SAMPLE = 16;
const WAV_PCM_HEADER_BYTES = 44;

interface PcmWavLayout {
    sampleRate: number;
    channels: number;
    bitsPerSample: number;
    blockAlign: number;
    dataOffset: number;
    dataSize: number;
}

/**
 * 解析 16kHz 单声道 16-bit PCM WAV 文件的 RIFF 块布局，定位 `data` 负载偏移与字节长度。
 *
 * 跳过 ffmpeg 可能写入的 `LIST`/`INFO` 等附加元信息块；格式不符或损坏时返回 `null`，
 * 由调用方回退到 ffmpeg 分片转码路径。
 */
async function readStandardPcmWavLayout(handle: fs.FileHandle, fileSize: number): Promise<PcmWavLayout | null> {
    if (fileSize < WAV_PCM_HEADER_BYTES) {
        return null;
    }
    const riffHeader = Buffer.alloc(12);
    const riffRead = await handle.read(riffHeader, 0, 12, 0);
    if (
        riffRead.bytesRead < 12
        || riffHeader.toString('ascii', 0, 4) !== 'RIFF'
        || riffHeader.toString('ascii', 8, 12) !== 'WAVE'
    ) {
        return null;
    }

    let offset = 12;
    let fmtValid = false;
    let sampleRate = 0;
    let channels = 0;
    let bitsPerSample = 0;
    let blockAlign = 0;
    let dataOffset = -1;
    let dataSize = 0;
    const chunkHeader = Buffer.alloc(8);

    while (offset + 8 <= fileSize) {
        const read = await handle.read(chunkHeader, 0, 8, offset);
        if (read.bytesRead < 8) {
            break;
        }
        const chunkId = chunkHeader.toString('ascii', 0, 4);
        const chunkSize = chunkHeader.readUInt32LE(4);
        const payloadOffset = offset + 8;

        if (chunkId === 'fmt ') {
            if (chunkSize < 16 || payloadOffset + 16 > fileSize) {
                return null;
            }
            const fmtBuf = Buffer.alloc(16);
            const fmtRead = await handle.read(fmtBuf, 0, 16, payloadOffset);
            if (fmtRead.bytesRead < 16) {
                return null;
            }
            const audioFormat = fmtBuf.readUInt16LE(0);
            channels = fmtBuf.readUInt16LE(2);
            sampleRate = fmtBuf.readUInt32LE(4);
            blockAlign = fmtBuf.readUInt16LE(12);
            bitsPerSample = fmtBuf.readUInt16LE(14);
            fmtValid = audioFormat === 1
                && channels === EXPECTED_WAV_CHANNELS
                && sampleRate === EXPECTED_WAV_SAMPLE_RATE
                && bitsPerSample === EXPECTED_WAV_BITS_PER_SAMPLE
                && blockAlign === (channels * bitsPerSample) / 8;
        } else if (chunkId === 'data') {
            dataOffset = payloadOffset;
            const availableBytes = Math.max(0, fileSize - payloadOffset);
            // ffmpeg 流式写 WAV 时可能将 data 块大小占位为 0xFFFFFFFF，按实际文件尾部钳制。
            dataSize = chunkSize === 0xffffffff ? availableBytes : Math.min(chunkSize, availableBytes);
            if (fmtValid) {
                break;
            }
        }

        // RIFF 子块按偶数字节对齐。
        const paddedSize = chunkSize + (chunkSize % 2);
        const nextOffset = payloadOffset + paddedSize;
        if (nextOffset <= offset) {
            break;
        }
        offset = nextOffset;
    }

    if (!fmtValid || dataOffset < 0 || dataSize <= 0) {
        return null;
    }
    return { sampleRate, channels, bitsPerSample, blockAlign, dataOffset, dataSize };
}

function writePcmWavHeader(
    target: Buffer,
    dataSize: number,
    sampleRate: number,
    channels: number,
    bitsPerSample: number,
): void {
    const blockAlign = (channels * bitsPerSample) / 8;
    const byteRate = sampleRate * blockAlign;
    target.write('RIFF', 0, 'ascii');
    target.writeUInt32LE(36 + dataSize, 4);
    target.write('WAVE', 8, 'ascii');
    target.write('fmt ', 12, 'ascii');
    target.writeUInt32LE(16, 16);
    target.writeUInt16LE(1, 20);
    target.writeUInt16LE(channels, 22);
    target.writeUInt32LE(sampleRate, 24);
    target.writeUInt32LE(byteRate, 28);
    target.writeUInt16LE(blockAlign, 32);
    target.writeUInt16LE(bitsPerSample, 34);
    target.write('data', 36, 'ascii');
    target.writeUInt32LE(dataSize, 40);
}

interface VideoFileMeta {
    size: number;
    mtimeMs: number;
}

interface SubtitleGenerationCheckpoint {
    version: number;
    videoSize: number;
    videoMtimeMs: number;
    engine: string;
    ranges: Array<{ start: number; end: number }>;
    cutPoints: number[];
    completed: Record<number, SpeechRecognitionToken[]>;
}

async function readVideoFileMeta(videoPath: string): Promise<VideoFileMeta | null> {
    try {
        const stat = await fs.stat(videoPath);
        if (!stat.isFile()) {
            return null;
        }
        return { size: stat.size, mtimeMs: stat.mtimeMs };
    } catch {
        return null;
    }
}

function isValidToken(value: unknown): value is SpeechRecognitionToken {
    if (typeof value !== 'object' || value === null) {
        return false;
    }
    const record = value as Record<string, unknown>;
    if (typeof record.text !== 'string' || typeof record.start !== 'number' || !Number.isFinite(record.start)) {
        return false;
    }
    if (record.end !== undefined && (typeof record.end !== 'number' || !Number.isFinite(record.end))) {
        return false;
    }
    return true;
}

function rangesMatch(
    saved: unknown,
    expected: ReadonlyArray<{ start: number; end: number }>,
): boolean {
    if (!Array.isArray(saved) || saved.length !== expected.length) {
        return false;
    }
    for (let i = 0; i < expected.length; i++) {
        const item = saved[i] as Record<string, unknown> | null;
        if (
            typeof item !== 'object'
            || item === null
            || typeof item.start !== 'number'
            || typeof item.end !== 'number'
            || Math.abs(item.start - expected[i].start) > 1e-6
            || Math.abs(item.end - expected[i].end) > 1e-6
        ) {
            return false;
        }
    }
    return true;
}

function cutPointsMatch(saved: unknown, expected: readonly number[]): boolean {
    if (!Array.isArray(saved) || saved.length !== expected.length) {
        return false;
    }
    for (let i = 0; i < expected.length; i++) {
        const value = saved[i];
        if (typeof value !== 'number' || Math.abs(value - expected[i]) > 1e-6) {
            return false;
        }
    }
    return true;
}

/**
 * 为指定媒体时长规划本地 ASR 分片抽取区间与词级合并切分点。
 *
 * 每个分片严格控制总长 ≤ 30s，且除尾片外切分点均落于前后相邻分片的 ±1.5s 重叠窗中心。
 */
export function buildRecognitionChunkPlan(duration: number): {
    ranges: Array<{ start: number; end: number }>;
    cutPoints: number[];
} {
    const ranges: Array<{ start: number; end: number }> = [];
    const cutPoints: number[] = [];
    let cursor = 0;

    while (cursor < duration) {
        const nextBoundary = cursor + CHUNK_SECONDS;
        const remainingAfterNext = duration - nextBoundary;
        const isLastChunk = remainingAfterNext <= MIN_TAIL_CHUNK_SECONDS;
        const rangeEnd = isLastChunk ? duration : Math.min(duration, nextBoundary + CHUNK_OVERLAP_SECONDS);
        const rangeStart = Math.max(0, cursor - CHUNK_OVERLAP_SECONDS);

        ranges.push({ start: rangeStart, end: rangeEnd });
        cutPoints.push(cursor);

        if (isLastChunk) {
            break;
        }
        cursor = nextBoundary;
    }

    return { ranges, cutPoints };
}

export interface SubtitleGenerationOptions {
    /**
     * 为已有字幕的视频生成/刷新一份独立的本地识别轨（`<stem>.local.srt`），
     * 不覆盖原有外挂或平台字幕，并自动将当前观看记录切换至新轨道。
     */
    regenerate?: boolean;
    /** 明确指定作为对账参考与资产迁移来源的当前字幕路径。 */
    sourceSubtitlePath?: string;
    /** 后台静默自动精修模式：完成后通过 `subtitle/track-refined` 通知前端热切换。 */
    silent?: boolean;
}

interface PreGenerationContext {
    migrationSource: {
        fileHash: string;
        sentences: SrtLine[];
    } | null;
    externalReference: {
        lines: SrtLine[];
        origin: SubtitleTrackOrigin;
    } | null;
}

/**
 * 为无字幕、外挂粗糙字幕或需要重生成字幕的视频生成并精修本地权威 `.local.srt` 字幕。
 */
export default interface SubtitleGenerationService {
    /**
     * 启动一次字幕生成/精修后台任务。
     *
     * @param videoId 观看历史记录 ID。
     * @param options 可选生成参数。
     * @returns 后台任务 ID；进度与结果经 dp-task 推送。
     */
    start(videoId: string, options?: SubtitleGenerationOptions): Promise<number>;

    /**
     * 取消指定任务并终止底层识别进程。
     *
     * @param taskId 后台任务 ID。
     */
    cancel(taskId: number): void;

    /**
     * 当视频尚无 L2（`.local.srt`）/ L3（`.edited.srt`）权威字幕且本地识别模型已就绪时，
     * 在后台静默启动一次音文对账精修；已尝试过、正在生成或用户关闭该设置时跳过。
     */
    scheduleAutoRefine(videoId: string, resolution?: SubtitleResolution): Promise<void>;
}

/**
 * 编排：抽取音频分片 → 本地 ASR 识别 → 音文双向对账 → DP 意群分句 → 学习资产迁移 → 写 `.local.srt` 并热切换。
 */
@injectable()
export class SubtitleGenerationServiceImpl implements SubtitleGenerationService {
    private readonly logger = getMainLogger('SubtitleGenerationService');
    private readonly segmenter = new EnglishSubtitleSegmenter();
    /** 任务 ID → 当前使用的识别网关，取消时用于终止底层进程。 */
    private readonly gatewayByTask = new Map<number, SpeechRecognitionGateway>();
    /** 已请求取消的任务集合；供识别网关的 isCancelled 轮询。 */
    private readonly cancelledTasks = new Set<number>();
    /** 正在生成字幕的视频路径集合，防止同一视频并发生成互相覆盖。 */
    private readonly activeVideos = new Set<string>();
    /** 本会话已触发过后台静默精修的视频路径集合，避免反复触发。 */
    private readonly attemptedAutoRefine = new Set<string>();

    constructor(
        @inject(TYPES.DpTaskService) private readonly dpTaskService: DpTaskService,
        @inject(TYPES.WatchHistoryService) private readonly watchHistoryService: WatchHistoryService,
        @inject(TYPES.FfmpegService) private readonly ffmpegService: FfmpegService,
        @inject(TYPES.TranscriptionEngineSelector) private readonly engineSelector: TranscriptionEngineSelector,
        @inject(TYPES.StorageDirectoryProvider) private readonly storageDirectoryProvider: StorageDirectoryProvider,
        @inject(TYPES.FileSystemGateway) private readonly fileSystemGateway: FileSystemGateway,
        @optional() @inject(TYPES.SubtitleAssetMigrationService)
        private readonly assetMigrationService?: SubtitleAssetMigrationService,
        @optional() @inject(TYPES.RendererGateway)
        private readonly rendererGateway?: RendererGateway,
        @optional() @inject(TYPES.SettingsStore)
        private readonly settingsStore?: SettingsStore,
        @optional() @inject(TYPES.ParakeetModelService)
        private readonly parakeetModelService?: LocalModelService,
        @optional() @inject(TYPES.WhisperCppModelService)
        private readonly whisperCppModelService?: LocalModelService,
        @optional() @inject(TYPES.AsrCacheRepository)
        private readonly asrCacheRepo?: AsrCacheRepository,
        @optional() @inject(TYPES.SharedMediaWavProvider)
        private readonly sharedMediaWavProvider?: SharedMediaWavProvider,
    ) {}

    /**
     * 启动字幕生成/对账精修任务。
     *
     * @param videoId 观看历史记录 ID。
     * @returns 后台任务 ID。
     * @throws 视频不存在或非重生成模式下同名 `.local.srt` 已存在时抛出，不做静默覆盖。
     */
    public async start(videoId: string, options?: SubtitleGenerationOptions): Promise<number> {
        const videoPath = await this.watchHistoryService.videoPath(videoId);
        if (this.activeVideos.has(videoPath)) {
            throw new Error('该视频正在生成字幕中，请等待完成后再试');
        }
        this.activeVideos.add(videoPath);
        const regenerate = Boolean(options?.regenerate);
        const srtPath = this.srtPathOf(videoPath);
        try {
            if (!regenerate && await this.fileSystemGateway.fileExists(srtPath)) {
                throw new Error(`字幕文件已存在：${srtPath}`);
            }
            const taskId = await this.dpTaskService.create();
            void this.run(taskId, videoId, videoPath, srtPath, options);
            return taskId;
        } catch (error) {
            this.activeVideos.delete(videoPath);
            throw error;
        }
    }

    /**
     * 取消任务：同时标记轮询状态并终止底层识别进程。
     *
     * @param taskId 后台任务 ID。
     */
    public cancel(taskId: number): void {
        this.cancelledTasks.add(taskId);
        this.dpTaskService.cancel(taskId);
        this.gatewayByTask.get(taskId)?.cancelActive(this.jobOf(taskId));
    }

    /** @inheritdoc */
    public async scheduleAutoRefine(videoId: string, resolution?: SubtitleResolution): Promise<void> {
        try {
            if (!videoId || !this.settingsStore) {
                return;
            }
            if (this.settingsStore.get('subtitle.autoRefineWithLocalAsr') === 'false') {
                return;
            }
            if (resolution?.origin === 'user_edited' || resolution?.origin === 'local_asr') {
                return;
            }
            if (resolution?.tracks?.some((track) => track.origin === 'user_edited' || track.origin === 'local_asr')) {
                return;
            }

            const videoPath = await this.watchHistoryService.videoPath(videoId);
            if (!videoPath || this.activeVideos.has(videoPath) || this.attemptedAutoRefine.has(videoPath)) {
                return;
            }
            if (await this.hasAuthoritativeTrackOnDisk(videoPath)) {
                return;
            }
            if (!await this.isSelectedAsrModelReady()) {
                return;
            }
            if (this.activeVideos.has(videoPath) || this.attemptedAutoRefine.has(videoPath)) {
                return;
            }

            this.attemptedAutoRefine.add(videoPath);
            await this.start(videoId, {
                regenerate: true,
                sourceSubtitlePath: resolution?.subtitlePath,
                silent: true,
            });
        } catch (error) {
            this.logger.warn('auto subtitle refine skipped', {
                videoId,
                error: error instanceof Error ? error.message : String(error),
            });
        }
    }

    /** 与视频同目录的标准本地识别轨路径（`<stem>.local.srt`）。 */
    private srtPathOf(videoPath: string): string {
        return this.companionPathOf(videoPath, LOCAL_ASR_TRACK_SUFFIX);
    }

    private companionPathOf(videoPath: string, suffix: string): string {
        return path.join(
            path.dirname(videoPath),
            `${path.basename(videoPath, path.extname(videoPath))}${suffix}`,
        );
    }

    /** 检查磁盘上是否已存在 L2（`.local.srt`）或 L3（`.edited.srt`）权威轨。 */
    private async hasAuthoritativeTrackOnDisk(videoPath: string): Promise<boolean> {
        const standardPaths = [
            this.companionPathOf(videoPath, USER_EDITED_TRACK_SUFFIX),
            this.companionPathOf(videoPath, LOCAL_ASR_TRACK_SUFFIX),
        ];
        for (const candidate of standardPaths) {
            if (await this.fileSystemGateway.fileExists(candidate)) {
                return true;
            }
        }
        try {
            const folder = path.dirname(videoPath);
            const names = await this.fileSystemGateway.listFileNames(folder);
            const srtPaths = names
                .filter((name) => MediaUtil.isSrt(name))
                .map((name) => path.join(folder, name));
            return MatchSrt.matchExactTracks(videoPath, srtPaths)
                .some((trackPath) => isAuthoritativeSubtitlePath(trackPath));
        } catch {
            return false;
        }
    }

    /** 检查当前设置所选本地语音识别模型是否已在磁盘就绪。 */
    private async isSelectedAsrModelReady(): Promise<boolean> {
        const engine = this.engineSelector.currentEngine();
        const modelService = engine === 'whisper-cpp'
            ? this.whisperCppModelService
            : this.parakeetModelService;
        if (!modelService) {
            return false;
        }
        const status = await modelService.getStatus();
        return Boolean(status?.ready);
    }

    /**
     * 在覆写 `.local.srt` 之前捕获：
     * 1. 当前激活字幕的内容哈希与分句序列（供学习资产迁移匹配）；
     * 2. 同视频最好的非权威 L1 外部 `.srt` 字幕（供音文对账使用）。
     */
    private async capturePreGenerationContext(
        videoId: string,
        videoPath: string,
        hintSourcePath?: string,
    ): Promise<PreGenerationContext> {
        let activePath = hintSourcePath ?? '';
        if (!activePath) {
            try {
                const current = await this.watchHistoryService.playerSubtitle(videoId);
                activePath = current?.subtitlePath ?? '';
            } catch {
                activePath = '';
            }
        }

        const migrationSource = await this.readMigrationSnapshot(activePath);
        const externalReference = await this.resolveExternalReferenceTrack(videoPath, activePath);
        return { migrationSource, externalReference };
    }

    private async readMigrationSnapshot(
        subtitlePath: string,
    ): Promise<PreGenerationContext['migrationSource']> {
        if (!subtitlePath || !MediaUtil.isSubtitle(subtitlePath)) {
            return null;
        }
        try {
            if (!await this.fileSystemGateway.fileExists(subtitlePath)) {
                return null;
            }
            const raw = await this.fileSystemGateway.readTextFile(subtitlePath);
            const fileHash = ObjUtil.hash(raw);
            const parsed = MediaUtil.isAss(subtitlePath) ? parseAss(raw) : parseSrt(raw);
            const sentences = isAuthoritativeSubtitlePath(subtitlePath)
                ? parsed.map((line, index) => ({ ...line, index: index + 1 }))
                : resegmentIntoMeaningGroups(parsed);
            return sentences.length > 0 ? { fileHash, sentences } : null;
        } catch {
            return null;
        }
    }

    private async resolveExternalReferenceTrack(
        videoPath: string,
        activePath: string,
    ): Promise<PreGenerationContext['externalReference']> {
        const candidates: string[] = [];
        if (activePath && !isAuthoritativeSubtitlePath(activePath) && MediaUtil.isSrt(activePath)) {
            candidates.push(activePath);
        }
        try {
            const folder = path.dirname(videoPath);
            const names = await this.fileSystemGateway.listFileNames(folder);
            const folderSrts = names
                .filter((name) => MediaUtil.isSrt(name))
                .map((name) => path.join(folder, name));
            for (const matched of MatchSrt.matchExactTracks(videoPath, folderSrts)) {
                if (!isAuthoritativeSubtitlePath(matched) && !candidates.includes(matched)) {
                    candidates.push(matched);
                }
            }
        } catch {
            // 仅保留 activePath 候选
        }

        let fallbackRef: PreGenerationContext['externalReference'] = null;
        for (const candidatePath of candidates) {
            try {
                if (!await this.fileSystemGateway.fileExists(candidatePath)) {
                    continue;
                }
                const raw = await this.fileSystemGateway.readTextFile(candidatePath);
                const lines = parseSrt(raw);
                if (lines.length === 0) {
                    continue;
                }
                const diag = inspectSubtitleTrackDiagnostics(raw, path.basename(candidatePath));
                const entry = { lines, origin: diag.origin };
                // 若遇到非自动字幕的作者/外部参考稿，优先拿它做对账；否则先暂存 auto_asr 兜底。
                if (diag.origin !== 'auto_asr') {
                    return entry;
                }
                fallbackRef ??= entry;
            } catch {
                // 跳过坏文件继续尝试下一个候选
            }
        }
        return fallbackRef;
    }

    /** 日志与进程检索键；每个任务唯一。 */
    private jobOf(taskId: number): string {
        return `subtitle-generation:${taskId}`;
    }

    private notifyAssetMigrationWarning(
        title: string,
        message: string,
        dedupeKey: string,
        job: string,
    ): void {
        if (!this.rendererGateway) {
            return;
        }
        try {
            this.rendererGateway.fireAndForget('ui/show-toast', {
                title,
                message,
                variant: 'warning',
                duration: 6500,
                dedupeKey,
            });
        } catch (notifyError) {
            this.logger.warn('failed to notify renderer of subtitle asset migration warning', {
                job,
                error: notifyError instanceof Error ? notifyError.message : String(notifyError),
            });
        }
    }

    /** 按视频路径派生的稳定临时目录，供断点续跑复用未清理的 checkpoint。 */
    private checkpointFolderOf(tempRoot: string, videoPath: string): string {
        const videoKey = createHash('sha1').update(videoPath).digest('hex').slice(0, 16);
        return path.join(tempRoot, 'subtitle-generation', videoKey);
    }

    /** 渐进预览轨路径（`<stem>.local.srt.partial`）。 */
    private partialSrtPathOf(srtPath: string): string {
        return `${srtPath}.partial`;
    }

    /** 先写同目录临时文件再原子 rename，防止中断留下半份文件。 */
    private async writeTextFileAtomically(filePath: string, content: string): Promise<void> {
        if (typeof this.fileSystemGateway.moveFile === 'function') {
            const tempPath = `${filePath}.tmp-${process.pid}-${randomUUID().slice(0, 8)}`;
            try {
                await this.fileSystemGateway.writeTextFile(tempPath, content);
                await this.fileSystemGateway.moveFile(tempPath, filePath);
            } catch (error) {
                await this.removeFileQuietly(tempPath);
                throw error;
            }
            return;
        }
        await this.fileSystemGateway.writeTextFile(filePath, content);
    }

    /**
     * 安全覆盖最终 `.local.srt`：已存在旧文件时先保留单版本 `.local.srt.bak` 回退备份，再原子落盘。
     */
    private async writeFinalSrtSafely(srtPath: string, content: string): Promise<void> {
        const backupPath = `${srtPath}.bak`;
        if (await this.fileSystemGateway.fileExists(srtPath)) {
            if (typeof this.fileSystemGateway.copyFile === 'function') {
                await this.fileSystemGateway.copyFile(srtPath, backupPath);
            } else {
                const previous = await this.fileSystemGateway.readTextFile(srtPath);
                await this.fileSystemGateway.writeTextFile(backupPath, previous);
            }
        }
        await this.writeTextFileAtomically(srtPath, content);
    }

    private async removeFileQuietly(filePath: string): Promise<void> {
        if (typeof this.fileSystemGateway.removeFileIfExists !== 'function') {
            return;
        }
        try {
            await this.fileSystemGateway.removeFileIfExists(filePath);
        } catch {
            // 清理失败不影响主流程
        }
    }

    /** 读取并校验同视频、同引擎、同分片计划的有效断点。 */
    private async loadCheckpoint(
        checkpointPath: string,
        videoMeta: VideoFileMeta,
        engine: string,
        ranges: ReadonlyArray<{ start: number; end: number }>,
        cutPoints: readonly number[],
    ): Promise<Map<number, SpeechRecognitionToken[]> | null> {
        try {
            if (!await this.fileSystemGateway.fileExists(checkpointPath)) {
                return null;
            }
            const raw = await this.fileSystemGateway.readTextFile(checkpointPath);
            const parsed = JSON.parse(raw) as Partial<SubtitleGenerationCheckpoint> | null;
            if (
                typeof parsed !== 'object'
                || parsed === null
                || parsed.version !== CHECKPOINT_VERSION
                || parsed.videoSize !== videoMeta.size
                || parsed.videoMtimeMs !== videoMeta.mtimeMs
                || parsed.engine !== engine
                || !rangesMatch(parsed.ranges, ranges)
                || !cutPointsMatch(parsed.cutPoints, cutPoints)
                || typeof parsed.completed !== 'object'
                || parsed.completed === null
                || Array.isArray(parsed.completed)
            ) {
                return null;
            }
            const completed = new Map<number, SpeechRecognitionToken[]>();
            for (const [rawIndex, rawTokens] of Object.entries(parsed.completed)) {
                const idx = Number(rawIndex);
                if (!Number.isInteger(idx) || idx < 0 || idx >= ranges.length || !Array.isArray(rawTokens)) {
                    return null;
                }
                const tokens: SpeechRecognitionToken[] = [];
                for (const item of rawTokens) {
                    if (!isValidToken(item)) {
                        return null;
                    }
                    tokens.push(
                        item.end === undefined
                            ? { text: item.text, start: item.start }
                            : { text: item.text, start: item.start, end: item.end },
                    );
                }
                completed.set(idx, tokens);
            }
            return completed;
        } catch {
            return null;
        }
    }

    private async saveCheckpoint(
        tempFolder: string,
        checkpointPath: string,
        videoMeta: VideoFileMeta,
        engine: string,
        ranges: Array<{ start: number; end: number }>,
        cutPoints: number[],
        completedMap: ReadonlyMap<number, SpeechRecognitionToken[]>,
        job: string,
    ): Promise<void> {
        try {
            if (typeof this.fileSystemGateway.ensureDirectory === 'function') {
                await this.fileSystemGateway.ensureDirectory(tempFolder);
            }
            const completed: Record<number, SpeechRecognitionToken[]> = {};
            for (const [index, tokens] of completedMap.entries()) {
                completed[index] = tokens;
            }
            const payload: SubtitleGenerationCheckpoint = {
                version: CHECKPOINT_VERSION,
                videoSize: videoMeta.size,
                videoMtimeMs: videoMeta.mtimeMs,
                engine,
                ranges,
                cutPoints,
                completed,
            };
            await this.writeTextFileAtomically(checkpointPath, JSON.stringify(payload));
        } catch (error) {
            this.logger.warn('failed to persist subtitle generation checkpoint', {
                job,
                error: error instanceof Error ? error.message : String(error),
            });
        }
    }

    /**
     * 将从第 0 片起的连续已完成分片合成只读渐进预览轨并推送给前端。
     */
    private async publishProgressivePreview(args: {
        videoId: string;
        partialSrtPath: string;
        completedMap: ReadonlyMap<number, SpeechRecognitionToken[]>;
        cutPoints: readonly number[];
        totalChunks: number;
        job: string;
    }): Promise<void> {
        const contiguousTimelines: SpeechRecognitionToken[][] = [];
        const contiguousCutPoints: number[] = [];
        for (let idx = 0; idx < args.totalChunks; idx++) {
            const tokens = args.completedMap.get(idx);
            if (!tokens) {
                break;
            }
            contiguousTimelines.push(tokens);
            contiguousCutPoints.push(args.cutPoints[idx]);
        }
        if (contiguousTimelines.length === 0) {
            return;
        }
        try {
            const mergedTokens = this.segmenter.mergeTimelines(contiguousTimelines, contiguousCutPoints);
            const previewWords = this.segmenter.createWords(mergedTokens);
            const previewLines = this.segmenter.segmentWords(previewWords)
                .map((line, index) => ({ ...line, index: index + 1 }));
            if (previewLines.length === 0) {
                return;
            }
            await this.writeTextFileAtomically(args.partialSrtPath, toSrtContent(previewLines));
            this.rendererGateway?.fireAndForget('subtitle/track-progress', {
                videoId: args.videoId,
                partialSubtitlePath: args.partialSrtPath,
                completedChunks: contiguousTimelines.length,
                totalChunks: args.totalChunks,
            });
        } catch (error) {
            this.logger.warn('failed to publish progressive subtitle preview', {
                job: args.job,
                error: error instanceof Error ? error.message : String(error),
            });
        }
    }

    /**
     * 完成落盘后的统一收尾：资产迁移、挂载观看记录、静默热切换通知与任务完成态推送。
     */
    private async finalizeGeneratedSubtitle(args: {
        taskId: number;
        videoId: string;
        videoPath: string;
        srtPath: string;
        newContent: string;
        lines: SrtLine[];
        preContext: PreGenerationContext;
        options?: SubtitleGenerationOptions;
        job: string;
        doneProgress: string;
    }): Promise<void> {
        const {
            taskId,
            videoId,
            videoPath,
            srtPath,
            newContent,
            lines,
            preContext,
            options,
            job,
            doneProgress,
        } = args;

        if (this.assetMigrationService && preContext.migrationSource) {
            const newFileHash = ObjUtil.hash(newContent);
            try {
                const summary = await this.assetMigrationService.migrateTrackAssets({
                    oldFileHash: preContext.migrationSource.fileHash,
                    oldSentences: preContext.migrationSource.sentences,
                    newFileHash,
                    newSentences: lines,
                });
                const unmatched = summary?.unmatchedCount ?? 0;
                if (unmatched > 0) {
                    this.logger.warn('subtitle asset migration skipped unmatched items', {
                        job,
                        ...summary,
                    });
                    this.notifyAssetMigrationWarning(
                        '部分学习记录未自动迁移',
                        `有 ${unmatched} 条收藏、笔记或练习记录与新字幕匹配度不足，已保留在原字幕轨中，未做强制关联。`,
                        `subtitle-asset-migration-unmatched:${videoId}`,
                        job,
                    );
                }
            } catch (migrationError) {
                this.logger.warn('subtitle asset migration failed', {
                    job,
                    error: migrationError instanceof Error ? migrationError.message : String(migrationError),
                });
                this.notifyAssetMigrationWarning(
                    '学习记录迁移失败',
                    '新字幕已生成，但原有收藏、笔记或练习记录未能迁移到新轨道，原记录仍保留在旧轨道上。',
                    `subtitle-asset-migration-failed:${videoId}`,
                    job,
                );
            }
        }

        await this.watchHistoryService.attachSrt(videoPath, srtPath);

        if (options?.silent && this.rendererGateway) {
            try {
                this.rendererGateway.fireAndForget('subtitle/track-refined', {
                    videoId,
                    subtitlePath: srtPath,
                });
            } catch (notifyError) {
                this.logger.warn('failed to notify renderer of refined track', {
                    job,
                    error: notifyError instanceof Error ? notifyError.message : String(notifyError),
                });
            }
        }

        this.dpTaskService.finish(taskId, {
            progress: doneProgress,
            progressMeta: { code: 'done' },
            result: srtPath,
        });
    }

    /**
     * 优先从共享全片 16kHz 单声道 PCM WAV 按字节偏移直切待识别分片（1 次 ffmpeg 替代上百次）；
     * 若共享 WAV 不可用、不存在或非标准 PCM 格式，则返回 `null` 回退到逐片转码。
     */
    private async slicePendingChunksFromSharedWav(args: {
        taskId: number;
        videoPath: string;
        ranges: ReadonlyArray<{ start: number; end: number }>;
        pendingIndices: readonly number[];
        tempFolder: string;
        job: string;
    }): Promise<Map<number, string> | null> {
        if (!this.sharedMediaWavProvider) {
            return null;
        }
        if (this.cancelledTasks.has(args.taskId)) {
            throw new CancelByUserError();
        }

        let acquired: Awaited<ReturnType<SharedMediaWavProvider['acquireWav']>> | null = null;
        try {
            acquired = await this.sharedMediaWavProvider.acquireWav(args.videoPath);
        } catch (error) {
            if (error instanceof CancelByUserError) {
                throw error;
            }
            this.logger.warn('shared full wav acquire failed, falling back to ffmpeg chunking', {
                job: args.job,
                error: error instanceof Error ? error.message : String(error),
            });
            return null;
        }

        try {
            if (this.cancelledTasks.has(args.taskId)) {
                throw new CancelByUserError();
            }
            const stat = await fs.stat(acquired.wavPath).catch(() => null);
            if (!stat || !stat.isFile()) {
                return null;
            }

            const handle = await fs.open(acquired.wavPath, 'r');
            try {
                const layout = await readStandardPcmWavLayout(handle, stat.size);
                if (!layout) {
                    return null;
                }
                const totalSamples = Math.floor(layout.dataSize / layout.blockAlign);
                if (totalSamples <= 0) {
                    return null;
                }

                await fs.mkdir(args.tempFolder, { recursive: true });
                const wavByIndex = new Map<number, string>();
                for (const idx of args.pendingIndices) {
                    if (this.cancelledTasks.has(args.taskId)) {
                        throw new CancelByUserError();
                    }
                    const range = args.ranges[idx];
                    const startSample = Math.max(0, Math.min(totalSamples, Math.floor(range.start * layout.sampleRate)));
                    const endSample = Math.max(startSample, Math.min(totalSamples, Math.ceil(range.end * layout.sampleRate)));
                    const sliceBytes = (endSample - startSample) * layout.blockAlign;
                    if (sliceBytes <= 0) {
                        // 全片 WAV 长度不足覆盖目标区间，回退到 ffmpeg 避免送入空分片。
                        return null;
                    }

                    const wavBuffer = Buffer.allocUnsafe(WAV_PCM_HEADER_BYTES + sliceBytes);
                    const fileReadOffset = layout.dataOffset + startSample * layout.blockAlign;
                    let totalRead = 0;
                    while (totalRead < sliceBytes) {
                        const { bytesRead } = await handle.read(
                            wavBuffer,
                            WAV_PCM_HEADER_BYTES + totalRead,
                            sliceBytes - totalRead,
                            fileReadOffset + totalRead,
                        );
                        if (bytesRead <= 0) {
                            break;
                        }
                        totalRead += bytesRead;
                    }
                    const alignedRead = totalRead - (totalRead % layout.blockAlign);
                    if (alignedRead <= 0) {
                        return null;
                    }
                    writePcmWavHeader(
                        wavBuffer,
                        alignedRead,
                        layout.sampleRate,
                        layout.channels,
                        layout.bitsPerSample,
                    );
                    const outputPath = path.join(args.tempFolder, `parakeet_${String(idx + 1).padStart(3, '0')}.wav`);
                    await fs.writeFile(
                        outputPath,
                        alignedRead === sliceBytes ? wavBuffer : wavBuffer.subarray(0, WAV_PCM_HEADER_BYTES + alignedRead),
                    );
                    wavByIndex.set(idx, outputPath);
                }
                return wavByIndex;
            } finally {
                await handle.close();
            }
        } catch (error) {
            if (error instanceof CancelByUserError) {
                throw error;
            }
            this.logger.warn('shared full wav slice failed, falling back to ffmpeg chunking', {
                job: args.job,
                error: error instanceof Error ? error.message : String(error),
            });
            return null;
        } finally {
            await acquired.release();
        }
    }

    /**
     * 任务主体：预读取参考轨 → 内容指纹缓存命中 → 断点续跑分片识别与渐进预览 → 音文对账 → 意群分句 → 资产迁移 → 落盘并挂载。
     */
    private async run(
        taskId: number,
        videoId: string,
        videoPath: string,
        srtPath: string,
        options?: SubtitleGenerationOptions,
    ): Promise<void> {
        const job = this.jobOf(taskId);
        const partialSrtPath = this.partialSrtPathOf(srtPath);
        let tempFolder: string | null = null;
        let keepResumeArtifacts = false;
        let artifactsCleaned = false;
        const cleanupResumeArtifacts = async (): Promise<void> => {
            if (artifactsCleaned) {
                return;
            }
            artifactsCleaned = true;
            await this.removeFileQuietly(partialSrtPath);
            if (tempFolder) {
                try {
                    await this.fileSystemGateway.removeDirectoryIfExists(tempFolder);
                } catch (cleanupError) {
                    this.logger.warn('subtitle generation temp cleanup failed', { job, error: cleanupError });
                }
            }
        };
        try {
            const preContext = await this.capturePreGenerationContext(
                videoId,
                videoPath,
                options?.sourceSubtitlePath,
            );

            const modelsRoot = await this.storageDirectoryProvider.provideDirectory(StorageDirectoryTarget.MODELS);
            const engine = this.engineSelector.currentEngine();
            const gateway = this.engineSelector.select();
            this.gatewayByTask.set(taskId, gateway);
            this.dpTaskService.registerTask(taskId, {
                cancel: () => {
                    this.cancelledTasks.add(taskId);
                    gateway.cancelActive(job);
                },
            });

            this.dpTaskService.process(taskId, {
                progress: '读取媒体时长…',
                progressMeta: { code: 'readingDuration' },
            });
            const duration = await this.ffmpegService.duration(videoPath);
            if (!Number.isFinite(duration) || duration <= 0) {
                throw new Error(`无法读取媒体时长：${duration}`);
            }

            const tempRoot = await this.storageDirectoryProvider.provideDirectory(StorageDirectoryTarget.TEMP);
            tempFolder = this.checkpointFolderOf(tempRoot, videoPath);

            // 内容寻址缓存：普通生成与后台静默精修优先复用同内容指纹结果；用户显式重生成绕过读缓存并刷新写缓存。
            const rawFingerprint = await computeAudioFingerprint(videoPath, duration);
            const cacheKey = rawFingerprint ? `${engine}:${rawFingerprint}` : null;
            const shouldCheckCache = Boolean(this.asrCacheRepo && cacheKey)
                && (!options?.regenerate || Boolean(options?.silent));
            if (shouldCheckCache && this.asrCacheRepo && cacheKey) {
                try {
                    const cached = await this.asrCacheRepo.findByFingerprint(cacheKey);
                    if (cached && cached.srtContent.trim().length > 0) {
                        const cachedLines = parseSrt(cached.srtContent)
                            .map((line, index) => ({ ...line, index: index + 1 }));
                        if (cachedLines.length > 0) {
                            this.dpTaskService.checkCancel(taskId);
                            await this.writeFinalSrtSafely(srtPath, cached.srtContent);
                            await cleanupResumeArtifacts();
                            await this.finalizeGeneratedSubtitle({
                                taskId,
                                videoId,
                                videoPath,
                                srtPath,
                                newContent: cached.srtContent,
                                lines: cachedLines,
                                preContext,
                                options,
                                job,
                                doneProgress: '命中缓存，字幕生成完成',
                            });
                            this.logger.info('subtitle generated from asr cache', {
                                job,
                                engine: cached.engine,
                                lines: cachedLines.length,
                                srtPath,
                            });
                            return;
                        }
                    }
                } catch (cacheError) {
                    this.logger.warn('asr cache lookup skipped', {
                        job,
                        error: cacheError instanceof Error ? cacheError.message : String(cacheError),
                    });
                }
            }

            const { ranges, cutPoints } = buildRecognitionChunkPlan(duration);
            const checkpointPath = path.join(tempFolder, CHECKPOINT_FILE_NAME);
            const videoMeta = await readVideoFileMeta(videoPath);

            const completedMap = new Map<number, SpeechRecognitionToken[]>();
            if (videoMeta) {
                const loaded = await this.loadCheckpoint(checkpointPath, videoMeta, engine, ranges, cutPoints);
                if (loaded) {
                    for (const [idx, tokens] of loaded.entries()) {
                        completedMap.set(idx, tokens);
                    }
                } else {
                    await this.removeFileQuietly(checkpointPath);
                    await this.removeFileQuietly(partialSrtPath);
                }
            }

            this.dpTaskService.checkCancel(taskId);
            const pendingIndices = ranges
                .map((_, idx) => idx)
                .filter((idx) => !completedMap.has(idx));

            const wavByIndex = new Map<number, string>();
            if (pendingIndices.length > 0) {
                const slicedFromShared = await this.slicePendingChunksFromSharedWav({
                    taskId,
                    videoPath,
                    ranges,
                    pendingIndices,
                    tempFolder,
                    job,
                });
                if (slicedFromShared) {
                    for (const [idx, wavPath] of slicedFromShared.entries()) {
                        wavByIndex.set(idx, wavPath);
                    }
                } else {
                    const pendingRanges = pendingIndices.map((idx) => ranges[idx]);
                    const wavPaths = await this.ffmpegService.createRecognitionWavChunks({
                        inputFile: videoPath,
                        ranges: pendingRanges,
                        outputFolder: tempFolder,
                        job,
                        isCancelled: () => this.cancelledTasks.has(taskId),
                        registerCancel: (cancel) => this.dpTaskService.registerTask(taskId, { cancel }),
                    });
                    for (let i = 0; i < pendingIndices.length; i++) {
                        wavByIndex.set(pendingIndices[i], wavPaths[i]);
                    }
                }
            }

            // 续跑时若已有连续完成分片且仍有待识别分片，先刷新一次渐进预览让播放页立即恢复字幕展示。
            if (!options?.silent && completedMap.size > 0 && pendingIndices.length > 0) {
                await this.publishProgressivePreview({
                    videoId,
                    partialSrtPath,
                    completedMap,
                    cutPoints,
                    totalChunks: ranges.length,
                    job,
                });
            }

            const supportsBatch = typeof gateway.transcribeBatch === 'function';
            const maxBatchSize = supportsBatch ? ASR_BATCH_SIZE : 1;
            const reportChunkProgress = (completedCount: number): void => {
                const clampedCompleted = Math.min(completedCount, ranges.length);
                const currentChunk = Math.min(clampedCompleted + 1, ranges.length);
                const percent = Math.floor((clampedCompleted / Math.max(ranges.length, 1)) * 100);
                this.dpTaskService.process(taskId, {
                    progress: `识别中 ${currentChunk}/${ranges.length}（${percent}%）`,
                    progressMeta: {
                        code: 'transcribingChunk',
                        percent,
                        params: { current: currentChunk, total: ranges.length },
                    },
                });
            };

            let pendingCursor = 0;
            while (pendingCursor < pendingIndices.length) {
                this.dpTaskService.checkCancel(taskId);

                // 收集当前连续未完成分片（跳过 checkpoint 中已完成分片），最多取 maxBatchSize 片。
                const batchIndices: number[] = [pendingIndices[pendingCursor]];
                pendingCursor += 1;
                while (
                    batchIndices.length < maxBatchSize
                    && pendingCursor < pendingIndices.length
                    && pendingIndices[pendingCursor] === batchIndices[batchIndices.length - 1] + 1
                ) {
                    batchIndices.push(pendingIndices[pendingCursor]);
                    pendingCursor += 1;
                }

                const baseCompleted = completedMap.size;
                reportChunkProgress(baseCompleted);

                let batchResults: SpeechRecognitionResult[];
                if (batchIndices.length > 1 && typeof gateway.transcribeBatch === 'function') {
                    const batchWavPaths = batchIndices.map((index) => {
                        const wavPath = wavByIndex.get(index);
                        if (!wavPath) {
                            throw new Error(`缺少分片音频文件：chunk ${index}`);
                        }
                        return wavPath;
                    });
                    batchResults = await gateway.transcribeBatch({
                        audioPaths: batchWavPaths,
                        modelsRoot,
                        job,
                        isCancelled: () => this.cancelledTasks.has(taskId),
                        onFileProgress: (completedInBatch) => {
                            reportChunkProgress(baseCompleted + completedInBatch);
                        },
                    });
                    if (batchResults.length !== batchIndices.length) {
                        throw new Error(
                            `批量语音识别返回结果数量不匹配：预期 ${batchIndices.length}，实际 ${batchResults.length}`,
                        );
                    }
                } else {
                    const index = batchIndices[0];
                    const wavPath = wavByIndex.get(index);
                    if (!wavPath) {
                        throw new Error(`缺少分片音频文件：chunk ${index}`);
                    }
                    const result = await gateway.transcribe({
                        audioPath: wavPath,
                        modelsRoot,
                        job,
                        isCancelled: () => this.cancelledTasks.has(taskId),
                    });
                    batchResults = [result];
                }

                for (let i = 0; i < batchIndices.length; i++) {
                    const index = batchIndices[i];
                    const offset = ranges[index].start;
                    const shiftedTokens = batchResults[i].tokens.map((token) => ({
                        ...token,
                        start: token.start + offset,
                        end: token.end === undefined ? undefined : token.end + offset,
                    }));
                    completedMap.set(index, shiftedTokens);
                }

                if (videoMeta) {
                    await this.saveCheckpoint(
                        tempFolder,
                        checkpointPath,
                        videoMeta,
                        engine,
                        ranges,
                        cutPoints,
                        completedMap,
                        job,
                    );
                }

                // 仍有未完成分片时推送渐进预览；最后一片完成后直接落盘正式 .local.srt，避免无效写入与瞬时删除。
                if (!options?.silent && completedMap.size < ranges.length) {
                    await this.publishProgressivePreview({
                        videoId,
                        partialSrtPath,
                        completedMap,
                        cutPoints,
                        totalChunks: ranges.length,
                        job,
                    });
                }
            }

            this.dpTaskService.checkCancel(taskId);
            this.dpTaskService.process(taskId, {
                progress: '音文对账与断句整理…',
                progressMeta: { code: 'reconciling' },
            });

            const timelines = ranges.map((_, idx) => completedMap.get(idx) ?? []);
            const mergedTokens = this.segmenter.mergeTimelines(timelines, cutPoints);
            const asrWords = this.segmenter.createWords(mergedTokens);
            const reconciled = reconcileAudioAndTextSubtitles({
                asrWords,
                externalLines: preContext.externalReference?.lines ?? [],
                externalOrigin: preContext.externalReference?.origin,
            });
            const lines = this.segmenter.segmentWords(reconciled.words)
                .map((line, index) => ({ ...line, index: index + 1 }));
            if (lines.length === 0) {
                throw new Error('未识别到任何语音内容');
            }

            const newContent = toSrtContent(lines);
            await this.writeFinalSrtSafely(srtPath, newContent);
            await cleanupResumeArtifacts();

            if (this.asrCacheRepo && cacheKey) {
                try {
                    await this.asrCacheRepo.upsert({
                        audioFingerprint: cacheKey,
                        engine,
                        srtContent: newContent,
                    });
                    await this.asrCacheRepo.pruneOldest(ASR_CACHE_MAX_ENTRIES);
                } catch (cacheError) {
                    this.logger.warn('asr cache write skipped', {
                        job,
                        error: cacheError instanceof Error ? cacheError.message : String(cacheError),
                    });
                }
            }

            await this.finalizeGeneratedSubtitle({
                taskId,
                videoId,
                videoPath,
                srtPath,
                newContent,
                lines,
                preContext,
                options,
                job,
                doneProgress: '字幕生成完成',
            });

            this.logger.info('subtitle generated', {
                job,
                mode: reconciled.mode,
                coverage: Number(reconciled.coverage.toFixed(3)),
                rescuedProperNouns: reconciled.rescuedProperNounCount,
                lines: lines.length,
                srtPath,
            });
        } catch (error) {
            if (error instanceof CancelByUserError) {
                // 用户主动取消时保留 checkpoint 目录与 .local.srt.partial，供下次断点续跑与临时预览。
                keepResumeArtifacts = true;
                this.dpTaskService.update({
                    id: taskId,
                    status: DpTaskState.CANCELLED,
                    progress: '任务取消',
                    progressMeta: { code: 'cancelled' },
                });
                return;
            }
            if (options?.silent) {
                // 静默后台精修失败时不锁死本会话，允许后续重试或再次进入时重检
                this.attemptedAutoRefine.delete(videoPath);
            }
            const message = error instanceof Error ? error.message : String(error);
            this.logger.error('subtitle generation failed', { job, error: message });
            await cleanupResumeArtifacts();
            this.dpTaskService.fail(taskId, {
                progress: '字幕生成失败',
                progressMeta: { code: 'failed' },
                result: message,
            });
        } finally {
            this.activeVideos.delete(videoPath);
            this.gatewayByTask.delete(taskId);
            this.cancelledTasks.delete(taskId);
            if (!keepResumeArtifacts) {
                await cleanupResumeArtifacts();
            }
        }
    }
}
