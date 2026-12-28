import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { tempUserData } = await vi.hoisted(async () => {
    const [fsMod, osMod, pathMod] = await Promise.all([
        import('node:fs'),
        import('node:os'),
        import('node:path'),
    ]);
    return {
        tempUserData: fsMod.mkdtempSync(pathMod.join(osMod.tmpdir(), 'cuminlang-simple-logger-test-')),
    };
});

vi.mock('electron', () => ({
    app: {
        isPackaged: true,
        getPath: () => tempUserData,
        getVersion: () => '9.9.9-test',
    },
}));

import {
    flushLogs,
    flushLogsSync,
    getMainLogger,
    setLogLevel,
} from '@/backend/infrastructure/logger/simple-logger';
import { runWithTrace } from '@/backend/infrastructure/logger/trace-context';

const logsDir = path.join(tempUserData, 'logs');

const getLogFilePath = (date = new Date()): string => {
    const day = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
    return path.join(logsDir, `main-${day}.jsonl`);
};

const readJsonLines = (filePath: string): Array<Record<string, unknown>> => {
    if (!fs.existsSync(filePath)) {
        return [];
    }
    return fs.readFileSync(filePath, 'utf8')
        .trim()
        .split('\n')
        .filter((line) => line.length > 0)
        .map((line) => JSON.parse(line) as Record<string, unknown>);
};

describe('simple-logger 异步缓冲与同步刷盘契约', () => {
    beforeEach(async () => {
        await flushLogs();
        setLogLevel('info');
        for (const entry of fs.readdirSync(logsDir)) {
            fs.rmSync(path.join(logsDir, entry), { force: true });
        }
    });

    afterEach(async () => {
        vi.useRealTimers();
        await flushLogs();
    });

    afterAll(async () => {
        await flushLogs();
        fs.rmSync(tempUserData, { recursive: true, force: true });
    });

    it('info 日志走异步缓冲不阻塞主线程，经 flushLogs 后完整落盘并保留脱敏与 traceId', async () => {
        const logger = getMainLogger('ipc');
        const logFile = getLogFilePath();
        const traceId = '0123456789abcdef0123456789abcdef';

        runWithTrace(traceId, () => {
            logger.info('request ok', { apiKey: 'sk-secret-value', count: 3 });
        });

        // 同步返回时仅在内存队列中，未执行同步写盘
        expect(fs.existsSync(logFile)).toBe(false);

        await flushLogs();

        const records = readJsonLines(logFile);
        expect(records).toHaveLength(1);
        expect(records[0]).toMatchObject({
            schemaVersion: 1,
            appVersion: '9.9.9-test',
            level: 'info',
            process: 'main',
            module: 'ipc',
            message: 'request ok',
            traceId,
            data: { apiKey: '***', count: 3 },
        });
    });

    it('flushLogsSync 立即将缓冲队列同步落盘（供 before-quit 使用）', () => {
        const logger = getMainLogger('MainStartup');
        const logFile = getLogFilePath();

        logger.info('line-1');
        logger.warn('line-2');
        expect(fs.existsSync(logFile)).toBe(false);

        flushLogsSync();

        const records = readJsonLines(logFile);
        expect(records.map((r) => r.message)).toEqual(['line-1', 'line-2']);
    });

    it('error 日志立即同步刷出其自身与前置缓冲上下文，防止崩溃丢行', () => {
        const logger = getMainLogger('crash-test');
        const logFile = getLogFilePath();

        logger.info('before crash breadcrumb');
        expect(fs.existsSync(logFile)).toBe(false);

        logger.error('fatal boom', { reason: 'oom' });

        // 无需 await：error 同步刷盘应把前置 info 与当前 error 一并落盘
        const records = readJsonLines(logFile);
        expect(records.map((r) => ({ level: r.level, message: r.message }))).toEqual([
            { level: 'info', message: 'before crash breadcrumb' },
            { level: 'error', message: 'fatal boom' },
        ]);
    });

    it('isLevelEnabled 与日志级别阈值一致，info 级跳过 debug 记录', async () => {
        const logger = getMainLogger('level-test');
        const logFile = getLogFilePath();

        setLogLevel('info');
        expect(logger.isLevelEnabled?.('debug')).toBe(false);
        expect(logger.isLevelEnabled?.('info')).toBe(true);
        logger.debug('hidden-debug');
        logger.info('visible-info');
        await flushLogs();

        expect(readJsonLines(logFile).map((r) => r.message)).toEqual(['visible-info']);

        setLogLevel('debug');
        expect(logger.isLevelEnabled?.('debug')).toBe(true);
        logger.debug('shown-debug');
        await flushLogs();

        expect(readJsonLines(logFile).map((r) => r.message)).toEqual(['visible-info', 'shown-debug']);
    });

    it('跨自然日后自动切换当天主日志文件', () => {
        vi.useFakeTimers();
        const day1 = new Date(2026, 4, 10, 23, 59, 50);
        vi.setSystemTime(day1);

        const logger = getMainLogger('rollover-test');
        logger.info('day-1-entry');
        flushLogsSync();

        const day2 = new Date(2026, 4, 11, 0, 0, 5);
        vi.setSystemTime(day2);
        logger.info('day-2-entry');
        flushLogsSync();

        expect(readJsonLines(getLogFilePath(day1)).map((r) => r.message)).toEqual(['day-1-entry']);
        expect(readJsonLines(getLogFilePath(day2)).map((r) => r.message)).toEqual(['day-2-entry']);
    });

    it('达到批量行数阈值时自动触发异步刷盘而不必等待定时器', async () => {
        const logger = getMainLogger('batch-test');
        const logFile = getLogFilePath();

        for (let i = 0; i < 64; i += 1) {
            logger.info(`batch-${i}`);
        }

        await flushLogs();
        const records = readJsonLines(logFile);
        expect(records).toHaveLength(64);
        expect(records[0].message).toBe('batch-0');
        expect(records[63].message).toBe('batch-63');
    });
});
