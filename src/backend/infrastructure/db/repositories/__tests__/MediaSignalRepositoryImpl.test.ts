import { afterEach, describe, expect, it } from 'vitest';

import { createMemoryDb, type MemoryDb } from '@/test/database';
import MediaSignalRepositoryImpl from '@/backend/infrastructure/db/repositories/MediaSignalRepositoryImpl';

describe('MediaSignalRepositoryImpl', () => {
    let memoryDb: MemoryDb | null = null;

    afterEach(() => {
        memoryDb?.close();
        memoryDb = null;
    });

    it('deleteByVideoAndKind 仅删除目标视频的指定信号类型，保留同视频其它信号与其它视频信号', async () => {
        memoryDb = createMemoryDb();
        const repo = new MediaSignalRepositoryImpl(memoryDb.db);

        await repo.upsert({ videoId: '/v/a.mp4', kind: 'speaker-segments', algorithmVersion: 1, inputHash: 'h1', payloadJson: '[]' });
        await repo.upsert({ videoId: '/v/a.mp4', kind: 'prosody-envelope', algorithmVersion: 1, inputHash: 'h2', payloadJson: '{}' });
        await repo.upsert({ videoId: '/v/a.mp4', kind: 'visual-scenes', algorithmVersion: 1, inputHash: 'h3', payloadJson: '[]' });
        await repo.upsert({ videoId: '/v/b.mp4', kind: 'speaker-segments', algorithmVersion: 1, inputHash: 'h4', payloadJson: '[]' });

        const removed = await repo.deleteByVideoAndKind('/v/a.mp4', 'speaker-segments');

        expect(removed).toBe(1);
        expect(await repo.find('/v/a.mp4', 'speaker-segments', 1)).toBeNull();
        expect(await repo.find('/v/a.mp4', 'prosody-envelope', 1)).not.toBeNull();
        expect(await repo.find('/v/a.mp4', 'visual-scenes', 1)).not.toBeNull();
        expect(await repo.find('/v/b.mp4', 'speaker-segments', 1)).not.toBeNull();
    });

    it('deleteByVideo 仍删除目标视频的全部信号', async () => {
        memoryDb = createMemoryDb();
        const repo = new MediaSignalRepositoryImpl(memoryDb.db);

        await repo.upsert({ videoId: '/v/a.mp4', kind: 'speaker-segments', algorithmVersion: 1, inputHash: 'h1', payloadJson: '[]' });
        await repo.upsert({ videoId: '/v/a.mp4', kind: 'prosody-envelope', algorithmVersion: 1, inputHash: 'h2', payloadJson: '{}' });
        await repo.upsert({ videoId: '/v/b.mp4', kind: 'prosody-envelope', algorithmVersion: 1, inputHash: 'h3', payloadJson: '{}' });

        const removed = await repo.deleteByVideo('/v/a.mp4');

        expect(removed).toBe(2);
        expect(await repo.find('/v/a.mp4', 'speaker-segments', 1)).toBeNull();
        expect(await repo.find('/v/a.mp4', 'prosody-envelope', 1)).toBeNull();
        expect(await repo.find('/v/b.mp4', 'prosody-envelope', 1)).not.toBeNull();
    });
});
