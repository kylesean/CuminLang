import { and, eq } from 'drizzle-orm';
import { inject, injectable } from 'inversify';
import type { Db } from '@/backend/infrastructure/db/createDb';
import { savedSentence } from '@/backend/infrastructure/db/tables/savedSentence';
import { sentenceStudyNote } from '@/backend/infrastructure/db/tables/sentenceStudyNote';
import { sentencePracticeRecord } from '@/backend/infrastructure/db/tables/sentencePracticeRecord';
import { getMainLogger } from '@/backend/infrastructure/logger';
import TYPES from '@/backend/ioc/types';
import type { SrtLine } from '@/common/utils/subtitle';

/** 字幕升级或编辑重保存时迁移的资产数量统计。 */
export interface SubtitleAssetMigrationSummary {
    savedSentencesMoved: number;
    studyNotesMoved: number;
    practiceRecordsMoved: number;
    savedSentencesSkipped: number;
    studyNotesSkipped: number;
    practiceRecordsSkipped: number;
    /** 因匹配置信度不足未迁移、继续保留在旧轨道上的资产总数。 */
    unmatchedCount: number;
}

/** 候选句匹配的时间搜索缓冲（秒），兼容滚屏偏移。 */
const TIME_MATCH_TOLERANCE_SECONDS = 15;
/** 高置信度跨轨匹配阈值：纯时间重合（最高 0.30）或低词面重合不得触发迁移，避免错挂到无关句子。 */
export const MIN_COMBINED_MATCH_SCORE = 0.55;

const toWordSet = (text: string): Set<string> => new Set(
    text
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, ' ')
        .split(/\s+/)
        .filter(Boolean),
);

const jaccardSimilarity = (a: Set<string>, b: Set<string>): number => {
    if (a.size === 0 || b.size === 0) return 0;
    let intersection = 0;
    for (const token of a) {
        if (b.has(token)) intersection += 1;
    }
    return intersection / (a.size + b.size - intersection);
};

const timeOverlapRatio = (aStart: number, aEnd: number, bStart: number, bEnd: number): number => {
    const overlap = Math.max(0, Math.min(aEnd, bEnd) - Math.max(aStart, bStart));
    const minDur = Math.max(0.2, Math.min(aEnd - aStart, bEnd - bStart));
    return Math.min(1, overlap / minDur);
};

/** 二分查找第一个满足 `prefixMaxEnd[i] >= target` 的位置。 */
const lowerBoundPrefixMaxEnd = (prefixMaxEnd: readonly number[], target: number): number => {
    let lo = 0;
    let hi = prefixMaxEnd.length;
    while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (prefixMaxEnd[mid] < target) {
            lo = mid + 1;
        } else {
            hi = mid;
        }
    }
    return lo;
};

/** 二分查找第一个满足 `entries[i].line.start > target` 的位置。 */
const upperBoundStart = (
    entries: ReadonlyArray<{ line: SrtLine }>,
    target: number,
): number => {
    let lo = 0;
    let hi = entries.length;
    while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (entries[mid].line.start <= target) {
            lo = mid + 1;
        } else {
            hi = mid;
        }
    }
    return lo;
};

/**
 * 为旧字幕的每条句下标（0-based）查找新字幕中最贴近的对应句下标（0-based）。
 *
 * 综合词集合 Jaccard 相似度（权重 0.7）与时间区间重叠率（权重 0.3）；
 * 对新字幕按起始时间排序并维护前缀最大结束时间，通过二分直接定位时间窗内候选，
 * 避免长视频 $O(N \times M)$ 全表扫描。低于 {@link MIN_COMBINED_MATCH_SCORE} 的句子不映射。
 */
export const mapSentenceIndicesAcrossTracks = (
    oldSentences: readonly SrtLine[],
    newSentences: readonly SrtLine[],
): Map<number, number> => {
    const mapping = new Map<number, number>();
    if (oldSentences.length === 0 || newSentences.length === 0) {
        return mapping;
    }

    const oldWordSets = oldSentences.map((line) => toWordSet(line.contentEn));
    const indexedNew = newSentences
        .map((line, index) => ({ line, index, words: toWordSet(line.contentEn) }))
        .sort((left, right) => (left.line.start - right.line.start) || (left.index - right.index));

    const prefixMaxEnd = new Array<number>(indexedNew.length);
    let runningMaxEnd = -Infinity;
    for (let i = 0; i < indexedNew.length; i++) {
        runningMaxEnd = Math.max(runningMaxEnd, indexedNew[i].line.end);
        prefixMaxEnd[i] = runningMaxEnd;
    }

    for (let oldIdx = 0; oldIdx < oldSentences.length; oldIdx++) {
        const oldLine = oldSentences[oldIdx];
        const oldWords = oldWordSets[oldIdx];
        const windowMin = oldLine.start - TIME_MATCH_TOLERANCE_SECONDS;
        const windowMax = oldLine.end + TIME_MATCH_TOLERANCE_SECONDS;

        const lo = lowerBoundPrefixMaxEnd(prefixMaxEnd, windowMin);
        const hi = upperBoundStart(indexedNew, windowMax);

        let bestNewIdx = -1;
        let bestScore = -1;

        for (let k = lo; k < hi; k++) {
            const candidate = indexedNew[k];
            if (candidate.line.end < windowMin) {
                continue;
            }
            const textScore = jaccardSimilarity(oldWords, candidate.words);
            const overlapScore = timeOverlapRatio(oldLine.start, oldLine.end, candidate.line.start, candidate.line.end);
            const combined = textScore * 0.7 + overlapScore * 0.3;
            if (
                combined >= MIN_COMBINED_MATCH_SCORE
                && (combined > bestScore || (combined === bestScore && candidate.index < bestNewIdx))
            ) {
                bestScore = combined;
                bestNewIdx = candidate.index;
            }
        }

        if (bestNewIdx >= 0) {
            mapping.set(oldIdx, bestNewIdx);
        }
    }

    return mapping;
};

/**
 * 字幕升级或保存时的学习资产迁移服务。
 *
 * 当视频从 L1 原始轨自动升级到 `.local.srt`，或未来用户在右侧改写保存为 `.edited.srt` 时，
 * 将绑定在旧 `file_hash + sentence_index` 上的收藏金句、精析笔记与跟读/听写练习记录
 * 原子迁往新 `file_hash` 与重映射后的新句下标，避免学习沉淀丢失。
 */
export default interface SubtitleAssetMigrationService {
    migrateTrackAssets(params: {
        oldFileHash: string;
        oldSentences: readonly SrtLine[];
        newFileHash: string;
        newSentences: readonly SrtLine[];
    }): Promise<SubtitleAssetMigrationSummary>;
}

const EMPTY_MIGRATION_SUMMARY: SubtitleAssetMigrationSummary = {
    savedSentencesMoved: 0,
    studyNotesMoved: 0,
    practiceRecordsMoved: 0,
    savedSentencesSkipped: 0,
    studyNotesSkipped: 0,
    practiceRecordsSkipped: 0,
    unmatchedCount: 0,
};

@injectable()
export class SubtitleAssetMigrationServiceImpl implements SubtitleAssetMigrationService {
    private readonly logger = getMainLogger('SubtitleAssetMigrationService');

    constructor(@inject(TYPES.Database) private readonly db: Db) {}

    public async migrateTrackAssets({
        oldFileHash,
        oldSentences,
        newFileHash,
        newSentences,
    }: {
        oldFileHash: string;
        oldSentences: readonly SrtLine[];
        newFileHash: string;
        newSentences: readonly SrtLine[];
    }): Promise<SubtitleAssetMigrationSummary> {
        if (!oldFileHash || !newFileHash || oldFileHash === newFileHash || newSentences.length === 0) {
            return { ...EMPTY_MIGRATION_SUMMARY };
        }

        const indexMap = mapSentenceIndicesAcrossTracks(oldSentences, newSentences);

        const summary = this.db.transaction((tx): SubtitleAssetMigrationSummary => {
            let savedSentencesMoved = 0;
            let studyNotesMoved = 0;
            let practiceRecordsMoved = 0;
            let savedSentencesSkipped = 0;
            let studyNotesSkipped = 0;
            let practiceRecordsSkipped = 0;

            const existingSavedKeys = new Set(
                tx.select({ key: savedSentence.sentence_key })
                    .from(savedSentence)
                    .where(eq(savedSentence.file_hash, newFileHash))
                    .all()
                    .map((r) => r.key),
            );
            const oldSavedRows = tx.select()
                .from(savedSentence)
                .where(eq(savedSentence.file_hash, oldFileHash))
                .all();
            for (const row of oldSavedRows) {
                const targetIdx = indexMap.get(row.sentence_index);
                if (targetIdx === undefined) {
                    savedSentencesSkipped += 1;
                    continue;
                }
                const targetKey = `${newFileHash}:${targetIdx}`;
                if (existingSavedKeys.has(targetKey)) continue;
                const targetLine = newSentences[targetIdx];
                tx.update(savedSentence)
                    .set({
                        sentence_key: targetKey,
                        file_hash: newFileHash,
                        sentence_index: targetIdx,
                        start_time: targetLine.start,
                        end_time: targetLine.end,
                        text: targetLine.contentEn,
                    })
                    .where(eq(savedSentence.id, row.id))
                    .run();
                existingSavedKeys.add(targetKey);
                savedSentencesMoved += 1;
            }

            const existingNoteKeys = new Set(
                tx.select({ key: sentenceStudyNote.sentence_key })
                    .from(sentenceStudyNote)
                    .where(eq(sentenceStudyNote.file_hash, newFileHash))
                    .all()
                    .map((r) => r.key),
            );
            const oldNotes = tx.select()
                .from(sentenceStudyNote)
                .where(eq(sentenceStudyNote.file_hash, oldFileHash))
                .all();
            for (const row of oldNotes) {
                const targetIdx = indexMap.get(row.sentence_index);
                if (targetIdx === undefined) {
                    studyNotesSkipped += 1;
                    continue;
                }
                const targetKey = `${newFileHash}:${targetIdx}`;
                if (existingNoteKeys.has(targetKey)) continue;
                const targetLine = newSentences[targetIdx];
                tx.update(sentenceStudyNote)
                    .set({
                        sentence_key: targetKey,
                        file_hash: newFileHash,
                        sentence_index: targetIdx,
                        original_text: targetLine.contentEn,
                    })
                    .where(eq(sentenceStudyNote.id, row.id))
                    .run();
                existingNoteKeys.add(targetKey);
                studyNotesMoved += 1;
            }

            const oldPracticeRows = tx.select({
                id: sentencePracticeRecord.id,
                sentence_index: sentencePracticeRecord.sentence_index,
            })
                .from(sentencePracticeRecord)
                .where(eq(sentencePracticeRecord.file_hash, oldFileHash))
                .all();
            for (const row of oldPracticeRows) {
                const targetIdx = indexMap.get(row.sentence_index);
                if (targetIdx === undefined) {
                    practiceRecordsSkipped += 1;
                    continue;
                }
                tx.update(sentencePracticeRecord)
                    .set({
                        file_hash: newFileHash,
                        sentence_index: targetIdx,
                    })
                    .where(and(
                        eq(sentencePracticeRecord.id, row.id),
                        eq(sentencePracticeRecord.file_hash, oldFileHash),
                    ))
                    .run();
                practiceRecordsMoved += 1;
            }

            const unmatchedCount = savedSentencesSkipped + studyNotesSkipped + practiceRecordsSkipped;
            return {
                savedSentencesMoved,
                studyNotesMoved,
                practiceRecordsMoved,
                savedSentencesSkipped,
                studyNotesSkipped,
                practiceRecordsSkipped,
                unmatchedCount,
            };
        });

        if (summary.savedSentencesMoved + summary.studyNotesMoved + summary.practiceRecordsMoved > 0) {
            this.logger.info('migrated learning assets across subtitle tracks', {
                oldFileHash,
                newFileHash,
                ...summary,
            });
        }
        if (summary.unmatchedCount > 0) {
            this.logger.warn('skipped low-confidence learning assets during subtitle migration', {
                oldFileHash,
                newFileHash,
                ...summary,
            });
        }
        return summary;
    }
}
