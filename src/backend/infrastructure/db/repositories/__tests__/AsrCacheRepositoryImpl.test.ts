import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';

import AsrCacheRepositoryImpl from '@/backend/infrastructure/db/repositories/AsrCacheRepositoryImpl';
import { asrCache } from '@/backend/infrastructure/db/tables/asrCache';
import { createMemoryDb, type MemoryDb } from '@/test/database';

describe('AsrCacheRepositoryImpl', () => {
    let memoryDb: MemoryDb | null = null;

    afterEach(() => {
        memoryDb?.close();
        memoryDb = null;
    });

    it('支持按内容指纹写入、查询与同键幂等覆盖', async () => {
        memoryDb = createMemoryDb();
        const repo = new AsrCacheRepositoryImpl(memoryDb.db);

        expect(await repo.findByFingerprint('parakeet:fp-1')).toBeNull();

        await repo.upsert({
            audioFingerprint: 'parakeet:fp-1',
            engine: 'parakeet',
            srtContent: '1\n00:00:00,000 --> 00:00:01,000\nHello.\n',
        });
        expect(await repo.findByFingerprint('parakeet:fp-1')).toEqual({
            engine: 'parakeet',
            srtContent: '1\n00:00:00,000 --> 00:00:01,000\nHello.\n',
        });

        await repo.upsert({
            audioFingerprint: 'parakeet:fp-1',
            engine: 'parakeet',
            srtContent: '1\n00:00:00,000 --> 00:00:02,000\nUpdated.\n',
        });
        expect(await repo.findByFingerprint('parakeet:fp-1')).toEqual({
            engine: 'parakeet',
            srtContent: '1\n00:00:00,000 --> 00:00:02,000\nUpdated.\n',
        });
    });

    it('pruneOldest 按更新时间保留最新的 N 条并裁剪最早条目', async () => {
        memoryDb = createMemoryDb();
        const repo = new AsrCacheRepositoryImpl(memoryDb.db);

        await repo.upsert({ audioFingerprint: 'fp-1', engine: 'parakeet', srtContent: 'srt-1' });
        await repo.upsert({ audioFingerprint: 'fp-2', engine: 'parakeet', srtContent: 'srt-2' });
        await repo.upsert({ audioFingerprint: 'fp-3', engine: 'whisper-cpp', srtContent: 'srt-3' });
        await repo.upsert({ audioFingerprint: 'fp-4', engine: 'parakeet', srtContent: 'srt-4' });

        // 显式写入确定性时间戳，确保淘汰顺序可验证而不依赖系统时钟抖动。
        const stamps: Array<[string, string]> = [
            ['fp-1', '2026-01-01T00:00:01.000Z'],
            ['fp-2', '2026-01-01T00:00:04.000Z'],
            ['fp-3', '2026-01-01T00:00:02.000Z'],
            ['fp-4', '2026-01-01T00:00:03.000Z'],
        ];
        for (const [fp, ts] of stamps) {
            memoryDb.db
                .update(asrCache)
                .set({ updated_at: ts })
                .where(eq(asrCache.audio_fingerprint, fp))
                .run();
        }

        expect(await repo.pruneOldest(10)).toBe(0);
        expect(await repo.pruneOldest(2)).toBe(2);

        expect(await repo.findByFingerprint('fp-2')).toEqual({ engine: 'parakeet', srtContent: 'srt-2' });
        expect(await repo.findByFingerprint('fp-4')).toEqual({ engine: 'parakeet', srtContent: 'srt-4' });
        expect(await repo.findByFingerprint('fp-1')).toBeNull();
        expect(await repo.findByFingerprint('fp-3')).toBeNull();

        expect(await repo.pruneOldest(0)).toBe(2);
        expect(await repo.findByFingerprint('fp-2')).toBeNull();
        expect(await repo.findByFingerprint('fp-4')).toBeNull();
    });
});
