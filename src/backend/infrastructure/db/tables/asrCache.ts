import { index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';
import { sql } from 'drizzle-orm';

/**
 * 内容寻址的本地 ASR 字幕缓存表。
 *
 * 按音频内容指纹（时长 + 文件大小 + 首/中/尾各 8KB SHA-256）缓存完整精修后的 SRT，
 * 同一音视频改文件名或重复导入时可直接复用，避免重复耗时推理。
 */
export const asrCache = sqliteTable('dp_asr_cache', {
    id: integer('id').primaryKey({ autoIncrement: true }),
    /** 音频内容指纹（稳定哈希键） */
    audio_fingerprint: text('audio_fingerprint').notNull(),
    /** 生成该字幕的本地识别引擎标识 */
    engine: text('engine').notNull(),
    /** 完整 SRT 文本内容 */
    srt_content: text('srt_content').notNull(),
    created_at: text('created_at')
        .notNull()
        .default(sql`CURRENT_TIMESTAMP`),
    updated_at: text('updated_at')
        .notNull()
        .default(sql`CURRENT_TIMESTAMP`),
}, (table) => ({
    fingerprintUq: uniqueIndex('uq_dp_asr_cache_fingerprint').on(table.audio_fingerprint),
    updatedIdx: index('idx_dp_asr_cache_updated').on(table.updated_at),
}));

export type AsrCacheRow = typeof asrCache.$inferSelect;
export type InsertAsrCacheRow = typeof asrCache.$inferInsert;
