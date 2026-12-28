import { afterEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';

import { WordMatchServiceImpl } from '@/backend/services/WordMatchService';
import WordsRepositoryImpl from '@/backend/infrastructure/db/repositories/WordsRepositoryImpl';
import { words as wordsTable } from '@/backend/infrastructure/db/tables/words';
import { createMemoryDb, type MemoryDb } from '@/test/database';
import type WordsRepository from '@/backend/services/repositories/WordsRepository';
import type { Word } from '@/backend/infrastructure/db/tables/words';

const buildWord = (word: string, status: Word['status']): Word => ({
    id: 1,
    word,
    translate: null,
    status,
    source: 'manual',
    mastery: 0,
    confidence: 0,
    last_seen_at: null,
    mastered_at: null,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
});

describe('WordMatchService', () => {
    let memoryDb: MemoryDb | null = null;

    afterEach(() => {
        vi.useRealTimers();
        memoryDb?.close();
        memoryDb = null;
    });

    it('只把 learning / familiar 词条交给字幕匹配器', async () => {
        const repository = {
            getAll: vi.fn(async () => [
                buildWord('learn', 'learning'),
                buildWord('familiar', 'familiar'),
                buildWord('known', 'known'),
                buildWord('ignored', 'ignored'),
            ]),
        } as unknown as WordsRepository;
        const service = new WordMatchServiceImpl(repository);

        const words = await service.getVocabularyWords();

        expect(words.map((word) => word.word)).toEqual(['learn', 'familiar']);
    });

    it('缓存跨过有效期后会重新读取，掌握度随新的时间衰减变化', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-03-01T00:00:00.000Z'));
        memoryDb = createMemoryDb();
        const repository = new WordsRepositoryImpl(memoryDb.db);
        await repository.insertOne({
            word: 'journey',
            translate: '旅程',
            status: 'learning',
            source: 'manual',
        });
        await memoryDb.db.update(wordsTable)
            .set({ mastery: 0.8, confidence: 0.6, last_seen_at: '2026-03-01T00:00:00.000Z' })
            .where(eq(wordsTable.word, 'journey'))
            .run();
        const getAllSpy = vi.spyOn(repository, 'getAll');
        const service = new WordMatchServiceImpl(repository);

        const first = await service.getVocabularyWords();
        expect(first[0].mastery).toBeCloseTo(0.8, 6);

        // 有效期内的第二次读取命中缓存，不重新折算。
        vi.setSystemTime(new Date('2026-03-01T00:30:00.000Z'));
        const cached = await service.getVocabularyWords();
        expect(getAllSpy).toHaveBeenCalledTimes(1);
        expect(cached[0].mastery).toBe(first[0].mastery);

        // 越过有效期后重新读取，同一原始值按新的当前时间衰减。
        vi.setSystemTime(new Date('2026-03-01T02:00:00.000Z'));
        const refreshed = await service.getVocabularyWords();
        expect(getAllSpy).toHaveBeenCalledTimes(2);
        expect(refreshed[0].mastery).toBeLessThan(first[0].mastery);
        expect(refreshed[0].mastery).toBeCloseTo(0.8 * Math.pow(0.5, 2 / 336), 6);
    });

    it('支持词表中的多词词组（语块）按时态变形匹配并优先于单词切片', async () => {
        const repository = {
            getAll: vi.fn(async () => [
                buildWord('figure out', 'learning'),
                buildWord('look', 'familiar'),
            ]),
        } as unknown as WordsRepository;
        const service = new WordMatchServiceImpl(repository);

        const matches = await service.matchWordsInText('She finally figured out how to look happy.');

        expect(matches.map((item) => item.normalized)).toEqual(['figure out', 'look']);
        expect(matches[0]?.original).toBe('figured out');
    });

    it.each([
        'We tried to figure, out why it broke.',
        'She will never give. Up next is the finale.',
        'You should carry; on Tuesday we meet.',
        'Wait—out there is cold.',
    ])('多词词组不会跨句内标点误连：%s', async (sentence) => {
        const repository = {
            getAll: vi.fn(async () => [
                buildWord('figure out', 'learning'),
                buildWord('give up', 'learning'),
                buildWord('carry on', 'learning'),
                buildWord('wait out', 'learning'),
            ]),
        } as unknown as WordsRepository;
        const service = new WordMatchServiceImpl(repository);

        const matches = await service.matchWordsInText(sentence);

        expect(matches).toEqual([]);
    });
});
