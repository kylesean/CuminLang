import fs from 'node:fs/promises';
import type * as ort from 'onnxruntime-node';
import {
    ipaToPhonemeTokens,
    logSoftmaxFrames,
    scoreWordsWithCtcGop,
    trimSilentPcmEdges,
    type WordPhonemeGopOutput,
    type WordPhonemeTarget,
} from '@/common/utils/practice/phonemeGop';
import {
    isComputeWorkerRequest,
    type ComputeWorkerRequest,
    type ComputeWorkerResponse,
    type ScorePhonemeGopPayload,
} from './compute-worker-protocol';

/** worker 空闲无推理调用后自动卸载 ONNX 会话（~230MB）的时长。 */
export const COMPUTE_WORKER_IDLE_UNLOAD_MS = 5 * 60 * 1000;

interface LoadedGopModel {
    session: ort.InferenceSession;
    vocab: Record<string, number>;
}

export interface ComputeWorkerHandlerOptions {
    idleUnloadMs?: number;
}

export type ComputeWorkerHandler = (request: ComputeWorkerRequest) => Promise<ComputeWorkerResponse>;

function toInt16Array(input: Int16Array | ArrayBuffer): Int16Array {
    if (input instanceof Int16Array) {
        return input;
    }
    if (input instanceof ArrayBuffer) {
        return new Int16Array(input);
    }
    const raw: unknown = input;
    if (ArrayBuffer.isView(raw)) {
        return new Int16Array(
            raw.buffer,
            raw.byteOffset,
            Math.floor(raw.byteLength / Int16Array.BYTES_PER_ELEMENT),
        );
    }
    return new Int16Array(0);
}

function normalizePcmForWav2Vec2(samples: Int16Array): Float32Array {
    const n = samples.length;
    const floats = new Float32Array(n);
    let mean = 0;
    for (let i = 0; i < n; i += 1) {
        const v = samples[i] / 32768;
        floats[i] = v;
        mean += v;
    }
    mean /= n;
    let variance = 0;
    for (let i = 0; i < n; i += 1) {
        const diff = floats[i] - mean;
        variance += diff * diff;
    }
    const std = Math.sqrt(variance / n + 1e-7);
    for (let i = 0; i < n; i += 1) {
        floats[i] = (floats[i] - mean) / std;
    }
    return floats;
}

function isParentPortMessageEvent(value: unknown): value is { data: unknown } {
    return (
        typeof value === 'object'
        && value !== null
        && 'data' in value
        && !('requestId' in value)
    );
}

/**
 * 创建纯计算请求处理器，管理 ONNX 会话的单飞加载、缓存校验、串行推理队列与空闲卸载。
 * 供 Electron utilityProcess 入口绑定，也供单元测试直接导入进行确定性验证。
 */
export function createComputeWorkerHandler(options: ComputeWorkerHandlerOptions = {}): ComputeWorkerHandler {
    const idleUnloadMs = options.idleUnloadMs ?? COMPUTE_WORKER_IDLE_UNLOAD_MS;

    let session: ort.InferenceSession | null = null;
    let vocab: Record<string, number> | null = null;
    let loadedModelKey: string | null = null;
    let loadingPromise: Promise<LoadedGopModel | null> | null = null;
    let loadingKey: string | null = null;
    let inferenceQueue: Promise<unknown> = Promise.resolve();
    let idleTimer: ReturnType<typeof setTimeout> | null = null;
    // 生命周期代数：dispose 递增，阻断在途加载把已取消的会话写回缓存。
    let generation = 0;

    const enqueueInference = <T>(task: () => Promise<T>): Promise<T> => {
        const next = inferenceQueue.then(task, task);
        inferenceQueue = next.then(() => undefined, () => undefined);
        return next;
    };

    const clearIdleTimer = (): void => {
        if (idleTimer) {
            clearTimeout(idleTimer);
            idleTimer = null;
        }
    };

    const releaseSession = async (target: ort.InferenceSession): Promise<void> => {
        try {
            const releasable = target as ort.InferenceSession & { release?: () => Promise<void> };
            await releasable.release?.();
        } catch {
            // 释放阶段异常不影响后续重建或进程退出
        }
    };

    const disposeInternal = async (): Promise<void> => {
        generation += 1;
        clearIdleTimer();
        await enqueueInference(async () => {
            const existing = session;
            session = null;
            vocab = null;
            loadedModelKey = null;
            if (existing) {
                await releaseSession(existing);
            }
        });
    };

    const touchIdleTimer = (): void => {
        clearIdleTimer();
        idleTimer = setTimeout(() => {
            void disposeInternal();
        }, idleUnloadMs);
        idleTimer.unref?.();
    };

    const buildModelCacheKey = async (modelPath: string, vocabPath: string): Promise<string | null> => {
        try {
            const [modelStat, vocabStat] = await Promise.all([
                fs.stat(modelPath),
                fs.stat(vocabPath),
            ]);
            return `${modelPath}\u001f${modelStat.mtimeMs}\u001f${modelStat.size}\u001f${vocabPath}\u001f${vocabStat.mtimeMs}\u001f${vocabStat.size}`;
        } catch {
            return null;
        }
    };

    const loadModel = async (
        modelPath: string,
        vocabPath: string,
        modelKey: string,
    ): Promise<LoadedGopModel | null> => {
        const loadGeneration = generation;
        const vocabText = await fs.readFile(vocabPath, 'utf8');
        const parsedVocab = JSON.parse(vocabText) as Record<string, number>;
        const ortModule = await import('onnxruntime-node');
        const nextSession = await ortModule.InferenceSession.create(modelPath, {
            executionProviders: ['cpu'],
            graphOptimizationLevel: 'all',
        });

        // 加载耗时期间若已收到 dispose，立即释放新建会话防止句柄泄漏。
        if (generation !== loadGeneration) {
            await releaseSession(nextSession);
            return null;
        }

        const previousSession = session;
        session = nextSession;
        vocab = parsedVocab;
        loadedModelKey = modelKey;
        if (previousSession && previousSession !== nextSession) {
            void enqueueInference(async () => {
                await releaseSession(previousSession);
            }).catch(() => undefined);
        }
        touchIdleTimer();
        return { session: nextSession, vocab: parsedVocab };
    };

    const ensureLoaded = async (modelPath: string, vocabPath: string): Promise<LoadedGopModel | null> => {
        const modelKey = await buildModelCacheKey(modelPath, vocabPath);
        if (!modelKey) {
            if (session) {
                await disposeInternal();
            }
            return null;
        }

        if (session && vocab && loadedModelKey === modelKey) {
            touchIdleTimer();
            return { session, vocab };
        }

        if (loadingPromise && loadingKey === modelKey) {
            return loadingPromise;
        }
        if (loadingPromise) {
            await loadingPromise.catch(() => null);
            if (session && vocab && loadedModelKey === modelKey) {
                touchIdleTimer();
                return { session, vocab };
            }
        }

        const task = loadModel(modelPath, vocabPath, modelKey);
        loadingPromise = task;
        loadingKey = modelKey;
        try {
            return await task;
        } finally {
            if (loadingPromise === task) {
                loadingPromise = null;
                loadingKey = null;
            }
        }
    };

    const scorePhonemeGop = async (payload: ScorePhonemeGopPayload): Promise<WordPhonemeGopOutput[] | null> => {
        const samples = toInt16Array(payload.pcmSamples);
        if (samples.length < 1600 || payload.words.length === 0) {
            return null;
        }

        const loaded = await ensureLoaded(payload.modelPath, payload.vocabPath);
        if (!loaded) {
            return null;
        }
        const { session: targetSession, vocab: loadedVocab } = loaded;

        const targets: WordPhonemeTarget[] = [];
        for (let wordIndex = 0; wordIndex < payload.words.length; wordIndex += 1) {
            const ipa = payload.phonetics[wordIndex];
            if (!ipa) continue;
            const phonemes = ipaToPhonemeTokens(ipa, loadedVocab);
            if (phonemes.length > 0) {
                targets.push({ wordIndex, phonemes });
            }
        }
        if (targets.length === 0) {
            return null;
        }

        const { pcm: activePcm, offsetSec } = trimSilentPcmEdges({
            samples,
            sampleRate: payload.sampleRate,
        });
        if (activePcm.samples.length < 1600) {
            return null;
        }

        const floatSamples = normalizePcmForWav2Vec2(activePcm.samples);
        const ortModule = await import('onnxruntime-node');

        const logProbsResult = await enqueueInference(async () => {
            // 排队期间若会话已被卸载，跳过本次推理而不触碰已释放句柄。
            const activeSession = session === targetSession ? targetSession : session;
            if (!activeSession) {
                return null;
            }
            const inputName = activeSession.inputNames[0] ?? 'input_values';
            const inputTensor = new ortModule.Tensor('float32', floatSamples, [1, floatSamples.length]);
            let logitsTensor: ort.Tensor | undefined;
            try {
                const outputs = await activeSession.run({ [inputName]: inputTensor });
                const outputName = activeSession.outputNames[0] ?? 'logits';
                logitsTensor = outputs[outputName];
                if (!logitsTensor || logitsTensor.dims.length < 3) {
                    return null;
                }
                const numFrames = Number(logitsTensor.dims[1]);
                const vocabSize = Number(logitsTensor.dims[2]);
                const rawLogits = logitsTensor.data as Float32Array;
                const logProbs = logSoftmaxFrames(rawLogits, numFrames, vocabSize);
                return { logProbs, numFrames, vocabSize };
            } finally {
                inputTensor.dispose?.();
                logitsTensor?.dispose?.();
            }
        });

        if (session) {
            touchIdleTimer();
        }
        if (!logProbsResult) {
            return null;
        }

        const gopOutputs = scoreWordsWithCtcGop(
            logProbsResult.logProbs,
            logProbsResult.numFrames,
            logProbsResult.vocabSize,
            loadedVocab,
            targets,
        );
        if (offsetSec === 0) {
            return gopOutputs;
        }
        return gopOutputs.map((out) => ({
            ...out,
            ...(out.startSec !== undefined ? { startSec: Number((out.startSec + offsetSec).toFixed(3)) } : {}),
            ...(out.endSec !== undefined ? { endSec: Number((out.endSec + offsetSec).toFixed(3)) } : {}),
        }));
    };

    return async (request: ComputeWorkerRequest): Promise<ComputeWorkerResponse> => {
        const requestId = request.requestId;
        try {
            switch (request.method) {
                case 'ping':
                    return {
                        requestId,
                        ok: true,
                        result: { ok: true },
                    };
                case 'dispose':
                    await disposeInternal();
                    return {
                        requestId,
                        ok: true,
                        result: { ok: true },
                    };
                case 'scorePhonemeGop': {
                    const result = await scorePhonemeGop(request.payload);
                    return {
                        requestId,
                        ok: true,
                        result,
                    };
                }
                default: {
                    const unknownMethod = (request as { method?: unknown }).method;
                    return {
                        requestId,
                        ok: false,
                        error: `Unsupported compute worker method: ${String(unknownMethod)}`,
                    };
                }
            }
        } catch (error) {
            return {
                requestId,
                ok: false,
                error: error instanceof Error ? error.message : String(error),
            };
        }
    };
}

if (process.parentPort) {
    const parentPort = process.parentPort;
    const handleRequest = createComputeWorkerHandler();
    parentPort.on('message', (messageEvent) => {
        const raw = isParentPortMessageEvent(messageEvent) ? messageEvent.data : messageEvent;
        if (!isComputeWorkerRequest(raw)) {
            return;
        }
        void handleRequest(raw).then((response) => {
            parentPort.postMessage(response);
        });
    });
}
