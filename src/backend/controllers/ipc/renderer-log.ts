import { ipcMain } from 'electron';
import type { SimpleEvent, SimpleLevel } from '@/common/log/simple-types';
import type { RendererEventChannel } from '@/common/api/renderer-event-def';
import { writeEvent } from '@/backend/infrastructure/logger';
import { assertTrustedIpcSender } from './registerRoute';

/**
 * 渲染进程日志写入通道。
 *
 * 走单向事件而不是请求/响应路由：日志写不进去不该让渲染进程等一个结果。
 * 通道名与载荷类型由 renderer-event-def.ts 统一约束。
 */
const RENDERER_LOG_CHANNEL: RendererEventChannel = 'dp-log/write';

/** 合法的日志级别白名单。 */
const LEVELS: ReadonlySet<string> = new Set<SimpleLevel>(['debug', 'info', 'warn', 'error']);

/**
 * 单条渲染层日志允许的最大字符数。
 *
 * 与主进程 `MAX_STRING_LENGTH` 同量级：渲染层若发出超长单行，既会突破日志文件的
 * 4MB 轮转阈值（轮转判断发生在写入前），也会让日志本身不可读。
 */
const MAX_RENDERER_LOG_LENGTH = 8000;

/** 滑动窗口时长（毫秒）。 */
export const RENDERER_LOG_WINDOW_MS = 1_000;

/** 单个滑动窗口内允许落盘的渲染层日志上限，防止渲染层死循环打爆主进程磁盘 I/O。 */
export const RENDERER_LOG_MAX_EVENTS_PER_WINDOW = 60;

let recentTimestamps: number[] = [];
let droppedCount = 0;
let lastDropSummaryAt = Number.NEGATIVE_INFINITY;

/** 复位滑动窗口状态（供单元测试隔离用例）。 */
export const resetRendererLogRateLimit = (): void => {
    recentTimestamps = [];
    droppedCount = 0;
    lastDropSummaryAt = Number.NEGATIVE_INFINITY;
};

/**
 * 把渲染层传来的任意值收敛成可安全落盘的字符串。
 *
 * @param value 原始值。
 * @returns 截断后的字符串；非字符串返回空串。
 */
const toBoundedString = (value: unknown): string => {
    if (typeof value !== 'string') {
        return '';
    }
    return value.length > MAX_RENDERER_LOG_LENGTH
        ? `${value.slice(0, MAX_RENDERER_LOG_LENGTH)}…`
        : value;
};

/**
 * 判断传入的时间戳是否是合法 ISO 8601。
 *
 * 渲染层的时钟/时区可以任意伪造；非法值一律回落到主进程当前时间，
 * 避免日志时间线被污染成无法排序的形状。
 *
 * @param value 原始时间戳。
 * @returns 合法时返回原值，否则返回 null。
 */
const toIsoTimestamp = (value: unknown): string | null => {
    if (typeof value !== 'string' || value.length === 0 || value.length > 64) {
        return null;
    }
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? null : value;
};

/**
 * 处理一条来自渲染层的单向日志写入事件。
 */
export const handleRendererLogEvent = (event: unknown, raw: unknown): void => {
    try {
        assertTrustedIpcSender(RENDERER_LOG_CHANNEL, event);
    } catch {
        // 单向事件监听器不能向外抛未捕获异常，不可信帧直接丢弃。
        return;
    }

    // 通道载荷来自渲染进程，不能假设形状正确：非对象、非字符串 msg 都会在
    // 下游的 maskSensitiveValues 里抛 TypeError，把主进程的 IPC 回调打崩。
    if (!raw || typeof raw !== 'object') {
        return;
    }
    const e = raw as Partial<SimpleEvent>;
    const level = typeof e.level === 'string' && LEVELS.has(e.level) ? e.level as SimpleLevel : 'info';
    const msg = toBoundedString(e.msg);
    if (!msg) {
        return;
    }

    const now = Date.now();
    const cutoff = now - RENDERER_LOG_WINDOW_MS;
    let firstValidIndex = 0;
    while (firstValidIndex < recentTimestamps.length && recentTimestamps[firstValidIndex] <= cutoff) {
        firstValidIndex += 1;
    }
    if (firstValidIndex > 0) {
        recentTimestamps = recentTimestamps.slice(firstValidIndex);
    }

    if (recentTimestamps.length >= RENDERER_LOG_MAX_EVENTS_PER_WINDOW) {
        droppedCount += 1;
        return;
    }

    if (droppedCount > 0 && now - lastDropSummaryAt >= RENDERER_LOG_WINDOW_MS) {
        writeEvent({
            ts: new Date(now).toISOString(),
            level: 'warn',
            process: 'main',
            module: 'renderer-log',
            msg: 'renderer log rate limited',
            data: {
                droppedCount,
                windowMs: RENDERER_LOG_WINDOW_MS,
                maxEvents: RENDERER_LOG_MAX_EVENTS_PER_WINDOW,
            },
        });
        droppedCount = 0;
        lastDropSummaryAt = now;
    }

    recentTimestamps.push(now);
    writeEvent({
        ts: toIsoTimestamp(e.ts) ?? new Date(now).toISOString(),
        level,
        process: 'renderer',
        module: toBoundedString(e.module) || 'unknown',
        msg,
        data: e.data,
        traceId: typeof e.traceId === 'string' && e.traceId.length <= 64 ? e.traceId : undefined,
    });
};

ipcMain.on(RENDERER_LOG_CHANNEL, handleRendererLogEvent);
