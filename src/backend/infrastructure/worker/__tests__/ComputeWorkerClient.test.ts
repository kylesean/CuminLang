import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Container } from 'inversify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const createSessionMock = vi.fn();
const disposedInputTensors: number[] = [];

vi.mock('onnxruntime-node', () => {
    class MockTensor {
        public readonly type: string;
        public readonly data: Float32Array;
        public readonly dims: readonly number[];

        constructor(type: string, data: Float32Array, dims: readonly number[]) {
            this.type = type;
            this.data = data;
            this.dims = dims;
        }

        public dispose(): void {
            disposedInputTensors.push(this.data.length);
        }
    }

    return {
        Tensor: MockTensor,
        InferenceSession: {
            create: (...args: unknown[]) => createSessionMock(...args),
        },
    };
});

vi.mock('@/backend/infrastructure/logger', () => ({
    getMainLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

import TYPES from '@/backend/ioc/types';
import {
    COMPUTE_WORKER_IDLE_TIMEOUT_MS,
    ComputeWorkerClientImpl,
    type ComputeWorkerClient,
    type ComputeWorkerProcess,
} from '@/backend/infrastructure/worker/ComputeWorkerClient';
import {
    COMPUTE_WORKER_IDLE_UNLOAD_MS,
    createComputeWorkerHandler,
} from '@/backend/infrastructure/worker/compute-worker';
import type {
    ComputeWorkerRequest,
    ComputeWorkerResponse,
    ScorePhonemeGopPayload,
} from '@/backend/infrastructure/worker/compute-worker-protocol';
import type { WordPhonemeGopOutput } from '@/common/utils/practice/phonemeGop';

const VOCAB = {
    '<pad>': 0,
    'k': 1,
    'æ': 2,
    't': 3,
};

function createActivePcmSamples(length = 3200): Int16Array {
    const samples = new Int16Array(length);
    for (let i = 0; i < length; i += 1) {
        samples[i] = i % 2 === 0 ? 12000 : -12000;
    }
    return samples;
}

function createLogitsOutput(onDispose: () => void) {
    const numFrames = 6;
    const vocabSize = 4;
    const data = new Float32Array(numFrames * vocabSize);
    for (let f = 0; f < numFrames; f += 1) {
        data[f * vocabSize + (f % 3) + 1] = 4;
    }
    return {
        logits: {
            dims: [1, numFrames, vocabSize],
            data,
            dispose: onDispose,
        },
    };
}

class FakeUtilityProcess extends EventEmitter implements ComputeWorkerProcess {
    public pid = 4242;
    public readonly postedMessages: ComputeWorkerRequest[] = [];
    public readonly kill = vi.fn(() => true);
    private onPost?: (msg: ComputeWorkerRequest, proc: FakeUtilityProcess) => void;

    constructor(onPost?: (msg: ComputeWorkerRequest, proc: FakeUtilityProcess) => void) {
        super();
        this.onPost = onPost;
    }

    public postMessage(message: unknown): void {
        const req = message as ComputeWorkerRequest;
        this.postedMessages.push(req);
        this.onPost?.(req, this);
    }

    public sendResponse(response: ComputeWorkerResponse): void {
        this.emit('message', response);
    }

    public simulateExit(code: number): void {
        this.emit('exit', code);
    }
}

describe('ComputeWorkerClientImpl', () => {
    let tempDir: string | null = null;
    let fakeWorkerScript = '';

    beforeEach(async () => {
        tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cumin-compute-worker-'));
        fakeWorkerScript = path.join(tempDir, 'compute-worker.cjs');
        await fs.writeFile(fakeWorkerScript, '// worker stub');
    });

    afterEach(async () => {
        vi.useRealTimers();
        if (tempDir) {
            await fs.rm(tempDir, { recursive: true, force: true });
            tempDir = null;
        }
    });

    it('非 Electron（ELECTRON_RUN_AS_NODE）或产物缺失时 isAvailable 返回 false，且支持 Inversify 容器解析', async () => {
        const container = new Container();
        container.bind<ComputeWorkerClient>(TYPES.ComputeWorkerClient).to(ComputeWorkerClientImpl).inSingletonScope();
        const resolved = container.get<ComputeWorkerClient>(TYPES.ComputeWorkerClient);
        expect(resolved.isAvailable()).toBe(false);
        await expect(resolved.ping()).rejects.toThrow(/not available/i);

        const forkImpl = vi.fn(() => new FakeUtilityProcess());
        const missingFileClient = new ComputeWorkerClientImpl({
            forkImpl,
            workerPath: path.join(tempDir!, 'non-existent.cjs'),
        });
        expect(missingFileClient.isAvailable()).toBe(false);
        expect(forkImpl).not.toHaveBeenCalled();
    });

    it('惰性拉起子进程并正常完成 ping 与 scorePhonemeGop RPC 往返', async () => {
        const expectedOutput: WordPhonemeGopOutput[] = [
            {
                wordIndex: 0,
                phonemeScore: 92,
                phonemes: [{ ipa: 'k', heardIpa: 'k', score: 92, status: 'ok' }],
            },
        ];

        const proc = new FakeUtilityProcess((req, current) => {
            if (req.method === 'ping') {
                queueMicrotask(() => {
                    current.sendResponse({ requestId: req.requestId, ok: true, result: { ok: true } });
                });
            } else if (req.method === 'scorePhonemeGop') {
                queueMicrotask(() => {
                    current.sendResponse({ requestId: req.requestId, ok: true, result: expectedOutput });
                });
            }
        });
        const forkImpl = vi.fn(() => proc);
        const client = new ComputeWorkerClientImpl({ forkImpl, workerPath: fakeWorkerScript });

        expect(client.isAvailable()).toBe(true);
        expect(forkImpl).not.toHaveBeenCalled();

        await expect(client.ping()).resolves.toBe(true);
        expect(forkImpl).toHaveBeenCalledTimes(1);

        const payload: ScorePhonemeGopPayload = {
            modelPath: '/models/model.onnx',
            vocabPath: '/models/vocab.json',
            pcmSamples: createActivePcmSamples(),
            sampleRate: 16000,
            words: ['cat'],
            phonetics: ['/kæt/'],
        };
        await expect(client.scorePhonemeGop(payload)).resolves.toEqual(expectedOutput);
        expect(forkImpl).toHaveBeenCalledTimes(1);
        expect(proc.postedMessages).toHaveLength(2);

        await client.dispose();
        expect(proc.kill).toHaveBeenCalledTimes(1);
    });

    it('并发 RPC 请求乱序返回时按 requestId 精确关联响应', async () => {
        const proc = new FakeUtilityProcess();
        const forkImpl = vi.fn(() => proc);
        const client = new ComputeWorkerClientImpl({ forkImpl, workerPath: fakeWorkerScript });

        const basePayload: ScorePhonemeGopPayload = {
            modelPath: '/models/model.onnx',
            vocabPath: '/models/vocab.json',
            pcmSamples: createActivePcmSamples(),
            sampleRate: 16000,
            words: ['cat'],
            phonetics: ['/kæt/'],
        };

        const p1 = client.scorePhonemeGop({ ...basePayload, words: ['first'] });
        const p2 = client.scorePhonemeGop({ ...basePayload, words: ['second'] });

        expect(proc.postedMessages).toHaveLength(2);
        const [req1, req2] = proc.postedMessages;
        expect(req1.requestId).not.toBe(req2.requestId);

        const res2: WordPhonemeGopOutput[] = [{ wordIndex: 0, phonemeScore: 88, phonemes: [] }];
        const res1: WordPhonemeGopOutput[] = [{ wordIndex: 0, phonemeScore: 71, phonemes: [] }];

        // 故意先回第二个请求，再回第一个请求
        proc.sendResponse({ requestId: req2.requestId, ok: true, result: res2 });
        proc.sendResponse({ requestId: req1.requestId, ok: true, result: res1 });

        await expect(p1).resolves.toEqual(res1);
        await expect(p2).resolves.toEqual(res2);

        await client.dispose();
    });

    it('单次请求超时自动拒绝并忽略迟到响应，不影响其他并发请求', async () => {
        vi.useFakeTimers();
        const proc = new FakeUtilityProcess();
        const client = new ComputeWorkerClientImpl({
            forkImpl: () => proc,
            workerPath: fakeWorkerScript,
            requestTimeoutMs: 5_000,
        });

        const shortReq = client.ping(1_000);
        const longReq = client.ping(5_000);
        const [req1, req2] = proc.postedMessages;

        const shortAssertion = expect(shortReq).rejects.toThrow(/timed out/i);
        await vi.advanceTimersByTimeAsync(1_000);
        await shortAssertion;

        // 迟到响应应被静默忽略，第二条请求正常完成
        proc.sendResponse({ requestId: req1.requestId, ok: true, result: { ok: true } });
        proc.sendResponse({ requestId: req2.requestId, ok: true, result: { ok: true } });
        await expect(longReq).resolves.toBe(true);

        await client.dispose();
    });

    it('子进程意外退出后拒绝全部在途请求，并在下次调用时自动重启新子进程', async () => {
        const procs: FakeUtilityProcess[] = [];
        const forkImpl = vi.fn(() => {
            const p = new FakeUtilityProcess((req, current) => {
                // 第二次拉起的子进程正常应答
                if (procs.length >= 2 && req.method === 'ping') {
                    queueMicrotask(() => {
                        current.sendResponse({ requestId: req.requestId, ok: true, result: { ok: true } });
                    });
                }
            });
            procs.push(p);
            return p;
        });

        const client = new ComputeWorkerClientImpl({ forkImpl, workerPath: fakeWorkerScript });
        const inFlight1 = client.ping();
        const inFlight2 = client.ping();
        expect(forkImpl).toHaveBeenCalledTimes(1);

        procs[0].simulateExit(137);
        await expect(inFlight1).rejects.toThrow(/exited unexpectedly/i);
        await expect(inFlight2).rejects.toThrow(/exited unexpectedly/i);

        // 下次调用自动重建新进程并恢复服务
        await expect(client.ping()).resolves.toBe(true);
        expect(forkImpl).toHaveBeenCalledTimes(2);

        await client.dispose();
        expect(procs[1].kill).toHaveBeenCalledTimes(1);
    });

    it('空闲超过 5 分钟后自动 kill 子进程释放内存，后续请求可再次拉起', async () => {
        vi.useFakeTimers();
        const procs: FakeUtilityProcess[] = [];
        const forkImpl = vi.fn(() => {
            const p = new FakeUtilityProcess((req, current) => {
                if (req.method === 'ping') {
                    queueMicrotask(() => {
                        current.sendResponse({ requestId: req.requestId, ok: true, result: { ok: true } });
                    });
                }
            });
            procs.push(p);
            return p;
        });

        const client = new ComputeWorkerClientImpl({ forkImpl, workerPath: fakeWorkerScript });
        await expect(client.ping()).resolves.toBe(true);
        expect(procs[0].kill).not.toHaveBeenCalled();

        await vi.advanceTimersByTimeAsync(COMPUTE_WORKER_IDLE_TIMEOUT_MS);
        expect(procs[0].kill).toHaveBeenCalledTimes(1);

        // 空闲关闭后的下一次请求自动重建
        await expect(client.ping()).resolves.toBe(true);
        expect(forkImpl).toHaveBeenCalledTimes(2);

        await client.dispose();
        expect(procs[1].kill).toHaveBeenCalledTimes(1);
    });
});

describe('createComputeWorkerHandler', () => {
    let tempDir: string | null = null;
    let modelPath = '';
    let vocabPath = '';

    beforeEach(async () => {
        createSessionMock.mockReset();
        disposedInputTensors.length = 0;
        tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cumin-worker-handler-'));
        modelPath = path.join(tempDir, 'model.onnx');
        vocabPath = path.join(tempDir, 'vocab.json');
        await fs.writeFile(modelPath, 'onnx-model-v1');
        await fs.writeFile(vocabPath, JSON.stringify(VOCAB));
    });

    afterEach(async () => {
        vi.useRealTimers();
        if (tempDir) {
            await fs.rm(tempDir, { recursive: true, force: true });
            tempDir = null;
        }
    });

    it('支持 ping，并发 scorePhonemeGop 单飞加载且串行执行并释放张量，同时兼容 ArrayBuffer 输入', async () => {
        let releaseCreate!: () => void;
        const createGate = new Promise<void>((resolve) => {
            releaseCreate = resolve;
        });
        let activeRuns = 0;
        let maxConcurrentRuns = 0;
        const logitsDispose = vi.fn();
        const releaseSession = vi.fn(async () => undefined);

        const session = {
            inputNames: ['input_values'],
            outputNames: ['logits'],
            run: vi.fn(async () => {
                activeRuns += 1;
                maxConcurrentRuns = Math.max(maxConcurrentRuns, activeRuns);
                await Promise.resolve();
                await Promise.resolve();
                activeRuns -= 1;
                return createLogitsOutput(logitsDispose);
            }),
            release: releaseSession,
        };
        createSessionMock.mockImplementation(async () => {
            await createGate;
            return session;
        });

        const handler = createComputeWorkerHandler();
        await expect(handler({ requestId: 'p1', method: 'ping' })).resolves.toEqual({
            requestId: 'p1',
            ok: true,
            result: { ok: true },
        });

        const int16Samples = createActivePcmSamples();
        const arrayBufferCopy = new ArrayBuffer(int16Samples.byteLength);
        new Int16Array(arrayBufferCopy).set(int16Samples);

        const req1 = handler({
            requestId: 'g1',
            method: 'scorePhonemeGop',
            payload: {
                modelPath,
                vocabPath,
                pcmSamples: int16Samples,
                sampleRate: 16000,
                words: ['cat'],
                phonetics: ['/kæt/'],
            },
        });
        const req2 = handler({
            requestId: 'g2',
            method: 'scorePhonemeGop',
            payload: {
                modelPath,
                vocabPath,
                pcmSamples: arrayBufferCopy,
                sampleRate: 16000,
                words: ['cat'],
                phonetics: ['/kæt/'],
            },
        });

        await vi.waitFor(() => expect(createSessionMock).toHaveBeenCalledTimes(1));
        releaseCreate();

        const [res1, res2] = await Promise.all([req1, req2]);
        expect(res1.ok).toBe(true);
        expect(res2.ok).toBe(true);
        if (res1.ok && res2.ok) {
            expect(res1.result).not.toBeNull();
            expect(res2.result).not.toBeNull();
        }
        expect(createSessionMock).toHaveBeenCalledTimes(1);
        expect(session.run).toHaveBeenCalledTimes(2);
        expect(maxConcurrentRuns).toBe(1);
        expect(disposedInputTensors).toHaveLength(2);
        expect(logitsDispose).toHaveBeenCalledTimes(2);

        const disposeRes = await handler({ requestId: 'd1', method: 'dispose' });
        expect(disposeRes).toEqual({ requestId: 'd1', ok: true, result: { ok: true } });
        expect(releaseSession).toHaveBeenCalledTimes(1);
    });

    it('模型文件更新触发缓存失效重建，且空闲 5 分钟后自动释放 ONNX 会话', async () => {
        vi.useFakeTimers();
        const release1 = vi.fn(async () => undefined);
        const release2 = vi.fn(async () => undefined);
        createSessionMock
            .mockResolvedValueOnce({
                inputNames: ['input_values'],
                outputNames: ['logits'],
                run: vi.fn(async () => createLogitsOutput(vi.fn())),
                release: release1,
            })
            .mockResolvedValueOnce({
                inputNames: ['input_values'],
                outputNames: ['logits'],
                run: vi.fn(async () => createLogitsOutput(vi.fn())),
                release: release2,
            });

        const handler = createComputeWorkerHandler();
        const payload: ScorePhonemeGopPayload = {
            modelPath,
            vocabPath,
            pcmSamples: createActivePcmSamples(),
            sampleRate: 16000,
            words: ['cat'],
            phonetics: ['/kæt/'],
        };

        const r1 = await handler({ requestId: '1', method: 'scorePhonemeGop', payload });
        expect(r1.ok).toBe(true);
        expect(createSessionMock).toHaveBeenCalledTimes(1);

        await fs.writeFile(modelPath, 'onnx-model-v2-longer-content');
        await fs.utimes(modelPath, new Date(), new Date(Date.now() + 10_000));

        const r2 = await handler({ requestId: '2', method: 'scorePhonemeGop', payload });
        expect(r2.ok).toBe(true);
        expect(createSessionMock).toHaveBeenCalledTimes(2);
        await vi.waitFor(() => expect(release1).toHaveBeenCalledTimes(1));

        await vi.advanceTimersByTimeAsync(COMPUTE_WORKER_IDLE_UNLOAD_MS);
        expect(release2).toHaveBeenCalledTimes(1);
    });

    it('推理内部抛错时捕获并返回 ok=false 错误响应，不崩溃 worker', async () => {
        createSessionMock.mockRejectedValueOnce(new Error('ORT init failed'));
        const handler = createComputeWorkerHandler();
        const res = await handler({
            requestId: 'err-1',
            method: 'scorePhonemeGop',
            payload: {
                modelPath,
                vocabPath,
                pcmSamples: createActivePcmSamples(),
                sampleRate: 16000,
                words: ['cat'],
                phonetics: ['/kæt/'],
            },
        });
        expect(res).toEqual({
            requestId: 'err-1',
            ok: false,
            error: 'ORT init failed',
        });
    });
});
