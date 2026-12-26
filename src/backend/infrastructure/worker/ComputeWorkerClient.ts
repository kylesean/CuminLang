import fs from 'node:fs';
import path from 'node:path';
import * as electron from 'electron';
import { injectable, unmanaged } from 'inversify';
import { getMainLogger } from '@/backend/infrastructure/logger';
import type { WordPhonemeGopOutput } from '@/common/utils/practice/phonemeGop';
import {
    isComputeWorkerResponse,
    type ComputeWorkerMethod,
    type ComputeWorkerRequest,
    type ComputeWorkerResultMap,
    type ScorePhonemeGopPayload,
} from './compute-worker-protocol';

/** 单次 RPC 请求默认超时时长（毫秒）。 */
export const COMPUTE_WORKER_REQUEST_TIMEOUT_MS = 30_000;

/** 子进程空闲后自动 kill 回收内存的时长（毫秒）。 */
export const COMPUTE_WORKER_IDLE_TIMEOUT_MS = 5 * 60 * 1000;

export interface ComputeWorkerProcess {
    pid?: number;
    postMessage(message: unknown): void;
    kill(): boolean;
    on(event: 'message', listener: (message: unknown) => void): unknown;
    on(event: 'exit', listener: (code: number) => void): unknown;
    on(event: 'error', listener: (type: string, location: string, report: string) => void): unknown;
    off?(event: 'message', listener: (message: unknown) => void): unknown;
    off?(event: 'exit', listener: (code: number) => void): unknown;
    off?(event: 'error', listener: (type: string, location: string, report: string) => void): unknown;
    removeListener?(event: 'message', listener: (message: unknown) => void): unknown;
    removeListener?(event: 'exit', listener: (code: number) => void): unknown;
    removeListener?(event: 'error', listener: (type: string, location: string, report: string) => void): unknown;
}

export type UtilityProcessForkFn = (
    modulePath: string,
    args?: string[],
    options?: Electron.ForkOptions,
) => ComputeWorkerProcess;

export interface ComputeWorkerClientOptions {
    forkImpl?: UtilityProcessForkFn | null;
    workerPath?: string;
    requestTimeoutMs?: number;
    idleTimeoutMs?: number;
    fileExists?: (targetPath: string) => boolean;
}

export interface ComputeWorkerClient {
    /** 检查当前运行环境是否支持 Electron utilityProcess 且 worker 产物存在。 */
    isAvailable(): boolean;
    /** 健康探针，确认计算子进程可正常响应 RPC。 */
    ping(timeoutMs?: number): Promise<boolean>;
    /** 在隔离计算子进程中执行离线音素强制对齐与 GOP 评分。 */
    scorePhonemeGop(
        payload: ScorePhonemeGopPayload,
        timeoutMs?: number,
    ): Promise<WordPhonemeGopOutput[] | null>;
    /** 应用退出时安全清理在途请求、定时器并关闭计算子进程。 */
    dispose(): Promise<void>;
}

interface PendingRequest {
    method: ComputeWorkerMethod;
    resolve: (value: unknown) => void;
    reject: (reason: Error) => void;
    timeoutTimer: ReturnType<typeof setTimeout>;
}

interface BoundWorkerListeners {
    onMessage: (message: unknown) => void;
    onExit: (code: number) => void;
    onError: (type: string, location: string, report: string) => void;
}

function resolveDefaultUtilityProcessFork(): UtilityProcessForkFn | null {
    // 非 Electron 主进程（如 Vitest / ELECTRON_RUN_AS_NODE=1）下 electron.utilityProcess 不可用。
    if (process.env.ELECTRON_RUN_AS_NODE) {
        return null;
    }
    const up = (electron as { utilityProcess?: { fork?: UtilityProcessForkFn } }).utilityProcess;
    if (!up || typeof up.fork !== 'function') {
        return null;
    }
    return (modulePath, args, options) => up.fork!(modulePath, args, options);
}

@injectable()
export class ComputeWorkerClientImpl implements ComputeWorkerClient {
    private readonly logger = getMainLogger('ComputeWorkerClient');
    private readonly forkImpl: UtilityProcessForkFn | null;
    private readonly workerPath: string;
    private readonly requestTimeoutMs: number;
    private readonly idleTimeoutMs: number;
    private readonly fileExists: (targetPath: string) => boolean;

    private worker: ComputeWorkerProcess | null = null;
    private workerListeners: BoundWorkerListeners | null = null;
    private readonly pending = new Map<string, PendingRequest>();
    private idleTimer: ReturnType<typeof setTimeout> | null = null;
    private requestSeq = 0;

    constructor(@unmanaged() options: ComputeWorkerClientOptions = {}) {
        this.forkImpl = options.forkImpl !== undefined
            ? options.forkImpl
            : resolveDefaultUtilityProcessFork();
        this.workerPath = options.workerPath ?? path.join(__dirname, 'compute-worker.cjs');
        this.requestTimeoutMs = options.requestTimeoutMs ?? COMPUTE_WORKER_REQUEST_TIMEOUT_MS;
        this.idleTimeoutMs = options.idleTimeoutMs ?? COMPUTE_WORKER_IDLE_TIMEOUT_MS;
        this.fileExists = options.fileExists ?? fs.existsSync;
    }

    public isAvailable(): boolean {
        if (!this.forkImpl) {
            return false;
        }
        return this.fileExists(this.workerPath);
    }

    public async ping(timeoutMs?: number): Promise<boolean> {
        const result = await this.sendRequest('ping', undefined, timeoutMs);
        return result.ok === true;
    }

    public async scorePhonemeGop(
        payload: ScorePhonemeGopPayload,
        timeoutMs?: number,
    ): Promise<WordPhonemeGopOutput[] | null> {
        return this.sendRequest('scorePhonemeGop', payload, timeoutMs);
    }

    public async dispose(): Promise<void> {
        this.clearIdleTimer();
        this.rejectAllPending(new Error('Compute worker client disposed'));
        this.terminateCurrentWorker();
    }

    private sendRequest<M extends ComputeWorkerMethod>(
        method: M,
        payload: M extends 'scorePhonemeGop' ? ScorePhonemeGopPayload : undefined,
        timeoutMs?: number,
    ): Promise<ComputeWorkerResultMap[M]> {
        if (!this.isAvailable()) {
            return Promise.reject(new Error('Compute worker is not available in current runtime'));
        }

        const worker = this.ensureWorker();
        const requestId = `cw-${++this.requestSeq}`;
        const effectiveTimeoutMs = timeoutMs ?? this.requestTimeoutMs;
        this.clearIdleTimer();

        const request: ComputeWorkerRequest = method === 'scorePhonemeGop'
            ? {
                requestId,
                method: 'scorePhonemeGop',
                payload: payload as ScorePhonemeGopPayload,
            }
            : {
                requestId,
                method: method as 'ping' | 'dispose',
            };

        return new Promise<ComputeWorkerResultMap[M]>((resolve, reject) => {
            const timeoutTimer = setTimeout(() => {
                const entry = this.pending.get(requestId);
                if (!entry) {
                    return;
                }
                this.pending.delete(requestId);
                this.scheduleIdleShutdownIfQuiet();
                entry.reject(new Error(`Compute worker request "${method}" timed out after ${effectiveTimeoutMs}ms`));
            }, effectiveTimeoutMs);
            timeoutTimer.unref?.();

            this.pending.set(requestId, {
                method,
                resolve: (value) => resolve(value as ComputeWorkerResultMap[M]),
                reject,
                timeoutTimer,
            });

            try {
                worker.postMessage(request);
            } catch (error) {
                const entry = this.pending.get(requestId);
                if (entry) {
                    clearTimeout(entry.timeoutTimer);
                    this.pending.delete(requestId);
                }
                this.scheduleIdleShutdownIfQuiet();
                reject(error instanceof Error ? error : new Error(String(error)));
            }
        });
    }

    private ensureWorker(): ComputeWorkerProcess {
        if (this.worker) {
            return this.worker;
        }
        if (!this.forkImpl) {
            throw new Error('Electron utilityProcess.fork is unavailable');
        }

        const worker = this.forkImpl(this.workerPath, [], {
            serviceName: 'CuminLang Compute Worker',
        });

        const listeners: BoundWorkerListeners = {
            onMessage: (message: unknown) => {
                if (this.worker !== worker) {
                    return;
                }
                this.handleWorkerMessage(message);
            },
            onExit: (code: number) => {
                if (this.worker !== worker) {
                    return;
                }
                this.detachWorkerListeners(worker, listeners);
                this.worker = null;
                this.workerListeners = null;
                this.clearIdleTimer();
                this.logger.warn('计算子进程异常退出，已拒绝在途请求并在下次调用时重建', { code });
                this.rejectAllPending(new Error(`Compute worker exited unexpectedly (code: ${code})`));
            },
            onError: (type: string, location: string, report: string) => {
                if (this.worker !== worker) {
                    return;
                }
                this.logger.error('计算子进程发生致命错误', { type, location, reportLength: report.length });
            },
        };

        worker.on('message', listeners.onMessage);
        worker.on('exit', listeners.onExit);
        worker.on('error', listeners.onError);

        this.worker = worker;
        this.workerListeners = listeners;
        return worker;
    }

    private handleWorkerMessage(message: unknown): void {
        if (!isComputeWorkerResponse(message)) {
            return;
        }
        const entry = this.pending.get(message.requestId);
        if (!entry) {
            return;
        }
        clearTimeout(entry.timeoutTimer);
        this.pending.delete(message.requestId);
        this.scheduleIdleShutdownIfQuiet();

        if (message.ok) {
            entry.resolve(message.result);
        } else {
            entry.reject(new Error(message.error));
        }
    }

    private rejectAllPending(error: Error): void {
        if (this.pending.size === 0) {
            return;
        }
        const entries = Array.from(this.pending.values());
        this.pending.clear();
        for (const entry of entries) {
            clearTimeout(entry.timeoutTimer);
            entry.reject(error);
        }
    }

    private scheduleIdleShutdownIfQuiet(): void {
        if (this.pending.size > 0 || !this.worker) {
            return;
        }
        this.clearIdleTimer();
        this.idleTimer = setTimeout(() => {
            if (this.pending.size > 0 || !this.worker) {
                return;
            }
            this.logger.debug('计算子进程空闲超时，自动关闭以释放内存');
            this.terminateCurrentWorker();
        }, this.idleTimeoutMs);
        this.idleTimer.unref?.();
    }

    private clearIdleTimer(): void {
        if (this.idleTimer) {
            clearTimeout(this.idleTimer);
            this.idleTimer = null;
        }
    }

    private terminateCurrentWorker(): void {
        const current = this.worker;
        const listeners = this.workerListeners;
        this.worker = null;
        this.workerListeners = null;
        if (!current) {
            return;
        }
        if (listeners) {
            this.detachWorkerListeners(current, listeners);
        }
        try {
            current.kill();
        } catch (error) {
            this.logger.warn('关闭计算子进程失败', {
                error: error instanceof Error ? error.message : String(error),
            });
        }
    }

    private detachWorkerListeners(worker: ComputeWorkerProcess, listeners: BoundWorkerListeners): void {
        if (typeof worker.off === 'function') {
            worker.off('message', listeners.onMessage);
            worker.off('exit', listeners.onExit);
            worker.off('error', listeners.onError);
        } else if (typeof worker.removeListener === 'function') {
            worker.removeListener('message', listeners.onMessage);
            worker.removeListener('exit', listeners.onExit);
            worker.removeListener('error', listeners.onError);
        }
    }
}

export default ComputeWorkerClient;
