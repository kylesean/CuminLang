import { and, asc, eq, gte, inArray, isNotNull, ne, or, sql } from 'drizzle-orm';
import { inject, injectable } from 'inversify';

import type { Db } from '@/backend/infrastructure/db/createDb';
import { collectInChunks, inChunks, SQLITE_MAX_BIND_PARAMS_CHUNK } from '@/backend/infrastructure/db/utils';
import {
    recommendationEvent,
    type InsertRecommendationEvent,
    type RecommendationEvent,
} from '@/backend/infrastructure/db/tables/recommendationEvent';
import { productionPracticeRecord } from '@/backend/infrastructure/db/tables/productionPracticeRecord';
import { reviewCard, type ReviewCard } from '@/backend/infrastructure/db/tables/reviewCard';
import { rolePlayTurn, type RolePlayTurn } from '@/backend/infrastructure/db/tables/rolePlayTurn';
import { savedSentence, type SavedSentenceRow } from '@/backend/infrastructure/db/tables/savedSentence';
import { sentencePracticeRecord } from '@/backend/infrastructure/db/tables/sentencePracticeRecord';
import { sentenceStudyNote, type SentenceStudyNoteRow } from '@/backend/infrastructure/db/tables/sentenceStudyNote';
import { wordEncounter, type WordEncounter } from '@/backend/infrastructure/db/tables/wordEncounter';
import { words, type Word } from '@/backend/infrastructure/db/tables/words';
import TYPES from '@/backend/ioc/types';
import type LearningDataRepository from '@/backend/services/repositories/LearningDataRepository';
import type {
    LearningDataResetCounts,
    SessionEventQuery,
} from '@/backend/services/repositories/LearningDataRepository';
import type { ReviewEventRow } from '@/common/types/review';
import type {
    LearningDataRestoreCounts,
    LearningDataRestoreSnapshot,
} from '@/common/types/learningData';
import type { ReviewOutcome } from '@/backend/services/repositories/WordEncounterRepository';
import { effectiveWordMastery } from '@/common/learning/mastery';
import TimeUtil from '@/common/utils/TimeUtil';

/**
 * restore 单条多值 INSERT 的每批行数上限。
 *
 * SQLite 的绑定参数上限是 32766，restore 各表最多 11-12 列：一次插入 2979 行
 * 就会撞上 `too many SQL variables`，让用户自己导出的备份无法恢复。
 * 每批 400 行（400×12=4800 参数）留出充分余量，与 ReviewCardRepositoryImpl
 * ensureForWords 的分批先例同一口径。
 */
const RESTORE_BATCH_ROWS = 400;

/**
 * 学习数据 SQLite 仓储。
 */
@injectable()
export default class LearningDataRepositoryImpl implements LearningDataRepository {
    constructor(@inject(TYPES.Database) private readonly db: Db) {}

    public async listUserWords(): Promise<Word[]> {
        const rows = await this.db
            .select()
            .from(words)
            .where(ne(words.source, 'default'))
            .orderBy(asc(words.word));
        return rows.map((row) => ({ ...row, mastery: effectiveWordMastery(row) }));
    }

    /**
     * 读取用户词表的原始证据值（mastery 不经过读取边界衰减）。
     *
     * 仅供可移植导出使用：mastery.ts 的不变量是「数据库保存原始证据值，衰减只在
     * 读取边界生效、重复读取不产生复利」。导出若拿衰减后的值落进备份，恢复时会把
     * 它当作原始值写库，备份往返一次就额外衰减一次。
     */
    public async listUserWordsForExport(): Promise<Word[]> {
        return this.db
            .select()
            .from(words)
            .where(ne(words.source, 'default'))
            .orderBy(asc(words.word));
    }

    public async listEncounters(): Promise<WordEncounter[]> {
        return this.db
            .select()
            .from(wordEncounter)
            .orderBy(asc(wordEncounter.id));
    }

    public async listReviewCards(): Promise<ReviewCard[]> {
        return this.db
            .select()
            .from(reviewCard)
            .orderBy(asc(reviewCard.word));
    }

    public async listSessionEvents(query: SessionEventQuery): Promise<WordEncounter[]> {
        if (!query.videoId && !query.fileHash) {
            return [];
        }
        return this.db
            .select()
            .from(wordEncounter)
            .where(and(
                gte(wordEncounter.created_at, query.since),
                inArray(wordEncounter.action, [...query.actions]),
                or(
                    query.videoId ? eq(wordEncounter.video_id, query.videoId) : undefined,
                    query.fileHash ? eq(wordEncounter.file_hash, query.fileHash) : undefined,
                ),
            ))
            .orderBy(asc(wordEncounter.id))
            .limit(query.limit ?? 2000);
    }

    public async findWordsByLemmas(lemmas: string[]): Promise<Word[]> {
        if (lemmas.length === 0) {
            return [];
        }
        const uniqueLower = Array.from(new Set(lemmas.map((lemma) => lemma.toLowerCase())));
        const rows = collectInChunks(uniqueLower, SQLITE_MAX_BIND_PARAMS_CHUNK, (chunk) => this.db
            .select()
            .from(words)
            .where(inArray(sql`lower(${words.word})`, chunk))
            .all());
        return rows.map((row) => ({ ...row, mastery: effectiveWordMastery(row) }));
    }

    public async findReviewCardsByWords(wordsToFind: string[]): Promise<ReviewCard[]> {
        if (wordsToFind.length === 0) {
            return [];
        }
        const uniqueLower = Array.from(new Set(wordsToFind.map((word) => word.toLowerCase())));
        return collectInChunks(uniqueLower, SQLITE_MAX_BIND_PARAMS_CHUNK, (chunk) => this.db
            .select()
            .from(reviewCard)
            .where(inArray(reviewCard.word, chunk))
            .all());
    }

    public async listReviewOutcomesSince(since: string): Promise<ReviewOutcome[]> {
        return this.db
            .select({
                rating: wordEncounter.rating,
                score: wordEncounter.score,
                createdAt: wordEncounter.created_at,
            })
            .from(wordEncounter)
            .where(and(
                eq(wordEncounter.action, 'review'),
                gte(wordEncounter.created_at, since),
            ));
    }

    public async listReviewEventsSince(since: string): Promise<ReviewEventRow[]> {
        return this.db
            .select({
                lemma: wordEncounter.lemma,
                rating: wordEncounter.rating,
            })
            .from(wordEncounter)
            .where(and(
                eq(wordEncounter.action, 'review'),
                gte(wordEncounter.created_at, since),
            ));
    }

    public async listEncountersSince(since: string): Promise<WordEncounter[]> {
        return this.db
            .select()
            .from(wordEncounter)
            .where(gte(wordEncounter.created_at, since))
            .orderBy(asc(wordEncounter.id));
    }

    public async insertRecommendationEvent(value: InsertRecommendationEvent): Promise<void> {
        await this.db.insert(recommendationEvent).values({
            ...value,
            created_at: value.created_at ?? new Date().toISOString(),
        });
    }

    public async listRecommendationEventsSince(
        since: string,
        limit = 5000,
    ): Promise<RecommendationEvent[]> {
        // 历史存量行可能是 SQLite CURRENT_TIMESTAMP（空格分隔 UTC），新行统一为 ISO 8601（T+Z），
        // 用 datetime() 规范化到秒后再用毫秒解析做精确下界过滤，防止同日边界漏查。
        const rows = await this.db
            .select()
            .from(recommendationEvent)
            .where(gte(sql`datetime(${recommendationEvent.created_at})`, sql`datetime(${since})`))
            .orderBy(asc(recommendationEvent.id))
            .limit(limit);
        const sinceMs = TimeUtil.parseUtcTimestampMs(since);
        if (sinceMs === null) {
            return rows;
        }
        return rows.filter((row) => {
            const rowMs = TimeUtil.parseUtcTimestampMs(row.created_at);
            return rowMs === null || rowMs >= sinceMs;
        });
    }

    public async listRecommendationEvents(): Promise<RecommendationEvent[]> {
        return this.db
            .select()
            .from(recommendationEvent)
            .orderBy(asc(recommendationEvent.id));
    }

    public async listSentencePracticeRecords() {
        return this.db
            .select()
            .from(sentencePracticeRecord)
            .orderBy(asc(sentencePracticeRecord.id));
    }

    public async listProductionPracticeRecords() {
        return this.db
            .select()
            .from(productionPracticeRecord)
            .orderBy(asc(productionPracticeRecord.id));
    }

    public async listPracticeAudioFiles(): Promise<string[]> {
        const rows = await this.db
            .select({ audioFile: sentencePracticeRecord.audio_file })
            .from(sentencePracticeRecord)
            .where(isNotNull(sentencePracticeRecord.audio_file));
        return rows
            .map((row) => row.audioFile)
            .filter((audioFile): audioFile is string => typeof audioFile === 'string' && audioFile.length > 0);
    }

    public async listRolePlayTurns(): Promise<RolePlayTurn[]> {
        return this.db
            .select()
            .from(rolePlayTurn)
            .orderBy(
                asc(rolePlayTurn.created_at),
                asc(rolePlayTurn.session_key),
                asc(rolePlayTurn.turn),
            );
    }

    public async listSavedSentences(): Promise<SavedSentenceRow[]> {
        return this.db
            .select()
            .from(savedSentence)
            .orderBy(asc(savedSentence.created_at), asc(savedSentence.id));
    }

    public async listSentenceStudyNotes(): Promise<SentenceStudyNoteRow[]> {
        return this.db
            .select()
            .from(sentenceStudyNote)
            .orderBy(asc(sentenceStudyNote.created_at), asc(sentenceStudyNote.id));
    }

    public async resetLearningData(): Promise<LearningDataResetCounts> {
        const now = new Date().toISOString();
        return this.db.transaction((tx) => {
            const encounters = tx.delete(wordEncounter).run();
            const cards = tx.delete(reviewCard).run();
            const recommendations = tx.delete(recommendationEvent).run();
            // 句子练习（跟读/听写）、产出型练习（复述/角色扮演）与角色扮演轮次
            // 都属于用户学习记录，清除学习数据时必须一并删除，否则会残留按视频
            // 定位的历史成绩，或让同一场对话在清除后继续续聊。
            tx.delete(sentencePracticeRecord).run();
            tx.delete(productionPracticeRecord).run();
            const rolePlayTurns = tx.delete(rolePlayTurn).run();
            // 保留用户收藏的金句，但同步清零其间隔复习进度（与词表保留但清零掌握度同口径）。
            tx.update(savedSentence).set({
                review_state: 'new',
                due_at: null,
                review_reps: 0,
                review_lapses: 0,
                review_stability: 0,
                review_difficulty: 0,
                last_review_at: null,
                last_rating: null,
                updated_at: now,
            }).run();
            // 只重置用户自己的词：内置词（source=default）带着产品词标记，
            // 把它们改成 manual 会让内置词混进用户词表，之后导出/清除都失真。
            const updatedWords = tx.update(words).set({
                status: 'learning',
                source: 'manual',
                mastery: 0,
                confidence: 0,
                last_seen_at: null,
                mastered_at: null,
                updated_at: now,
            }).where(ne(words.source, 'default')).run();
            return {
                encountersDeleted: Number(encounters.changes),
                reviewCardsDeleted: Number(cards.changes),
                recommendationsDeleted: Number(recommendations.changes),
                rolePlayTurnsDeleted: Number(rolePlayTurns.changes),
                wordsReset: Number(updatedWords.changes),
            };
        });
    }

    /**
     * 用导出的快照整体覆盖学习数据。
     *
     * 采用「先清空、再写入」而不是逐条合并：导出是完整快照，合并会让已经删除的
     * 事件复活，也会让同一词条的掌握度出现无法解释的混合值。整个替换在一个事务
     * 内完成，任何一步失败都不会留下半套数据。
     */
    public async restoreLearningData(
        snapshot: LearningDataRestoreSnapshot,
    ): Promise<LearningDataRestoreCounts> {
        return this.db.transaction((tx) => {
            tx.delete(wordEncounter).run();
            tx.delete(reviewCard).run();
            tx.delete(recommendationEvent).run();
            tx.delete(sentencePracticeRecord).run();
            tx.delete(productionPracticeRecord).run();
            tx.delete(rolePlayTurn).run();
            tx.delete(savedSentence).run();
            tx.delete(sentenceStudyNote).run();

            // 只替换用户词表：默认词表是产品资产，不随用户备份进出。
            // 但如果备份里的某个词正好与默认词表同形，必须先让位，否则会撞上 word 唯一约束；
            // 恢复后该词属于用户，而不是产品内置词。
            const restoreWords = snapshot.words.map((word) => word.word.toLowerCase());
            tx.delete(words).where(ne(words.source, 'default')).run();
            if (restoreWords.length > 0) {
                inChunks(restoreWords, RESTORE_BATCH_ROWS, (chunk) => {
                    tx.delete(words).where(inArray(sql`lower(${words.word})`, chunk)).run();
                });
            }

            if (snapshot.words.length > 0) {
                inChunks(snapshot.words, RESTORE_BATCH_ROWS, (chunk) => {
                    tx.insert(words).values(chunk.map((word) => ({
                        word: word.word,
                        translate: word.translate,
                        status: word.status,
                        source: word.source,
                        mastery: word.mastery,
                        confidence: word.confidence,
                        last_seen_at: word.lastSeenAt,
                        mastered_at: word.masteredAt,
                        created_at: word.createdAt,
                        updated_at: word.updatedAt,
                    }))).run();
                });
            }
            if (snapshot.encounters.length > 0) {
                inChunks(snapshot.encounters, RESTORE_BATCH_ROWS, (chunk) => {
                    tx.insert(wordEncounter).values(chunk.map((encounter) => ({
                        word: encounter.word,
                        lemma: encounter.lemma,
                        action: encounter.action,
                        video_id: encounter.videoId,
                        file_hash: encounter.fileHash,
                        sentence_index: encounter.sentenceIndex,
                        sentence_hash: encounter.sentenceHash,
                        context: encounter.context,
                        score: encounter.score,
                        rating: encounter.rating,
                        created_at: encounter.createdAt,
                    }))).run();
                });
            }
            if (snapshot.reviewCards.length > 0) {
                inChunks(snapshot.reviewCards, RESTORE_BATCH_ROWS, (chunk) => {
                    tx.insert(reviewCard).values(chunk.map((card) => ({
                        word: card.word,
                        due_at: card.dueAt,
                        state: card.state,
                        reps: card.reps,
                        lapses: card.lapses,
                        stability: card.stability,
                        difficulty: card.difficulty,
                        last_review_at: card.lastReviewAt,
                        last_rating: card.lastRating,
                        created_at: card.createdAt,
                        updated_at: card.updatedAt,
                    }))).run();
                });
            }
            if (snapshot.recommendations.length > 0) {
                inChunks(snapshot.recommendations, RESTORE_BATCH_ROWS, (chunk) => {
                    tx.insert(recommendationEvent).values(chunk.map((event) => ({
                        video_id: event.videoId,
                        action: event.action,
                        surface: event.surface,
                        score: event.score,
                        reason_code: event.reasonCode,
                        created_at: event.createdAt,
                    }))).run();
                });
            }
            if (snapshot.sentencePractices.length > 0) {
                inChunks(snapshot.sentencePractices, RESTORE_BATCH_ROWS, (chunk) => {
                    tx.insert(sentencePracticeRecord).values(chunk.map((record) => ({
                        file_hash: record.fileHash,
                        sentence_index: record.sentenceIndex,
                        mode: record.mode,
                        score: record.score,
                        transcript: record.transcript,
                        audio_file: record.audioFile,
                        detail_json: record.detailJson,
                        rhythm_json: record.rhythmJson ?? null,
                        created_at: record.createdAt,
                    }))).run();
                });
            }
            if (snapshot.productionPractices.length > 0) {
                inChunks(snapshot.productionPractices, RESTORE_BATCH_ROWS, (chunk) => {
                    tx.insert(productionPracticeRecord).values(chunk.map((record) => ({
                        mode: record.mode,
                        video_id: record.videoId,
                        file_hash: record.fileHash,
                        sentence_index: record.sentenceIndex,
                        sentence_text: record.sentenceText,
                        response_text: record.responseText,
                        level: record.level,
                        feedback: record.feedback,
                        improved: record.improved,
                        detail_json: record.detailJson,
                        created_at: record.createdAt,
                    }))).run();
                });
            }
            if (snapshot.rolePlayTurns.length > 0) {
                inChunks(snapshot.rolePlayTurns, RESTORE_BATCH_ROWS, (chunk) => {
                    tx.insert(rolePlayTurn).values(chunk.map((turn) => ({
                        session_key: turn.sessionKey,
                        turn: turn.turn,
                        video_id: turn.videoId,
                        file_hash: turn.fileHash,
                        partner_line: turn.partnerLine,
                        partner_index: turn.partnerIndex,
                        response_text: turn.responseText,
                        level: turn.level,
                        feedback: turn.feedback,
                        improved: turn.improved,
                        used_expressions_json: turn.usedExpressions.length > 0
                            ? JSON.stringify(turn.usedExpressions)
                            : null,
                        source: turn.source,
                        created_at: turn.createdAt,
                    }))).run();
                });
            }
            if (snapshot.savedSentences.length > 0) {
                inChunks(snapshot.savedSentences, RESTORE_BATCH_ROWS, (chunk) => {
                    tx.insert(savedSentence).values(chunk.map((item) => ({
                        sentence_key: item.sentenceKey,
                        video_id: item.videoId,
                        video_title: item.videoTitle,
                        file_hash: item.fileHash,
                        sentence_index: item.sentenceIndex,
                        start_time: item.startTime,
                        end_time: item.endTime,
                        text: item.text,
                        text_zh: item.textZh,
                        note: item.note,
                        tag: item.tag,
                        review_state: item.reviewState ?? 'new',
                        due_at: item.dueAt ?? null,
                        review_reps: item.reviewReps ?? 0,
                        review_lapses: item.reviewLapses ?? 0,
                        review_stability: item.reviewStability ?? 0,
                        review_difficulty: item.reviewDifficulty ?? 0,
                        last_review_at: item.lastReviewAt ?? null,
                        last_rating: item.lastRating ?? null,
                        created_at: item.createdAt,
                        updated_at: item.updatedAt,
                    }))).run();
                });
            }
            if (snapshot.sentenceStudyNotes.length > 0) {
                inChunks(snapshot.sentenceStudyNotes, RESTORE_BATCH_ROWS, (chunk) => {
                    tx.insert(sentenceStudyNote).values(chunk.map((item) => ({
                        sentence_key: item.sentenceKey,
                        video_id: item.videoId,
                        file_hash: item.fileHash,
                        sentence_index: item.sentenceIndex,
                        original_text: item.originalText,
                        study_card_json: item.studyCardJson,
                        note_summary: item.noteSummary,
                        messages_json: item.messagesJson,
                        preset_id: item.presetId,
                        created_at: item.createdAt,
                        updated_at: item.updatedAt,
                    }))).run();
                });
            }

            return {
                wordsRestored: snapshot.words.length,
                encountersRestored: snapshot.encounters.length,
                reviewCardsRestored: snapshot.reviewCards.length,
                recommendationsRestored: snapshot.recommendations.length,
                sentencePracticesRestored: snapshot.sentencePractices.length,
                productionPracticesRestored: snapshot.productionPractices.length,
                rolePlayTurnsRestored: snapshot.rolePlayTurns.length,
                savedSentencesRestored: snapshot.savedSentences.length,
                sentenceStudyNotesRestored: snapshot.sentenceStudyNotes.length,
            };
        });
    }
}
