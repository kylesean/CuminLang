import fs from 'node:fs';
import path from 'path';
import { inject, injectable, optional } from 'inversify';
import type * as ort from 'onnxruntime-node';
import TYPES from '@/backend/ioc/types';
import { getMainLogger } from '@/backend/infrastructure/logger';
import type { ComputeWorkerClient } from '@/backend/infrastructure/worker/ComputeWorkerClient';
import type FileSystemGateway from '@/backend/services/gateways/storage/FileSystemGateway';
import type StorageDirectoryProvider from '@/backend/services/gateways/storage/StorageDirectoryProvider';
import { StorageDirectoryTarget } from '@/backend/services/gateways/storage/StorageDirectoryProvider';
import {
    PHONEME_GOP_MODEL_DIRECTORY,
    PHONEME_GOP_MODEL_FILE,
    PHONEME_GOP_VOCAB_FILE,
} from '@/backend/services/models/phonemeGopModel';
import type { PcmAudio } from '@/common/utils/practice/rhythmFeedback';
import {
    ipaToPhonemeTokens,
    logSoftmaxFrames,
    scoreWordsWithCtcGop,
    trimSilentPcmEdges,
    type WordPhonemeGopOutput,
    type WordPhonemeTarget,
} from '@/common/utils/practice/phonemeGop';

/** 空闲无推理调用后自动卸载 ONNX 会话（~230MB）的时长。 */
export const PHONEME_GOP_IDLE_UNLOAD_MS = 5 * 60 * 1000;

interface LoadedGopModel {
    session: ort.InferenceSession;
    vocab: Record<string, number>;
}

export default interface PhonemeGopService {
    /** 检查离线音素 GOP 模型与词表是否已安装就绪。 */
    isReady(): Promise<boolean>;

    /**
     * 对 16kHz PCM 录音执行离线音素强制对齐与 GOP 评分。
     * 模型未安装或分析失败时返回 null，由上层降级为纯 ASR 评分。
     */
    scoreWords(params: {
        pcm: PcmAudio;
        words: readonly string[];
        lookupPhonetic: (word: string) => string | null;
    }): Promise<WordPhonemeGopOutput[] | null>;

    /** 释放已加载的 ONNX 推理会话与空闲卸载定时器。 */
    dispose(): Promise<void>;
}

@injectable()
export class PhonemeGopServiceImpl implements PhonemeGopService {
    private readonly logger = getMainLogger('PhonemeGopService');
    private session: ort.InferenceSession | null = null;
    private vocab: Record<string, number> | null = null;
    private loadedModelKey: string | null = null;
    /** 并发加载单飞锁，避免同时创建多个 ~230MB ONNX 会话并泄漏旧句柄。 */
    private loadingPromise: Promise<LoadedGopModel | null> | null = null;
    /** 串行化 native session.run 与 session.release，避免并发推理冲突或释放竞态。 */
    private inferenceQueue: Promise<unknown> = Promise.resolve();
    private idleTimer: ReturnType<typeof setTimeout> | null = null;
    /** 生命周期代数：dispose 递增，阻断在途加载把已取消的会话写回缓存。 */
    private generation = 0;

    constructor(
        @inject(TYPES.StorageDirectoryProvider) private readonly storageDirectoryProvider: StorageDirectoryProvider,
        @inject(TYPES.FileSystemGateway) private readonly fileSystemGateway: FileSystemGateway,
        @optional() @inject(TYPES.ComputeWorkerClient) private readonly computeWorker?: ComputeWorkerClient,
    ) {}

    public async isReady(): Promise<boolean> {
        const paths = await this.resolvePaths();
        const [modelExists, vocabExists] = await Promise.all([
            this.fileSystemGateway.fileExists(paths.modelPath),
            this.fileSystemGateway.fileExists(paths.vocabPath),
        ]);
        return modelExists && vocabExists;
    }

    public async scoreWords(params: {
        pcm: PcmAudio;
        words: readonly string[];
        lookupPhonetic: (word: string) => string | null;
    }): Promise<WordPhonemeGopOutput[] | null> {
        if (params.pcm.samples.length < 1600 || params.words.length === 0) {
            return null;
        }
        try {
            let cachedPhonetics: Array<string | null> | null = null;
            if (this.computeWorker?.isAvailable()) {
                const { modelPath, vocabPath } = await this.resolvePaths();
                const [modelExists, vocabExists] = await Promise.all([
                    this.fileSystemGateway.fileExists(modelPath),
                    this.fileSystemGateway.fileExists(vocabPath),
                ]);
                if (!modelExists || !vocabExists) {
                    return null;
                }
                cachedPhonetics = params.words.map((word) => params.lookupPhonetic(word));
                if (cachedPhonetics.every((ipa) => !ipa)) {
                    return null;
                }
                try {
                    const pcmSamples = params.pcm.samples.byteOffset === 0
                        && params.pcm.samples.byteLength === params.pcm.samples.buffer.byteLength
                        ? params.pcm.samples
                        : params.pcm.samples.slice();
                    return await this.computeWorker.scorePhonemeGop({
                        modelPath,
                        vocabPath,
                        pcmSamples,
                        sampleRate: params.pcm.sampleRate,
                        words: params.words,
                        phonetics: cachedPhonetics,
                    });
                } catch (workerError) {
                    this.logger.warn('计算子进程音素 GOP 推理失败，回退到主进程执行', {
                        error: workerError instanceof Error ? workerError.message : String(workerError),
                    });
                }
            }

            const loaded = await this.ensureLoaded();
            if (!loaded) {
                return null;
            }
            const { session, vocab } = loaded;
            const targets: WordPhonemeTarget[] = [];
            params.words.forEach((word, wordIndex) => {
                const ipa = cachedPhonetics ? cachedPhonetics[wordIndex] : params.lookupPhonetic(word);
                if (!ipa) return;
                const phonemes = ipaToPhonemeTokens(ipa, vocab);
                if (phonemes.length > 0) {
                    targets.push({ wordIndex, phonemes });
                }
            });
            if (targets.length === 0) {
                return null;
            }

            // 先裁剪首尾长静音再做 Wav2Vec2 归一化，防止思考停顿拖偏特征均值与 CTC 对齐
            const { pcm: activePcm, offsetSec } = trimSilentPcmEdges(params.pcm);
            if (activePcm.samples.length < 1600) {
                return null;
            }
            const floatSamples = this.normalizePcmForWav2Vec2(activePcm.samples);
            const ortModule = await import('onnxruntime-node');

            const logProbsResult = await this.enqueueInference(async () => {
                // 等待队列期间若会话已被卸载或替换，则跳过本次推理而不触碰已释放句柄。
                const activeSession = this.session === session ? session : this.session;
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

            if (this.session) {
                this.touchIdleTimer();
            }
            if (!logProbsResult) {
                return null;
            }

            const gopOutputs = scoreWordsWithCtcGop(
                logProbsResult.logProbs,
                logProbsResult.numFrames,
                logProbsResult.vocabSize,
                vocab,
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
        } catch (error) {
            this.logger.warn('离线音素 GOP 推理失败，自动回退到 ASR 评分', {
                error: error instanceof Error ? error.message : String(error),
            });
            return null;
        }
    }

    public async dispose(): Promise<void> {
        this.generation += 1;
        this.clearIdleTimer();
        await this.enqueueInference(async () => {
            const existing = this.session;
            this.session = null;
            this.vocab = null;
            this.loadedModelKey = null;
            if (existing) {
                await this.releaseSession(existing);
            }
        });
    }

    private normalizePcmForWav2Vec2(samples: Int16Array): Float32Array {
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

    private async resolvePaths(): Promise<{ modelPath: string; vocabPath: string }> {
        const modelsRoot = await this.storageDirectoryProvider.provideDirectory(StorageDirectoryTarget.MODELS);
        const dir = path.join(modelsRoot, PHONEME_GOP_MODEL_DIRECTORY);
        return {
            modelPath: path.join(dir, PHONEME_GOP_MODEL_FILE),
            vocabPath: path.join(dir, PHONEME_GOP_VOCAB_FILE),
        };
    }

    private async ensureLoaded(): Promise<LoadedGopModel | null> {
        if (this.loadingPromise) {
            return this.loadingPromise;
        }
        const task = this.loadModelIfNeeded();
        this.loadingPromise = task;
        try {
            return await task;
        } finally {
            if (this.loadingPromise === task) {
                this.loadingPromise = null;
            }
        }
    }

    private async loadModelIfNeeded(): Promise<LoadedGopModel | null> {
        const loadGeneration = this.generation;
        const { modelPath, vocabPath } = await this.resolvePaths();
        const [modelExists, vocabExists] = await Promise.all([
            this.fileSystemGateway.fileExists(modelPath),
            this.fileSystemGateway.fileExists(vocabPath),
        ]);
        if (!modelExists || !vocabExists) {
            if (this.session) {
                await this.dispose();
            }
            return null;
        }

        const modelKey = await this.buildModelCacheKey(modelPath);
        if (!modelKey) {
            if (this.session) {
                await this.dispose();
            }
            return null;
        }

        if (this.session && this.vocab && this.loadedModelKey === modelKey) {
            this.touchIdleTimer();
            return { session: this.session, vocab: this.vocab };
        }

        const vocabText = await this.fileSystemGateway.readTextFile(vocabPath);
        const vocab = JSON.parse(vocabText) as Record<string, number>;
        const ortModule = await import('onnxruntime-node');
        const session = await ortModule.InferenceSession.create(modelPath, {
            executionProviders: ['cpu'],
            graphOptimizationLevel: 'all',
        });

        // 加载耗时期间若已被外部 dispose，立即释放刚建好的会话，防止泄漏。
        if (this.generation !== loadGeneration) {
            await this.releaseSession(session);
            return null;
        }

        const previousSession = this.session;
        this.session = session;
        this.vocab = vocab;
        this.loadedModelKey = modelKey;
        if (previousSession && previousSession !== session) {
            void this.enqueueInference(async () => {
                await this.releaseSession(previousSession);
            }).catch(() => undefined);
        }
        this.touchIdleTimer();
        this.logger.info('离线音素 GOP 模型已加载', { modelPath });
        return { session, vocab };
    }

    private async buildModelCacheKey(modelPath: string): Promise<string | null> {
        try {
            const stat = await fs.promises.stat(modelPath);
            return `${modelPath}\u001f${stat.mtimeMs}\u001f${stat.size}`;
        } catch {
            return null;
        }
    }

    private enqueueInference<T>(task: () => Promise<T>): Promise<T> {
        const next = this.inferenceQueue.then(task, task);
        this.inferenceQueue = next.then(() => undefined, () => undefined);
        return next;
    }

    private touchIdleTimer(): void {
        this.clearIdleTimer();
        this.idleTimer = setTimeout(() => {
            this.logger.debug('phoneme GOP session idle unload');
            void this.dispose();
        }, PHONEME_GOP_IDLE_UNLOAD_MS);
        this.idleTimer.unref?.();
    }

    private clearIdleTimer(): void {
        if (this.idleTimer) {
            clearTimeout(this.idleTimer);
            this.idleTimer = null;
        }
    }

    private async releaseSession(session: ort.InferenceSession): Promise<void> {
        try {
            const releasable = session as ort.InferenceSession & { release?: () => Promise<void> };
            await releasable.release?.();
        } catch (error) {
            this.logger.warn('phoneme GOP session release failed', {
                error: error instanceof Error ? error.message : String(error),
            });
        }
    }
}
