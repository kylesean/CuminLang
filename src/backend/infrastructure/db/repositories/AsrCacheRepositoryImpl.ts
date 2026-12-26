import { desc, eq, inArray } from 'drizzle-orm';
import { inject, injectable } from 'inversify';

import type { Db } from '@/backend/infrastructure/db/createDb';
import { asrCache } from '@/backend/infrastructure/db/tables/asrCache';
import { inChunks, SQLITE_MAX_BIND_PARAMS_CHUNK } from '@/backend/infrastructure/db/utils';
import TYPES from '@/backend/ioc/types';
import type AsrCacheRepository from '@/backend/services/repositories/AsrCacheRepository';
import type { AsrCacheEntry, UpsertAsrCacheInput } from '@/backend/services/repositories/AsrCacheRepository';

/**
 * 内容寻址 ASR 字幕缓存 SQLite 仓储实现。
 */
@injectable()
export default class AsrCacheRepositoryImpl implements AsrCacheRepository {
    public constructor(@inject(TYPES.Database) private readonly db: Db) {}

    public async findByFingerprint(fingerprint: string): Promise<AsrCacheEntry | null> {
        const rows = await this.db
            .select({
                srtContent: asrCache.srt_content,
                engine: asrCache.engine,
            })
            .from(asrCache)
            .where(eq(asrCache.audio_fingerprint, fingerprint))
            .limit(1);
        return rows[0] ?? null;
    }

    public async upsert(entry: UpsertAsrCacheInput): Promise<void> {
        const now = new Date().toISOString();
        this.db
            .insert(asrCache)
            .values({
                audio_fingerprint: entry.audioFingerprint,
                engine: entry.engine,
                srt_content: entry.srtContent,
                created_at: now,
                updated_at: now,
            })
            .onConflictDoUpdate({
                target: asrCache.audio_fingerprint,
                set: {
                    engine: entry.engine,
                    srt_content: entry.srtContent,
                    updated_at: now,
                },
            })
            .run();
    }

    public async pruneOldest(maxEntries: number): Promise<number> {
        const keep = Math.max(0, Math.floor(maxEntries));
        return this.db.transaction((tx) => {
            if (keep === 0) {
                const result = tx.delete(asrCache).run();
                return Number(result.changes);
            }
            // 同毫秒内连续写入时用自增 id 倒序兜底，确保淘汰顺序稳定。
            const rows = tx
                .select({ id: asrCache.id })
                .from(asrCache)
                .orderBy(desc(asrCache.updated_at), desc(asrCache.id))
                .all();
            if (rows.length <= keep) {
                return 0;
            }
            const staleIds = rows.slice(keep).map((row) => row.id);
            let deleted = 0;
            inChunks(staleIds, SQLITE_MAX_BIND_PARAMS_CHUNK, (chunk) => {
                const result = tx
                    .delete(asrCache)
                    .where(inArray(asrCache.id, chunk))
                    .run();
                deleted += Number(result.changes);
            });
            return deleted;
        });
    }
}
