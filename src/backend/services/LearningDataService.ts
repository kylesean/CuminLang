import { inject, injectable, optional } from 'inversify';

import TYPES from '@/backend/ioc/types';
import type { Word } from '@/backend/infrastructure/db/tables/words';
import type FileSystemGateway from '@/backend/services/gateways/storage/FileSystemGateway';
import type { SettingsStore } from '@/backend/services/gateways/SettingsStore';
import type LearningDataRepository from '@/backend/services/repositories/LearningDataRepository';
import type WatchHistoryRepository from '@/backend/services/repositories/WatchHistoryRepository';
import {
    WatchHistoryProjectType,
    type WatchHistoryRecord,
} from '@/backend/services/repositories/WatchHistoryRepository';
import type SentencePracticeService from '@/backend/services/SentencePracticeService';
import type { WordMatchService } from '@/backend/services/WordMatchService';
import type SubtitleService from '@/backend/services/SubtitleService';
import MediaUtil from '@/common/utils/MediaUtil';
import type {
    DailySessionLatestReaderVO,
    DailySessionPlanVO,
    DailySessionStuckSentenceVO,
} from '@/common/contracts/daily-session-plan';
import {
    isActiveWordStatus,
    type WordEncounterAction,
} from '@/common/types/vocabulary';
import type {
    LearningSessionSummaryParams,
    LearningSessionSummaryVO,
    LearningSessionWordVO,
} from '@/common/types/learningSession';
import type {
    LearningDataExportVO,
    LearningDataImportResultVO,
    LearningDataResetResultVO,
} from '@/common/types/learningData';
import type { ReviewRetentionStats } from '@/common/types/review';
import { parseLearningDataExport } from '@/common/learning/learningDataSnapshot';

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_DAILY_GOAL_MINUTES = 10;
const STUCK_LOW_SCORE_THRESHOLD = 75;
const MAX_STUCK_SENTENCES = 3;
const FREQUENT_REPLAY_MIN_COUNT = 2;

const parseExpectedTextFromDetailJson = (raw: string | null): string => {
    if (!raw) return '';
    try {
        const parsed: unknown = JSON.parse(raw);
        if (!Array.isArray(parsed)) return '';
        const words: string[] = [];
        for (const item of parsed) {
            if (!item || typeof item !== 'object') continue;
            const entry = item as { expected?: unknown; status?: unknown };
            if (entry.status !== 'extra' && typeof entry.expected === 'string' && entry.expected.trim()) {
                words.push(entry.expected.trim());
            }
        }
        return words.join(' ');
    } catch {
        return '';
    }
};

const parseDailyGoalMinutes = (raw?: string | null): number => {
    const parsed = Number.parseInt(raw ?? '', 10);
    if (!Number.isFinite(parsed) || parsed < 1 || parsed > 180) {
        return DEFAULT_DAILY_GOAL_MINUTES;
    }
    return parsed;
};

/**
 * 角色扮演轮次里的目标表达以 JSON 文本存储；畸形值不应让整份导出失败。
 */
const parseUsedExpressions = (raw: string | null): string[] => {
    if (!raw) {
        return [];
    }
    try {
        const parsed: unknown = JSON.parse(raw);
        return Array.isArray(parsed)
            ? parsed.filter((item): item is string => typeof item === 'string')
            : [];
    } catch {
        return [];
    }
};

/** 会进入“本次学习”摘要的行动；seen/hover 只算曝光，不构成学习证据。 */
export const LEARNING_SESSION_ACTIONS = [
    'open',
    'save',
    'known',
    'ignore',
    'shadow',
    'dictation',
    'retell',
    'roleplay',
    'review',
] as const satisfies readonly WordEncounterAction[];

/**
 * 学习数据服务：会话摘要、可移植导出与学习记录清除。
 */
export default interface LearningDataService {
    /**
     * 查询某个播放会话中遇到的目标词、已掌握词与待复习词。
     */
    getSessionSummary(params: LearningSessionSummaryParams): Promise<LearningSessionSummaryVO>;

    /**
     * 首页「今日学习主线」聚合：纯 SQLite 统计到期词/金句、待攻克卡壳句与续读入口，零磁盘扫描。
     */
    getDailySessionPlan(): Promise<DailySessionPlanVO>;

    /**
     * 构造可移植的学习数据快照。
     */
    buildExport(): Promise<LearningDataExportVO>;

    /**
     * 把学习数据写入指定 JSON 文件。
     *
     * @param filePath 目标文件绝对路径。
     * @returns 写入字节数。
     */
    exportToJson(filePath: string): Promise<{ bytes: number }>;

    /**
     * 删除学习事件、复习卡与练习记录，并重置掌握字段；保留词表与用户状态。
     */
    resetLearningData(): Promise<LearningDataResetResultVO>;

    /**
     * 从导出的 JSON 文件恢复学习数据。
     *
     * 先完整校验再整体替换，避免半套数据落库；默认词表不受影响。
     *
     * @param filePath 备份文件绝对路径。
     */
    importFromJson(filePath: string): Promise<LearningDataImportResultVO>;
}

/**
 * 学习数据服务实现。
 */
@injectable()
export class LearningDataServiceImpl implements LearningDataService {
    constructor(
        @inject(TYPES.LearningDataRepository) private readonly repository: LearningDataRepository,
        @inject(TYPES.FileSystemGateway) private readonly fileSystemGateway: FileSystemGateway,
        @inject(TYPES.WordMatchService) private readonly wordMatchService: WordMatchService,
        @inject(TYPES.SubtitleService) private readonly subtitleService: SubtitleService,
        @inject(TYPES.SentencePracticeService) private readonly sentencePracticeService: SentencePracticeService,
        @optional() @inject(TYPES.SettingsStore) private readonly settingsStore?: SettingsStore,
        @optional() @inject(TYPES.WatchHistoryRepository) private readonly watchHistoryRepository?: WatchHistoryRepository,
    ) {}

    /**
     * 备份进出后让派生缓存整体作废。
     *
     * 词表快照缓存（60 分钟 TTL）与字幕生词分析缓存都以词表为输入：恢复/清除
     * 之后不主动失效，字幕标注会按旧词表继续服务，前端 reloadSubtitles 也被
     * 架空（分析缓存的 revision 键未变，直接命中旧结果）。
     */
    private invalidateVocabularyDerivedCaches(): void {
        this.wordMatchService.invalidateVocabularyCache();
        this.subtitleService.invalidateVocabularyAnalysisCache();
    }

    public async getSessionSummary(params: LearningSessionSummaryParams): Promise<LearningSessionSummaryVO> {
        const since = new Date(params.since);
        if (Number.isNaN(since.getTime())) {
            throw new Error('会话开始时间无效');
        }
        const limit = Math.max(1, Math.min(100, Math.trunc(params.limit ?? 30)));
        if (!params.videoId && !params.fileHash) {
            return this.emptySummary(since.toISOString());
        }

        const events = await this.repository.listSessionEvents({
            since: since.toISOString(),
            videoId: params.videoId,
            fileHash: params.fileHash,
            actions: LEARNING_SESSION_ACTIONS,
        });
        const lemmas = Array.from(new Set(events.map((event) => event.lemma.toLowerCase())));
        const [wordRows, cardRows] = await Promise.all([
            this.repository.findWordsByLemmas(lemmas),
            this.repository.findReviewCardsByWords(lemmas),
        ]);
        const wordMap = new Map(wordRows.map((word) => [word.word.toLowerCase(), word]));
        const cardMap = new Map(cardRows.map((card) => [card.word.toLowerCase(), card]));
        const now = Date.now();
        const entries = new Map<string, {
            word: Word;
            actions: Set<WordEncounterAction>;
            lastSeenAt: string;
        }>();

        for (const event of events) {
            const lemma = event.lemma.toLowerCase();
            const word = wordMap.get(lemma);
            if (!word || word.source === 'default' || word.status === 'ignored') {
                continue;
            }
            const entry = entries.get(lemma) ?? {
                word,
                actions: new Set<WordEncounterAction>(),
                lastSeenAt: event.created_at,
            };
            entry.actions.add(event.action);
            if (event.created_at > entry.lastSeenAt) {
                entry.lastSeenAt = event.created_at;
            }
            entries.set(lemma, entry);
        }

        const allWords = Array.from(entries.entries()).map(([lemma, entry]) => {
            const card = cardMap.get(lemma);
            const dueAt = card && isActiveWordStatus(entry.word.status) && Date.parse(card.due_at) <= now
                ? card.due_at
                : null;
            const word: LearningSessionWordVO = {
                word: entry.word.word,
                translate: entry.word.translate,
                status: entry.word.status,
                mastery: entry.word.mastery,
                confidence: entry.word.confidence,
                actions: Array.from(entry.actions),
                lastSeenAt: entry.lastSeenAt,
                dueAt,
            };
            return { word, cardDueAt: card?.due_at ?? null };
        });
        const visibleWords = allWords
            .slice()
            .sort((left, right) => right.word.lastSeenAt.localeCompare(left.word.lastSeenAt));
        const mastered = visibleWords
            .filter(({ word }) => word.status === 'known' && word.actions.includes('known'))
            .map(({ word }) => word);
        const due = visibleWords
            .filter(({ word }) => word.dueAt !== null)
            .map(({ word }) => word)
            .sort((left, right) => (left.dueAt ?? '').localeCompare(right.dueAt ?? ''));
        const nextDueAt = allWords
            .map(({ cardDueAt }) => cardDueAt)
            .filter((dueAt): dueAt is string => dueAt !== null)
            .sort((left, right) => left.localeCompare(right))[0] ?? null;

        return {
            since: since.toISOString(),
            counts: {
                encountered: allWords.length,
                mastered: mastered.length,
                due: due.length,
                practice: events.filter((event) =>
                    event.action === 'shadow'
                    || event.action === 'dictation'
                    || event.action === 'retell'
                    || event.action === 'roleplay',
                ).length,
            },
            words: visibleWords.slice(0, limit).map(({ word }) => word),
            mastered: mastered.slice(0, 12),
            due: due.slice(0, 12),
            nextDueAt,
        };
    }

    public async getDailySessionPlan(): Promise<DailySessionPlanVO> {
        const now = Date.now();
        const since30Days = new Date(now - 30 * DAY_MS).toISOString();
        const goalMinutes = parseDailyGoalMinutes(this.settingsStore?.get('learning.dailyGoalMinutes'));

        const [
            userWords,
            reviewCards,
            savedSentences,
            practiceRecords,
            recentEncounters,
            studyNotes,
            fileHistory,
            dirHistory,
        ] = await Promise.all([
            this.repository.listUserWords(),
            this.repository.listReviewCards(),
            this.repository.listSavedSentences(),
            this.repository.listSentencePracticeRecords(),
            this.repository.listEncountersSince(since30Days),
            this.repository.listSentenceStudyNotes(),
            this.watchHistoryRepository
                ? this.watchHistoryRepository.listByProjectTypeOrderedByUpdatedAtDesc(WatchHistoryProjectType.FILE)
                : Promise.resolve<WatchHistoryRecord[]>([]),
            this.watchHistoryRepository
                ? this.watchHistoryRepository.listByProjectTypeOrderedByUpdatedAtDesc(WatchHistoryProjectType.DIRECTORY)
                : Promise.resolve<WatchHistoryRecord[]>([]),
        ]);

        const activeLemmas = new Set(
            userWords
                .filter((word) => isActiveWordStatus(word.status))
                .map((word) => word.word.toLowerCase()),
        );
        const dueWordCount = reviewCards.filter(
            (card) => activeLemmas.has(card.word.toLowerCase()) && Date.parse(card.due_at) <= now,
        ).length;

        const dueSentenceCount = savedSentences.filter(
            (row) => row.due_at === null || Date.parse(row.due_at) <= now,
        ).length;

        const allWatchRecords = [...fileHistory, ...dirHistory].sort((left, right) =>
            right.updated_at.localeCompare(left.updated_at),
        );
        const watchTitleById = new Map<string, string>();
        for (const record of allWatchRecords) {
            if (!watchTitleById.has(record.id)) {
                watchTitleById.set(record.id, MediaUtil.formatDisplayTitle(record.file_name));
            }
        }

        const savedByKey = new Map<string, (typeof savedSentences)[number]>();
        const videoByFileHash = new Map<string, { videoId: string; videoTitle: string }>();
        for (const row of savedSentences) {
            const key = `${row.file_hash}:${row.sentence_index}`;
            savedByKey.set(key, row);
            if (row.file_hash && row.video_id && !videoByFileHash.has(row.file_hash)) {
                videoByFileHash.set(row.file_hash, {
                    videoId: row.video_id,
                    videoTitle: row.video_title || watchTitleById.get(row.video_id) || '',
                });
            }
        }

        const studyNoteByKey = new Map<string, (typeof studyNotes)[number]>();
        for (const note of studyNotes) {
            const key = `${note.file_hash}:${note.sentence_index}`;
            studyNoteByKey.set(key, note);
            if (note.file_hash && note.video_id && !videoByFileHash.has(note.file_hash)) {
                videoByFileHash.set(note.file_hash, {
                    videoId: note.video_id,
                    videoTitle: watchTitleById.get(note.video_id) || '',
                });
            }
        }

        const encounterMetaByKey = new Map<string, { videoId: string; text: string }>();
        for (const encounter of recentEncounters) {
            if (encounter.file_hash && encounter.video_id && !videoByFileHash.has(encounter.file_hash)) {
                videoByFileHash.set(encounter.file_hash, {
                    videoId: encounter.video_id,
                    videoTitle: watchTitleById.get(encounter.video_id) || '',
                });
            }
            if (encounter.file_hash && encounter.sentence_index !== null && encounter.video_id) {
                const key = `${encounter.file_hash}:${encounter.sentence_index}`;
                const prev = encounterMetaByKey.get(key);
                const candidateText = encounter.context?.trim() ?? '';
                if (!prev || (!prev.text && candidateText)) {
                    encounterMetaByKey.set(key, {
                        videoId: encounter.video_id,
                        text: candidateText || prev?.text || '',
                    });
                }
            }
        }

        const stuckSentences: DailySessionStuckSentenceVO[] = [];
        const addedKeys = new Set<string>();

        const pushStuck = (item: DailySessionStuckSentenceVO): void => {
            if (stuckSentences.length >= MAX_STUCK_SENTENCES) return;
            const dedupeKey = `${item.videoId}:${item.sentenceIndex}`;
            if (!item.videoId || !item.text.trim() || addedKeys.has(dedupeKey)) return;
            addedKeys.add(dedupeKey);
            stuckSentences.push(item);
        };

        // 1. 近期跟读/听写低分（每句仅看最近一次成绩，避免已经攻克的高分句反复出现）
        const latestPracticeBySentence = new Map<string, (typeof practiceRecords)[number]>();
        for (const record of practiceRecords) {
            const key = `${record.file_hash}:${record.sentence_index}`;
            const prev = latestPracticeBySentence.get(key);
            if (!prev || record.created_at > prev.created_at || (record.created_at === prev.created_at && record.id > prev.id)) {
                latestPracticeBySentence.set(key, record);
            }
        }
        const lowScoreCandidates = Array.from(latestPracticeBySentence.values())
            .filter((record) => record.score < STUCK_LOW_SCORE_THRESHOLD)
            .sort((left, right) => (
                left.score !== right.score
                    ? left.score - right.score
                    : right.created_at.localeCompare(left.created_at)
            ));
        for (const record of lowScoreCandidates) {
            if (stuckSentences.length >= MAX_STUCK_SENTENCES) break;
            const key = `${record.file_hash}:${record.sentence_index}`;
            const saved = savedByKey.get(key);
            const note = studyNoteByKey.get(key);
            const encounterMeta = encounterMetaByKey.get(key);
            const fallbackVideo = videoByFileHash.get(record.file_hash);
            const videoId = saved?.video_id ?? note?.video_id ?? encounterMeta?.videoId ?? fallbackVideo?.videoId ?? '';
            if (!videoId) continue;
            const videoTitle = watchTitleById.get(videoId) || saved?.video_title || fallbackVideo?.videoTitle || '';
            const text = (
                saved?.text
                || note?.original_text
                || encounterMeta?.text
                || parseExpectedTextFromDetailJson(record.detail_json)
                || record.transcript
                || ''
            ).trim();
            pushStuck({
                videoId,
                videoTitle,
                sentenceIndex: record.sentence_index,
                text,
                reason: 'low_score',
                score: Math.round(record.score),
            });
        }

        // 2. 回退：收藏金句中标记为发音攻克（tag = 'pronunciation'）的句子
        if (stuckSentences.length < MAX_STUCK_SENTENCES) {
            const pronunciationTagged = savedSentences
                .filter((row) => row.tag === 'pronunciation')
                .slice()
                .sort((left, right) => right.updated_at.localeCompare(left.updated_at));
            for (const row of pronunciationTagged) {
                if (stuckSentences.length >= MAX_STUCK_SENTENCES) break;
                pushStuck({
                    videoId: row.video_id,
                    videoTitle: watchTitleById.get(row.video_id) || row.video_title || '',
                    sentenceIndex: row.sentence_index,
                    text: row.text.trim(),
                    reason: 'pronunciation_tag',
                });
            }
        }

        // 3. 回退：近 30 天内高频回放/查词（replay / lookup >= 2 次）的句子
        if (stuckSentences.length < MAX_STUCK_SENTENCES) {
            const replayAgg = new Map<string, {
                videoId: string;
                sentenceIndex: number;
                count: number;
                text: string;
                latestAt: string;
            }>();
            for (const encounter of recentEncounters) {
                if (
                    (encounter.action !== 'replay' && encounter.action !== 'lookup')
                    || !encounter.video_id
                    || encounter.sentence_index === null
                ) {
                    continue;
                }
                const key = `${encounter.video_id}:${encounter.sentence_index}`;
                const existing = replayAgg.get(key);
                const contextText = encounter.context?.trim() ?? '';
                if (existing) {
                    existing.count += 1;
                    if (!existing.text && contextText) {
                        existing.text = contextText;
                    }
                    if (encounter.created_at > existing.latestAt) {
                        existing.latestAt = encounter.created_at;
                    }
                } else {
                    replayAgg.set(key, {
                        videoId: encounter.video_id,
                        sentenceIndex: encounter.sentence_index,
                        count: 1,
                        text: contextText,
                        latestAt: encounter.created_at,
                    });
                }
            }
            const frequentCandidates = Array.from(replayAgg.values())
                .filter((item) => item.count >= FREQUENT_REPLAY_MIN_COUNT && item.text.length > 0)
                .sort((left, right) => (
                    right.count !== left.count
                        ? right.count - left.count
                        : right.latestAt.localeCompare(left.latestAt)
                ));
            for (const item of frequentCandidates) {
                if (stuckSentences.length >= MAX_STUCK_SENTENCES) break;
                pushStuck({
                    videoId: item.videoId,
                    videoTitle: watchTitleById.get(item.videoId) || '',
                    sentenceIndex: item.sentenceIndex,
                    text: item.text,
                    reason: 'frequent_replay',
                });
            }
        }

        let latestReader: DailySessionLatestReaderVO | null = null;
        const latestSubtitledWatch = allWatchRecords.find(
            (record) => Boolean(record.srt_file && MediaUtil.isSubtitle(record.srt_file)),
        );
        if (latestSubtitledWatch) {
            latestReader = {
                videoId: latestSubtitledWatch.id,
                title: MediaUtil.formatDisplayTitle(latestSubtitledWatch.file_name),
            };
        } else if (savedSentences.length > 0) {
            const latestSaved = savedSentences
                .slice()
                .sort((left, right) => right.updated_at.localeCompare(left.updated_at))[0];
            if (latestSaved) {
                latestReader = {
                    videoId: latestSaved.video_id,
                    title: watchTitleById.get(latestSaved.video_id) || latestSaved.video_title || latestSaved.video_id,
                };
            }
        }

        return {
            goalMinutes,
            dueWordCount,
            dueSentenceCount,
            stuckSentences,
            latestReader,
        };
    }

    public async buildExport(): Promise<LearningDataExportVO> {
        const now = new Date();
        const [
            words,
            encounters,
            reviewCards,
            recommendations,
            sentencePractices,
            productionPractices,
            rolePlayTurns,
            savedSentences,
            sentenceStudyNotes,
            last7Days,
            last30Days,
        ] = await Promise.all([
            // 导出必须带原始证据值（见 listUserWordsForExport 的说明）。
            this.repository.listUserWordsForExport(),
            this.repository.listEncounters(),
            this.repository.listReviewCards(),
            this.repository.listRecommendationEvents(),
            this.repository.listSentencePracticeRecords(),
            this.repository.listProductionPracticeRecords(),
            this.repository.listRolePlayTurns(),
            this.repository.listSavedSentences(),
            this.repository.listSentenceStudyNotes(),
            this.getRetentionSince(new Date(now.getTime() - 7 * DAY_MS).toISOString()),
            this.getRetentionSince(new Date(now.getTime() - 30 * DAY_MS).toISOString()),
        ]);
        return {
            schemaVersion: 4,
            exportedAt: now.toISOString(),
            words: words.map((word) => ({
                word: word.word,
                translate: word.translate,
                status: word.status,
                source: word.source,
                mastery: word.mastery,
                confidence: word.confidence,
                lastSeenAt: word.last_seen_at,
                masteredAt: word.mastered_at,
                createdAt: word.created_at,
                updatedAt: word.updated_at,
            })),
            encounters: encounters.map((encounter) => ({
                id: encounter.id,
                word: encounter.word,
                lemma: encounter.lemma,
                action: encounter.action,
                videoId: encounter.video_id,
                fileHash: encounter.file_hash,
                sentenceIndex: encounter.sentence_index,
                sentenceHash: encounter.sentence_hash,
                context: encounter.context,
                score: encounter.score,
                rating: encounter.rating,
                createdAt: encounter.created_at,
            })),
            reviewCards: reviewCards.map((card) => ({
                word: card.word,
                dueAt: card.due_at,
                state: card.state,
                reps: card.reps,
                lapses: card.lapses,
                stability: card.stability,
                difficulty: card.difficulty,
                lastReviewAt: card.last_review_at,
                lastRating: card.last_rating,
                createdAt: card.created_at,
                updatedAt: card.updated_at,
            })),
            recommendations: recommendations.map((event) => ({
                id: event.id,
                videoId: event.video_id,
                action: event.action,
                surface: event.surface,
                score: event.score,
                reasonCode: event.reason_code ?? null,
                createdAt: event.created_at,
            })),
            sentencePractices: sentencePractices.map((record) => ({
                fileHash: record.file_hash,
                sentenceIndex: record.sentence_index,
                mode: record.mode,
                score: record.score,
                transcript: record.transcript,
                audioFile: record.audio_file,
                detailJson: record.detail_json,
                ...(record.rhythm_json !== null ? { rhythmJson: record.rhythm_json } : {}),
                createdAt: record.created_at,
            })),
            productionPractices: productionPractices.map((record) => ({
                mode: record.mode,
                videoId: record.video_id,
                fileHash: record.file_hash,
                sentenceIndex: record.sentence_index,
                sentenceText: record.sentence_text,
                responseText: record.response_text,
                level: record.level,
                feedback: record.feedback,
                improved: record.improved,
                detailJson: record.detail_json,
                createdAt: record.created_at,
            })),
            rolePlayTurns: rolePlayTurns.map((turn) => ({
                sessionKey: turn.session_key,
                turn: turn.turn,
                videoId: turn.video_id,
                fileHash: turn.file_hash,
                partnerLine: turn.partner_line,
                partnerIndex: turn.partner_index,
                responseText: turn.response_text,
                level: turn.level,
                feedback: turn.feedback,
                improved: turn.improved,
                usedExpressions: parseUsedExpressions(turn.used_expressions_json),
                source: turn.source,
                createdAt: turn.created_at,
            })),
            savedSentences: savedSentences.map((item) => ({
                sentenceKey: item.sentence_key,
                videoId: item.video_id,
                videoTitle: item.video_title,
                fileHash: item.file_hash,
                sentenceIndex: item.sentence_index,
                startTime: item.start_time,
                endTime: item.end_time,
                text: item.text,
                textZh: item.text_zh,
                note: item.note,
                tag: item.tag,
                ...(item.review_reps > 0 || item.due_at !== null ? {
                    reviewState: item.review_state,
                    dueAt: item.due_at,
                    reviewReps: item.review_reps,
                    reviewLapses: item.review_lapses,
                    reviewStability: item.review_stability,
                    reviewDifficulty: item.review_difficulty,
                    lastReviewAt: item.last_review_at,
                    lastRating: item.last_rating,
                } : {}),
                createdAt: item.created_at,
                updatedAt: item.updated_at,
            })),
            sentenceStudyNotes: sentenceStudyNotes.map((item) => ({
                sentenceKey: item.sentence_key,
                videoId: item.video_id,
                fileHash: item.file_hash,
                sentenceIndex: item.sentence_index,
                originalText: item.original_text,
                studyCardJson: item.study_card_json,
                noteSummary: item.note_summary,
                messagesJson: item.messages_json,
                presetId: item.preset_id,
                createdAt: item.created_at,
                updatedAt: item.updated_at,
            })),
            retention: { last7Days, last30Days },
        };
    }

    public async exportToJson(filePath: string): Promise<{ bytes: number }> {
        const content = JSON.stringify(await this.buildExport(), null, 2);
        await this.fileSystemGateway.writeTextFile(filePath, content);
        return { bytes: Buffer.byteLength(content, 'utf8') };
    }

    public async importFromJson(filePath: string): Promise<LearningDataImportResultVO> {
        const raw = await this.fileSystemGateway.readTextFile(filePath);
        let parsed: unknown;
        try {
            parsed = JSON.parse(raw);
        } catch {
            throw new Error('备份文件不是合法的 JSON');
        }
        const snapshot = parseLearningDataExport(parsed);
        const counts = await this.repository.restoreLearningData(snapshot);
        this.invalidateVocabularyDerivedCaches();
        return { success: true, path: filePath, ...counts };
    }

    public async resetLearningData(): Promise<LearningDataResetResultVO> {
        // 先记下被练习记录引用的录音，再清库；这样只删有主文件，
        // 不会整目录清空误伤用户从备份恢复但尚未入库的音频。
        const audioFiles = await this.repository.listPracticeAudioFiles().catch(() => []);
        const result = await this.repository.resetLearningData();
        // 录音清理是收尾动作：失败不能把已完成的清除变成失败。
        // 具体文件删除失败由 SentencePracticeService 内部兜底。
        try {
            await this.sentencePracticeService.removeRecordings(audioFiles);
        } catch {
            // 清理失败不影响学习数据已经清除的结果。
        }
        this.invalidateVocabularyDerivedCaches();
        return result;
    }

    private async getRetentionSince(since: string): Promise<ReviewRetentionStats> {
        const outcomes = await this.repository.listReviewOutcomesSince(since);
        if (outcomes.length === 0) {
            return { reviewed: 0, retention: null };
        }
        const successful = outcomes.filter((outcome) =>
            outcome.rating === 'good' || outcome.rating === 'easy',
        ).length;
        return { reviewed: outcomes.length, retention: successful / outcomes.length };
    }

    private emptySummary(since: string): LearningSessionSummaryVO {
        return {
            since,
            counts: { encountered: 0, mastered: 0, due: 0, practice: 0 },
            words: [],
            mastered: [],
            due: [],
            nextDueAt: null,
        };
    }
}
