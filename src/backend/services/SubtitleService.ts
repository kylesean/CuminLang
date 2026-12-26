import { getMainLogger } from '@/backend/infrastructure/logger';
import path from 'node:path';
import { findBetterEnglishSubtitle } from '@/common/utils/subtitle/preferred-track';
import type { SentenceBlockBySpace, SentenceBlockPart, SentenceStruct } from '@/common/types/SentenceStruct';
import StrUtil from '@/common/utils/str-util';
import type { Sentence, SrtSentence } from '@/common/types/SentenceC';
import { inject, injectable, optional } from 'inversify';
import TYPES from '@/backend/ioc/types';
import type SrtTimeAdjustService from '@/backend/services/SrtTimeAdjustService';
import type CacheService from '@/backend/services/CacheService';
import type SubtitleAssetMigrationService from '@/backend/services/SubtitleAssetMigrationService';
import type { EditedSubtitleLineInput } from '@/common/contracts/subtitle-edit';
import type { SubtitleTimestampAdjustment } from '@/common/contracts/subtitle-timestamp-adjustment';
import { ObjUtil } from '@/backend/utils/ObjUtil';
import { assertSubtitlePath } from '@/backend/utils/file-path-guard';
import type MediaPathRegistry from '@/backend/services/MediaPathRegistry';
import { isAuthoritativeSubtitlePath, parseSrt, parseAss, srtLineToSentence, type SrtLine } from '@/common/utils/subtitle';
import { toSrtContent } from '@/common/utils/subtitle/parser';
import { resegmentIntoMeaningGroups } from '@/common/utils/subtitle/meaning-group-segmenter';
import { isUserEditedSubtitleFile, USER_EDITED_TRACK_SUFFIX } from '@/common/utils/subtitle/track-diagnostics';
import MediaUtil from '@/common/utils/MediaUtil';
import type StorageDirectoryProvider from '@/backend/services/gateways/storage/StorageDirectoryProvider';
import type FileSystemGateway from '@/backend/services/gateways/storage/FileSystemGateway';
import type RendererGateway from '@/backend/services/gateways/renderer/RendererGateway';
import type { SubtitleVocabularyAnalysisService } from '@/backend/services/SubtitleVocabularyAnalysisService';
import type { WordStatus } from '@/common/types/vocabulary';
import {
    WinkSentenceElementParser,
    type SentenceElement,
    type SentenceElementParser
} from '@/backend/utils/language/SentenceElementParser';
import { concurrency } from '@/backend/utils/concurrency';

/**
 * 字幕生词匹配结果。
 */
export interface SubtitleVocabularyMatchResult {
    /** 当前播放视频 ID。 */
    videoId: string;
    /** 当前字幕加载会话 ID。 */
    playbackSessionId: string;
    /** 字幕文件哈希，用于前端隔离过期结果。 */
    fileHash: string;
    /** 当前字幕命中词条的 canonical lemma 列表。 */
    vocabularyWords: string[];
    /** lemma -> 当前学习状态，供前端做注释投影与动作回显。 */
    wordStates: Record<string, WordStatus>;
    /** 匹配过程中是否因字幕切换而提前终止。 */
    cancelled: boolean;
}

/**
 * 提供字幕解析与独立生词匹配能力。
 */
export default interface SubtitleService {
    /**
     * 将字幕文件解析为播放器句子。
     *
     * @param path 字幕文件路径。
     * @returns 已结构化的字幕句子。
     */
    parseSrt(path: string): Promise<SrtSentence>;


    /**
     * 激活当前播放视频，并使上一视频的生词匹配任务失效。
     *
     * @param videoId 当前播放视频 ID。
     */
    activatePlaybackVideo(videoId: string): void;

    /**
     * 为当前视频启动新的字幕加载会话。
     *
     * @param subtitlePath 字幕文件路径；空值表示当前视频没有字幕。
     * @param videoId 当前播放视频 ID。
     * @param playbackSessionId 字幕加载会话 ID。
     * @returns 已结构化的字幕；会话已过期、没有字幕或字幕文件已不存在时返回 `null`。
     */
    parseSrtForPlayback(
        subtitlePath: string | null,
        videoId: string,
        playbackSessionId: string,
    ): Promise<SrtSentence | null>;

    /**
     * 匹配当前播放字幕中出现的用户生词。
     *
     * @param fileHash 字幕文件哈希。
     * @param videoId 当前播放视频 ID。
     * @param playbackSessionId 字幕加载会话 ID。
     * @returns 带字幕哈希的生词匹配结果。
     */
    matchVocabulary(
        fileHash: string,
        videoId: string,
        playbackSessionId: string,
    ): Promise<SubtitleVocabularyMatchResult>;

    /**
     * 将任意英文文本解析为前端展示结构（分词、lemma、词性）。
     *
     * 用于非字幕文件场景（如收藏片段列表）获取与播放器一致的单词级结构。
     *
     * @param texts 待解析文本数组，返回结果与入参顺序一一对应。
     * @returns 结构化句子数组。
     */
    parseStructs(texts: string[]): SentenceStruct[];

    /**
     * 词表变化后清除共享字幕生词分析缓存。
     */
    invalidateVocabularyAnalysisCache(): void;

    /**
     * 将右侧文稿原地编辑后的字幕行写盘为 L3 `.edited.srt` 权威轨，
     * 迁移既有学习资产并返回完成分词的结构化字幕。
     */
    saveEditedTrack(params: {
        videoPath?: string;
        sourceSubtitlePath?: string;
        oldFileHash?: string;
        lines: EditedSubtitleLineInput[];
    }): Promise<SrtSentence>;

    /**
     * 放弃 L3 `.edited.srt` 修订，将学习资产迁移回指定基线字幕轨（优先 `.local.srt`）并清理人工修订文件。
     */
    discardEditedTrack(params: {
        videoPath?: string;
        editedSubtitlePath?: string;
        targetSubtitlePath: string;
        currentFileHash?: string;
    }): Promise<SrtSentence>;
}


function groupSentence(
    subtitle: Sentence[],
    batch: number,
    fieldConsumer: (s: Sentence, index: number) => void
) {
    const groups: Sentence[][] = [];
    let group: Sentence[] = [];
    subtitle.forEach((item) => {
        group.push(item);
        if (group.length >= batch) {
            groups.push(group);
            group = [];
        }
    });
    if (group.length > 0) {
        groups.push(group);
    }
    groups.forEach((item, index) => {
        item.forEach((s) => {
            fieldConsumer(s, index);
        });
    });
}
const logger = getMainLogger('SubtitleServiceImpl');

/**
 * 负责字幕文件解析、时间轴调整和播放页生词匹配。
 */
@injectable()
export class SubtitleServiceImpl implements SubtitleService {

    private readonly sentenceElementParser: SentenceElementParser = new WinkSentenceElementParser();
    /** 字幕解析的时间片调度器，用于把同步 Wink 分词切碎。 */
    private readonly scheduler = concurrency.scheduler('default');
    /** 当前生词匹配任务代次；新播放会话或新匹配任务会使旧代次失效。 */
    private vocabularyMatchGeneration = 0;
    /** 当前播放视频 ID，用于阻止旧视频任务重新激活。 */
    private activePlaybackVideoId: string | null = null;
    /** 当前字幕加载会话 ID。 */
    private activePlaybackSessionId: string | null = null;

    /**
     * 构造字幕业务服务。
     *
     * @param srtTimeAdjustService 字幕时间调整服务。
     * @param cacheService 内存缓存服务。
     * @param vocabularyAnalysisService 共享字幕生词分析服务。
     * @param storageDirectoryProvider 外部存储目录提供器。
     * @param fileSystemGateway 文件系统访问端口。
     * @param mediaPathRegistry 媒体路径登记表。
     */
    constructor(
        @inject(TYPES.SrtTimeAdjustService) private readonly srtTimeAdjustService: SrtTimeAdjustService,
        @inject(TYPES.CacheService) private readonly cacheService: CacheService,
        @inject(TYPES.SubtitleVocabularyAnalysisService) private readonly vocabularyAnalysisService: SubtitleVocabularyAnalysisService,
        @inject(TYPES.StorageDirectoryProvider) private readonly storageDirectoryProvider: StorageDirectoryProvider,
        @inject(TYPES.FileSystemGateway) private readonly fileSystemGateway: FileSystemGateway,
        @inject(TYPES.MediaPathRegistry) private readonly mediaPathRegistry: MediaPathRegistry,
        @optional() @inject(TYPES.SubtitleAssetMigrationService)
        private readonly assetMigrationService?: SubtitleAssetMigrationService,
        @optional() @inject(TYPES.RendererGateway)
        private readonly rendererGateway?: RendererGateway,
    ) {}

    /**
     * 解析字幕文件并缓存后续生词匹配所需的纯文本。
     *
     * 该方法只负责字幕解析，不再隐式启动生词匹配。
     *
     * @param path 字幕文件路径。
     * @returns 已结构化并应用时间轴调整的字幕。
     */
    public async parseSrt(path: string): Promise<SrtSentence> {
        // 这条路由会读盘并把解析结果送回渲染层，路径必须确实是字幕文件，
        // 否则渲染层一旦出问题就能拿它当任意文件读取器用。
        assertSubtitlePath(path);
        if (!(await this.fileSystemGateway.fileExists(path))) {
            throw new Error(`字幕文件不存在：${path}`);
        }
        // 字幕路径登记进媒体路径表：渲染层要用 media:// 读它，
        // 而字幕常常就躺在用户自己的文件夹里，不在媒体库根目录之下。
        this.mediaPathRegistry.allowFile(path);
        await this.storageDirectoryProvider.ensurePathAccessPermissionIfExists(path);
        const content = await this.fileSystemGateway.readTextFile(path);
        // fileHash 保持纯内容 hash：收藏、时间调整等外部引用都以它为身份。
        const fileHash = ObjUtil.hash(content);
        // 缓存一律以裸 fileHash 为键：翻译调度器（update-subtitle-demand）、收藏片段、
        // 聊天会话等消费方都按 fileHash 读取。
        // 缓存是进程内的，重启即清空，因此不存在跨版本复用旧断句的问题。
        const cache = this.cacheService.get('cache:srt', fileHash) as SrtSentence | null;
        if (cache) {
            this.cacheVocabularyTexts(fileHash, cache.sentences);
            const adjustedSentence = await this.adjustTime(cache.sentences, fileHash);
            return {
                fileHash,
                filePath: path,
                sentences: adjustedSentence
            };
        }
        const lines: SrtLine[] = MediaUtil.isAss(path) ? parseAss(content) : parseSrt(content);
        const segmented = isAuthoritativeSubtitlePath(path)
            ? lines.map((line, idx) => ({ ...line, index: idx + 1 }))
            : resegmentIntoMeaningGroups(lines);
        return this.buildSentenceList(segmented, fileHash, path);
    }

    /** {@inheritDoc SubtitleService.saveEditedTrack} */
    public async saveEditedTrack(params: {
        videoPath?: string;
        sourceSubtitlePath?: string;
        oldFileHash?: string;
        lines: EditedSubtitleLineInput[];
    }): Promise<SrtSentence> {
        const targetPath = this.resolveEditedTargetPath(params.videoPath, params.sourceSubtitlePath);
        assertSubtitlePath(targetPath);
        this.mediaPathRegistry.allowFile(targetPath);
        await this.storageDirectoryProvider.ensurePathAccessPermissionIfExists(targetPath);

        const oldSnapshot = await this.readMigrationSourceBeforeWrite(
            params.sourceSubtitlePath,
            params.oldFileHash,
        );

        const normalizedLines: SrtLine[] = params.lines.map((line, index) => {
            const start = Math.max(0, Number.isFinite(line.start) ? line.start : 0);
            const rawEnd = Number.isFinite(line.end) ? line.end : start + 0.5;
            const end = Math.max(rawEnd, start + 0.05);
            return {
                index: index + 1,
                start,
                end,
                contentEn: line.contentEn.trim(),
                contentZh: line.contentZh?.trim() ?? '',
            };
        });

        const srtContent = toSrtContent(normalizedLines);
        const newFileHash = ObjUtil.hash(srtContent);
        await this.fileSystemGateway.writeTextFile(targetPath, srtContent);

        await this.tryMigrateTrackAssets(oldSnapshot, newFileHash, normalizedLines, targetPath);

        return this.buildSentenceList(normalizedLines, newFileHash, targetPath);
    }

    /** {@inheritDoc SubtitleService.discardEditedTrack} */
    public async discardEditedTrack(params: {
        videoPath?: string;
        editedSubtitlePath?: string;
        targetSubtitlePath: string;
        currentFileHash?: string;
    }): Promise<SrtSentence> {
        const targetPath = path.resolve(params.targetSubtitlePath);
        assertSubtitlePath(targetPath);
        if (isUserEditedSubtitleFile(targetPath)) {
            throw new Error('目标恢复轨不能是人工编辑轨本身');
        }
        if (params.videoPath && params.videoPath.trim()) {
            const videoDir = path.dirname(path.resolve(params.videoPath));
            const sameDir = path.dirname(targetPath) === videoDir;
            const registryAllowed = typeof this.mediaPathRegistry.isAllowed === 'function'
                && this.mediaPathRegistry.isAllowed(targetPath);
            if (!sameDir && !registryAllowed) {
                throw new Error('目标恢复轨不在授权路径范围内');
            }
        }
        await this.storageDirectoryProvider.ensurePathAccessPermissionIfExists(targetPath);
        // 先确保目标基线轨存在且可解析，再迁资产与删盘，防止基线失效时误删用户的修订版。
        const srt = await this.parseSrt(targetPath);

        const derivedEditedPath = params.videoPath?.trim()
            ? path.resolve(this.resolveEditedTargetPath(params.videoPath, targetPath))
            : null;
        const editedPath = params.editedSubtitlePath?.trim()
            ? path.resolve(params.editedSubtitlePath)
            : (derivedEditedPath ?? path.resolve(this.resolveEditedTargetPath(params.videoPath, targetPath)));
        assertSubtitlePath(editedPath);
        if (!isUserEditedSubtitleFile(editedPath)) {
            throw new Error(`非法的人工编辑轨路径：${editedPath}`);
        }
        if (derivedEditedPath && editedPath !== derivedEditedPath) {
            throw new Error('人工编辑轨路径与当前视频不匹配');
        }
        await this.storageDirectoryProvider.ensurePathAccessPermissionIfExists(editedPath);

        const oldSnapshot = await this.readMigrationSourceBeforeWrite(editedPath, params.currentFileHash);
        const newLines: SrtLine[] = srt.sentences.map((item, idx) => ({
            index: idx + 1,
            start: item.start,
            end: item.end,
            contentEn: item.text,
            contentZh: item.textZH ?? '',
        }));
        // 放弃编辑轨时若学习资产迁移失败，必须中止删盘以保留用户的 .edited.srt，避免资产永久孤立。
        await this.tryMigrateTrackAssets(oldSnapshot, srt.fileHash, newLines, editedPath, { throwOnError: true });
        await this.fileSystemGateway.removeFileIfExists(editedPath);
        return srt;
    }

    private async tryMigrateTrackAssets(
        oldSnapshot: { fileHash: string; sentences: SrtLine[] } | null,
        newFileHash: string,
        newSentences: SrtLine[],
        logTargetPath: string,
        options?: { throwOnError?: boolean },
    ): Promise<void> {
        if (
            !this.assetMigrationService
            || !oldSnapshot
            || !oldSnapshot.fileHash
            || oldSnapshot.fileHash === newFileHash
            || oldSnapshot.sentences.length === 0
        ) {
            return;
        }
        try {
            const summary = await this.assetMigrationService.migrateTrackAssets({
                oldFileHash: oldSnapshot.fileHash,
                oldSentences: oldSnapshot.sentences,
                newFileHash,
                newSentences,
            });
            const unmatched = summary?.unmatchedCount ?? 0;
            if (unmatched > 0) {
                logger.warn('some learning assets could not be matched during subtitle track transition', {
                    targetPath: logTargetPath,
                    ...summary,
                });
                this.notifyMigrationWarning(
                    '部分学习记录未自动迁移',
                    `有 ${unmatched} 条收藏、笔记或练习记录与新字幕匹配度不足，已保留在原字幕轨中，未做强制关联。`,
                    `subtitle-asset-migration-unmatched:${newFileHash}`,
                    logTargetPath,
                );
            }
        } catch (error) {
            logger.warn('failed to migrate learning assets across subtitle track transition', {
                targetPath: logTargetPath,
                error: error instanceof Error ? error.message : String(error),
            });
            this.notifyMigrationWarning(
                '学习记录迁移失败',
                options?.throwOnError
                    ? '迁移原有收藏、笔记或练习记录失败，已保留原人工编辑字幕文件以免数据孤立。'
                    : '字幕已保存，但原有收藏、笔记或练习记录未能迁移到新轨道，原记录仍保留在旧轨道上。',
                `subtitle-asset-migration-failed:${newFileHash}`,
                logTargetPath,
            );
            if (options?.throwOnError) {
                throw error;
            }
        }
    }

    private notifyMigrationWarning(
        title: string,
        message: string,
        dedupeKey: string,
        targetPath: string,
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
            logger.warn('failed to notify renderer of subtitle asset migration warning', {
                targetPath,
                error: notifyError instanceof Error ? notifyError.message : String(notifyError),
            });
        }
    }

    private resolveEditedTargetPath(videoPath?: string, sourceSubtitlePath?: string): string {
        if (videoPath && videoPath.trim()) {
            return path.join(
                path.dirname(videoPath),
                `${path.basename(videoPath, path.extname(videoPath))}${USER_EDITED_TRACK_SUFFIX}`,
            );
        }
        if (sourceSubtitlePath && sourceSubtitlePath.trim()) {
            const dir = path.dirname(sourceSubtitlePath);
            const base = path.basename(sourceSubtitlePath)
                .replace(/\.(edited|local)\.srt$/i, '')
                .replace(/\.[a-z]{2}(?:-[A-Za-z0-9]+)?\.srt$/i, '')
                .replace(/\.(srt|ass|vtt)$/i, '');
            return path.join(dir, `${base}${USER_EDITED_TRACK_SUFFIX}`);
        }
        throw new Error('缺少视频或源字幕路径，无法保存人工编辑轨');
    }

    private async readMigrationSourceBeforeWrite(
        sourceSubtitlePath?: string,
        fallbackHash?: string,
    ): Promise<{ fileHash: string; sentences: SrtLine[] } | null> {
        if (!sourceSubtitlePath || !sourceSubtitlePath.trim()) {
            return null;
        }
        try {
            assertSubtitlePath(sourceSubtitlePath);
            if (!await this.fileSystemGateway.fileExists(sourceSubtitlePath)) {
                return null;
            }
            const raw = await this.fileSystemGateway.readTextFile(sourceSubtitlePath);
            const fileHash = ObjUtil.hash(raw) || fallbackHash || '';
            const lines = MediaUtil.isAss(sourceSubtitlePath) ? parseAss(raw) : parseSrt(raw);
            const sentences = isAuthoritativeSubtitlePath(sourceSubtitlePath)
                ? lines.map((line, index) => ({ ...line, index: index + 1 }))
                : resegmentIntoMeaningGroups(lines);
            return fileHash ? { fileHash, sentences } : null;
        } catch {
            return null;
        }
    }

    private async buildSentenceList(
        segmented: SrtLine[],
        fileHash: string,
        filePath: string,
    ): Promise<SrtSentence> {
        // Wink 分词是同步 CPU 工作。整部字幕一次性跑完会长时间占住主进程，
        // 拖慢窗口交互和其它 IPC；按固定批次让渡事件循环，把长任务切碎。
        this.scheduler.beginFrame();
        const subtitles: Sentence[] = [];
        for (let index = 0; index < segmented.length; index++) {
            const line = segmented[index];
            subtitles.push(srtLineToSentence(line, fileHash, this.processSentence(line.contentEn), index));
            if ((index + 1) % 50 === 0) {
                await this.scheduler.yieldIfNeeded();
            }
        }
        groupSentence(subtitles, 20, (s, index) => {
            s.transGroup = index;
        });
        const res: SrtSentence = {
            fileHash,
            filePath,
            sentences: subtitles,
        };
        this.cacheService.set('cache:srt', fileHash, res);
        this.cacheVocabularyTexts(fileHash, subtitles);
        const adjustedSentence = await this.adjustTime(subtitles, fileHash);

        return {
            fileHash: res.fileHash,
            filePath: res.filePath,
            sentences: adjustedSentence,
        };
    }


    /**
     * 激活当前播放视频，并使上一视频的生词匹配任务失效。
     *
     * 重复读取同一视频详情不会创建新代次，避免播放器 ready 阶段的详情查询
     * 意外取消当前视频刚启动的字幕任务。
     *
     * @param videoId 当前播放视频 ID。
     */
    public activatePlaybackVideo(videoId: string): void {
        if (this.activePlaybackVideoId === videoId) {
            return;
        }
        this.vocabularyAnalysisService.cancelActive();
        this.activePlaybackVideoId = videoId;
        this.activePlaybackSessionId = null;
        this.vocabularyMatchGeneration += 1;
    }

    /**
     * 为当前视频启动新的字幕加载会话。
     *
     * 新会话会立即使同一视频的旧生词任务失效。旧视频发来的迟到请求不会反向
     * 覆盖当前播放视频；空字幕路径只更新会话，不执行文件解析。
     *
     * 行为说明：字幕文件已不存在时按"没有字幕"返回 `null`，由前端清空字幕状态。
     * 用户删除字幕属于正常状态而非异常，不应作为错误上报到界面；但仍记 warn 日志保留可观测性。
     *
     * @param subtitlePath 字幕文件路径；空值表示当前视频没有字幕。
     * @param videoId 当前播放视频 ID。
     * @param playbackSessionId 字幕加载会话 ID。
     * @returns 已结构化的字幕；会话已过期、没有字幕或字幕文件已不存在时返回 `null`。
     */
    public async parseSrtForPlayback(
        subtitlePath: string | null,
        videoId: string,
        playbackSessionId: string,
    ): Promise<SrtSentence | null> {
        if (this.activePlaybackVideoId !== videoId) {
            return null;
        }

        this.vocabularyAnalysisService.cancelActive();
        this.activePlaybackSessionId = playbackSessionId;
        this.vocabularyMatchGeneration += 1;
        if (StrUtil.isBlank(subtitlePath)) {
            return null;
        }

        if (!(await this.fileSystemGateway.fileExists(subtitlePath!))) {
            logger.warn('subtitle file missing, treated as no subtitle', {
                subtitlePath,
                videoId,
                playbackSessionId,
            });
            return null;
        }

        return this.parseSrt(await this.resolvePreferredSubtitlePath(subtitlePath!));
    }

    /**
     * 若当前挂的是 ASR 轨、而同目录存在作者上传轨，改用后者。
     *
     * 这是**解析层兜底**：主路径是 `WatchHistoryViewBuilder.resolveSubtitle`
     * 在解析播放字幕时就完成升级并回写数据库；这里覆盖那些不经过它、
     * 直接拿路径来解析的调用方。
     *
     * 只做「ASR → 作者轨」这一个方向的替换：
     * - 已是作者轨：不动；
     * - 用户手动指定了其他英语变体：不动（尊重用户选择）；
     * - 找不到更优轨：不动。
     *
     * @param subtitlePath 当前挂载的字幕绝对路径。
     * @returns 实际用于解析的字幕路径。
     */
    private async resolvePreferredSubtitlePath(subtitlePath: string): Promise<string> {
        const currentName = path.basename(subtitlePath);
        const better = await (async (): Promise<string | null> => {
            try {
                const dir = path.dirname(subtitlePath);
                const names = await this.fileSystemGateway.listFileNames(dir);
                return findBetterEnglishSubtitle(currentName, names);
            } catch (error) {
                // 目录读不到时保持原字幕：纠正属于增强，不能因此让播放失败
                logger.warn('subtitle preference check failed, keep current subtitle', {
                    subtitlePath,
                    error: error instanceof Error ? error.message : String(error),
                });
                return null;
            }
        })();
        if (!better) {
            return subtitlePath;
        }
        logger.info('switched to a better english subtitle track', {
            from: currentName,
            to: better,
        });
        return path.join(path.dirname(subtitlePath), better);
    }

    /**
     * 分块匹配已解析字幕中的用户生词。
     *
     * 每批处理后主动让步，避免长字幕的生词匹配持续占用主进程事件循环。
     *
     * @param fileHash 字幕文件哈希。
     * @param videoId 当前播放视频 ID。
     * @param playbackSessionId 字幕加载会话 ID。
     * @returns 带字幕哈希的去重生词列表。
     */
    public async matchVocabulary(
        fileHash: string,
        videoId: string,
        playbackSessionId: string,
    ): Promise<SubtitleVocabularyMatchResult> {
        if (!this.isPlaybackSessionCurrent(videoId, playbackSessionId)) {
            return this.createCancelledVocabularyResult(fileHash, videoId, playbackSessionId);
        }

        const texts = this.cacheService.get('cache:srt-vocabulary-texts', fileHash);
        if (!texts) {
            throw new Error(`字幕生词匹配上下文不存在：${fileHash}`);
        }

        const generation = ++this.vocabularyMatchGeneration;
        let analysisResult: Awaited<ReturnType<SubtitleVocabularyAnalysisService['analyze']>>;
        try {
            analysisResult = await this.vocabularyAnalysisService.analyze(
                fileHash,
                texts,
                undefined,
                () => this.isVocabularyMatchCurrent(generation, videoId, playbackSessionId),
            );
        } catch (error) {
            if (
                error instanceof Error
                && (
                    error.message === 'SUBTITLE_VOCABULARY_ANALYSIS_CANCELLED'
                    || error.message === 'SUBTITLE_VOCABULARY_ANALYSIS_REPLACED'
                    || error.message === 'SUBTITLE_VOCABULARY_ANALYSIS_INVALIDATED'
                )
            ) {
                return this.createCancelledVocabularyResult(fileHash, videoId, playbackSessionId);
            }
            throw error;
        }

        if (!this.isVocabularyMatchCurrent(generation, videoId, playbackSessionId)) {
            return this.createCancelledVocabularyResult(fileHash, videoId, playbackSessionId);
        }

        const vocabularyWords = new Set<string>();
        const wordStates: Record<string, WordStatus> = {};
        analysisResult.lineMatches.flat().forEach((matchedWord) => {
            const lemma = matchedWord.lemma.toLowerCase();
            vocabularyWords.add(lemma);
            wordStates[lemma] = matchedWord.databaseWord?.status ?? 'learning';
        });

        const result = Array.from(vocabularyWords);
        logger.info('vocabulary matching completed', {
            count: result.length,
            fileHash,
        });
        return {
            videoId,
            playbackSessionId,
            fileHash,
            vocabularyWords: result,
            wordStates,
            cancelled: false,
        };
    }

    /**
     * 清除词表变化前生成的共享字幕生词分析。
     */
    public invalidateVocabularyAnalysisCache(): void {
        this.vocabularyAnalysisService.invalidate();
    }

    /** {@inheritDoc SubtitleService.parseStructs} */
    public parseStructs(texts: string[]): SentenceStruct[] {
        return texts.map((text) => this.processSentence(text));
    }

    /**
     * 判断指定播放字幕会话是否仍为当前会话。
     *
     * @param videoId 待检查的播放视频 ID。
     * @param playbackSessionId 待检查的字幕加载会话 ID。
     * @returns 仍为当前会话时返回 `true`。
     */
    private isPlaybackSessionCurrent(videoId: string, playbackSessionId: string): boolean {
        return (
            this.activePlaybackVideoId === videoId
            && this.activePlaybackSessionId === playbackSessionId
        );
    }

    /**
     * 判断指定生词匹配代次是否仍为当前任务。
     *
     * @param generation 待检查的任务代次。
     * @param videoId 待检查的播放视频 ID。
     * @param playbackSessionId 待检查的字幕加载会话 ID。
     * @returns 仍为当前任务时返回 `true`。
     */
    private isVocabularyMatchCurrent(
        generation: number,
        videoId: string,
        playbackSessionId: string,
    ): boolean {
        return (
            generation === this.vocabularyMatchGeneration
            && this.isPlaybackSessionCurrent(videoId, playbackSessionId)
        );
    }

    /**
     * 创建已取消的生词匹配结果。
     *
     * @param fileHash 被取消任务对应的字幕哈希。
     * @param videoId 被取消任务对应的播放视频 ID。
     * @param playbackSessionId 被取消任务对应的字幕加载会话 ID。
     * @returns 不包含部分匹配数据的取消结果。
     */
    private createCancelledVocabularyResult(
        fileHash: string,
        videoId: string,
        playbackSessionId: string,
    ): SubtitleVocabularyMatchResult {
        logger.debug('vocabulary matching cancelled', {
            fileHash,
            videoId,
            playbackSessionId,
        });
        return {
            videoId,
            playbackSessionId,
            fileHash,
            vocabularyWords: [],
            wordStates: {},
            cancelled: true,
        };
    }

    /**
     * 缓存生词匹配所需的英文字幕文本。
     *
     * 保留空字幕行，以便共享分析结果与原字幕行号一一对应；
     * 空行不会产生匹配结果，但不能在这里提前过滤。
     *
     * @param fileHash 字幕文件哈希。
     * @param sentences 已解析字幕句子。
     */
    private cacheVocabularyTexts(fileHash: string, sentences: Sentence[]): void {
        const texts = sentences
            .map((sentence) => sentence.text || '');
        this.cacheService.set('cache:srt-vocabulary-texts', fileHash, texts);
    }


    private async adjustTime(subtitles: Sentence[], hashCode: string): Promise<Sentence[]> {
        const adjs = await this.srtTimeAdjustService.getByHash(hashCode);
        const mapping: Map<string, SubtitleTimestampAdjustment> = new Map();
        adjs.forEach((item) => {
            mapping.set(item.key, item);
        });
        return subtitles.map((item) => {
            const adj = mapping.get(item.key);
            if (!adj) {
                return item;
            }
            return {
                ...item,
                adjustedStart: adj.start_at,
                adjustedEnd: adj.end_at
            };
        });
    }

    /**
     * 将字幕原文转换为前端展示结构。
     *
     * @param sentence 原始句子。
     * @returns 结构化句子。
     */
    private processSentence(sentence: string): SentenceStruct {
        const elements = this.sentenceElementParser.parse(sentence);
        const blocks: SentenceBlockBySpace[] = [];
        let blockParts: SentenceBlockPart[] = [];

        for (const element of elements) {
            blockParts = this.appendElementToBlocks(element, blocks, blockParts);
        }

        if (blockParts.length > 0) {
            blocks.push({ blockParts });
        }

        return {
            original: sentence,
            blocks
        };
    }

    /**
     * 将单个句子元素追加到结构化块中。
     *
     * @param element 句子元素。
     * @param blocks 目标块列表。
     * @param blockParts 当前块内容。
     * @returns 更新后的当前块内容。
     */
    private appendElementToBlocks(
        element: SentenceElement,
        blocks: SentenceBlockBySpace[],
        blockParts: SentenceBlockPart[]
    ): SentenceBlockPart[] {
        if (element.kind === 'word') {
            blockParts.push({
                content: element.text,
                implicit: element.implicit ?? '',
                lemma: element.implicit,
                pos: element.pos,
                isWord: true,
            });
            return blockParts;
        }

        return this.appendTextElement(element.text, blocks, blockParts);
    }

    /**
     * 处理非单词文本元素。
     *
     * 行为说明：
     * - 空白用于切分 block。
     * - 非空白文本直接作为普通片段落入当前 block。
     *
     * @param text 非单词文本。
     * @param blocks 目标块列表。
     * @param blockParts 当前块内容。
     * @returns 更新后的当前块内容。
     */
    private appendTextElement(
        text: string,
        blocks: SentenceBlockBySpace[],
        blockParts: SentenceBlockPart[]
    ): SentenceBlockPart[] {
        const segments = text.split(/(\s+)/u).filter((segment) => segment.length > 0);
        let currentBlockParts = blockParts;

        for (const segment of segments) {
            if (StrUtil.isBlank(segment)) {
                if (currentBlockParts.length > 0) {
                    blocks.push({ blockParts: currentBlockParts });
                    currentBlockParts = [];
                }
                continue;
            }

            currentBlockParts.push({
                content: segment,
                implicit: '',
                isWord: false,
            });
        }

        return currentBlockParts;
    }
}
