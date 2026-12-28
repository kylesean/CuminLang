import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';

import { createDb, type DbHandle } from '@/backend/infrastructure/db/createDb';

const EXPECTED_PERF_INDEXES = [
    'idx_dp_subtitle_timestamp_adjustment_subtitle_hash',
    'idx_dp_video_learning_clip_word_clip_key',
    'idx_dp_word_encounter_lower_lemma_created',
    'idx_dp_word_encounter_action_created',
    'idx_dp_words_source_status',
    'idx_dp_topic_vector_model_video',
] as const;

describe('createDb 与性能索引迁移', () => {
    const handles: DbHandle[] = [];
    const tempDirs: string[] = [];

    afterEach(() => {
        vi.restoreAllMocks();
        while (handles.length > 0) {
            handles.pop()?.close();
        }
        while (tempDirs.length > 0) {
            fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
        }
    });

    it('初始化主库时应用 cache_size、temp_store、mmap_size 等性能 PRAGMA', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-createdb-test-'));
        tempDirs.push(dir);
        const handle = createDb(path.join(dir, 'main.sqlite'));
        handles.push(handle);

        expect(handle.sqlite.pragma('journal_mode', { simple: true })).toBe('wal');
        expect(handle.sqlite.pragma('cache_size', { simple: true })).toBe(-32000);
        // SQLite temp_store = MEMORY 对应整数值 2。
        expect(handle.sqlite.pragma('temp_store', { simple: true })).toBe(2);
        expect(Number(handle.sqlite.pragma('mmap_size', { simple: true }))).toBeGreaterThanOrEqual(0);
    });

    it('仅在超过慢查询阈值时格式化 SQL 并触发 onSlowQuery 回调', () => {
        const onSlowQuery = vi.fn();
        const handle = createDb(':memory:', { onSlowQuery });
        handles.push(handle);

        // 快速查询不触发慢查询回调。
        handle.sqlite.prepare('SELECT   1   AS   ok').get();
        expect(onSlowQuery).not.toHaveBeenCalled();

        // 模拟超过 500ms 的慢查询，验证回调收到折叠空白后的 SQL 与耗时。
        const nowSpy = vi.spyOn(Date, 'now');
        nowSpy.mockReturnValueOnce(1_000).mockReturnValueOnce(1_650);
        handle.sqlite.prepare('SELECT\n    1\n    AS   slow_probe').get();

        expect(onSlowQuery).toHaveBeenCalledTimes(1);
        expect(onSlowQuery).toHaveBeenCalledWith('SELECT 1 AS slow_probe', 650);
    });

    it('0004_perf_indexes 迁移完整创建全部关键索引，且覆盖 topic_vector 轻量查询', () => {
        const handle = createDb(':memory:');
        handles.push(handle);
        migrate(handle.db, {
            migrationsFolder: path.resolve(process.cwd(), 'drizzle', 'migrations'),
        });

        const indexRows = handle.sqlite
            .prepare("SELECT name FROM sqlite_master WHERE type = 'index'")
            .all() as Array<{ name: string }>;
        const indexNames = new Set(indexRows.map((row) => row.name));

        for (const expectedName of EXPECTED_PERF_INDEXES) {
            expect(indexNames.has(expectedName)).toBe(true);
        }

        const planRows = handle.sqlite
            .prepare('EXPLAIN QUERY PLAN SELECT video_id FROM dp_topic_vector WHERE model = ?')
            .all('embeddinggemma-2-q4_k_xl') as Array<{ detail: string }>;
        expect(planRows.some((row) => row.detail.includes('idx_dp_topic_vector_model_video'))).toBe(true);
    });
});
