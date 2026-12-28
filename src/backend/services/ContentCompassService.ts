import fs from 'node:fs/promises';
import path from 'path';
import { inject, injectable } from 'inversify';

import { getMainLogger } from '@/backend/infrastructure/logger';
import TYPES from '@/backend/ioc/types';
import { concurrency } from '@/backend/utils/concurrency';
import type { Word } from '@/backend/infrastructure/db/tables/words';
import { resolveDictionaryDifficulty } from '@/backend/services/dictionaryDifficulty';
import type BuiltinDictionaryStore from '@/backend/services/gateways/translate/BuiltinDictionaryStore';
import type FileSystemGateway from '@/backend/services/gateways/storage/FileSystemGateway';
import type MediaPathRegistry from '@/backend/services/MediaPathRegistry';
import type TopicEmbeddingService from '@/backend/services/TopicEmbeddingService';
import type LearningDataRepository from '@/backend/services/repositories/LearningDataRepository';
import type WatchHistoryRepository from '@/backend/services/repositories/WatchHistoryRepository';
import {
    WatchHistoryProjectType,
    type WatchHistoryRecord,
} from '@/backend/services/repositories/WatchHistoryRepository';
import MatchSrt from '@/backend/utils/MatchSrt';
import { ObjUtil } from '@/backend/utils/ObjUtil';
import { analyzeWords, type AnalyzedToken } from '@/backend/utils/language/VocabularyMatcher';
import {
    aggregateInterestScore,
    rankContentCompassCandidates,
    type ContentCompassRankCandidate,
} from '@/common/learning/contentCompass';
import { isContentLemma } from '@/common/learning/contentWords';
import {
    buildAttribution,
    DEFAULT_COMPASS_WEIGHTS,
    type AttributionRecord,
    type AttributionVO,
    type CompassWeights,
} from '@/common/learning/compassAttribution';
import { estimateComprehension, resolveComprehensionBand } from '@/common/learning/comprehension';
import {
    searchTopicVectors,
    toTopicVectorEntry,
    type TopicVectorEntry,
} from '@/common/learning/topicIndex';
import {
    parseAss,
    parseSrt,
} from '@/common/utils/subtitle';
import MediaUtil from '@/common/utils/MediaUtil';
import TimeUtil from '@/common/utils/TimeUtil';
import type {
    ContentCompassEventParams,
    ContentCompassItemVO,
    ContentCompassListParams,
    ContentCompassStatsParams,
    ContentCompassStatsVO,
    ContentCompassVO,
    VideoComprehensionBadgeVO,
} from '@/common/types/contentCompass';
import type {
    ComprehensionDifficulty,
    ComprehensionWordInput,
} from '@/common/types/subtitleComprehension';

const MAX_CANDIDATES = 12;
const MAX_RECENT_PROFILE_VIDEOS = 5;
/**
 * 打分用抽样行数上限。
 *
 * 只影响「理解度」与「主题词频」这类**平均值**估计：抽 30 行算平均难度是合理
 * 估计量，成本也低。它绝不能用来算「有多少到期词会复现」——那是集合交集，
 * 抽样会让 2000 行的视频报出一个只基于 30 行的假数字。
 */
const MAX_SAMPLE_LINES = 30;

/**
 * 全量扫描的行数上限（用于精确统计词集合）。
 *
 * 实测 wink 分析约 55ms / 3000 行，比一次推荐请求里的字幕读取与向量检索都便宜，
 * 因此这里给一个足够覆盖真实视频的上限，而不是抽样。超长素材仍设硬上限，
 * 避免异常文件（例如把整本书当字幕）把主线程拖住。
 */
const MAX_SCAN_LINES = 6000;
const MAX_SUBTITLE_BYTES = 2 * 1024 * 1024;
const MAX_ANALYSIS_CACHE_ENTRIES = 64;
const MAX_DICTIONARY_CACHE_ENTRIES = 5000;
const MAX_DIRECTORY_SUBTITLE_CACHE_ENTRIES = 256;
const DIRECTORY_SUBTITLE_CACHE_TTL_MS = 30_000;
const CANDIDATE_CONCURRENCY = 4;
const YIELD_LINE_INTERVAL = 50;
const MAX_REASON_WORDS = 4;
const DEFAULT_STATS_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_VIDEO_COMPREHENSION_BATCH = 24;
const USER_WORD_MAP_CACHE_TTL_MS = 5_000;
const SWEET_SPOT_MIN = 0.75;
const SWEET_SPOT_MAX = 0.95;
const CLAUSE_PATTERN = /[,;:—–]|\b(?:because|although|though|while|whereas|unless|if|which|whose)\b/gi;

function setLruEntry<K, V>(cache: Map<K, V>, key: K, value: V, maxEntries: number): void {
    cache.delete(key);
    cache.set(key, value);
    while (cache.size > maxEntries) {
        const oldest = cache.keys().next();
        if (oldest.done) {
            break;
        }
        cache.delete(oldest.value);
    }
}

async function mapWithConcurrency<T, R>(
    items: readonly T[],
    concurrencyLimit: number,
    worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
    if (items.length === 0) {
        return [];
    }
    const results = new Array<R>(items.length);
    let cursor = 0;
    const workerCount = Math.max(1, Math.min(concurrencyLimit, items.length));
    const runWorker = async (): Promise<void> => {
        while (true) {
            const index = cursor++;
            if (index >= items.length) {
                return;
            }
            results[index] = await worker(items[index], index);
        }
    };
    await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
    return results;
}

/**
 * 内容指南针服务契约。
 */
export default interface ContentCompassService {
    /**
     * 从媒体库中推荐下一段适合观看的内容。
     *
     * 只读取本地字幕与用户学习状态，不调用模型、不访问网络。
     */
    list(params: ContentCompassListParams): Promise<ContentCompassVO>;

    /**
     * 记录推荐曝光或用户反馈。
     */
    recordEvent(params: ContentCompassEventParams): Promise<void>;

    /**
     * 汇总推荐打开率、忽略率与同窗口复习回忆率。
     */
    getStats(params: ContentCompassStatsParams): Promise<ContentCompassStatsVO>;

    /**
     * 汇总推荐的四段因果漏斗（曝光 → 打开 → 复习 → 回忆成功）。
     *
     * 只读本地事件与复习结果，不宣称因果，只给出可解释的断点位置。
     */
    getAttribution(params?: { days?: number }): Promise<AttributionVO>;

    /**
     * 批量轻量估算视频前置 i+1 可理解度徽标（30 句均匀抽样 + 缓存，单批最多 24 个）。
     */
    estimateVideosComprehension(videoIds: string[]): Promise<Record<string, VideoComprehensionBadgeVO>>;

    /**
     * 基于单个字幕文件做 30 句均匀抽样可理解度估算（供 YouTube 导入完成态零额外请求复用）。
     */
    estimateSubtitleComprehension(subtitlePath: string): Promise<VideoComprehensionBadgeVO | null>;
}

interface CandidateRecord {
    record: WatchHistoryRecord;
    videoPath: string;
    subtitlePath: string;
}

interface AnalyzedSentence {
    words: Array<{ lemma: string; difficulty: ComprehensionDifficulty }>;
    wordCount: number;
    clauseCount: number;
    longWordCount: number;
}

interface SubtitleAnalysis {
    contentLemmas: Set<string>;
    normalizedFrequency: Map<string, number>;
    sentences: AnalyzedSentence[];
}

interface SampledSubtitleComprehension {
    sentences: AnalyzedSentence[];
    totalUsableLines: number;
    totalContentLemmas?: number;
}

/**
 * 一次推荐计算使用的共享词表空间。
 *
 * 候选与近期视频各自维护独立词频表，直接算余弦会因维度不同而失败；
 * 这里把所有字幕的 lemma 并成同一坐标轴，再统一投影。
 */
interface TopicVectorSpace {
    /** 把一份词频表投影为共享空间向量。 */
    project: (frequency: Map<string, number>) => number[];
}

/**
 * 本地内容指南针。
 *
 * 视频级理解度、用户词复现与最近观看主题共同形成可解释排序。主题相似度优先
 * 使用可选的本地 embedding 模型；模型未安装或推理失败时自动降级为字幕词面向量，
 * 因此推荐在任何环境下都能给出结果。
 */
@injectable()
export class ContentCompassServiceImpl implements ContentCompassService {
    private readonly logger = getMainLogger('ContentCompassService');
    private readonly scheduler = concurrency.scheduler('default');
    private readonly analysisCache = new Map<string, SubtitleAnalysis>();
    private readonly statAnalysisCache = new Map<string, {
        size: number;
        mtimeMs: number;
        analysis: SubtitleAnalysis;
    }>();
    private readonly sampleStatCache = new Map<string, {
        size: number;
        mtimeMs: number;
        sample: SampledSubtitleComprehension;
    }>();
    private userWordMapCache: { map: Map<string, Word>; expiresAt: number } | null = null;
    private readonly dictionaryCache = new Map<string, ComprehensionDifficulty>();
    private readonly directorySubtitleCache = new Map<string, { paths: string[]; expiresAt: number }>();
    private readonly directorySubtitleInFlight = new Map<string, Promise<string[]>>();

    constructor(
        @inject(TYPES.WatchHistoryRepository) private readonly watchHistoryRepository: WatchHistoryRepository,
        @inject(TYPES.LearningDataRepository) private readonly learningDataRepository: LearningDataRepository,
        @inject(TYPES.FileSystemGateway) private readonly fileSystemGateway: FileSystemGateway,
        @inject(TYPES.BuiltinDictionaryStore) private readonly dictionaryStore: BuiltinDictionaryStore,
        @inject(TYPES.MediaPathRegistry) private readonly mediaPathRegistry: MediaPathRegistry,
        @inject(TYPES.TopicEmbeddingService) private readonly topicEmbeddingService: TopicEmbeddingService,
    ) {}

    public async list(params: ContentCompassListParams): Promise<ContentCompassVO> {
        const limit = Math.max(1, Math.min(6, Math.trunc(params.limit ?? 3)));
        const excluded = new Set(params.excludeVideoIds ?? []);
        const [fileRecords, directoryRecords, userWords, reviewCards, recentEvents] = await Promise.all([
            this.watchHistoryRepository.listByProjectType(WatchHistoryProjectType.FILE),
            this.watchHistoryRepository.listByProjectType(WatchHistoryProjectType.DIRECTORY),
            this.learningDataRepository.listUserWords(),
            this.learningDataRepository.listReviewCards(),
            this.learningDataRepository.listRecommendationEventsSince(
                new Date(Date.now() - DEFAULT_STATS_DAYS * DAY_MS).toISOString(),
            ),
        ]);
        for (const event of recentEvents) {
            if (event.action === 'dismissed') {
                excluded.add(event.video_id);
            }
        }
        const records = this.dedupeRecords([...fileRecords, ...directoryRecords]);
        const candidates = await this.resolveCandidatesWithSubtitles(
            this.selectCandidates(records, excluded),
        );
        if (candidates.length === 0) {
            return { generatedAt: new Date().toISOString(), items: [] };
        }

        const userWordMap = new Map(userWords.map((word) => [word.word.toLowerCase(), word]));
        const activeWords = userWords.filter((word) =>
            word.status === 'learning' || word.status === 'familiar',
        );
        const activeLemmas = new Set(activeWords.map((word) => word.word.toLowerCase()));
        const now = Date.now();
        const dueLemmas = new Set(
            reviewCards
                .filter((card) => Date.parse(card.due_at) <= now)
                .map((card) => card.word.toLowerCase())
                .filter((lemma) => activeLemmas.has(lemma)),
        );

        const analyzedCandidates = await mapWithConcurrency(
            candidates,
            CANDIDATE_CONCURRENCY,
            async (candidate) => {
                try {
                    const analysis = await this.analyzeSubtitle(candidate.subtitlePath);
                    return analysis ? { candidate, analysis } : null;
                } catch (error) {
                    this.logger.warn('content compass candidate skipped', {
                        video: candidate.record.file_name,
                        error: this.errorMessage(error),
                    });
                    return null;
                }
            },
        );
        const candidateDetails = analyzedCandidates.filter(
            (item): item is { candidate: CandidateRecord; analysis: SubtitleAnalysis } => item !== null,
        );
        if (candidateDetails.length === 0) {
            return { generatedAt: new Date().toISOString(), items: [] };
        }

        const recentProfiles = await this.loadRecentTopicProfiles(records);
        // 观看记录可能已被删除或视频被移走；索引按当前候选 + 近期集合自愈，
        // 避免向量表随着历史视频无限增长。
        const activeVideoIds = new Set<string>([
            ...candidateDetails.map(({ candidate }) => candidate.videoPath),
            ...recentProfiles.map((profile) => profile.videoPath),
        ]);
        void this.topicEmbeddingService.pruneExcept([...activeVideoIds]);
        const semanticVectors = await this.loadSemanticVectors(candidateDetails, recentProfiles);
        const interestOf = semanticVectors
            ? this.semanticInterestProvider(semanticVectors)
            : this.lexicalInterestProvider(candidateDetails, recentProfiles);
        const rankInputs: ContentCompassRankCandidate[] = candidateDetails.map(({ candidate, analysis }) => {
            const dueWords = this.collectOverlapWords(analysis.contentLemmas, dueLemmas, userWordMap);
            const dueSet = new Set(dueLemmas);
            const learningWords = activeWords
                .map((word) => word.word.toLowerCase())
                .filter((lemma) => !dueSet.has(lemma) && analysis.contentLemmas.has(lemma));
            return {
                id: candidate.record.id,
                directoryKey: candidate.record.base_path,
                comprehensionScore: this.estimateVideoComprehension(analysis, userWordMap),
                interestScore: interestOf(candidate.videoPath, analysis),
                dueWords,
                learningWords,
            };
        });
        const ranked = rankContentCompassCandidates(
            rankInputs,
            limit,
            await this.resolveWeights(),
        );
        const detailMap = new Map(candidateDetails.map(({ candidate, analysis }) => [
            candidate.record.id,
            { candidate, analysis },
        ]));
        const items: ContentCompassItemVO[] = [];
        for (const rankedItem of ranked) {
            const detail = detailMap.get(rankedItem.id);
            if (!detail) {
                continue;
            }
            this.mediaPathRegistry.allowFile(detail.candidate.videoPath);
            items.push({
                videoId: detail.candidate.record.id,
                fileName: detail.candidate.record.file_name,
                basePath: detail.candidate.record.base_path,
                srtFile: detail.candidate.subtitlePath,
                currentPosition: detail.candidate.record.current_position,
                score: rankedItem.score,
                comprehension: Number(rankedItem.comprehensionScore.toFixed(3)),
                comprehensionBand: resolveComprehensionBand(rankedItem.comprehensionScore),
                interest: Number(rankedItem.interestScore.toFixed(3)),
                reason: {
                    code: rankedItem.reason,
                    words: (rankedItem.reason === 'due_review'
                        ? rankedItem.dueWords
                        : rankedItem.learningWords
                    ).slice(0, MAX_REASON_WORDS),
                    dueCount: rankedItem.dueWords.length,
                    learningCount: rankedItem.learningWords.length,
                },
            });
        }
        return { generatedAt: new Date().toISOString(), items };
    }

    public async recordEvent(params: ContentCompassEventParams): Promise<void> {
        const videoId = params.videoId?.trim();
        if (!videoId) {
            throw new Error('推荐视频不能为空');
        }
        await this.learningDataRepository.insertRecommendationEvent({
            video_id: videoId,
            action: params.action,
            surface: params.surface ?? 'home',
            score: Math.max(0, Math.min(1, params.score ?? 0)),
            reason_code: params.reasonCode ?? null,
        });
    }

    public async getStats(params: ContentCompassStatsParams): Promise<ContentCompassStatsVO> {
        const days = Math.max(1, Math.min(90, Math.trunc(params.days ?? DEFAULT_STATS_DAYS)));
        const since = new Date(Date.now() - days * DAY_MS).toISOString();
        // 只看推荐事件：复习成功率属于全局记忆指标，已经在学习指标看板里按
        // 「7 天 / 30 天回忆」呈现。把它塞进推荐效果区会让人读成
        // 「这条推荐让我记住了 72%」，那是范畴错误，不是口径问题。
        const events = await this.learningDataRepository.listRecommendationEventsSince(since);
        // 所有推荐指标按「视频 × 自然日」去重：曝光在前端本就按天去重，其余动作
        // 也按同一粒度聚合，打开/不感兴趣/进入复习才是曝光集合的子集，比率不会越界。
        const shownKeys = new Set<string>();
        const dueShownKeys = new Set<string>();
        const openedKeys = new Set<string>();
        const dismissedKeys = new Set<string>();
        const reviewedKeys = new Set<string>();
        for (const event of events) {
            const key = `${event.video_id}|${event.created_at.slice(0, 10)}`;
            if (event.action === 'shown') {
                shownKeys.add(key);
                if (event.reason_code === 'due_review') {
                    dueShownKeys.add(key);
                }
            } else if (event.action === 'opened') {
                openedKeys.add(key);
            } else if (event.action === 'dismissed') {
                dismissedKeys.add(key);
            } else if (event.action === 'reviewed') {
                reviewedKeys.add(key);
            }
        }
        const countWithin = (subset: Set<string>, superset: Set<string>): number => {
            let count = 0;
            for (const key of subset) {
                if (superset.has(key)) {
                    count += 1;
                }
            }
            return count;
        };
        const shown = shownKeys.size;
        const opened = countWithin(openedKeys, shownKeys);
        const dismissed = countWithin(dismissedKeys, shownKeys);
        const reviewed = countWithin(reviewedKeys, dueShownKeys);
        return {
            since,
            shown,
            opened,
            dismissed,
            reviewed,
            openRate: shown === 0 ? null : opened / shown,
            dismissRate: shown === 0 ? null : dismissed / shown,
            reviewRate: dueShownKeys.size === 0 ? null : reviewed / dueShownKeys.size,
        };
    }

    public async getAttribution(params: { days?: number } = {}): Promise<AttributionVO> {
        return buildAttribution(await this.loadAttributionRecords(params.days));
    }

    public async estimateVideosComprehension(
        videoIds: string[],
    ): Promise<Record<string, VideoComprehensionBadgeVO>> {
        const uniqueIds = Array.from(
            new Set(videoIds.map((id) => id.trim()).filter((id) => id.length > 0)),
        ).slice(0, MAX_VIDEO_COMPREHENSION_BATCH);
        if (uniqueIds.length === 0) {
            return {};
        }
        const userWordMap = await this.getUserWordMap();
        const entries = await mapWithConcurrency(
            uniqueIds,
            CANDIDATE_CONCURRENCY,
            async (videoId): Promise<readonly [string, VideoComprehensionBadgeVO] | null> => {
                try {
                    const record = await this.watchHistoryRepository.findById(videoId);
                    if (!record || !MediaUtil.isMedia(record.file_name)) {
                        return null;
                    }
                    const videoPath = path.join(record.base_path, record.file_name);
                    const subtitlePath = await this.resolveSubtitlePath(record, videoPath);
                    if (!subtitlePath) {
                        return null;
                    }
                    const sample = await this.analyzeSubtitleSample(subtitlePath);
                    if (!sample || sample.sentences.length === 0) {
                        return null;
                    }
                    return [videoId, this.buildComprehensionBadge(sample, userWordMap)] as const;
                } catch (error) {
                    this.logger.warn('video comprehension badge skipped', {
                        videoId,
                        error: this.errorMessage(error),
                    });
                    return null;
                }
            },
        );
        const result: Record<string, VideoComprehensionBadgeVO> = {};
        for (const entry of entries) {
            if (entry) {
                result[entry[0]] = entry[1];
            }
        }
        return result;
    }

    public async estimateSubtitleComprehension(
        subtitlePath: string,
    ): Promise<VideoComprehensionBadgeVO | null> {
        if (!subtitlePath) {
            return null;
        }
        const sample = await this.analyzeSubtitleSample(subtitlePath);
        if (!sample || sample.sentences.length === 0) {
            return null;
        }
        const userWordMap = await this.getUserWordMap();
        return this.buildComprehensionBadge(sample, userWordMap);
    }

    private async getUserWordMap(): Promise<Map<string, Word>> {
        const now = Date.now();
        if (this.userWordMapCache && now < this.userWordMapCache.expiresAt) {
            return this.userWordMapCache.map;
        }
        const userWords = await this.learningDataRepository.listUserWords();
        const map = new Map(userWords.map((word) => [word.word.toLowerCase(), word]));
        this.userWordMapCache = { map, expiresAt: now + USER_WORD_MAP_CACHE_TTL_MS };
        return map;
    }

    /**
     * 仅对均匀抽样的 30 句运行分词与词典难度估算，优先命中完整分析或抽样缓存。
     */
    private async analyzeSubtitleSample(subtitlePath: string): Promise<SampledSubtitleComprehension | null> {
        const statMeta = await this.readSubtitleStat(subtitlePath);
        if (statMeta) {
            if (statMeta.size <= 0 || statMeta.size > MAX_SUBTITLE_BYTES) {
                return null;
            }
            const fullCached = this.statAnalysisCache.get(subtitlePath);
            if (fullCached && fullCached.size === statMeta.size && fullCached.mtimeMs === statMeta.mtimeMs) {
                setLruEntry(this.statAnalysisCache, subtitlePath, fullCached, MAX_ANALYSIS_CACHE_ENTRIES);
                return {
                    sentences: fullCached.analysis.sentences,
                    totalUsableLines: fullCached.analysis.sentences.length,
                    totalContentLemmas: fullCached.analysis.contentLemmas.size,
                };
            }
            const sampleCached = this.sampleStatCache.get(subtitlePath);
            if (sampleCached && sampleCached.size === statMeta.size && sampleCached.mtimeMs === statMeta.mtimeMs) {
                setLruEntry(this.sampleStatCache, subtitlePath, sampleCached, MAX_ANALYSIS_CACHE_ENTRIES);
                return sampleCached.sample;
            }
        } else {
            const fileSize = await this.fileSystemGateway.getFileSize(subtitlePath);
            if (fileSize <= 0 || fileSize > MAX_SUBTITLE_BYTES) {
                return null;
            }
        }

        const content = await this.fileSystemGateway.readTextFile(subtitlePath);
        const lines = MediaUtil.isAss(subtitlePath) ? parseAss(content) : parseSrt(content);
        const usable = lines
            .filter((line) => line.contentEn.trim().length > 0)
            .slice(0, MAX_SCAN_LINES);
        const sampledIndices = this.sampleLineIndices(usable.length);
        if (sampledIndices.size === 0) {
            return null;
        }

        const sentences: AnalyzedSentence[] = [];
        for (const index of sampledIndices) {
            const line = usable[index];
            if (!line) continue;
            const tokens = analyzeWords(line.contentEn);
            const analyzed = this.analyzeSentence(line.contentEn, tokens);
            if (analyzed.words.length > 0) {
                sentences.push(analyzed);
            }
        }
        if (sentences.length === 0) {
            return null;
        }

        const sample: SampledSubtitleComprehension = {
            sentences,
            totalUsableLines: usable.length,
        };
        if (statMeta) {
            setLruEntry(
                this.sampleStatCache,
                subtitlePath,
                { size: statMeta.size, mtimeMs: statMeta.mtimeMs, sample },
                MAX_ANALYSIS_CACHE_ENTRIES,
            );
        }
        return sample;
    }

    private buildComprehensionBadge(
        sample: SampledSubtitleComprehension,
        userWordMap: Map<string, Word>,
    ): VideoComprehensionBadgeVO {
        const sampleUnknownLemmas = new Set<string>();
        const sampleContentLemmas = new Set<string>();
        let scoreSum = 0;

        for (const sentence of sample.sentences) {
            const wordInputs: ComprehensionWordInput[] = sentence.words.map((word) => {
                sampleContentLemmas.add(word.lemma);
                const userWord = userWordMap.get(word.lemma);
                return {
                    lemma: word.lemma,
                    difficulty: word.difficulty,
                    userStatus: userWord?.status,
                    mastery: userWord?.mastery,
                };
            });
            const estimate = estimateComprehension({
                words: wordInputs,
                wordCount: sentence.wordCount,
                clauseCount: sentence.clauseCount,
                longWordCount: sentence.longWordCount,
            });
            scoreSum += estimate.score;
            for (const unknownWord of estimate.unknownWords) {
                sampleUnknownLemmas.add(unknownWord);
            }
        }

        const avgScore = sample.sentences.length === 0 ? 0 : scoreSum / sample.sentences.length;
        const comprehension = Number(avgScore.toFixed(3));
        let estimatedUnknownCount: number;
        if (sample.totalContentLemmas !== undefined && sampleContentLemmas.size > 0) {
            estimatedUnknownCount = Math.round(
                (sampleUnknownLemmas.size / sampleContentLemmas.size) * sample.totalContentLemmas,
            );
        } else if (sample.totalUsableLines <= sample.sentences.length) {
            estimatedUnknownCount = sampleUnknownLemmas.size;
        } else {
            // 长片词表按 Heaps 律次线性增长，避免简单线性放大高估生词数。
            const scale = Math.pow(sample.totalUsableLines / Math.max(1, sample.sentences.length), 0.6);
            estimatedUnknownCount = Math.round(sampleUnknownLemmas.size * scale);
        }

        return {
            comprehension,
            comprehensionBand: resolveComprehensionBand(comprehension),
            estimatedUnknownCount: Math.max(0, estimatedUnknownCount),
            isSweetSpot: comprehension >= SWEET_SPOT_MIN && comprehension <= SWEET_SPOT_MAX,
        };
    }

    /**
     * 把推荐事件与复习结果拼成因果记录。
     *
     * 归因链必须按顺序成立：打开发生在曝光之后、复习发生在打开之后、
     * 回忆发生在复习之后。任何一步倒序都视为该步没发生，而不是宽松匹配。
     */
    private async loadAttributionRecords(days?: number): Promise<AttributionRecord[]> {
        const windowDays = Math.max(1, Math.min(90, Math.trunc(days ?? DEFAULT_STATS_DAYS)));
        const since = new Date(Date.now() - windowDays * DAY_MS).toISOString();
        const [events, outcomes] = await Promise.all([
            this.learningDataRepository.listRecommendationEventsSince(since),
            this.learningDataRepository.listReviewOutcomesSince(since),
        ]);

        // 按「视频 × 自然日」聚合，与推荐看板口径一致。
        const byKey = new Map<string, AttributionRecord>();
        for (const event of events) {
            const key = `${event.video_id}|${event.created_at.slice(0, 10)}`;
            const existing = byKey.get(key) ?? {
                videoId: event.video_id,
                reason: event.reason_code ?? 'next_step',
                shownAt: event.created_at,
                openedAt: null,
                reviewedAt: null,
                recalledAt: null,
                dueWords: [],
            };
            if (event.action === 'shown') {
                const eventMs = TimeUtil.parseUtcTimestampMs(event.created_at);
                const existingMs = TimeUtil.parseUtcTimestampMs(existing.shownAt);
                if (
                    eventMs !== null && existingMs !== null
                        ? eventMs < existingMs
                        : event.created_at < existing.shownAt
                ) {
                    existing.shownAt = event.created_at;
                }
            }
            if (event.action === 'opened' && !existing.openedAt) {
                existing.openedAt = event.created_at;
            }
            if (event.action === 'reviewed' && !existing.reviewedAt) {
                existing.reviewedAt = event.created_at;
            }
            byKey.set(key, existing);
        }

        // 现有事件表不带词级到期信息，只有「推荐之后确实发生过成功回忆」
        // 这一个窗口级事实可用。至少要求成功复习时间晚于推荐进入复习的时间：
        // 点击去复习之前完成的复习不能再算作这条推荐链的转化。
        const successfulReviewTimes = outcomes
            .filter((outcome) => outcome.rating === 'good' || outcome.rating === 'easy')
            .map((outcome) => ({
                at: outcome.createdAt,
                ms: TimeUtil.parseUtcTimestampMs(outcome.createdAt),
            }))
            .sort((left, right) => {
                if (left.ms !== null && right.ms !== null) {
                    return left.ms - right.ms;
                }
                return left.at.localeCompare(right.at);
            });
        const records = Array.from(byKey.values());
        for (const record of records) {
            const reviewedAt = record.reviewedAt;
            if (!reviewedAt) {
                continue;
            }
            const reviewedMs = TimeUtil.parseUtcTimestampMs(reviewedAt);
            const matched = successfulReviewTimes.find((item) => (
                reviewedMs !== null && item.ms !== null
                    ? item.ms >= reviewedMs
                    : item.at >= reviewedAt
            ));
            record.recalledAt = matched?.at ?? null;
        }
        return records;
    }

    /**
     * 当前排序权重。
     *
     * 词级归因（recommendation_event 尚未记录到词）落地前，窗口级 recalled
     * 不足以支撑自动调权，先固定默认权重，避免把噪声放大。权重不落库，
     * 后续恢复自校准也不需要迁移。
     */
    private resolveWeights(): Promise<CompassWeights> {
        return Promise.resolve({ ...DEFAULT_COMPASS_WEIGHTS });
    }

    /**
     * 按媒体路径去重，并优先保留已经显式关联字幕的记录。
     */
    private dedupeRecords(records: WatchHistoryRecord[]): WatchHistoryRecord[] {
        const byPath = new Map<string, WatchHistoryRecord>();
        for (const record of records) {
            if (!MediaUtil.isMedia(record.file_name)) {
                continue;
            }
            const key = path.resolve(record.base_path, record.file_name);
            const existing = byPath.get(key);
            if (!existing || (!existing.srt_file && record.srt_file)) {
                byPath.set(key, record);
            }
        }
        return Array.from(byPath.values())
            .sort((left, right) => right.updated_at.localeCompare(left.updated_at));
    }

    /**
     * 目录轮转排序，避免最近导入的同一文件夹霸占全部候选。
     *
     * 这里不截断候选数量：只有解析出可用字幕的视频才算有效候选，提前截断会
     * 让前序无字幕视频挤掉后面的可推荐内容。
     */
    private selectCandidates(
        records: WatchHistoryRecord[],
        excluded: Set<string>,
    ): CandidateRecord[] {
        const groups = new Map<string, WatchHistoryRecord[]>();
        for (const record of records) {
            if (excluded.has(record.id)) {
                continue;
            }
            const group = groups.get(record.base_path) ?? [];
            group.push(record);
            groups.set(record.base_path, group);
        }
        const orderedGroups = Array.from(groups.values());
        const picked: WatchHistoryRecord[] = [];
        for (const group of orderedGroups) {
            if (group[0]) {
                picked.push(group[0]);
            }
        }
        const pickedIds = new Set(picked.map((record) => record.id));
        for (const record of records) {
            if (!excluded.has(record.id) && !pickedIds.has(record.id)) {
                picked.push(record);
                pickedIds.add(record.id);
            }
        }
        return picked.map((record) => ({
            record,
            videoPath: path.join(record.base_path, record.file_name),
            subtitlePath: '',
        }));
    }

    /**
     * 为候选解析字幕；没有字幕的媒体不能参与难度与词复现估算。
     */
    private async resolveCandidatesWithSubtitles(
        candidates: CandidateRecord[],
        limit = MAX_CANDIDATES,
    ): Promise<CandidateRecord[]> {
        const resolved: CandidateRecord[] = [];
        let offset = 0;
        // 分波次有界并发解析，既保持候选优先级顺序，又在凑足 limit 后立即止损不扫多余候选。
        while (offset < candidates.length && resolved.length < limit) {
            const batchSize = Math.max(CANDIDATE_CONCURRENCY, limit - resolved.length);
            const batch = candidates.slice(offset, offset + batchSize);
            offset += batch.length;
            const batchResults = await mapWithConcurrency(
                batch,
                CANDIDATE_CONCURRENCY,
                async (candidate): Promise<CandidateRecord | null> => {
                    try {
                        if (!await this.fileSystemGateway.fileExists(candidate.videoPath)) {
                            return null;
                        }
                        const subtitlePath = await this.resolveSubtitlePath(candidate.record, candidate.videoPath);
                        return subtitlePath ? { ...candidate, subtitlePath } : null;
                    } catch (error) {
                        this.logger.warn('content compass subtitle resolve failed', {
                            video: candidate.record.file_name,
                            error: this.errorMessage(error),
                        });
                        return null;
                    }
                },
            );
            for (const item of batchResults) {
                if (item) {
                    resolved.push(item);
                    if (resolved.length >= limit) {
                        break;
                    }
                }
            }
        }
        return resolved;
    }

    private async resolveSubtitlePath(
        record: WatchHistoryRecord,
        videoPath: string,
    ): Promise<string> {
        if (record.srt_file && MediaUtil.isSubtitle(record.srt_file)) {
            try {
                if (await this.fileSystemGateway.fileExists(record.srt_file)) {
                    return record.srt_file;
                }
            } catch {
                // 已关联字幕失效时继续扫描同目录。
            }
        }
        const subtitlePaths = await this.listSubtitlePaths(record.base_path);
        const matched = MatchSrt.matchOneDetail(videoPath, subtitlePaths);
        return matched && !matched.suspicious ? matched.path : '';
    }

    private async listSubtitlePaths(directory: string): Promise<string[]> {
        const now = Date.now();
        const cached = this.directorySubtitleCache.get(directory);
        if (cached) {
            if (now < cached.expiresAt) {
                setLruEntry(this.directorySubtitleCache, directory, cached, MAX_DIRECTORY_SUBTITLE_CACHE_ENTRIES);
                return cached.paths;
            }
            this.directorySubtitleCache.delete(directory);
        }
        const inFlight = this.directorySubtitleInFlight.get(directory);
        if (inFlight) {
            return inFlight;
        }
        const scanTask = (async (): Promise<string[]> => {
            try {
                const fileNames = await this.fileSystemGateway.listFileNames(directory);
                const subtitlePaths = fileNames
                    .filter((fileName) => MediaUtil.isSubtitle(fileName))
                    .map((fileName) => path.join(directory, fileName));
                setLruEntry(
                    this.directorySubtitleCache,
                    directory,
                    { paths: subtitlePaths, expiresAt: Date.now() + DIRECTORY_SUBTITLE_CACHE_TTL_MS },
                    MAX_DIRECTORY_SUBTITLE_CACHE_ENTRIES,
                );
                return subtitlePaths;
            } catch (error) {
                this.logger.warn('content compass subtitle directory scan failed', {
                    directory,
                    error: this.errorMessage(error),
                });
                setLruEntry(
                    this.directorySubtitleCache,
                    directory,
                    { paths: [], expiresAt: Date.now() + DIRECTORY_SUBTITLE_CACHE_TTL_MS },
                    MAX_DIRECTORY_SUBTITLE_CACHE_ENTRIES,
                );
                return [];
            }
        })().finally(() => {
            if (this.directorySubtitleInFlight.get(directory) === scanTask) {
                this.directorySubtitleInFlight.delete(directory);
            }
        });
        this.directorySubtitleInFlight.set(directory, scanTask);
        return scanTask;
    }

    private async readSubtitleStat(subtitlePath: string): Promise<{ size: number; mtimeMs: number } | null> {
        try {
            const stat = await fs.stat(subtitlePath);
            if (!stat.isFile()) {
                return null;
            }
            return { size: stat.size, mtimeMs: stat.mtimeMs };
        } catch {
            return null;
        }
    }

    private async analyzeSubtitle(subtitlePath: string): Promise<SubtitleAnalysis | null> {
        const statMeta = await this.readSubtitleStat(subtitlePath);
        if (statMeta) {
            if (statMeta.size <= 0 || statMeta.size > MAX_SUBTITLE_BYTES) {
                return null;
            }
            const fastCached = this.statAnalysisCache.get(subtitlePath);
            if (
                fastCached
                && fastCached.size === statMeta.size
                && fastCached.mtimeMs === statMeta.mtimeMs
            ) {
                setLruEntry(this.statAnalysisCache, subtitlePath, fastCached, MAX_ANALYSIS_CACHE_ENTRIES);
                return fastCached.analysis;
            }
        } else {
            const fileSize = await this.fileSystemGateway.getFileSize(subtitlePath);
            if (fileSize <= 0 || fileSize > MAX_SUBTITLE_BYTES) {
                return null;
            }
        }

        const content = await this.fileSystemGateway.readTextFile(subtitlePath);
        const cacheKey = ObjUtil.hash({
            content,
            extension: path.extname(subtitlePath).toLowerCase(),
        });
        const cached = this.analysisCache.get(cacheKey);
        if (cached) {
            setLruEntry(this.analysisCache, cacheKey, cached, MAX_ANALYSIS_CACHE_ENTRIES);
            if (statMeta) {
                setLruEntry(
                    this.statAnalysisCache,
                    subtitlePath,
                    { size: statMeta.size, mtimeMs: statMeta.mtimeMs, analysis: cached },
                    MAX_ANALYSIS_CACHE_ENTRIES,
                );
            }
            return cached;
        }
        const lines = MediaUtil.isAss(subtitlePath) ? parseAss(content) : parseSrt(content);
        const usable = lines
            .filter((line) => line.contentEn.trim().length > 0)
            .slice(0, MAX_SCAN_LINES);
        const sampledIndices = this.sampleLineIndices(usable.length);
        if (sampledIndices.size === 0) {
            return null;
        }

        // 单遍扫描同时完成全量词集合收集与抽样句分析，避免对同一抽样句重复调用 3 次 winkNLP。
        // 词集合走全量：它直接决定「这部视频里有多少到期词 / 学习词会复现」，
        // 抽样会把集合交集算成一个与真实值无关的数字。
        const contentLemmas = new Set<string>();
        const sentences: AnalyzedSentence[] = [];
        const frequencies = new Map<string, number>();
        let totalContentTokens = 0;

        this.scheduler.beginFrame();
        for (let index = 0; index < usable.length; index++) {
            const line = usable[index];
            const tokens = analyzeWords(line.contentEn);
            for (const token of tokens) {
                if (token.type !== 'word') {
                    continue;
                }
                const lemma = token.lemma.toLowerCase();
                if (isContentLemma(lemma)) {
                    contentLemmas.add(lemma);
                }
            }

            if (sampledIndices.has(index)) {
                const analyzed = this.analyzeSentence(line.contentEn, tokens);
                if (analyzed.words.length > 0) {
                    sentences.push(analyzed);
                    for (const token of tokens) {
                        if (token.type !== 'word') {
                            continue;
                        }
                        const lemma = token.lemma.toLowerCase();
                        if (!isContentLemma(lemma)) {
                            continue;
                        }
                        frequencies.set(lemma, (frequencies.get(lemma) ?? 0) + 1);
                        totalContentTokens += 1;
                    }
                }
            }

            if ((index + 1) % YIELD_LINE_INTERVAL === 0) {
                await this.scheduler.yieldIfNeeded();
            }
        }
        if (sentences.length === 0) {
            return null;
        }
        const normalizedFrequency = new Map<string, number>();
        for (const [lemma, count] of frequencies) {
            normalizedFrequency.set(lemma, count / Math.max(1, totalContentTokens));
        }
        const analysis: SubtitleAnalysis = {
            contentLemmas,
            normalizedFrequency,
            sentences,
        };
        setLruEntry(this.analysisCache, cacheKey, analysis, MAX_ANALYSIS_CACHE_ENTRIES);
        if (statMeta) {
            setLruEntry(
                this.statAnalysisCache,
                subtitlePath,
                { size: statMeta.size, mtimeMs: statMeta.mtimeMs, analysis },
                MAX_ANALYSIS_CACHE_ENTRIES,
            );
        }
        return analysis;
    }

    /**
     * 均匀抽样行索引，只用于「平均值」类打分（理解度、主题词频）。
     *
     * 不要用它算集合类指标（例如到期词复现数）：抽样下的交集没有统计意义。
     *
     * @param totalLines 已过滤空行并截断到扫描上限的字幕总行数。
     * @returns 抽样行索引集合。
     */
    private sampleLineIndices(totalLines: number): Set<number> {
        const indices = new Set<number>();
        if (totalLines <= MAX_SAMPLE_LINES) {
            for (let index = 0; index < totalLines; index++) {
                indices.add(index);
            }
            return indices;
        }
        const step = totalLines / MAX_SAMPLE_LINES;
        for (let index = 0; index < MAX_SAMPLE_LINES; index++) {
            indices.add(Math.min(totalLines - 1, Math.floor(index * step)));
        }
        return indices;
    }

    private analyzeSentence(text: string, tokens: readonly AnalyzedToken[]): AnalyzedSentence {
        const words: AnalyzedSentence['words'] = [];
        let wordCount = 0;
        let longWordCount = 0;
        tokens.forEach((token, index) => {
            if (token.type !== 'word') {
                return;
            }
            wordCount += 1;
            const lemma = token.lemma.toLowerCase();
            if (!isContentLemma(lemma)) {
                return;
            }
            // 句首之外的大写词按专名处理，降低人名和作品名对难度的干扰。
            if (index > 0 && /^[A-Z]/.test(token.text)) {
                return;
            }
            if (lemma.length >= 9) {
                longWordCount += 1;
            }
            words.push({
                lemma,
                difficulty: this.resolveDictionary(lemma, token.text.toLowerCase()),
            });
        });
        return {
            words,
            wordCount,
            clauseCount: (text.match(CLAUSE_PATTERN) ?? []).length,
            longWordCount,
        };
    }

    private resolveDictionary(lemma: string, surface: string): ComprehensionDifficulty {
        const cached = this.dictionaryCache.get(lemma);
        if (cached) {
            setLruEntry(this.dictionaryCache, lemma, cached, MAX_DICTIONARY_CACHE_ENTRIES);
            return cached;
        }
        try {
            const entry = this.dictionaryStore.lookup(lemma) ?? this.dictionaryStore.lookup(surface);
            const difficulty = resolveDictionaryDifficulty(entry);
            setLruEntry(this.dictionaryCache, lemma, difficulty, MAX_DICTIONARY_CACHE_ENTRIES);
            return difficulty;
        } catch (error) {
            this.logger.warn('content compass dictionary lookup failed', {
                lemma,
                error: this.errorMessage(error),
            });
            setLruEntry(this.dictionaryCache, lemma, 'unknown', MAX_DICTIONARY_CACHE_ENTRIES);
            return 'unknown';
        }
    }

    private estimateVideoComprehension(
        analysis: SubtitleAnalysis,
        userWordMap: Map<string, Word>,
    ): number {
        const scores = analysis.sentences.map((sentence) => {
            const wordInputs: ComprehensionWordInput[] = sentence.words.map((word) => {
                const userWord = userWordMap.get(word.lemma);
                return {
                    lemma: word.lemma,
                    difficulty: word.difficulty,
                    userStatus: userWord?.status,
                    mastery: userWord?.mastery,
                };
            });
            return estimateComprehension({
                words: wordInputs,
                wordCount: sentence.wordCount,
                clauseCount: sentence.clauseCount,
                longWordCount: sentence.longWordCount,
            }).score;
        });
        if (scores.length === 0) {
            return 0;
        }
        return scores.reduce((sum, score) => sum + score, 0) / scores.length;
    }

    private collectOverlapWords(
        contentLemmas: Set<string>,
        expectedLemmas: Set<string>,
        userWordMap: Map<string, Word>,
    ): string[] {
        const words: string[] = [];
        for (const lemma of expectedLemmas) {
            if (!contentLemmas.has(lemma)) {
                continue;
            }
            const word = userWordMap.get(lemma);
            if (word) {
                words.push(word.word);
            }
        }
        return words;
    }

    /**
     * 把多份词频表并成同一坐标轴。
     *
     * @param frequencies 候选与近期视频的词频表。
     * @returns 共享词表空间与投影函数。
     */
    private buildTopicVectorSpace(frequencies: Array<Map<string, number>>): TopicVectorSpace {
        const index = new Map<string, number>();
        for (const frequency of frequencies) {
            for (const lemma of frequency.keys()) {
                if (!index.has(lemma)) {
                    index.set(lemma, index.size);
                }
            }
        }
        return {
            project: (frequency) => {
                const vector = new Array<number>(index.size).fill(0);
                for (const [lemma, value] of frequency) {
                    const position = index.get(lemma);
                    if (position !== undefined) {
                        vector[position] = value;
                    }
                }
                return vector;
            },
        };
    }

    /**
     * 词面兴趣分：把候选与近期视频投影到共享词表空间后检索。
     *
     * @param candidateDetails 候选及其字幕分析。
     * @param recentProfiles 近期观看视频的词频表。
     * @returns 按视频路径计算兴趣分的函数。
     */
    private lexicalInterestProvider(
        candidateDetails: Array<{ candidate: CandidateRecord; analysis: SubtitleAnalysis }>,
        recentProfiles: Array<{ videoPath: string; frequency: Map<string, number> }>,
    ): (videoPath: string, analysis: SubtitleAnalysis) => number {
        const space = this.buildTopicVectorSpace([
            ...candidateDetails.map(({ analysis }) => analysis.normalizedFrequency),
            ...recentProfiles.map(({ frequency }) => frequency),
        ]);
        const recentEntries: TopicVectorEntry[] = recentProfiles.map((profile) =>
            toTopicVectorEntry(profile.videoPath, space.project(profile.frequency)));
        return (videoPath, analysis) => {
            const otherEntries = recentEntries.filter((entry) => entry.id !== videoPath);
            return aggregateInterestScore(
                searchTopicVectors(space.project(analysis.normalizedFrequency), otherEntries)
                    .map((match) => match.similarity),
            );
        };
    }

    /**
     * 语义兴趣分：使用本地 embedding 向量检索。
     *
     * @param vectors 视频路径 → 已生成的原始向量。
     * @returns 按视频路径计算兴趣分的函数。
     */
    private semanticInterestProvider(
        vectors: Map<string, number[]>,
    ): (videoPath: string, analysis: SubtitleAnalysis) => number {
        return (videoPath) => {
            const query = vectors.get(videoPath);
            if (!query) {
                return 0;
            }
            const others: TopicVectorEntry[] = [];
            for (const [id, vector] of vectors) {
                if (id !== videoPath) {
                    others.push(toTopicVectorEntry(id, vector));
                }
            }
            return aggregateInterestScore(
                searchTopicVectors(query, others).map((match) => match.similarity),
            );
        };
    }

    /**
     * 为候选与近期视频生成语义向量。
     *
     * 每条视频用抽样字幕拼成一段主题文本；任一环节失败都返回 `null`，
     * 由调用方整体降级为词面相似度，避免部分语义、部分词面混算。
     *
     * @param candidateDetails 候选及其字幕分析。
     * @param recentProfiles 近期观看视频的词频表。
     * @returns 视频路径 → 向量；模型不可用时为 `null`。
     */
    private async loadSemanticVectors(
        candidateDetails: Array<{ candidate: CandidateRecord; analysis: SubtitleAnalysis }>,
        recentProfiles: Array<{ videoPath: string; frequency: Map<string, number> }>,
    ): Promise<Map<string, number[]> | null> {
        const topics = new Map<string, string>();
        for (const { candidate, analysis } of candidateDetails) {
            topics.set(candidate.videoPath, this.topicTextOf(analysis));
        }
        for (const profile of recentProfiles) {
            if (!topics.has(profile.videoPath)) {
                topics.set(profile.videoPath, this.topicTextFromFrequency(profile.frequency));
            }
        }
        if (topics.size === 0) {
            return null;
        }
        try {
            const embedded = await this.topicEmbeddingService.embed(
                Array.from(topics, ([id, text]) => ({ id, text })),
            );
            if (!embedded) {
                return null;
            }
            return new Map(embedded.map((item) => [item.id, item.vector]));
        } catch (error) {
            this.logger.warn('content compass semantic index skipped', {
                error: this.errorMessage(error),
            });
            return null;
        }
    }

    /**
     * 用分析阶段保留的句子构造主题文本。
     */
    private topicTextOf(analysis: SubtitleAnalysis): string {
        return analysis.sentences
            .map((sentence) => sentence.words.map((word) => word.lemma).join(' '))
            .filter((text) => text.length > 0)
            .join('. ');
    }

    /**
     * 近期视频只保留了词频，没有原句；按词频降序拼接高频词作为主题文本。
     */
    private topicTextFromFrequency(frequency: Map<string, number>): string {
        return Array.from(frequency)
            .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
            .slice(0, 64)
            .map(([lemma]) => lemma)
            .join(' ');
    }

    private async loadRecentTopicProfiles(
        records: WatchHistoryRecord[],
    ): Promise<Array<{ videoPath: string; frequency: Map<string, number> }>> {
        const watched = records
            .filter((record) => record.current_position > 0)
            .slice(0, MAX_RECENT_PROFILE_VIDEOS);
        const recent = watched.length >= 3 ? watched : records.slice(0, MAX_RECENT_PROFILE_VIDEOS);
        const loaded = await mapWithConcurrency(
            recent,
            CANDIDATE_CONCURRENCY,
            async (record) => {
                const videoPath = path.join(record.base_path, record.file_name);
                try {
                    const subtitlePath = await this.resolveSubtitlePath(record, videoPath);
                    if (!subtitlePath) {
                        return null;
                    }
                    const analysis = await this.analyzeSubtitle(subtitlePath);
                    return analysis ? { videoPath, frequency: analysis.normalizedFrequency } : null;
                } catch (error) {
                    this.logger.warn('content compass interest profile skipped', {
                        video: record.file_name,
                        error: this.errorMessage(error),
                    });
                    return null;
                }
            },
        );
        return loaded.filter(
            (profile): profile is { videoPath: string; frequency: Map<string, number> } => profile !== null,
        );
    }

    private errorMessage(error: unknown): string {
        return error instanceof Error ? error.message : String(error);
    }
}
