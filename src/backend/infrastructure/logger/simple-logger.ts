import fs from 'fs';
import path from 'path';
import { app } from 'electron';

import { isSensitiveKey, maskSensitiveValues } from '@/common/log/mask';
import type { SimpleEvent, SimpleLevel } from '@/common/log/simple-types';
import { AppStateDirectoryType, getAppStatePath } from '@/backend/infrastructure/system/AppStatePath';
import { isDevelopmentMode } from '@/backend/utils/runtimeEnv';
import { createTraceId, getCurrentTraceId, isTraceId } from './trace-context';

/** 写入 JSON Lines 文件的稳定日志结构。 */
interface JsonLogRecord {
    /** 日志结构版本，便于分析脚本处理未来演进。 */
    schemaVersion: 1;
    /** 产生日志时运行的软件版本。 */
    appVersion: string;
    /**
     * 一次应用生命周期的标识。
     * 崩溃循环会把多次启动写进同一天的同一个文件，只靠时间戳无法切分"哪一段属于本次故障"。
     * renderer 日志统一由 main 落盘，因此 renderer 记录的 runId 与 pid 都表示主进程侧的会话。
     */
    runId: string;
    /** 主进程号，用于把日志与系统层进程事件（崩溃、被 kill）对齐。 */
    pid: number;
    /** 事件发生时间，ISO 8601 格式。 */
    timestamp: string;
    /** 日志级别。 */
    level: SimpleLevel;
    /** 产生日志的 Electron 进程。 */
    process: 'main' | 'renderer';
    /** 组件、类或文件的稳定名称。 */
    module: string;
    /** 简短、可检索的事件描述。 */
    message: string;
    /** 可选的跨异步调用链追踪标识。 */
    traceId?: string;
    /** 已脱敏和裁剪的结构化上下文。 */
    data?: unknown;
}

/** 日志器公开能力；trace ID 由异步上下文自动附带，无需显式传入。 */
export interface MainLogger {
    debug: (msg: string, data?: unknown) => void;
    info: (msg: string, data?: unknown) => void;
    warn: (msg: string, data?: unknown) => void;
    error: (msg: string, data?: unknown) => void;
    /** 判断指定级别是否达到当前输出阈值；用于热路径按需跳过昂贵的调试载荷构造。 */
    isLevelEnabled?: (level: SimpleLevel) => boolean;
}

const logPath = getAppStatePath(AppStateDirectoryType.LOGS);
const MAX_DATA_DEPTH = 5;
const MAX_OBJECT_KEYS = 50;
const MAX_ARRAY_ITEMS = 50;
const MAX_STRING_LENGTH = 4000;

/** 异步缓冲定时刷盘间隔（毫秒）。 */
const FLUSH_INTERVAL_MS = 250;
/** 缓冲达到该行数时立即触发异步刷盘。 */
const FLUSH_BATCH_LINES = 64;
/** 缓冲达到该字节数时立即触发异步刷盘。 */
const FLUSH_BATCH_BYTES = 64 * 1024;

/** 单个日志文件的上限，超过即归档为带序号文件。 */
const LOG_FILE_MAX_BYTES = 4 * 1024 * 1024;
/** 日志目录总容量预算，超出后按修改时间升序删除已归档文件。 */
const LOG_DIR_BUDGET_BYTES = 128 * 1024 * 1024;
/** 日志文件保留天数。 */
const LOG_RETENTION_DAYS = 14;
/** 日志文件名前缀，扩展名统一为 .jsonl。 */
const LOG_FILE_PREFIX = 'main';
/**
 * 匹配全部受管日志文件名：当天主文件 `main-YYYY-MM-DD.jsonl`、归档 `main-YYYY-MM-DD.<seq>.jsonl`，
 * 以及历史遗留的 `main-YYYY-MM-DD.old.jsonl`（旧归档策略的产物）。
 */
const LOG_FILE_PATTERN = /^main-\d{4}-\d{2}-\d{2}(?:\.\d+)?(?:\.old)?\.(?:jsonl|log)$/;

/**
 * 本次应用生命周期的标识。
 * 与 trace ID 同构，便于分析脚本用同一套 32 位十六进制规则处理。
 */
const RUN_ID = createTraceId();

if (!fs.existsSync(logPath)) {
    fs.mkdirSync(logPath, { recursive: true });
}

/** 当天文件路径缓存区间（本地自然日起止毫秒），避免每行日志重算日期与拼接路径。 */
let cachedDayStartMs = 0;
let cachedDayEndMs = 0;
let cachedDayFilePath = '';

/**
 * 计算当天 JSON Lines 日志文件路径（按本地自然日缓存）。
 * @returns main-YYYY-MM-DD.jsonl 形式的绝对路径。
 */
function todayFile(): string {
    const now = Date.now();
    if (cachedDayFilePath && now >= cachedDayStartMs && now < cachedDayEndMs) {
        return cachedDayFilePath;
    }
    const date = new Date(now);
    const day = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
    cachedDayStartMs = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
    cachedDayEndMs = new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1).getTime();
    cachedDayFilePath = path.join(logPath, `${LOG_FILE_PREFIX}-${day}.jsonl`);
    return cachedDayFilePath;
}

/** 当前正在写入的主文件路径；跨天时重算。 */
let liveFilePath = '';
/** 当前主文件的字节数，由写入路径内存维护，避免每行 stat。 */
let liveBytes = 0;
/** 内存待落盘行队列与累计字节数。 */
let pendingLines: string[] = [];
let pendingBytes = 0;
/** 定时异步刷盘定时器（已 unref，不阻塞进程退出）。 */
let flushTimer: ReturnType<typeof setTimeout> | null = null;
/** 当前串行执行中的异步落盘 Promise；同一时刻至多一个异步刷盘在途，保证轮转与顺序安全。 */
let asyncFlushInFlight: Promise<void> | null = null;
/** 落盘路径自身最近一次失败，下一次成功写入时补记；只保留最新错误与累计次数。 */
let pendingWriteFailure: { error: unknown; count: number } | null = null;
/** 标记正在补记落盘失败，避免补记自身再次触发补记。 */
let isFlushingWriteFailure = false;

/**
 * 读取指定文件当前字节数；文件不存在时返回 0。
 */
function getFileSizeIfExistsSync(filePath: string): number {
    try {
        return fs.statSync(filePath).size;
    } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
            return 0;
        }
        throw error;
    }
}

/**
 * 异步读取指定文件当前字节数；文件不存在时返回 0。
 */
async function getFileSizeIfExistsAsync(filePath: string): Promise<number> {
    try {
        return (await fs.promises.stat(filePath)).size;
    } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
            return 0;
        }
        throw error;
    }
}

/**
 * 判断路径是否已存在（异步）。
 */
async function pathExistsAsync(filePath: string): Promise<boolean> {
    try {
        await fs.promises.access(filePath);
        return true;
    } catch {
        return false;
    }
}

/**
 * 校准当前主文件路径与字节数（同步）；仅在首次写入或跨天时访问磁盘 stat。
 */
function ensureLiveFileSync(): void {
    const filePath = todayFile();
    if (filePath === liveFilePath) {
        return;
    }
    liveFilePath = filePath;
    liveBytes = getFileSizeIfExistsSync(filePath);
}

/**
 * 校准当前主文件路径与字节数（异步）；仅在首次写入或跨天时访问磁盘 stat。
 */
async function ensureLiveFileAsync(): Promise<void> {
    const filePath = todayFile();
    if (filePath === liveFilePath) {
        return;
    }
    liveFilePath = filePath;
    liveBytes = await getFileSizeIfExistsAsync(filePath);
}

/**
 * 轮转前核实磁盘真实体积：主文件若被外部删除或重建，同步复位 liveBytes，
 * 避免对已不存在的文件执行 rename 失败导致持续丢日志。
 */
function refreshLiveFileSizeSync(): void {
    liveBytes = getFileSizeIfExistsSync(liveFilePath);
}

/**
 * 轮转前异步核实磁盘真实体积。
 */
async function refreshLiveFileSizeAsync(): Promise<void> {
    liveBytes = await getFileSizeIfExistsAsync(liveFilePath);
}

/**
 * 生成 logger 自身事件（module: logger-rotate）的一行 JSON。
 * @param level 日志级别。
 * @param msg 事件描述。
 * @param data 结构化上下文。
 * @returns 单行 JSON 字符串。
 */
function loggerSelfRecord(level: SimpleLevel, msg: string, data: unknown): string {
    return JSON.stringify(createRecord({
        ts: new Date().toISOString(),
        level,
        process: 'main',
        module: 'logger-rotate',
        msg,
        data,
    }));
}

/**
 * 归档达到大小上限的主文件（同步）：重命名为 `main-<day>.<seq>.jsonl`，seq 递增到第一个空位。
 * @throws 重命名失败时透传文件系统异常。
 */
function rotateLiveFileSync(): void {
    if (!fs.existsSync(liveFilePath)) {
        liveBytes = 0;
        return;
    }
    const parsed = path.parse(liveFilePath);
    let seq = 1;
    let archivedPath = path.join(parsed.dir, `${parsed.name}.${seq}${parsed.ext}`);
    while (fs.existsSync(archivedPath)) {
        seq += 1;
        archivedPath = path.join(parsed.dir, `${parsed.name}.${seq}${parsed.ext}`);
    }

    const bytes = liveBytes;
    fs.renameSync(liveFilePath, archivedPath);
    liveBytes = 0;
    const archivedLine = loggerSelfRecord('info', 'log archived', { archivedPath, bytes });
    fs.appendFileSync(liveFilePath, `${archivedLine}\n`);
    liveBytes += Buffer.byteLength(archivedLine, 'utf8') + 1;
}

/**
 * 归档达到大小上限的主文件（异步）：重命名为 `main-<day>.<seq>.jsonl`，seq 递增到第一个空位。
 * @throws 重命名失败时透传文件系统异常。
 */
async function rotateLiveFileAsync(): Promise<void> {
    if (!(await pathExistsAsync(liveFilePath))) {
        liveBytes = 0;
        return;
    }
    const parsed = path.parse(liveFilePath);
    let seq = 1;
    let archivedPath = path.join(parsed.dir, `${parsed.name}.${seq}${parsed.ext}`);
    while (await pathExistsAsync(archivedPath)) {
        seq += 1;
        archivedPath = path.join(parsed.dir, `${parsed.name}.${seq}${parsed.ext}`);
    }

    const bytes = liveBytes;
    try {
        await fs.promises.rename(liveFilePath, archivedPath);
    } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
            liveBytes = 0;
            return;
        }
        throw error;
    }
    liveBytes = 0;
    const archivedLine = loggerSelfRecord('info', 'log archived', { archivedPath, bytes });
    await fs.promises.appendFile(liveFilePath, `${archivedLine}\n`);
    liveBytes += Buffer.byteLength(archivedLine, 'utf8') + 1;
}

/**
 * 把一次落盘/归档失败暂存为补记候选。
 * @param error 文件系统异常。
 * @param failedLines 本次失败丢失的日志行数。
 */
function recordWriteFailure(error: unknown, failedLines = 1): void {
    pendingWriteFailure = pendingWriteFailure
        ? { error, count: pendingWriteFailure.count + failedLines }
        : { error, count: failedLines };
}

/**
 * 落盘恢复成功后补记此前累计的落盘失败（同步）。
 */
function flushPendingWriteFailureSync(): void {
    if (isFlushingWriteFailure || !pendingWriteFailure) {
        return;
    }
    const failure = pendingWriteFailure;
    pendingWriteFailure = null;
    isFlushingWriteFailure = true;
    try {
        const line = loggerSelfRecord('error', 'log write failed', {
            error: failure.error,
            failedCount: failure.count,
        });
        fs.appendFileSync(liveFilePath, `${line}\n`);
        liveBytes += Buffer.byteLength(line, 'utf8') + 1;
    } catch {
        pendingWriteFailure = failure;
    } finally {
        isFlushingWriteFailure = false;
    }
}

/**
 * 落盘恢复成功后补记此前累计的落盘失败（异步）。
 */
async function flushPendingWriteFailureAsync(): Promise<void> {
    if (isFlushingWriteFailure || !pendingWriteFailure) {
        return;
    }
    const failure = pendingWriteFailure;
    pendingWriteFailure = null;
    isFlushingWriteFailure = true;
    try {
        const line = loggerSelfRecord('error', 'log write failed', {
            error: failure.error,
            failedCount: failure.count,
        });
        await fs.promises.appendFile(liveFilePath, `${line}\n`);
        liveBytes += Buffer.byteLength(line, 'utf8') + 1;
    } catch {
        pendingWriteFailure = failure;
    } finally {
        isFlushingWriteFailure = false;
    }
}

/**
 * 清理待执行的定时异步刷盘计时器。
 */
function clearFlushTimer(): void {
    if (flushTimer !== null) {
        clearTimeout(flushTimer);
        flushTimer = null;
    }
}

/**
 * 同步写入一批日志行到当前主文件。
 */
function writeBatchSync(lines: string[], batchBytes: number): void {
    try {
        ensureLiveFileSync();
        if (liveBytes + batchBytes > LOG_FILE_MAX_BYTES) {
            refreshLiveFileSizeSync();
            if (liveBytes + batchBytes > LOG_FILE_MAX_BYTES) {
                rotateLiveFileSync();
            }
        }
        fs.appendFileSync(liveFilePath, `${lines.join('\n')}\n`);
        liveBytes += batchBytes;
    } catch (error) {
        recordWriteFailure(error, lines.length);
        return;
    }
    flushPendingWriteFailureSync();
}

/**
 * 异步写入一批日志行到当前主文件。
 */
async function writeBatchAsync(lines: string[], batchBytes: number): Promise<void> {
    try {
        await ensureLiveFileAsync();
        if (liveBytes + batchBytes > LOG_FILE_MAX_BYTES) {
            await refreshLiveFileSizeAsync();
            if (liveBytes + batchBytes > LOG_FILE_MAX_BYTES) {
                await rotateLiveFileAsync();
            }
        }
        await fs.promises.appendFile(liveFilePath, `${lines.join('\n')}\n`);
        liveBytes += batchBytes;
    } catch (error) {
        recordWriteFailure(error, lines.length);
        return;
    }
    await flushPendingWriteFailureAsync();
}

/**
 * 预约一次定时异步刷盘。
 */
function scheduleFlush(): void {
    if (flushTimer !== null || asyncFlushInFlight !== null || pendingLines.length === 0) {
        return;
    }
    flushTimer = setTimeout(() => {
        flushTimer = null;
        void triggerAsyncFlush();
    }, FLUSH_INTERVAL_MS);
    flushTimer.unref();
}

/**
 * 立即启动一次串行异步刷盘；若已有刷盘在途则复用其 Promise。
 */
function triggerAsyncFlush(): Promise<void> {
    if (asyncFlushInFlight !== null) {
        return asyncFlushInFlight;
    }
    clearFlushTimer();
    if (pendingLines.length === 0) {
        return Promise.resolve();
    }
    const lines = pendingLines;
    const batchBytes = pendingBytes;
    pendingLines = [];
    pendingBytes = 0;

    asyncFlushInFlight = writeBatchAsync(lines, batchBytes).finally(() => {
        asyncFlushInFlight = null;
        if (pendingLines.length > 0) {
            if (pendingLines.length >= FLUSH_BATCH_LINES || pendingBytes >= FLUSH_BATCH_BYTES) {
                void triggerAsyncFlush();
            } else {
                scheduleFlush();
            }
        }
    });
    return asyncFlushInFlight;
}

/**
 * 同步将当前内存缓冲队列全部刷出到磁盘。
 *
 * 用于 error 级别日志、未捕获异常兜底与 `before-quit` 退出收尾，确保关键证据不丢行。
 */
export function flushLogsSync(): void {
    clearFlushTimer();
    if (pendingLines.length === 0) {
        return;
    }
    const lines = pendingLines;
    const batchBytes = pendingBytes;
    pendingLines = [];
    pendingBytes = 0;
    writeBatchSync(lines, batchBytes);
}

/**
 * 异步刷出全部缓冲日志并等待在途异步写入完成。
 */
export async function flushLogs(): Promise<void> {
    while (pendingLines.length > 0 || asyncFlushInFlight !== null) {
        if (asyncFlushInFlight !== null) {
            await asyncFlushInFlight;
            continue;
        }
        await triggerAsyncFlush();
    }
}

/**
 * 将单行日志入队：error 级别同步落盘，其余级别走异步批量落盘。
 * @param line 单行 JSON。
 * @param immediateSync 是否需要立即同步落盘。
 */
function enqueueLineToFile(line: string, immediateSync: boolean): void {
    pendingLines.push(line);
    pendingBytes += Buffer.byteLength(line, 'utf8') + 1;

    if (immediateSync) {
        flushLogsSync();
        return;
    }
    if (pendingLines.length >= FLUSH_BATCH_LINES || pendingBytes >= FLUSH_BATCH_BYTES) {
        void triggerAsyncFlush();
        return;
    }
    scheduleFlush();
}

// 终端管道关闭后不再发起新的输出写入。
let isDevelopmentConsoleAvailable = true;

/**
 * 判断终端输出管道是否已被开发服务器关闭。
 * @param error 写入 stdout 或 stderr 时抛出的错误。
 * @returns 管道关闭导致的 EIO、EPIPE 或已销毁流错误时返回 true。
 */
function isBrokenConsolePipeError(error: unknown): boolean {
    if (!(error instanceof Error)) {
        return false;
    }

    return error.name === 'Error'
        && ('code' in error)
        && (error.code === 'EIO' || error.code === 'EPIPE' || error.code === 'ERR_STREAM_DESTROYED');
}

/**
 * 处理开发终端输出流错误。
 * @param error stdout 或 stderr 发出的异步错误。
 * @throws 非终端断开导致的错误，避免掩盖真正的运行时问题。
 */
function handleDevelopmentConsoleStreamError(error: Error): void {
    if (isBrokenConsolePipeError(error)) {
        isDevelopmentConsoleAvailable = false;
        return;
    }

    throw error;
}

/**
 * 将结构化日志压缩为适合开发控制台阅读的单行文本。
 * @param record 已规范化的日志记录。
 * @returns 控制台输出用的单行文本。
 */
function formatConsoleLine(record: JsonLogRecord): string {
    const date = new Date(record.timestamp);
    const time = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}:${String(date.getSeconds()).padStart(2, '0')}`;
    const levelText = record.level.toUpperCase().padEnd(5, ' ');
    const context = record.data === undefined ? '' : ` ${JSON.stringify(record.data)}`;
    const line = `${time} ${levelText} [${record.process}/${record.module}] ${record.message}${context}`;
    return `${line.slice(0, 1200)}${line.length > 1200 ? '…' : ''}`;
}

/**
 * 将日志记录写入开发终端。
 *
 * 开发服务器终止时，Electron 主进程可能仍在处理任务取消日志，而 Forge 已关闭
 * stdout/stderr 对应的管道，因此管道断开后停止控制台输出；文件落盘不受影响。
 * @param record 已规范化的日志记录。
 */
function writeToDevelopmentConsole(record: JsonLogRecord): void {
    if (!isDevelopmentConsoleAvailable) {
        return;
    }

    const stream = record.level === 'error' || record.level === 'warn' ? process.stderr : process.stdout;
    stream.write(`${formatConsoleLine(record)}\n`, () => undefined);
}

if (isDevelopmentMode()) {
    process.stdout.on('error', handleDevelopmentConsoleStreamError);
    process.stderr.on('error', handleDevelopmentConsoleStreamError);
}

/**
 * 输出一条日志记录：文件落盘是主证据面，先写文件；控制台仅作开发辅助。
 * @param record 已规范化的日志记录。
 */
function emitRecord(record: JsonLogRecord): void {
    enqueueLineToFile(JSON.stringify(record), record.level === 'error');

    const shouldPrint = isDevelopmentMode() || record.level === 'warn' || record.level === 'error';
    if (shouldPrint) {
        try {
            writeToDevelopmentConsole(record);
        } catch {
            // 控制台输出异常不影响文件证据，已在落盘失败路径中另行处理。
        }
    }
}

const levelOrder: Record<SimpleLevel, number> = {
    debug: 20,
    info: 30,
    warn: 40,
    error: 50,
};

/**
 * 将环境变量中的日志级别解析为受支持值。
 * @param level 候选日志级别。
 * @returns 合法级别；无法识别时返回 null。
 */
function normalizeLevel(level: string | undefined): SimpleLevel | null {
    if (level === 'debug' || level === 'info' || level === 'warn' || level === 'error') {
        return level;
    }
    return null;
}

/**
 * 获取当前运行模式对应的默认日志级别。
 * @returns 配置值，或开发环境 debug、生产环境 info。
 */
function defaultLevel(): SimpleLevel {
    const envLevel = normalizeLevel(process.env.DP_LOG_LEVEL);
    if (envLevel) {
        return envLevel;
    }
    return isDevelopmentMode() ? 'debug' : 'info';
}

let CURRENT_LEVEL: SimpleLevel = defaultLevel();

/**
 * 动态调整 main 进程日志级别。
 * @param level 新的最低日志级别。
 */
export function setLogLevel(level: SimpleLevel): void {
    CURRENT_LEVEL = level;
}

/**
 * 判断指定级别是否达到当前输出阈值。
 * @param level 待判断日志级别。
 * @returns 应输出时返回 true。
 */
function shouldLog(level: SimpleLevel): boolean {
    return levelOrder[level] >= levelOrder[CURRENT_LEVEL];
}

/**
 * 将任意值转换为可 JSON 序列化、已脱敏且有界的结构。
 * @param value 原始日志数据。
 * @param depth 当前递归深度。
 * @param seen 已访问对象集合，用于识别循环引用。
 * @returns 可安全写入日志的值。
 */
function sanitizeValue(value: unknown, depth = 0, seen = new WeakSet<object>()): unknown {
    if (value === null || value === undefined || typeof value === 'boolean') {
        return value;
    }
    if (typeof value === 'number') {
        return Number.isFinite(value) ? value : String(value);
    }
    if (typeof value === 'string') {
        const masked = maskSensitiveValues(value);
        return masked.length > MAX_STRING_LENGTH ? `${masked.slice(0, MAX_STRING_LENGTH)}…` : masked;
    }
    if (typeof value === 'bigint') {
        return value.toString();
    }
    if (typeof value === 'function' || typeof value === 'symbol') {
        return String(value);
    }
    if (value instanceof Date) {
        return value.toISOString();
    }
    if (depth >= MAX_DATA_DEPTH) {
        return '[MaxDepth]';
    }
    if (value instanceof Error) {
        if (seen.has(value)) {
            return '[Circular Error]';
        }
        seen.add(value);
        // AI SDK 等第三方错误把上游 HTTP 状态与响应体放在自有属性上，
        // 白名单外的关键归因证据，不存在时保持字段缺省。
        const enriched = value as Error & { statusCode?: unknown; responseBody?: unknown };
        return {
            name: value.name,
            message: sanitizeValue(value.message, depth + 1, seen),
            stack: sanitizeValue(value.stack, depth + 1, seen),
            cause: sanitizeValue(value.cause, depth + 1, seen),
            ...(enriched.statusCode !== undefined && { statusCode: sanitizeValue(enriched.statusCode, depth + 1, seen) }),
            ...(enriched.responseBody !== undefined && { responseBody: sanitizeValue(enriched.responseBody, depth + 1, seen) }),
        };
    }
    if (typeof value !== 'object') {
        return String(value);
    }
    if (seen.has(value)) {
        return '[Circular]';
    }
    seen.add(value);

    if (Array.isArray(value)) {
        const items = value.slice(0, MAX_ARRAY_ITEMS).map((item) => sanitizeValue(item, depth + 1, seen));
        if (value.length > MAX_ARRAY_ITEMS) {
            items.push(`[Truncated ${value.length - MAX_ARRAY_ITEMS} items]`);
        }
        return items;
    }

    try {
        const entries = Object.entries(value as Record<string, unknown>);
        const output: Record<string, unknown> = {};
        for (const [key, item] of entries.slice(0, MAX_OBJECT_KEYS)) {
            output[key] = isSensitiveKey(key) ? '***' : sanitizeValue(item, depth + 1, seen);
        }
        if (entries.length > MAX_OBJECT_KEYS) {
            output.__truncatedKeys = entries.length - MAX_OBJECT_KEYS;
        }
        return output;
    } catch {
        return '[Unserializable]';
    }
}

/**
 * 将跨进程事件转换为稳定的 JSON 日志结构。
 * @param event 原始日志事件。
 * @returns 已规范化的日志记录。
 */
function createRecord(event: SimpleEvent): JsonLogRecord {
    const record: JsonLogRecord = {
        schemaVersion: 1,
        appVersion: app.getVersion(),
        runId: RUN_ID,
        pid: process.pid,
        timestamp: event.ts || new Date().toISOString(),
        level: event.level,
        process: event.process,
        module: event.module,
        message: maskSensitiveValues(event.msg),
    };
    if (isTraceId(event.traceId)) {
        record.traceId = event.traceId;
    }
    if (event.data !== undefined) {
        record.data = sanitizeValue(event.data);
    }
    return record;
}

/**
 * 将日志事件落盘。
 * @param event 原始日志事件；调用方需提供明确的进程、模块和级别。
 */
export function writeEvent(event: SimpleEvent): void {
    if (!shouldLog(event.level)) {
        return;
    }

    emitRecord(createRecord(event));
}

/**
 * 在 main 进程创建并写入日志事件。
 * @param moduleName 日志模块名。
 * @param level 日志级别。
 * @param msg 事件描述。
 * @param data 可选结构化上下文。
 */
function logAt(moduleName: string, level: SimpleLevel, msg: string, data?: unknown): void {
    writeEvent({
        ts: new Date().toISOString(),
        level,
        process: 'main',
        module: moduleName,
        msg,
        data,
        traceId: getCurrentTraceId(),
    });
}

/**
 * 创建指定模块的 main 进程日志器。
 * @param moduleName 稳定模块名。
 * @returns 可复用日志器；trace ID 由当前异步上下文自动附带。
 */
function createLogger(moduleName: string): MainLogger {
    return {
        debug: (msg, data) => logAt(moduleName, 'debug', msg, data),
        info: (msg, data) => logAt(moduleName, 'info', msg, data),
        warn: (msg, data) => logAt(moduleName, 'warn', msg, data),
        error: (msg, data) => logAt(moduleName, 'error', msg, data),
        isLevelEnabled: (level) => shouldLog(level),
    };
}

/**
 * 获取指定模块的 main 进程日志器。
 * @param moduleName 稳定模块名。
 * @returns 可复用日志器；默认自动读取当前 trace 上下文。
 */
export function getMainLogger(moduleName: string): MainLogger {
    return createLogger(moduleName);
}

let uncaughtLoggingStarted = false;

/**
 * 注册 main 进程未捕获异常与未处理拒绝的落盘兜底。
 *
 * 这些异常不经过任何业务日志点，不接住就永远消失；与 electron 进程事件看门狗互补：
 * 看门狗管"进程级死亡"，这里管"JS 层未处理异常"。
 *
 * **注意：注册监听器本身会改变进程行为。** Node 的默认语义是「未捕获异常打印堆栈后退出」，
 * 一旦存在 `uncaughtException` 监听器，进程会带着可能已损坏的状态继续运行。
 * 这是一个有意的取舍：桌面应用直接退出对用户是"闪退且无提示"，比留在界面上更糟；
 * 因此这里明确选择「记录 + 保活」，并在日志里标注这是被接住的异常，
 * 排障时不要把它当成正常路径。
 *
 * 幂等：重复调用不会重复注册监听。
 */
export function startUncaughtErrorLogging(): void {
    if (uncaughtLoggingStarted) {
        return;
    }
    uncaughtLoggingStarted = true;

    process.on('uncaughtException', (error) => {
        // 显式标注：进程被保留下来了，这个异常没有走 Node 的默认退出路径。
        getMainLogger('MainUncaught').error('main uncaught exception (process kept alive)', { error });
        flushLogsSync();
    });
    process.on('unhandledRejection', (reason) => {
        getMainLogger('MainUncaught').error('main unhandled rejection (process kept alive)', { reason });
        flushLogsSync();
    });
}

/** 受管日志文件的磁盘条目快照。 */
interface LogFileEntry {
    /** 绝对路径。 */
    fullPath: string;
    /** 文件字节数。 */
    size: number;
    /** 最后修改时间（毫秒）。 */
    mtimeMs: number;
}

/**
 * 列出目录下所有受管日志文件。
 * @returns 按文件名正则筛选后的文件条目。
 */
function listManagedLogFiles(): LogFileEntry[] {
    return fs.readdirSync(logPath)
        .filter((file) => LOG_FILE_PATTERN.test(file))
        .map((file) => {
            const fullPath = path.join(logPath, file);
            const fileStat = fs.statSync(fullPath);
            return { fullPath, size: fileStat.size, mtimeMs: fileStat.mtimeMs };
        });
}

/**
 * 删除超过保留期或超出目录容量预算的日志文件。
 *
 * 行为说明：
 * - 超过 `days` 的文件先删，当天正在写入的主文件即使过期也保留，避免与写入路径争抢同一文件；
 * - 剩余文件总大小仍超过 `budgetBytes` 时，按修改时间升序删除最旧的归档直到回到预算内；
 * - 当天主文件不参与预算裁剪，因此预算是"归档总量 + 主文件"的软上限。
 * @param days 保留天数。
 * @param budgetBytes 日志目录总容量预算（字节）。
 */
export function pruneOldLogs(days = LOG_RETENTION_DAYS, budgetBytes = LOG_DIR_BUDGET_BYTES): void {
    const keepMs = days * 24 * 60 * 60 * 1000;
    const now = Date.now();
    const liveFile = todayFile();

    try {
        let totalBytes = 0;
        const retained: LogFileEntry[] = [];

        listManagedLogFiles().forEach((entry) => {
            const expired = now - entry.mtimeMs > keepMs;
            if (expired && entry.fullPath !== liveFile) {
                fs.unlinkSync(entry.fullPath);
                return;
            }
            totalBytes += entry.size;
            retained.push(entry);
        });

        if (totalBytes <= budgetBytes) {
            return;
        }

        const archivable = retained
            .filter((entry) => entry.fullPath !== liveFile)
            .sort((a, b) => a.mtimeMs - b.mtimeMs);

        for (const entry of archivable) {
            if (totalBytes <= budgetBytes) {
                break;
            }
            fs.unlinkSync(entry.fullPath);
            totalBytes -= entry.size;
        }
    } catch (error) {
        getMainLogger('logger-prune').error('prune old logs failed', { error });
    }
}
