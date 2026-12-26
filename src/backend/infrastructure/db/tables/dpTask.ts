import { index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { sql } from 'drizzle-orm';
import { DpTaskState } from '@/common/contracts/dp-task';

export { DpTaskState };

export const dpTask = sqliteTable('dp_task', {
    id: integer('id', { mode: 'number' }).primaryKey({ autoIncrement: true }),
    status: text('status').notNull().default(DpTaskState.INIT),
    progress: text('description').default('任务创建成功'),
    result: text('result'),
    created_at: text('created_at')
        .notNull()
        .default(sql`CURRENT_TIMESTAMP`),
    updated_at: text('updated_at')
        .notNull()
        .default(sql`CURRENT_TIMESTAMP`),
}, (table) => ({
    statusUpdatedIdx: index('idx_dp_task_status_updated').on(table.status, table.updated_at),
}));

export type DpTask = typeof dpTask.$inferSelect;
export type InsertDpTask = typeof dpTask.$inferInsert; // insert type
