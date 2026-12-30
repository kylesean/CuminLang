import { ChildProcess, spawn } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { StringDecoder } from 'node:string_decoder';
import { injectable } from 'inversify';
import { getRuntimeResourcePath } from '@/backend/utils/runtimeEnv';
import { getMainLogger } from '@/backend/infrastructure/logger';
import { trackActiveChildProcess } from '@/backend/infrastructure/system/ActiveChildProcessRegistry';
import { CancelByUserError } from '@/backend/utils/errors/errors';
import { LOG_TAIL_LINES, tailLines } from '@/backend/utils/output-tail';
import type {
    SpeechRecognitionResult,
    SpeechRecognitionToken,
} from '@/backend/services/gateways/media/SpeechRecognitionGateway';
import { ASR_ERROR_NO_RECOGNIZED_TEXT, ASR_ERROR_NO_TOKEN_TIMELINE } from '@/common/constants/asr-errors';

/** token 调试行的时间单位为 10ms，除以该常数得到秒。 */
const TOKEN_TIME_UNIT_MS = 100;
const DEFAULT_BATCH_NUM_THREADS = 4;
const TOKEN_LINE_PATTERN = /^\s*\[\s*\d+\]\s+.*?\bt0=\s*(-?\d+)\s+t1=\s*(-?\d+)\s+word_start=(?:true|false)\s+"(.*)"$/;
const PROCESSING_FILE_LINE_PATTERN = /^Processing file:/;
const SEGMENT_LINE_PATTERN = /^\s*Segment\s+\d+:\s+\[\s*-?\d+\s*->\s*-?\d+\s*\]\s+"(.*)"\s*$/;

/**
 * stdout / stderr 内存缓冲字符上限（保留尾部）。
 *
 * 30s 识别分片的正常输出仅数十 KB；加上上限防止异常驱动/日志刷屏导致主进程内存无界增长。
 */
export const WHISPER_MAX_STDOUT_CHARS = 1024 * 1024;
export const WHISPER_MAX_STDERR_CHARS = 4 * 1024 * 1024;
/** 批量推理时 stderr 字符缓冲硬封顶，兼顾多文件完整时间轴与进程内存安全。 */
export const WHISPER_MAX_BATCH_STDERR_CHARS = 32 * 1024 * 1024;

/** 将新输出块追加到有界尾部缓冲中，超限时丢弃最旧的前缀。 */
export function appendBoundedTail(current: string, chunk: string, maxChars: number): string {
    if (!chunk) return current;
    if (chunk.length >= maxChars) {
        return chunk.slice(chunk.length - maxChars);
    }
    const combined = current + chunk;
    return combined.length <= maxChars ? combined : combined.slice(combined.length - maxChars);
}

/** stderr 中标记"无核显、静默回退 CPU"的行前缀（输出契约随二进制版本固定）。 */
const GPU_FALLBACK_MARKERS = [
    // 设备枚举不到任何 GPU：parakeet_backend_init_gpu 直接返回空
    'parakeet_backend_init_gpu: no GPU found',
    // 找到 GPU 设备但初始化失败：同样回退 CPU 继续
    'parakeet_backend_init_gpu: failed to initialize',
] as const;

/**
 * 检测本次识别是否发生了"无核显、静默回退 CPU"。
 *
 * whisper.cpp 在枚举不到 Vulkan 设备或设备初始化失败时不报错，
 * 而是回退 CPU 继续识别（exit 0、结果正确、仅速度慢）。为保留
 * "生成慢"类反馈的日志可归因性，在识别成功后按固定标记识别该场景。
 *
 * @param stderr CLI 标准错误全量文本。
 * @returns true 表示本次实际运行在 CPU 模式。
 */
export function detectGpuFallback(stderr: string): boolean {
    return GPU_FALLBACK_MARKERS.some((marker) => stderr.includes(marker));
}

/** Windows 随包运行库清单：与 release.yml / scripts/download.mjs 的打包契约一致，改随包清单要同步这里。 */
const WINDOWS_RUNTIME_DLLS = ['vulkan-1.dll', 'vcomp140.dll'] as const;

/**
 * Windows NTSTATUS 异常退出码（8 位十六进制小写）→ 可读原因。
 * parakeet-cli 在加载期失败时 stderr 为空，用户与日志能看到的只有裸退出码，必须翻译。
 */
const NTSTATUS_EXIT_REASONS: Record<string, string> = {
    'c0000135': '缺少必需的 DLL（进程在加载期被系统终止）',
    'c000007b': '映像格式错误（DLL 与系统架构不匹配或文件损坏）',
    'c0000142': 'DLL 初始化失败',
    'c000001d': '执行了非法指令（二进制损坏或 CPU 不支持）',
    'c0000005': '内存访问冲突（程序内部错误）',
};

/** "找不到 DLL"类退出码：对它进一步探测引擎目录，指名报出缺失的随包文件。 */
const DLL_NOT_FOUND_EXIT_CODE = 'c0000135';

/**
 * 把异常退出码翻译成可读原因与修复指引（Windows NTSTATUS 专用）。
 *
 * parakeet-cli 在加载期失败（如随包 DLL 被清理或损坏）时 stderr 为空，
 * 只剩裸退出码可读；对"找不到 DLL"类退出码探测引擎目录，指名报出缺失的
 * 随包文件。按"显式报错、不静默兜底"的约定只给修复指引，不自动补件。
 *
 * @param code 子进程退出码；Windows 上可能以无符号（3221225781）或有符号（-1073741515）出现。
 * @param engineDir parakeet-cli 所在目录（随包 DLL 的落地位置）。
 * @returns 可读诊断文本；非 NTSTATUS 退出码时返回 null，不猜测原因。
 */
export function describeAbnormalExit(code: number | null, engineDir: string): string | null {
    if (code === null) return null;
    const hex = (code >>> 0).toString(16).padStart(8, '0');
    const reason = NTSTATUS_EXIT_REASONS[hex];
    if (!reason) return null;
    const parts = [`0x${hex.toUpperCase()} ${reason}`];
    if (hex === DLL_NOT_FOUND_EXIT_CODE) {
        const missing = WINDOWS_RUNTIME_DLLS.filter((name) => !fs.existsSync(path.join(engineDir, name)));
        parts.push(
            missing.length > 0
                ? `引擎目录缺少 ${missing.join('、')}，可能被杀毒软件清理或安装不完整`
                : '引擎目录里应用自带的运行库文件齐全，可能是文件损坏或被安全软件拦截'
        );
        parts.push('请重新安装应用');
    }
    return parts.join('；');
}

/**
 * whisper.cpp CLI 单次执行请求。
 */
export interface WhisperCppRunRequest {
    /** 模型 GGUF 文件绝对路径。 */
    modelPath: string;
    /** 待识别音频路径（16k 单声道 WAV）。 */
    audioPath: string;
    /** 推理线程数；核显模式下影响很小，CPU 模式下 4 为实测最优。 */
    numThreads: number;
    /** 所属后台任务身份标识。 */
    job?: string;
    /** 禁用 Vulkan（GGML_VK_DISABLE=1），强制 CPU 推理；用于 GPU 崩溃后的重试。 */
    disableGpu?: boolean;
    /** 取消判定；返回 true 时立即终止识别。 */
    isCancelled?: () => boolean;
    /** 识别进程存活期间的心跳回调。 */
    onHeartbeat?: () => void;
}

/**
 * whisper.cpp CLI 单进程批量执行请求。
 */
export interface WhisperCppBatchRunRequest {
    /** 按顺序排列的待识别音频路径（16k 单声道 WAV）。 */
    audioPaths: string[];
    /** 模型 GGUF 文件绝对路径。 */
    modelPath: string;
    /** 推理线程数；缺省为 4（CPU 模式实测最优）。 */
    numThreads?: number;
    /** 禁用 Vulkan（GGML_VK_DISABLE=1），强制 CPU 推理；用于 GPU 崩溃后的重试。 */
    disableGpu?: boolean;
    /** 所属后台任务身份标识。 */
    job?: string;
    /** 取消判定；返回 true 时立即终止识别。 */
    isCancelled?: () => boolean;
    /** 识别进程存活期间的心跳回调。 */
    onHeartbeat?: () => void;
    /** 批内文件推进回调（已完成文件数与批内总文件数）。 */
    onFileProgress?: (completed: number, total: number) => void;
}

/**
 * whisper.cpp CLI 的结构化识别输出。
 */
export interface WhisperCppOutput {
    /** 完整识别文本。 */
    text: string;
    /** 子词时间轴，start/end 单位为秒。 */
    tokens: SpeechRecognitionToken[];
}

function parseWhisperCppTokens(stderrSection: string): SpeechRecognitionToken[] {
    const tokens: SpeechRecognitionToken[] = [];
    for (const line of stderrSection.split(/\r?\n/)) {
        const match = TOKEN_LINE_PATTERN.exec(line);
        if (!match) continue;
        const startMs = Number(match[1]);
        const endMs = Number(match[2]);
        if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || startMs < 0 || endMs < startMs) {
            throw new Error(`whisper.cpp 返回了非法时间戳：${line.trim()}`);
        }
        const tokenText = match[3].replace(/▁/g, ' ');
        if (!tokenText.trim()) {
            // 模型会把句间/词间的空格单独输出为只含 "▁" 的 token（TDT 模型正常现象），
            // 它不携带词文本，只占位时间轴；直接跳过，不能视为数据损坏。
            continue;
        }
        tokens.push({ text: tokenText, start: startMs / TOKEN_TIME_UNIT_MS, end: endMs / TOKEN_TIME_UNIT_MS });
    }
    for (let i = 1; i < tokens.length; i++) {
        if (tokens[i].start < tokens[i - 1].start) {
            throw new Error('whisper.cpp 返回的 token 时间轴不是单调递增的');
        }
    }
    return tokens;
}

/**
 * 从混合日志中解析 whisper.cpp parakeet-cli 的识别结果。
 *
 * 输出契约（随二进制版本固定）：
 * - stdout 为整段识别文本；
 * - stderr 混有初始化日志、`Segment N: [...]` 汇总行与逐 token 调试行，
 *   token 行形如 `  [ 0] id= 1976 frame=  3 ... t0=  24 t1=  56 word_start=true "▁And"`；
 * - t0/t1 为 10ms 单位的时间戳。
 *
 * @param stdout CLI 标准输出（识别文本）。
 * @param stderr CLI 标准错误（含 token 时间轴调试行）。
 * @returns 严格校验后的识别结果；文本与时间轴缺失或非法时抛错，不做静默兜底。
 */
export function parseWhisperCppOutput(stdout: string, stderr: string): WhisperCppOutput {
    const text = stdout.trim();
    if (!text) {
        throw new Error(`whisper.cpp ${ASR_ERROR_NO_RECOGNIZED_TEXT}：${stderr.slice(-2000)}`);
    }
    const tokens = parseWhisperCppTokens(stderr);
    if (tokens.length === 0) {
        throw new Error(`whisper.cpp ${ASR_ERROR_NO_TOKEN_TIMELINE}：${stderr.slice(-2000)}`);
    }
    return { text, tokens };
}

/**
 * 解析 `parakeet-cli [options] file0 file1 ...` 多文件模式的 stderr 输出。
 *
 * 每个文件在 stderr 中均以 `Processing file: <path>` 开头，紧跟该文件的 `Segments (N):`、
 * `Segment k: [...] "..."` 与逐 token 调试行。纯静音分片不含任何非空 Segment 与 token，
 * 解析为空结果 `{ text: '', tokens: [] }` 而不中断整批。
 *
 * @param stderr CLI 批量执行标准错误文本。
 * @param expectedCount 预期处理的文件数量。
 * @returns 与输入文件一一对应的识别结果数组；段数不匹配或单段非法时抛错。
 */
export function parseWhisperCppBatchOutput(stderr: string, expectedCount: number): SpeechRecognitionResult[] {
    if (!Number.isInteger(expectedCount) || expectedCount < 0) {
        throw new Error(`whisper.cpp 批量识别预期文件数非法：${expectedCount}`);
    }
    if (expectedCount === 0) {
        return [];
    }

    const sections: string[] = [];
    let currentLines: string[] | null = null;
    for (const line of stderr.split(/\r?\n/)) {
        if (PROCESSING_FILE_LINE_PATTERN.test(line)) {
            if (currentLines !== null) {
                sections.push(currentLines.join('\n'));
            }
            currentLines = [line];
        } else if (currentLines !== null) {
            currentLines.push(line);
        }
    }
    if (currentLines !== null) {
        sections.push(currentLines.join('\n'));
    }

    if (sections.length !== expectedCount) {
        throw new Error(
            `whisper.cpp 批量识别输出段数不匹配：预期 ${expectedCount} 个文件，实际解析到 ${sections.length} 段；${stderr.slice(-2000)}`,
        );
    }

    return sections.map((section) => {
        const segmentTexts: string[] = [];
        for (const line of section.split(/\r?\n/)) {
            const match = SEGMENT_LINE_PATTERN.exec(line);
            if (match) {
                const segmentText = match[1].trim();
                if (segmentText) {
                    segmentTexts.push(segmentText);
                }
            }
        }
        if (segmentTexts.length > 0) {
            return parseWhisperCppOutput(segmentTexts.join(' '), section);
        }
        const tokens = parseWhisperCppTokens(section);
        if (tokens.length === 0) {
            // 批量推理中纯静音分片不会产生 Segment 与 token，返回空结果避免中断整批。
            return { text: '', tokens: [] };
        }
        const derivedText = tokens.map((token) => token.text).join('').trim();
        return parseWhisperCppOutput(derivedText, section);
    });
}

/**
 * whisper.cpp 异常退出错误：携带退出码与终止信号，供网关区分
 * 「GPU 崩溃」（可禁用 Vulkan 重试）与「确定性失败」（重跑必然失败，直接抛出）。
 */
export class WhisperCppAbnormalExitError extends Error {
    constructor(
        message: string,
        /** 进程退出码；被信号终止时为 null。Windows 上为 NTSTATUS 数值（如 3221225477）。 */
        public readonly exitCode: number | null,
        /** 终止信号；按退出码正常结束时为 null。 */
        public readonly signal: NodeJS.Signals | null,
    ) {
        super(message);
    }
}

/**
 * 管理 whisper.cpp parakeet-cli 的路径解析、执行与取消。
 */
@injectable()
export class WhisperCppCli {
    private readonly logger = getMainLogger('WhisperCpp');

    /**
     * 按 job 归属登记的活跃识别进程。后台转录与跟读练习可能并发各跑一个
     * parakeet-cli，单槽引用会让「取消转录」误杀练习进程，必须按 job 隔离。
     */
    private readonly activeProcesses = new Map<string, Set<ChildProcess>>();

    /**
     * 解析当前平台随应用分发的 parakeet-cli 可执行文件。
     * @returns 可执行文件绝对路径。
     */
    public resolveExecutablePath(): string {
        const platformDir = process.platform === 'darwin' ? 'darwin' : process.platform === 'win32' ? 'win32' : 'linux';
        const archDir = process.arch === 'arm64' ? 'arm64' : 'x64';
        const executableName = process.platform === 'win32' ? 'parakeet-cli.exe' : 'parakeet-cli';
        const executablePath = getRuntimeResourcePath('lib', 'whisper-cpp', archDir, platformDir, executableName);
        if (!fs.existsSync(executablePath)) {
            throw new Error(`whisper.cpp 可执行文件不存在：${executablePath}`);
        }
        return executablePath;
    }

    /**
     * 执行一次离线识别并解析结构化输出。
     * @param request 模型路径、音频路径、线程数与任务生命周期回调。
     * @returns 识别文本与子词时间轴。
     */
    public async run(request: WhisperCppRunRequest): Promise<WhisperCppOutput> {
        const { stdout, stderr, pid } = await this.spawnAndCollect({
            args: [
                '-m', request.modelPath,
                '-f', request.audioPath,
                '-t', String(request.numThreads),
                '--print-segments',
            ],
            maxStderrChars: WHISPER_MAX_STDERR_CHARS,
            disableGpu: request.disableGpu,
            job: request.job,
            isCancelled: request.isCancelled,
            onHeartbeat: request.onHeartbeat,
            logMeta: {
                audioPath: request.audioPath,
                modelPath: request.modelPath,
                disableGpu: request.disableGpu ?? false,
            },
        });
        try {
            return parseWhisperCppOutput(stdout, stderr);
        } catch (error) {
            this.logger.error('whisper.cpp output rejected', {
                job: request.job,
                pid,
                error,
                stderrTail: tailLines(stderr, LOG_TAIL_LINES),
            });
            throw error;
        }
    }

    /**
     * 在单进程内连续识别一批音频文件，仅支付一次模型加载与 GPU 上下文初始化开销。
     * @param options 批量音频路径、模型路径与取消/进度回调。
     * @returns 与 `audioPaths` 一一对应的结构化识别结果。
     */
    public async runBatch(options: WhisperCppBatchRunRequest): Promise<SpeechRecognitionResult[]> {
        if (options.isCancelled?.()) {
            throw new CancelByUserError('Transcription cancelled by user');
        }
        if (options.audioPaths.length === 0) {
            return [];
        }
        const totalFiles = options.audioPaths.length;
        const maxStderrChars = Math.min(
            WHISPER_MAX_BATCH_STDERR_CHARS,
            Math.max(WHISPER_MAX_STDERR_CHARS, totalFiles * 2 * 1024 * 1024),
        );
        let pendingLine = '';
        let seenFiles = 0;
        const scanStderrLines = (chunk: string, flush = false): void => {
            if (!chunk && !flush) return;
            pendingLine += chunk;
            const lines = pendingLine.split(/\r?\n/);
            pendingLine = flush ? '' : (lines.pop() ?? '');
            for (const line of lines) {
                if (PROCESSING_FILE_LINE_PATTERN.test(line)) {
                    seenFiles += 1;
                    // 第 k 次出现 Processing file 表示前 k-1 个文件已推理结束（首个文件开始时为 0）。
                    const completed = Math.min(Math.max(seenFiles - 1, 0), totalFiles);
                    if (!options.isCancelled?.()) {
                        options.onFileProgress?.(completed, totalFiles);
                    }
                }
            }
        };

        const { stderr, pid } = await this.spawnAndCollect({
            args: [
                '-m', options.modelPath,
                '-t', String(options.numThreads ?? DEFAULT_BATCH_NUM_THREADS),
                '--print-segments',
                ...options.audioPaths,
            ],
            maxStderrChars,
            disableGpu: options.disableGpu,
            job: options.job,
            isCancelled: options.isCancelled,
            onHeartbeat: options.onHeartbeat,
            onStderrChunk: (chunk) => scanStderrLines(chunk, false),
            logMeta: {
                batchSize: totalFiles,
                modelPath: options.modelPath,
                disableGpu: options.disableGpu ?? false,
            },
        });
        scanStderrLines('', true);

        try {
            const results = parseWhisperCppBatchOutput(stderr, totalFiles);
            if (!options.isCancelled?.()) {
                options.onFileProgress?.(totalFiles, totalFiles);
            }
            return results;
        } catch (error) {
            this.logger.error('whisper.cpp batch output rejected', {
                job: options.job,
                pid,
                batchSize: totalFiles,
                error,
                stderrTail: tailLines(stderr, LOG_TAIL_LINES),
            });
            throw error;
        }
    }

    private async spawnAndCollect(options: {
        args: string[];
        maxStderrChars: number;
        disableGpu?: boolean;
        job?: string;
        isCancelled?: () => boolean;
        onHeartbeat?: () => void;
        onStderrChunk?: (chunk: string) => void;
        logMeta: Record<string, unknown>;
    }): Promise<{ stdout: string; stderr: string; pid: number | undefined }> {
        if (options.isCancelled?.()) {
            throw new CancelByUserError('Transcription cancelled by user');
        }
        const executablePath = this.resolveExecutablePath();
        let runningChild: ChildProcess | null = null;
        const processKey = options.job ?? '';

        try {
            return await new Promise<{ stdout: string; stderr: string; pid: number | undefined }>((resolve, reject) => {
                const child = spawn(executablePath, options.args, {
                    cwd: path.dirname(executablePath),
                    stdio: ['ignore', 'pipe', 'pipe'],
                    windowsHide: true,
                    // GPU 崩溃后的 CPU 重试路径：禁用 Vulkan 后二进制走"枚举不到设备 → 静默回退 CPU"既有路径
                    ...(options.disableGpu ? { env: { ...process.env, GGML_VK_DISABLE: '1' } } : {}),
                });
                runningChild = child;
                trackActiveChildProcess(child);
                const procSet = this.activeProcesses.get(processKey) ?? new Set<ChildProcess>();
                procSet.add(child);
                this.activeProcesses.set(processKey, procSet);
                this.logger.info('spawned whisper.cpp parakeet-cli', {
                    job: options.job,
                    pid: child.pid,
                    ...options.logMeta,
                });
                // stdout 需整体拼接识别文本；stderr 含 token 时间轴调试行，加有界尾部上限防止异常刷屏导致内存无界增长；
                // GPU 回退标记用滚动窗口流式检测，既避免头部被裁后丢失，也避免大 stderr 反复全量扫描。
                const stdoutDecoder = new StringDecoder('utf8');
                const stderrDecoder = new StringDecoder('utf8');
                let stdout = '';
                let stderr = '';
                let gpuFallbackDetected = false;
                let gpuProbeTail = '';
                const probeGpuFallback = (chunk: string): void => {
                    if (gpuFallbackDetected || !chunk) return;
                    const windowText = gpuProbeTail + chunk;
                    if (detectGpuFallback(windowText)) {
                        gpuFallbackDetected = true;
                        gpuProbeTail = '';
                        return;
                    }
                    gpuProbeTail = windowText.slice(-128);
                };
                child.stdout.on('data', (chunk: Buffer | string) => {
                    const text = typeof chunk === 'string' ? chunk : stdoutDecoder.write(chunk);
                    stdout = appendBoundedTail(stdout, text, WHISPER_MAX_STDOUT_CHARS);
                });
                child.stderr.on('data', (chunk: Buffer | string) => {
                    const text = typeof chunk === 'string' ? chunk : stderrDecoder.write(chunk);
                    stderr = appendBoundedTail(stderr, text, options.maxStderrChars);
                    probeGpuFallback(text);
                    options.onStderrChunk?.(text);
                });
                const heartbeat = setInterval(() => {
                    if (!options.isCancelled?.()) options.onHeartbeat?.();
                }, 4000);

                child.on('error', (error) => {
                    // spawn 失败时 close 可能不触发，这里也要清理心跳，避免定时器空转泄漏。
                    clearInterval(heartbeat);
                    this.logger.error('whisper.cpp spawn failed', { job: options.job, pid: child.pid, error });
                    reject(error);
                });
                child.on('close', (code, signal) => {
                    clearInterval(heartbeat);
                    stdout = appendBoundedTail(stdout, stdoutDecoder.end(), WHISPER_MAX_STDOUT_CHARS);
                    const stderrEnd = stderrDecoder.end();
                    stderr = appendBoundedTail(stderr, stderrEnd, options.maxStderrChars);
                    probeGpuFallback(stderrEnd);
                    if (stderrEnd) {
                        options.onStderrChunk?.(stderrEnd);
                    }
                    if (options.isCancelled?.()) {
                        this.logger.warn('whisper.cpp cancelled', { job: options.job, pid: child.pid, exitCode: code, signal });
                        reject(new CancelByUserError('Transcription cancelled by user'));
                        return;
                    }
                    if (code !== 0) {
                        const exitReason = signal ? `被信号 ${signal} 终止` : `退出码 ${code}`;
                        // 加载期失败（如缺 DLL）时 stderr 为空，翻译后的原因让这条日志自身可读。
                        const diagnosis = describeAbnormalExit(code, path.dirname(executablePath));
                        this.logger.error('whisper.cpp exited abnormally', {
                            job: options.job,
                            pid: child.pid,
                            exitCode: code,
                            signal,
                            ...(diagnosis !== null && { hint: diagnosis }),
                            // 尾部行数组入日志，避免整段文本被单字段长度上限截掉关键原因。
                            stderrTail: tailLines(stderr, LOG_TAIL_LINES),
                            stdoutTail: tailLines(stdout, LOG_TAIL_LINES),
                        });
                        // 诊断放在 stderr 之前：加载期失败时 stderr 为空，它是唯一可读的原因线索。
                        const stderrText = stderr.slice(-2000).trim();
                        const details = [diagnosis, stderrText].filter(Boolean).join('；');
                        reject(new WhisperCppAbnormalExitError(
                            `whisper.cpp ${exitReason}${details ? `：${details}` : ''}`,
                            code,
                            signal,
                        ));
                        return;
                    }
                    if (gpuFallbackDetected) {
                        this.logger.warn('whisper.cpp ran on CPU fallback', {
                            job: options.job,
                            pid: child.pid,
                            // 不中断识别：CPU 回退结果正确仅速度慢，
                            // 日志用于归因"生成慢"类反馈
                            hint: '未检测到可用 Vulkan 设备，已回退 CPU 模式；建议切换 sherpa-onnx 引擎',
                        });
                    }
                    resolve({ stdout, stderr, pid: child.pid });
                });
            });
        } finally {
            if (runningChild) {
                const procSet = this.activeProcesses.get(processKey);
                if (procSet) {
                    procSet.delete(runningChild);
                    if (procSet.size === 0) {
                        this.activeProcesses.delete(processKey);
                    }
                }
            }
        }
    }

    /**
     * 终止识别进程。
     *
     * @param job 目标任务的 job 标识；传入时只终止该任务自己的进程，
     *            避免并发场景下误杀另一个任务的识别。缺省时终止全部进程。
     */
    public killActive(job?: string): void {
        if (job !== undefined) {
            const targets: ChildProcess[] = [];
            for (const [key, procSet] of this.activeProcesses.entries()) {
                if (key === job || key.startsWith(`${job}:`)) {
                    targets.push(...procSet);
                    this.activeProcesses.delete(key);
                }
            }
            for (const child of targets) {
                child.kill('SIGKILL');
            }
            return;
        }
        for (const procSet of this.activeProcesses.values()) {
            for (const child of procSet) {
                child.kill('SIGKILL');
            }
        }
        this.activeProcesses.clear();
    }
}
