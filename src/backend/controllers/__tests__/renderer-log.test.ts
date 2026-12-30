import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { writeEventMock, ipcLoggerMock, onListeners } = vi.hoisted(() => ({
    writeEventMock: vi.fn(),
    ipcLoggerMock: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
    onListeners: new Map<string, (event: unknown, raw: unknown) => void>(),
}));

vi.mock('electron', () => ({
    app: { isPackaged: true, getPath: () => '/tmp/cuminlang-renderer-log-test' },
    ipcMain: {
        handle: vi.fn(),
        on: vi.fn((channel: string, listener: (event: unknown, raw: unknown) => void) => {
            onListeners.set(channel, listener);
        }),
    },
}));

vi.mock('@/backend/infrastructure/logger', () => ({
    getMainLogger: () => ipcLoggerMock,
    resolveTraceId: (traceId?: string) => traceId ?? 'test-trace',
    runWithTrace: (_traceId: unknown, fn: () => unknown) => fn(),
    writeEvent: writeEventMock,
}));

import { configureIpcOriginGuard } from '@/backend/controllers/ipc/registerRoute';
import {
    RENDERER_LOG_MAX_EVENTS_PER_WINDOW,
    RENDERER_LOG_WINDOW_MS,
    resetRendererLogRateLimit,
} from '@/backend/controllers/ipc/renderer-log';

const TEST_RENDERER_DIR = process.platform === 'win32'
    ? 'C:\\app\\renderer\\main_window'
    : '/app/renderer/main_window';
const TEST_INDEX_URL = pathToFileURL(`${TEST_RENDERER_DIR}${process.platform === 'win32' ? '\\' : '/'}index.html`).href;
const TRUSTED_FRAME = { url: `${TEST_INDEX_URL}#/player` };
const TRUSTED_EVENT = { senderFrame: TRUSTED_FRAME, sender: { mainFrame: TRUSTED_FRAME } };

describe('renderer-log 单向日志通道边界', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
        vi.clearAllMocks();
        resetRendererLogRateLimit();
        configureIpcOriginGuard({ rendererDirectory: TEST_RENDERER_DIR });
    });

    afterEach(() => {
        configureIpcOriginGuard(null);
        vi.useRealTimers();
    });

    const emitLog = (event: unknown, raw: unknown): void => {
        const listener = onListeners.get('dp-log/write');
        expect(listener).toBeTypeOf('function');
        listener!(event, raw);
    };

    it('放行来自应用主帧的合法日志并规范化字段', () => {
        emitLog(TRUSTED_EVENT, {
            ts: '2026-01-01T00:00:00.000Z',
            level: 'warn',
            module: 'player',
            msg: 'playback stalled',
            traceId: 'trace-1',
        });

        expect(writeEventMock).toHaveBeenCalledTimes(1);
        expect(writeEventMock).toHaveBeenCalledWith({
            ts: '2026-01-01T00:00:00.000Z',
            level: 'warn',
            process: 'renderer',
            module: 'player',
            msg: 'playback stalled',
            data: undefined,
            traceId: 'trace-1',
        });
    });

    it.each([
        ['缺少 senderFrame', {}],
        ['子帧调用', { senderFrame: { url: 'file:///app/renderer/main_window/index.html#/sub' }, sender: { mainFrame: TRUSTED_FRAME } }],
        ['外部页面调用', { senderFrame: { url: 'https://evil.example/xss' }, sender: { mainFrame: { url: 'https://evil.example/xss' } } }],
    ])('拒绝不可信调用源（%s）并直接丢弃，不抛异常也不落盘', (_label, event) => {
        expect(() => emitLog(event, { level: 'info', msg: 'spoofed' })).not.toThrow();
        expect(writeEventMock).not.toHaveBeenCalled();
    });

    it.each([null, undefined, 'string', 123, { msg: '' }, { msg: 42 }])(
        '丢弃非法载荷 %p，不落盘且不占用限流配额',
        (payload) => {
            emitLog(TRUSTED_EVENT, payload);
            expect(writeEventMock).not.toHaveBeenCalled();
        },
    );

    it('单秒内超过 60 条时丢弃超限日志，并在下一窗口补记一条汇总日志', () => {
        const overflow = 15;
        for (let i = 0; i < RENDERER_LOG_MAX_EVENTS_PER_WINDOW + overflow; i += 1) {
            emitLog(TRUSTED_EVENT, { level: 'info', module: 'loop', msg: `line-${i}` });
        }

        expect(writeEventMock).toHaveBeenCalledTimes(RENDERER_LOG_MAX_EVENTS_PER_WINDOW);

        // 推进到下一个滑动窗口后再次写入：先补记一条汇总告警，再写本次日志
        vi.advanceTimersByTime(RENDERER_LOG_WINDOW_MS + 10);
        emitLog(TRUSTED_EVENT, { level: 'info', module: 'loop', msg: 'after-window' });

        expect(writeEventMock).toHaveBeenCalledTimes(RENDERER_LOG_MAX_EVENTS_PER_WINDOW + 2);
        expect(writeEventMock).toHaveBeenNthCalledWith(
            RENDERER_LOG_MAX_EVENTS_PER_WINDOW + 1,
            expect.objectContaining({
                level: 'warn',
                process: 'main',
                module: 'renderer-log',
                msg: 'renderer log rate limited',
                data: {
                    droppedCount: overflow,
                    windowMs: RENDERER_LOG_WINDOW_MS,
                    maxEvents: RENDERER_LOG_MAX_EVENTS_PER_WINDOW,
                },
            }),
        );
        expect(writeEventMock).toHaveBeenNthCalledWith(
            RENDERER_LOG_MAX_EVENTS_PER_WINDOW + 2,
            expect.objectContaining({
                process: 'renderer',
                msg: 'after-window',
            }),
        );
    });

    it('持续高频错峰刷屏时，每个窗口最多补记一条汇总日志', () => {
        for (let i = 0; i < RENDERER_LOG_MAX_EVENTS_PER_WINDOW; i += 1) {
            vi.advanceTimersByTime(10);
            emitLog(TRUSTED_EVENT, { level: 'info', msg: `seed-${i}` });
        }
        // 在同一秒内再丢弃 5 条
        for (let i = 0; i < 5; i += 1) {
            emitLog(TRUSTED_EVENT, { level: 'info', msg: `drop-a-${i}` });
        }

        // 第 1 条种子到期（600ms + 400ms = 1000ms），释放 1 个名额 -> 触发第 1 条汇总
        vi.advanceTimersByTime(410);
        emitLog(TRUSTED_EVENT, { level: 'info', msg: 'next-1' });
        // 立刻再超限 2 条
        emitLog(TRUSTED_EVENT, { level: 'info', msg: 'drop-b-1' });
        emitLog(TRUSTED_EVENT, { level: 'info', msg: 'drop-b-2' });
        // 10ms 后第 2 条种子到期 -> 距离上次汇总不到 1000ms，不应重复刷汇总日志
        vi.advanceTimersByTime(10);
        emitLog(TRUSTED_EVENT, { level: 'info', msg: 'next-2' });

        const summaries = writeEventMock.mock.calls.filter(
            (call) => (call[0] as { msg?: string }).msg === 'renderer log rate limited',
        );
        expect(summaries).toHaveLength(1);
        expect((summaries[0][0] as { data?: { droppedCount: number } }).data?.droppedCount).toBe(5);
    });
});
