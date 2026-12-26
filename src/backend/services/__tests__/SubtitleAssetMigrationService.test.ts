import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/backend/infrastructure/logger', () => ({
    getMainLogger: () => ({ info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

import { createMemoryDb, type MemoryDb } from '@/test/database';
import { savedSentence } from '@/backend/infrastructure/db/tables/savedSentence';
import { sentenceStudyNote } from '@/backend/infrastructure/db/tables/sentenceStudyNote';
import { sentencePracticeRecord } from '@/backend/infrastructure/db/tables/sentencePracticeRecord';
import {
    MIN_COMBINED_MATCH_SCORE,
    SubtitleAssetMigrationServiceImpl,
    mapSentenceIndicesAcrossTracks,
} from '@/backend/services/SubtitleAssetMigrationService';
import type { SrtLine } from '@/common/utils/subtitle';

const line = (index: number, start: number, end: number, contentEn: string): SrtLine => ({
    index,
    start,
    end,
    contentEn,
    contentZh: '',
});

describe('SubtitleAssetMigrationService', () => {
    let memoryDb: MemoryDb;

    beforeEach(() => {
        memoryDb = createMemoryDb();
    });

    afterEach(() => {
        memoryDb?.close();
    });

    it('按词重合度与时间重合度把旧轨序号准确映射到新轨（即使中间插入了补全句子）', () => {
        const oldLines = [
            line(1, 0.5, 4.0, 'Welcome everyone to Carnegie Mellon.'),
            line(2, 4.2, 8.0, 'Thank you for this honor.'),
        ];
        const newLines = [
            line(1, 0.4, 3.5, 'Welcome everyone to Carnegie Mellon.'),
            line(2, 3.6, 4.8, 'I am thrilled to be here.'),
            line(3, 5.0, 7.8, 'Thank you for this extraordinary honor.'),
        ];

        const map = mapSentenceIndicesAcrossTracks(oldLines, newLines);
        expect(map.get(0)).toBe(0);
        expect(map.get(1)).toBe(2);
    });

    it('原子迁移收藏金句、精析笔记与练习记录到新 fileHash 与新句下标', async () => {
        const service = new SubtitleAssetMigrationServiceImpl(memoryDb.db);
        const oldHash = 'hash-old-v1';
        const newHash = 'hash-local-v2';

        memoryDb.db.insert(savedSentence).values({
            sentence_key: `${oldHash}:1`,
            video_id: 'video-1',
            file_hash: oldHash,
            sentence_index: 1,
            start_time: 4.2,
            end_time: 8.0,
            text: 'Thank you for this honor.',
            note: '好句收藏',
        }).run();

        memoryDb.db.insert(sentenceStudyNote).values({
            sentence_key: `${oldHash}:1`,
            video_id: 'video-1',
            file_hash: oldHash,
            sentence_index: 1,
            original_text: 'Thank you for this honor.',
            note_summary: '表达荣幸的经典开场',
        }).run();

        memoryDb.db.insert(sentencePracticeRecord).values({
            file_hash: oldHash,
            sentence_index: 1,
            mode: 'shadowing',
            score: 91,
        }).run();

        const oldLines = [
            line(1, 0.5, 4.0, 'Welcome everyone.'),
            line(2, 4.2, 8.0, 'Thank you for this honor.'),
        ];
        const newLines = [
            line(1, 0.4, 3.5, 'Welcome everyone.'),
            line(2, 3.6, 4.9, 'Missing section restored.'),
            line(3, 5.0, 7.8, 'Thank you for this extraordinary honor.'),
        ];

        const summary = await service.migrateTrackAssets({
            oldFileHash: oldHash,
            oldSentences: oldLines,
            newFileHash: newHash,
            newSentences: newLines,
        });

        expect(summary).toEqual({
            savedSentencesMoved: 1,
            studyNotesMoved: 1,
            practiceRecordsMoved: 1,
            savedSentencesSkipped: 0,
            studyNotesSkipped: 0,
            practiceRecordsSkipped: 0,
            unmatchedCount: 0,
        });

        const [movedSaved] = memoryDb.db.select().from(savedSentence).where(eq(savedSentence.file_hash, newHash)).all();
        expect(movedSaved).toMatchObject({
            sentence_key: `${newHash}:2`,
            sentence_index: 2,
            start_time: 5.0,
            end_time: 7.8,
            text: 'Thank you for this extraordinary honor.',
            note: '好句收藏',
        });

        const [movedNote] = memoryDb.db.select().from(sentenceStudyNote).where(eq(sentenceStudyNote.file_hash, newHash)).all();
        expect(movedNote).toMatchObject({
            sentence_key: `${newHash}:2`,
            sentence_index: 2,
            note_summary: '表达荣幸的经典开场',
        });

        const [movedPractice] = memoryDb.db.select().from(sentencePracticeRecord).where(eq(sentencePracticeRecord.file_hash, newHash)).all();
        expect(movedPractice).toMatchObject({
            sentence_index: 2,
            score: 91,
        });
    });

    it('遵循 0.55 综合匹配阈值：纯时间重合或低文本重合拒绝映射，高置信度才建立映射', () => {
        expect(MIN_COMBINED_MATCH_SCORE).toBe(0.55);

        const oldLines = [
            // 仅时间重合（jaccard=0, overlap=1.0 => 0.30 < 0.55）
            line(1, 0.0, 4.0, 'Alpha beta gamma delta.'),
            // 仅 1/3 词重合且时间完全重合（jaccard=1/3, overlap=1.0 => 0.533 < 0.55）
            line(2, 10.0, 14.0, 'red apple'),
            // 1/2 词重合且时间完全重合（jaccard=0.5, overlap=1.0 => 0.65 >= 0.55）
            line(3, 20.0, 24.0, 'blue sky today'),
        ];
        const newLines = [
            line(1, 0.0, 4.0, 'Completely unrelated rewritten sentence.'),
            line(2, 10.0, 14.0, 'red banana'),
            line(3, 20.0, 24.0, 'blue sky'),
        ];

        const map = mapSentenceIndicesAcrossTracks(oldLines, newLines);
        expect(map.has(0)).toBe(false);
        expect(map.has(1)).toBe(false);
        expect(map.get(2)).toBe(2);
    });

    it('完全改写字幕时不硬塞下标，未命中资产留在 oldFileHash 并在摘要中回报 skipped/unmatchedCount', async () => {
        const service = new SubtitleAssetMigrationServiceImpl(memoryDb.db);
        const oldHash = 'hash-old-rewritten';
        const newHash = 'hash-new-rewritten';

        memoryDb.db.insert(savedSentence).values({
            sentence_key: `${oldHash}:0`,
            video_id: 'video-1',
            file_hash: oldHash,
            sentence_index: 0,
            start_time: 1.0,
            end_time: 4.0,
            text: 'Original opening line about physics.',
            note: '原笔记',
        }).run();

        memoryDb.db.insert(sentenceStudyNote).values({
            sentence_key: `${oldHash}:0`,
            video_id: 'video-1',
            file_hash: oldHash,
            sentence_index: 0,
            original_text: 'Original opening line about physics.',
            note_summary: '物理术语解释',
        }).run();

        memoryDb.db.insert(sentencePracticeRecord).values({
            file_hash: oldHash,
            sentence_index: 0,
            mode: 'dictation',
            score: 88,
        }).run();

        const summary = await service.migrateTrackAssets({
            oldFileHash: oldHash,
            oldSentences: [line(1, 1.0, 4.0, 'Original opening line about physics.')],
            newFileHash: newHash,
            newSentences: [line(1, 1.0, 4.0, 'Fresh unrelated cooking recipe step.')],
        });

        expect(summary).toEqual({
            savedSentencesMoved: 0,
            studyNotesMoved: 0,
            practiceRecordsMoved: 0,
            savedSentencesSkipped: 1,
            studyNotesSkipped: 1,
            practiceRecordsSkipped: 1,
            unmatchedCount: 3,
        });

        // 新轨道不应产生任何错挂记录，所有旧资产均完整保留在 oldHash 下
        expect(memoryDb.db.select().from(savedSentence).where(eq(savedSentence.file_hash, newHash)).all()).toHaveLength(0);
        expect(memoryDb.db.select().from(sentenceStudyNote).where(eq(sentenceStudyNote.file_hash, newHash)).all()).toHaveLength(0);
        expect(memoryDb.db.select().from(sentencePracticeRecord).where(eq(sentencePracticeRecord.file_hash, newHash)).all()).toHaveLength(0);

        expect(memoryDb.db.select().from(savedSentence).where(eq(savedSentence.file_hash, oldHash)).all()).toHaveLength(1);
        expect(memoryDb.db.select().from(sentenceStudyNote).where(eq(sentenceStudyNote.file_hash, oldHash)).all()).toHaveLength(1);
        expect(memoryDb.db.select().from(sentencePracticeRecord).where(eq(sentencePracticeRecord.file_hash, oldHash)).all()).toHaveLength(1);
    });

    it('时间窗二分检索兼容乱序新轨与超长跨度字幕行，且能准确映射大规模轨道', () => {
        const oldLines = [
            line(1, 50.0, 54.0, 'Long background narration spanning across chapter.'),
            line(2, 500.0, 504.0, 'Target line five hundred.'),
        ];
        const newLines: SrtLine[] = [
            // 长跨度字幕：start 远早于 50 - 15，但 end 覆盖到 60，prefixMaxEnd 二分不能漏掉它
            line(1, 0.0, 60.0, 'Long background narration spanning across chapter.'),
            ...Array.from({ length: 400 }, (_, i) => line(i + 2, 100 + i * 2, 101.5 + i * 2, `Filler sentence number ${i}.`)),
            line(402, 500.2, 503.8, 'Target line five hundred.'),
        ];

        const map = mapSentenceIndicesAcrossTracks(oldLines, newLines);
        expect(map.get(0)).toBe(0);
        expect(map.get(1)).toBe(401);
    });
});
