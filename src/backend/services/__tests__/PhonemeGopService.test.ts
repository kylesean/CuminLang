import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const createSessionMock = vi.fn();
const disposedInputTensors: number[] = [];

vi.mock('onnxruntime-node', () => {
    class MockTensor {
        public readonly type: string;
        public readonly data: Float32Array;
        public readonly dims: readonly number[];
        public disposed = false;

        constructor(type: string, data: Float32Array, dims: readonly number[]) {
            this.type = type;
            this.data = data;
            this.dims = dims;
        }

        public dispose(): void {
            this.disposed = true;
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

const loggerWarnMock = vi.fn();

vi.mock('@/backend/infrastructure/logger', () => ({
    getMainLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: loggerWarnMock, error: vi.fn() }),
}));

import {
    PHONEME_GOP_IDLE_UNLOAD_MS,
    PhonemeGopServiceImpl,
} from '@/backend/services/PhonemeGopService';
import {
    PHONEME_GOP_MODEL_DIRECTORY,
    PHONEME_GOP_MODEL_FILE,
    PHONEME_GOP_VOCAB_FILE,
} from '@/backend/services/models/phonemeGopModel';
import type { ComputeWorkerClient } from '@/backend/infrastructure/worker/ComputeWorkerClient';
import type FileSystemGateway from '@/backend/services/gateways/storage/FileSystemGateway';
import type StorageDirectoryProvider from '@/backend/services/gateways/storage/StorageDirectoryProvider';
import type { WordPhonemeGopOutput } from '@/common/utils/practice/phonemeGop';
import type { PcmAudio } from '@/common/utils/practice/rhythmFeedback';

const VOCAB = {
    '<pad>': 0,
    'k': 1,
    'æ': 2,
    't': 3,
};

function createActivePcm(length = 3200): PcmAudio {
    const samples = new Int16Array(length);
    for (let i = 0; i < length; i += 1) {
        samples[i] = i % 2 === 0 ? 12000 : -12000;
    }
    return { sampleRate: 16000, samples };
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

describe('PhonemeGopServiceImpl', () => {
    let tempRoot: string | null = null;
    let modelPath = '';
    let vocabPath = '';

    beforeEach(async () => {
        createSessionMock.mockReset();
        loggerWarnMock.mockReset();
        disposedInputTensors.length = 0;
        tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'cumin-phoneme-gop-'));
        const modelDir = path.join(tempRoot, PHONEME_GOP_MODEL_DIRECTORY);
        await fs.mkdir(modelDir, { recursive: true });
        modelPath = path.join(modelDir, PHONEME_GOP_MODEL_FILE);
        vocabPath = path.join(modelDir, PHONEME_GOP_VOCAB_FILE);
        await fs.writeFile(modelPath, 'onnx-model-v1');
        await fs.writeFile(vocabPath, JSON.stringify(VOCAB));
    });

    afterEach(async () => {
        vi.useRealTimers();
        if (tempRoot) {
            await fs.rm(tempRoot, { recursive: true, force: true });
            tempRoot = null;
        }
    });

    const createService = (computeWorker?: ComputeWorkerClient) => new PhonemeGopServiceImpl(
        {
            provideDirectory: vi.fn(async () => tempRoot!),
        } as unknown as StorageDirectoryProvider,
        {
            fileExists: vi.fn(async (target: string) => {
                try {
                    await fs.stat(target);
                    return true;
                } catch {
                    return false;
                }
            }),
            readTextFile: vi.fn(async (target: string) => fs.readFile(target, 'utf8')),
        } as unknown as FileSystemGateway,
        computeWorker,
    );

    it('并发 scoreWords 共享单飞加载锁，串行执行 session.run 并在 finally 释放输入与输出张量', async () => {
        let releaseCreate!: () => void;
        const createGate = new Promise<void>((resolve) => {
            releaseCreate = resolve;
        });
        let activeRuns = 0;
        let maxConcurrentRuns = 0;
        const logitsDispose = vi.fn();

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
            release: vi.fn(async () => undefined),
        };
        createSessionMock.mockImplementation(async () => {
            await createGate;
            return session;
        });

        const service = createService();
        const params = {
            pcm: createActivePcm(),
            words: ['cat'],
            lookupPhonetic: () => '/kæt/',
        };

        const p1 = service.scoreWords(params);
        const p2 = service.scoreWords(params);
        await vi.waitFor(() => expect(createSessionMock).toHaveBeenCalledTimes(1));
        releaseCreate();

        const [r1, r2] = await Promise.all([p1, p2]);
        expect(r1).not.toBeNull();
        expect(r2).not.toBeNull();
        expect(createSessionMock).toHaveBeenCalledTimes(1);
        expect(session.run).toHaveBeenCalledTimes(2);
        expect(maxConcurrentRuns).toBe(1);
        expect(disposedInputTensors).toHaveLength(2);
        expect(logitsDispose).toHaveBeenCalledTimes(2);
        await service.dispose();
    });

    it('模型文件更新（大小/修改时间变化）时释放旧 session 并重建新 session', async () => {
        const release1 = vi.fn(async () => undefined);
        const release2 = vi.fn(async () => undefined);
        const makeSession = (release: ReturnType<typeof vi.fn>) => ({
            inputNames: ['input_values'],
            outputNames: ['logits'],
            run: vi.fn(async () => createLogitsOutput(vi.fn())),
            release,
        });
        createSessionMock
            .mockResolvedValueOnce(makeSession(release1))
            .mockResolvedValueOnce(makeSession(release2));

        const service = createService();
        const params = {
            pcm: createActivePcm(),
            words: ['cat'],
            lookupPhonetic: () => '/kæt/',
        };

        await service.scoreWords(params);
        expect(createSessionMock).toHaveBeenCalledTimes(1);
        expect(release1).not.toHaveBeenCalled();

        // 替换模型文件并推进 mtime
        await fs.writeFile(modelPath, 'onnx-model-v2-updated-payload');
        await fs.utimes(modelPath, new Date(), new Date(Date.now() + 10_000));

        await service.scoreWords(params);
        expect(createSessionMock).toHaveBeenCalledTimes(2);
        await vi.waitFor(() => expect(release1).toHaveBeenCalledTimes(1));
        expect(release2).not.toHaveBeenCalled();

        await service.dispose();
        expect(release2).toHaveBeenCalledTimes(1);
    });

    it('空闲超过 5 分钟后自动卸载并释放 ONNX 会话，后续推理可按需重新加载', async () => {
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

        const service = createService();
        const params = {
            pcm: createActivePcm(),
            words: ['cat'],
            lookupPhonetic: () => '/kæt/',
        };

        await service.scoreWords(params);
        expect(release1).not.toHaveBeenCalled();

        await vi.advanceTimersByTimeAsync(PHONEME_GOP_IDLE_UNLOAD_MS);
        expect(release1).toHaveBeenCalledTimes(1);

        await service.scoreWords(params);
        expect(createSessionMock).toHaveBeenCalledTimes(2);
        await service.dispose();
        expect(release2).toHaveBeenCalledTimes(1);
    });

    it('模型加载期间调用 dispose 会立即释放新建会话，避免句柄泄漏', async () => {
        let resolveCreate!: () => void;
        const createGate = new Promise<void>((resolve) => {
            resolveCreate = resolve;
        });
        const release = vi.fn(async () => undefined);
        createSessionMock.mockImplementation(async () => {
            await createGate;
            return {
                inputNames: ['input_values'],
                outputNames: ['logits'],
                run: vi.fn(),
                release,
            };
        });

        const service = createService();
        const scoring = service.scoreWords({
            pcm: createActivePcm(),
            words: ['cat'],
            lookupPhonetic: () => '/kæt/',
        });

        await vi.waitFor(() => expect(createSessionMock).toHaveBeenCalledTimes(1));
        await service.dispose();
        resolveCreate();

        await expect(scoring).resolves.toBeNull();
        expect(release).toHaveBeenCalledTimes(1);
    });

    it('computeWorker 可用时优先卸载到计算子进程，不触发主进程 InferenceSession.create', async () => {
        const workerOutput: WordPhonemeGopOutput[] = [
            {
                wordIndex: 0,
                phonemeScore: 95,
                phonemes: [{ ipa: 'k', heardIpa: 'k', score: 95, status: 'ok' }],
            },
        ];
        const workerClient: ComputeWorkerClient = {
            isAvailable: vi.fn(() => true),
            ping: vi.fn(async () => true),
            scorePhonemeGop: vi.fn(async () => workerOutput),
            dispose: vi.fn(async () => undefined),
        };
        const lookupPhonetic = vi.fn((word: string) => (word === 'cat' ? '/kæt/' : null));
        const pcm = createActivePcm();

        const service = createService(workerClient);
        const result = await service.scoreWords({
            pcm,
            words: ['cat', 'unknown'],
            lookupPhonetic,
        });

        expect(result).toEqual(workerOutput);
        expect(createSessionMock).not.toHaveBeenCalled();
        expect(workerClient.scorePhonemeGop).toHaveBeenCalledWith({
            modelPath,
            vocabPath,
            pcmSamples: pcm.samples,
            sampleRate: pcm.sampleRate,
            words: ['cat', 'unknown'],
            phonetics: ['/kæt/', null],
        });
    });

    it('computeWorker 不可用时直接走进程内 ONNX 推理', async () => {
        const workerClient: ComputeWorkerClient = {
            isAvailable: vi.fn(() => false),
            ping: vi.fn(async () => false),
            scorePhonemeGop: vi.fn(),
            dispose: vi.fn(async () => undefined),
        };
        const release = vi.fn(async () => undefined);
        createSessionMock.mockResolvedValueOnce({
            inputNames: ['input_values'],
            outputNames: ['logits'],
            run: vi.fn(async () => createLogitsOutput(vi.fn())),
            release,
        });

        const service = createService(workerClient);
        const result = await service.scoreWords({
            pcm: createActivePcm(),
            words: ['cat'],
            lookupPhonetic: () => '/kæt/',
        });

        expect(result).not.toBeNull();
        expect(workerClient.scorePhonemeGop).not.toHaveBeenCalled();
        expect(createSessionMock).toHaveBeenCalledTimes(1);
        await service.dispose();
        expect(release).toHaveBeenCalledTimes(1);
    });

    it('computeWorker 推理抛错时记 warn 日志并优雅回退到进程内 ONNX 推理', async () => {
        const workerClient: ComputeWorkerClient = {
            isAvailable: vi.fn(() => true),
            ping: vi.fn(async () => true),
            scorePhonemeGop: vi.fn(async () => {
                throw new Error('Compute worker exited unexpectedly (code: 137)');
            }),
            dispose: vi.fn(async () => undefined),
        };
        const release = vi.fn(async () => undefined);
        createSessionMock.mockResolvedValueOnce({
            inputNames: ['input_values'],
            outputNames: ['logits'],
            run: vi.fn(async () => createLogitsOutput(vi.fn())),
            release,
        });
        const lookupPhonetic = vi.fn(() => '/kæt/');

        const service = createService(workerClient);
        const result = await service.scoreWords({
            pcm: createActivePcm(),
            words: ['cat'],
            lookupPhonetic,
        });

        expect(result).not.toBeNull();
        expect(workerClient.scorePhonemeGop).toHaveBeenCalledTimes(1);
        expect(loggerWarnMock).toHaveBeenCalledWith(
            expect.stringContaining('回退'),
            expect.objectContaining({ error: expect.stringContaining('137') }),
        );
        expect(createSessionMock).toHaveBeenCalledTimes(1);
        expect(lookupPhonetic).toHaveBeenCalledTimes(1);
        await service.dispose();
        expect(release).toHaveBeenCalledTimes(1);
    });
});
