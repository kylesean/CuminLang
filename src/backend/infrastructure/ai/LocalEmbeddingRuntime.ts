import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { setTimeout as delay } from 'node:timers/promises';
import { createHash, randomBytes } from 'node:crypto';
import { inject, injectable, optional } from 'inversify';
import { Agent, fetch as undiciFetch } from 'undici';
import { z } from 'zod';

import TYPES from '@/backend/ioc/types';
import { getMainLogger } from '@/backend/infrastructure/logger';
import { trackActiveChildProcess } from '@/backend/infrastructure/system/ActiveChildProcessRegistry';
import type RendererGateway from '@/backend/services/gateways/renderer/RendererGateway';
import type StorageDirectoryProvider from '@/backend/services/gateways/storage/StorageDirectoryProvider';
import { StorageDirectoryTarget } from '@/backend/services/gateways/storage/StorageDirectoryProvider';
import { getRuntimeResourcePath } from '@/backend/utils/runtimeEnv';
import {
    LOCAL_AI_INTEGRITY_MARKER_SUFFIX,
    LOCAL_EMBEDDING_DIMENSION,
    LOCAL_EMBEDDING_MODEL,
    LOCAL_EMBEDDING_MMPROJ,
    LLAMA_RUNTIME_VERSION,
    resolveLlamaRuntimeArchive,
    type LlamaRuntimeArchive,
    type LocalEmbeddingStatus,
} from '@/common/contracts/local-ai';
import {
    ensureLlamaSonameAliases,
    getLlamaExecutablePath,
    getLlamaRuntimeBaseDir,
    getLlamaRuntimeDir,
    installLlamaRuntimeFromArchive,
    isLlamaRuntimeReady,
} from '@/backend/infrastructure/ai/llamaRuntimeInstaller';
import { buildGithubReleaseCandidateUrls } from '@/backend/utils/githubMirrorUrls';
import { probeReachableDownloadUrl } from '@/backend/utils/probeDownloadUrl';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { CommonDownloadPhase } from '@/common/contracts/model-download-phase';

/** 向量维度；EmbeddingGemma 2 固定 768 维，用于拒绝异常响应。 */
const EMBEDDING_DIMENSION = LOCAL_EMBEDDING_DIMENSION;

/** 单次请求最多提交的文本条数，避免一次把整部字幕塞进上下文。 */
const MAX_BATCH_SIZE = 32;

/** 图像向量请求的有界并发度，避免并发过多撑爆本地显存/内存。 */
const IMAGE_EMBEDDING_CONCURRENCY = 3;

/** 单条文本最大字符数，超长文本截断而不是让服务端报错。 */
const MAX_TEXT_LENGTH = 512;

/** 空闲多久后卸载模型进程，避免长期占用内存。 */
const IDLE_UNLOAD_MS = 5 * 60 * 1000;

/** llama-server stderr 尾部诊断缓冲上限（4KB），避免异常刷屏占满内存。 */
const STDERR_TAIL_MAX_CHARS = 4096;

/** 运行时归档下载等待响应头/连接建立的超时（毫秒）。 */
export const RUNTIME_DOWNLOAD_HEADERS_TIMEOUT_MS = 15_000;

/** 运行时归档流式读取的相邻分片最大静默间隔（毫秒），防止半开连接永久挂死。 */
export const RUNTIME_DOWNLOAD_CHUNK_TIMEOUT_MS = 30_000;

/** 解析 llama.cpp 运行时归档的有序候选下载地址（官方直链优先，国内镜像兜底，去重保序）。 */
export function resolveLlamaRuntimeCandidateUrls(archive: Pick<LlamaRuntimeArchive, 'url' | 'urls'>): string[] {
    const raw = archive.urls && archive.urls.length > 0
        ? archive.urls.flatMap((candidate) => buildGithubReleaseCandidateUrls(candidate))
        : buildGithubReleaseCandidateUrls(archive.url);
    return Array.from(new Set(raw));
}

/**
 * 纯回环本地服务不应继承的系统代理变量：
 * 既避免代理把 127.0.0.1 路由绕偏，也避免把敏感代理凭据暴露给本地二进制子进程。
 */
const STRIPPED_PROXY_ENV_KEYS = [
    'HTTP_PROXY',
    'HTTPS_PROXY',
    'ALL_PROXY',
    'http_proxy',
    'https_proxy',
    'all_proxy',
] as const;

/** 判断当前平台/架构随包提供的 llama-server 是否包含 GPU 推理后端（Metal / Vulkan）。 */
export function supportsLlamaGpuLayers(
    platform: NodeJS.Platform = process.platform,
    arch: string = process.arch,
): boolean {
    if (platform === 'darwin') return arch === 'arm64';
    if (platform === 'win32') return arch === 'x64';
    return platform === 'linux';
}

/** 构造传递给本地回环 llama-server 的净化环境变量。 */
export function buildLlamaChildEnv(baseEnv: NodeJS.ProcessEnv, apiKey: string): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = { ...baseEnv };
    for (const key of STRIPPED_PROXY_ENV_KEYS) {
        delete env[key];
    }
    env.LLAMA_API_KEY = apiKey;
    return env;
}

function appendStderrTail(current: string, chunk: string): string {
    if (!chunk) return current;
    if (chunk.length >= STDERR_TAIL_MAX_CHARS) {
        return chunk.slice(chunk.length - STDERR_TAIL_MAX_CHARS);
    }
    const combined = current + chunk;
    return combined.length <= STDERR_TAIL_MAX_CHARS
        ? combined
        : combined.slice(combined.length - STDERR_TAIL_MAX_CHARS);
}

const embeddingResponseSchema = z.object({
    data: z.array(z.object({
        embedding: z.array(z.number()).length(EMBEDDING_DIMENSION),
    })).min(1),
});

/**
 * 本地语义向量运行时。
 *
 * 与对话模型完全隔离：独立的 llama-server 进程、独立的端口与生命周期。
 * 模型未安装、运行时不支持或推理失败时一律返回 `null`，由调用方降级为
 * 词面相似度；语义能力属于增强，不允许阻断内容推荐。
 */
@injectable()
export class LocalEmbeddingRuntime {
    private readonly logger = getMainLogger('LocalEmbeddingRuntime');
    private readonly directLoopbackAgent = new Agent();
    private child: ChildProcess | null = null;
    private childExit: Promise<void> | null = null;
    private endpoint: string | null = null;
    private starting: Promise<string | null> | null = null;
    private idleTimer: ReturnType<typeof setTimeout> | null = null;
    /** 生命周期代数：shutdown 会递增，start 的健康轮询据此放弃被叫停的启动。 */
    private generation = 0;
    /** GPU 启动失败或健康检查超时后记住回退状态，后续启动直接走 CPU（--n-gpu-layers 0）。 */
    private gpuFallbackToCpu = false;
    /** 与推理侧一致的随机鉴权密钥：本机其它进程不能无凭据调用向量接口。 */
    private readonly apiKey = randomBytes(32).toString('hex');
    /** 进行中的下载任务；同一时间只允许一个，防止双写 .part 互相覆写。 */
    private downloadTask: Promise<void> | null = null;
    /** 当前下载任务的取消控制器；remove() 或 cancelDownload() 可中止在途写入。 */
    private downloadController: AbortController | null = null;
    private activeDownloadTarget: 'base' | 'multimodal' = 'base';
    private downloadPhase: CommonDownloadPhase = 'idle';
    private downloadedBytes = 0;
    private totalBytes = 0;
    private lastError: string | null = null;
    private downloadCancelled = false;
    private lastProgressEmitAt = 0;

    public constructor(
        @inject(TYPES.StorageDirectoryProvider) private readonly directories: StorageDirectoryProvider,
        @optional() @inject(TYPES.RendererGateway) private readonly rendererGateway?: RendererGateway,
    ) {}

    /** 模型文件的安装路径。 */
    private async modelPath(): Promise<string> {
        const directory = await this.directories.provideDirectory(StorageDirectoryTarget.MODELS);
        return path.join(directory, LOCAL_EMBEDDING_MODEL.id, LOCAL_EMBEDDING_MODEL.file);
    }

    /** 多模态投影文件的安装路径。 */
    private async mmprojPath(): Promise<string> {
        const directory = await this.directories.provideDirectory(StorageDirectoryTarget.MODELS);
        return path.join(directory, LOCAL_EMBEDDING_MMPROJ.id, LOCAL_EMBEDDING_MMPROJ.file);
    }

    /** 模型文件是否已完整安装；只做体积判断，哈希校验在下载与加载时完成。 */
    private async isModelReady(): Promise<boolean> {
        try {
            const stat = await fs.promises.stat(await this.modelPath());
            return stat.size === LOCAL_EMBEDDING_MODEL.bytes;
        } catch {
            return false;
        }
    }

    /** 推理运行时（llama-server）是否已完整安装。 */
    private async isRuntimeReady(): Promise<boolean> {
        return (await this.resolveRuntimeExecutablePath()) !== null;
    }

    /** 模型与推理运行时是否均已安装就绪。 */
    public async isReady(): Promise<boolean> {
        const [modelReady, runtimeReady] = await Promise.all([
            this.isModelReady(),
            this.isRuntimeReady(),
        ]);
        return modelReady && runtimeReady;
    }

    /**
     * 多模态投影是否已安装。
     *
     * 它是可选的：只有需要图像/音频向量时才安装，文本推荐不依赖它。
     */
    public async isMultimodalReady(): Promise<boolean> {
        try {
            const stat = await fs.promises.stat(await this.mmprojPath());
            return stat.size === LOCAL_EMBEDDING_MMPROJ.bytes;
        } catch {
            return false;
        }
    }

    /** 语义模型状态：是否已安装、体积、下载进度与下载源，供设置页与引导页展示。 */
    public async getStatus(): Promise<LocalEmbeddingStatus> {
        const [modelReady, runtimeReady, multimodalReady, modelFilePath, multimodalFilePath] = await Promise.all([
            this.isModelReady(),
            this.isRuntimeReady(),
            this.isMultimodalReady(),
            this.modelPath(),
            this.mmprojPath(),
        ]);
        const ready = modelReady && runtimeReady;
        const activelyDownloading = this.downloadTask !== null && !this.downloadCancelled;
        return {
            ready,
            runtimeReady,
            name: LOCAL_EMBEDDING_MODEL.name,
            sizeLabel: LOCAL_EMBEDDING_MODEL.sizeLabel,
            bytes: LOCAL_EMBEDDING_MODEL.bytes,
            multimodalReady,
            multimodalBytes: LOCAL_EMBEDDING_MMPROJ.bytes,
            downloading: this.downloadTask !== null,
            activeTarget: this.downloadTask !== null ? this.activeDownloadTarget : null,
            phase: activelyDownloading ? this.downloadPhase : 'idle',
            downloaded: activelyDownloading ? this.downloadedBytes : 0,
            total: activelyDownloading ? this.totalBytes : LOCAL_EMBEDDING_MODEL.bytes,
            error: this.lastError,
            modelPath: modelFilePath,
            multimodalModelPath: multimodalFilePath,
            downloadUrls: [...LOCAL_EMBEDDING_MODEL.urls],
            multimodalDownloadUrls: [...LOCAL_EMBEDDING_MMPROJ.urls],
        };
    }

    /** 主动取消当前进行中的语义模型下载，并立即清理状态快照。 */
    public cancelDownload(): { cancelled: boolean } {
        const hasActive = this.downloadTask !== null || this.downloadController !== null;
        if (hasActive) {
            this.downloadCancelled = true;
            this.downloadController?.abort();
            this.downloadPhase = 'idle';
            this.downloadedBytes = 0;
            this.totalBytes = LOCAL_EMBEDDING_MODEL.bytes;
            this.lastError = null;
            this.emitDownloadProgress(true);
        }
        return { cancelled: hasActive };
    }

    private emitDownloadProgress(force = false): void {
        if (!this.rendererGateway) {
            return;
        }
        const now = Date.now();
        if (!force && now - this.lastProgressEmitAt < 150) {
            return;
        }
        this.lastProgressEmitAt = now;
        const total = this.totalBytes > 0 ? this.totalBytes : LOCAL_EMBEDDING_MODEL.bytes;
        const percent = total > 0
            ? Math.min(100, Math.round((this.downloadedBytes / total) * 100))
            : 0;
        this.rendererGateway.fireAndForget('settings/embedding-model-download-progress', {
            target: this.activeDownloadTarget,
            percent,
            downloaded: this.downloadedBytes,
            total,
            phase: this.downloadPhase,
        });
    }

    /** 计算文件的 SHA256 摘要；按流读取，避免整块载入内存。 */
    private async sha256File(file: string, signal?: AbortSignal): Promise<string> {
        const hash = createHash('sha256');
        const stream = fs.createReadStream(file, signal ? { signal } : {});
        for await (const chunk of stream) hash.update(chunk);
        return hash.digest('hex');
    }

    /**
     * 校验已安装模型文件的 SHA256 完整性，结论记忆在 `.sha256.ok` 标记里。
     *
     * 与推理侧同一威胁模型：只比对字节数分不清「完整」与「恰好同尺寸的损坏
     * 文件」。摘要不符时删除损坏文件并抛错，避免它继续被当成已安装。
     *
     * @param definition 模型定义（含期望摘要）。
     * @param filePath 模型文件路径。
     */
    private async verifyModelIntegrity(
        definition: typeof LOCAL_EMBEDDING_MODEL,
        filePath: string,
    ): Promise<void> {
        const markerPath = `${filePath}${LOCAL_AI_INTEGRITY_MARKER_SUFFIX}`;
        const stat = await fs.promises.stat(filePath);
        try {
            const raw = await fs.promises.readFile(markerPath, 'utf-8');
            const marker = JSON.parse(raw) as { sha256?: string; size?: number; mtimeMs?: number };
            if (marker.sha256 === definition.sha256
                && marker.size === stat.size && marker.mtimeMs === stat.mtimeMs) {
                return;
            }
        } catch {
            // 标记缺失或损坏都按「需要重新校验」处理。
        }
        const digest = await this.sha256File(filePath);
        if (digest !== definition.sha256) {
            await fs.promises.rm(markerPath, { force: true });
            await fs.promises.rm(filePath, { force: true });
            throw new Error(`语义模型「${definition.name}」SHA256 校验失败，文件已损坏并被删除，请重新下载`);
        }
        try {
            await fs.promises.writeFile(markerPath, JSON.stringify({
                modelId: definition.id,
                sha256: definition.sha256,
                size: stat.size,
                mtimeMs: stat.mtimeMs,
            }), 'utf-8');
        } catch (error) {
            this.logger.warn('embedding integrity marker write failed', { filePath, error });
        }
    }

    /**
     * 下载并安装可选的语义模型及配套 llama.cpp 推理运行时。
     *
     * 按需安装运行时（`llama-server`），避免将 ~96 MB 原生二进制打进基础安装包；
     * 若运行时或模型已存在且校验通过则自动跳过对应步骤。
     *
     * @param onProgress 可选进度回调，参数为累计已下载字节数。
     */
    public async download(onProgress?: (downloaded: number) => void): Promise<void> {
        const modelsDir = await this.directories.provideDirectory(StorageDirectoryTarget.MODELS);
        const modelFilePath = path.join(modelsDir, LOCAL_EMBEDDING_MODEL.id, LOCAL_EMBEDDING_MODEL.file);
        const needsRuntime = !(await this.isRuntimeReady());
        let runtimeArchive: LlamaRuntimeArchive | null = null;
        if (needsRuntime) {
            runtimeArchive = resolveLlamaRuntimeArchive();
            if (!runtimeArchive) {
                throw new Error(`当前平台暂不支持本地语义推理运行时：${process.platform}/${process.arch}`);
            }
        }
        const initialTotal = LOCAL_EMBEDDING_MODEL.bytes + (runtimeArchive?.estimatedBytes ?? 0);

        await this.runExclusiveDownload('base', initialTotal, async (signal) => {
            let progressOffset = 0;
            if (runtimeArchive) {
                progressOffset = await this.installRuntimeWithProgress(
                    modelsDir,
                    runtimeArchive,
                    signal,
                    onProgress,
                );
            }
            this.downloadPhase = 'downloading';
            this.downloadedBytes = progressOffset;
            this.totalBytes = progressOffset + LOCAL_EMBEDDING_MODEL.bytes;
            this.emitDownloadProgress(true);
            await this.downloadOne(
                LOCAL_EMBEDDING_MODEL,
                modelFilePath,
                signal,
                onProgress,
                progressOffset,
            );
        });
    }

    /** 下载、SHA-256 校验并解压安装 `llama-server` 运行时。 */
    private async installRuntimeWithProgress(
        modelsDir: string,
        archive: LlamaRuntimeArchive,
        signal: AbortSignal,
        onProgress?: (downloaded: number) => void,
    ): Promise<number> {
        const runtimeBaseDir = getLlamaRuntimeBaseDir(modelsDir);
        await fs.promises.mkdir(runtimeBaseDir, { recursive: true });
        const ext = archive.url.endsWith('.zip') ? '.zip' : '.tar.gz';
        const archivePath = path.join(runtimeBaseDir, `.tmp-llama-${LLAMA_RUNTIME_VERSION}${ext}`);
        const candidateUrls = resolveLlamaRuntimeCandidateUrls(archive);
        const probedUrl = candidateUrls.length > 1
            ? await probeReachableDownloadUrl(candidateUrls, signal)
            : candidateUrls[0] ?? null;
        if (signal.aborted) {
            throw signal.reason instanceof Error ? signal.reason : new Error('本地语义运行时下载已取消');
        }
        const orderedUrls = probedUrl
            ? [probedUrl, ...candidateUrls.filter((candidate) => candidate !== probedUrl)]
            : candidateUrls;

        let downloaded = 0;
        let lastError: Error | null = null;
        let verified = false;
        try {
            for (const url of orderedUrls) {
                if (signal.aborted) {
                    throw signal.reason instanceof Error ? signal.reason : new Error('本地语义运行时下载已取消');
                }
                const attemptController = new AbortController();
                // 将用户取消信号与单源超时信号组合，使单次尝试超时只中止当前候选源而不误伤后续镜像回退。
                const requestSignal = AbortSignal.any([signal, attemptController.signal]);
                let headersTimer: ReturnType<typeof setTimeout> | null = null;
                let chunkTimer: ReturnType<typeof setTimeout> | null = null;
                let attemptDownloaded = 0;
                this.downloadPhase = 'downloading';
                this.downloadedBytes = 0;

                const clearAttemptTimers = () => {
                    if (headersTimer) {
                        clearTimeout(headersTimer);
                        headersTimer = null;
                    }
                    if (chunkTimer) {
                        clearTimeout(chunkTimer);
                        chunkTimer = null;
                    }
                };

                try {
                    headersTimer = setTimeout(() => {
                        attemptController.abort(
                            new Error(`本地语义运行时连接超时（${RUNTIME_DOWNLOAD_HEADERS_TIMEOUT_MS}ms）`),
                        );
                    }, RUNTIME_DOWNLOAD_HEADERS_TIMEOUT_MS);
                    const response = await fetch(url, { signal: requestSignal });
                    if (headersTimer) {
                        clearTimeout(headersTimer);
                        headersTimer = null;
                    }
                    if (!response.ok || !response.body) {
                        await response.body?.cancel().catch(() => undefined);
                        throw new Error(`本地语义运行时下载失败：HTTP ${response.status}`);
                    }
                    const headerBytes = Number.parseInt(response.headers.get('content-length') ?? '0', 10);
                    const expectedArchiveBytes = headerBytes > 0 ? headerBytes : archive.estimatedBytes;
                    this.totalBytes = expectedArchiveBytes + LOCAL_EMBEDDING_MODEL.bytes;
                    this.emitDownloadProgress(true);

                    const resetChunkTimer = () => {
                        if (chunkTimer) {
                            clearTimeout(chunkTimer);
                        }
                        chunkTimer = setTimeout(() => {
                            attemptController.abort(
                                new Error(`本地语义运行时下载读取超时（${RUNTIME_DOWNLOAD_CHUNK_TIMEOUT_MS}ms）`),
                            );
                        }, RUNTIME_DOWNLOAD_CHUNK_TIMEOUT_MS);
                    };

                    const sink = fs.createWriteStream(archivePath);
                    const source = Readable.fromWeb(
                        response.body as unknown as import('node:stream/web').ReadableStream<Uint8Array>,
                    );
                    source.on('data', (chunk: Buffer) => {
                        resetChunkTimer();
                        attemptDownloaded += chunk.length;
                        this.downloadedBytes = attemptDownloaded;
                        this.emitDownloadProgress();
                        onProgress?.(attemptDownloaded);
                    });
                    resetChunkTimer();
                    await pipeline(source, sink, { signal: requestSignal });
                    clearAttemptTimers();

                    this.downloadPhase = 'verifying';
                    this.emitDownloadProgress(true);
                    if (await this.sha256File(archivePath, signal) !== archive.sha256) {
                        throw new Error('本地语义运行时 SHA256 校验失败，请重试');
                    }
                    downloaded = attemptDownloaded;
                    verified = true;
                    break;
                } catch (error) {
                    clearAttemptTimers();
                    await fs.promises.rm(archivePath, { force: true }).catch(() => undefined);
                    if (signal.aborted) {
                        throw error;
                    }
                    lastError = attemptController.signal.aborted && attemptController.signal.reason instanceof Error
                        ? attemptController.signal.reason
                        : (error instanceof Error ? error : new Error(String(error)));
                    this.logger.warn('embedding runtime download attempt failed', {
                        url,
                        error: lastError.message,
                    });
                }
            }

            if (!verified) {
                throw lastError ?? new Error('本地语义运行时下载失败：所有候选地址均无法访问');
            }

            await installLlamaRuntimeFromArchive({
                archivePath,
                modelsDir,
                signal,
            });
            return downloaded;
        } finally {
            await fs.promises.rm(archivePath, { force: true }).catch(() => undefined);
        }
    }

    /**
     * 下载并安装多模态投影文件。
     *
     * 只有需要图像/音频向量时才需要它；文本推荐不依赖。
     *
     * @param onProgress 可选进度回调，参数为已下载字节数。
     */
    public async downloadMultimodal(onProgress?: (downloaded: number) => void): Promise<void> {
        await this.runExclusiveDownload('multimodal', LOCAL_EMBEDDING_MMPROJ.bytes, async (signal) => this.downloadOne(
            LOCAL_EMBEDDING_MMPROJ,
            await this.mmprojPath(),
            signal,
            onProgress,
        ));
    }

    private hasActiveDownload(): boolean {
        return this.downloadTask !== null;
    }

    /** 串行执行下载任务；若上一轮正在取消收尾则等待后再启动，仍在正常下载则直接拒绝。 */
    private async runExclusiveDownload(
        target: 'base' | 'multimodal',
        expectedBytes: number,
        task: (signal: AbortSignal) => Promise<void>,
    ): Promise<void> {
        if (this.downloadTask) {
            if (!this.downloadCancelled) {
                throw new Error('语义模型正在下载，请等待完成后再试');
            }
            await this.downloadTask.catch(() => undefined);
            if (this.hasActiveDownload()) {
                throw new Error('语义模型正在下载，请等待完成后再试');
            }
        }
        const controller = new AbortController();
        this.downloadController = controller;
        this.downloadCancelled = false;
        this.activeDownloadTarget = target;
        this.downloadPhase = 'downloading';
        this.downloadedBytes = 0;
        this.totalBytes = expectedBytes;
        this.lastError = null;
        this.emitDownloadProgress(true);
        const running = task(controller.signal);
        this.downloadTask = running;
        try {
            await running;
            this.downloadPhase = 'idle';
            this.downloadedBytes = this.totalBytes;
            this.emitDownloadProgress(true);
        } catch (error) {
            const cancelled = this.downloadCancelled || controller.signal.aborted;
            this.downloadPhase = 'idle';
            this.downloadedBytes = 0;
            this.lastError = cancelled
                ? null
                : (error instanceof Error ? error.message : String(error));
            this.emitDownloadProgress(true);
            if (!cancelled) {
                throw error;
            }
        } finally {
            if (this.downloadTask === running) {
                this.downloadTask = null;
            }
            if (this.downloadController === controller) {
                this.downloadController = null;
            }
        }
    }

    /**
     * 下载并校验单个模型文件。
     *
     * 先写 `.part` 再校验体积与 SHA-256，校验通过才改名，避免半截文件被当成已安装。
     *
     * @param definition 模型定义（含体积、哈希与下载源）。
     * @param modelPath 目标路径。
     * @param onProgress 可选进度回调。
     * @param progressOffset 前置步骤（如运行时下载）已计入的总进度偏移字节数。
     */
    private async downloadOne(
        definition: typeof LOCAL_EMBEDDING_MODEL,
        modelPath: string,
        signal: AbortSignal,
        onProgress?: (downloaded: number) => void,
        progressOffset = 0,
    ): Promise<void> {
        try {
            const stat = await fs.promises.stat(modelPath);
            if (stat.size === definition.bytes) {
                // 同尺寸文件不能只看体积：损坏文件会被当成已安装继续使用。
                // 校验失败（文件已被删除）时继续走重新下载，而不是把错误抛给用户。
                try {
                    await this.verifyModelIntegrity(definition, modelPath);
                    this.downloadedBytes = progressOffset + definition.bytes;
                    this.emitDownloadProgress(true);
                    onProgress?.(this.downloadedBytes);
                    return;
                } catch {
                    // 继续下载。
                }
            }
        } catch {
            // 文件不存在，继续下载。
        }
        await fs.promises.mkdir(path.dirname(modelPath), { recursive: true });
        const partialPath = `${modelPath}.part`;
        const url = await probeReachableDownloadUrl(definition.urls, signal)
            ?? definition.urls[0];
        const response = await fetch(url, { signal });
        if (!response.ok || !response.body) {
            throw new Error(`语义模型下载失败：HTTP ${response.status}`);
        }
        let downloaded = 0;
        const sink = fs.createWriteStream(partialPath);
        const source = Readable.fromWeb(response.body as unknown as import('node:stream/web').ReadableStream<Uint8Array>);
        source.on('data', (chunk: Buffer) => {
            downloaded += chunk.length;
            const cumulative = progressOffset + downloaded;
            this.downloadedBytes = cumulative;
            this.emitDownloadProgress();
            onProgress?.(cumulative);
        });
        try {
            await pipeline(source, sink, { signal });
        } catch (error) {
            await fs.promises.rm(partialPath, { force: true }).catch(() => undefined);
            throw error;
        }
        this.downloadPhase = 'verifying';
        this.emitDownloadProgress(true);
        // 校验必须重读落盘文件而不是在下载流上顺手累积：并发写入器写过同一
        // `.part` 时，流哈希对应的是自己流过的字节，磁盘上可能是另一个写入器的
        // 数据。体积也以落盘为准。
        if (await this.sha256File(partialPath) !== definition.sha256
            || await new Promise<number>((resolve, reject) => {
                fs.stat(partialPath, (error, stat) => error ? reject(error) : resolve(stat.size));
            }) !== definition.bytes) {
            await fs.promises.rm(partialPath, { force: true });
            throw new Error('语义模型校验失败，请重试');
        }
        await fs.promises.rename(partialPath, modelPath);
        try {
            await this.verifyModelIntegrity(definition, modelPath);
        } catch (error) {
            // 下载链路已做落盘哈希校验，这里失败属于异常状态：清掉刚装的文件，
            // 保持「已安装即可用」的约定。
            await fs.promises.rm(modelPath, { force: true });
            throw error;
        }
    }

    /**
     * 删除已安装的语义模型、多模态投影与按需下载的 llama.cpp 运行时。
     *
     * 先停进程（等待真正退出）再删文件：Windows 下运行中的文件无法删除，
     * 只发 SIGTERM 不等待会在 Windows 上静默删不掉。续传残留与完整性标记一并清理。
     *
     * @returns 实际删除的模型文件数。
     */
    public async remove(): Promise<number> {
        this.downloadController?.abort();
        await this.downloadTask?.catch(() => undefined);
        await this.shutdown();
        let removed = 0;
        for (const target of [await this.modelPath(), await this.mmprojPath()]) {
            try {
                await fs.promises.rm(target, { force: true });
                removed += 1;
            } catch {
                // 文件本就不存在时忽略。
            }
            await fs.promises.rm(`${target}.part`, { force: true }).catch(() => undefined);
            await fs.promises.rm(`${target}${LOCAL_AI_INTEGRITY_MARKER_SUFFIX}`, { force: true }).catch(() => undefined);
        }
        const modelsDir = await this.directories.provideDirectory(StorageDirectoryTarget.MODELS);
        await fs.promises.rm(getLlamaRuntimeBaseDir(modelsDir), { recursive: true, force: true }).catch(() => undefined);
        return removed;
    }

    /**
     * 批量生成语义向量。
     *
     * @param texts 待向量化文本；空数组直接返回空结果。
     * @returns 与输入顺序一致的向量；模型不可用或请求失败时为 `null`。
     */
    public async embed(texts: readonly string[]): Promise<number[][] | null> {
        if (texts.length === 0) {
            return [];
        }
        const endpoint = await this.ensureStarted();
        if (!endpoint || this.endpoint !== endpoint) {
            return null;
        }
        this.touch();
        const normalized = texts.map((text) => text.trim().slice(0, MAX_TEXT_LENGTH));
        const batches: number[][][] = [];
        for (let offset = 0; offset < normalized.length; offset += MAX_BATCH_SIZE) {
            const batch = normalized.slice(offset, offset + MAX_BATCH_SIZE);
            const response = await this.requestBatch(endpoint, batch);
            if (!response) {
                return null;
            }
            batches.push(response);
        }
        return batches.flat();
    }

    /**
     * 批量生成图像向量。
     *
     * 需要多模态投影（mmproj）已安装；未安装时返回 `null`，由调用方跳过帧理解，
     * 而不是把「没有视觉能力」伪装成零向量。
     *
     * @param images 图像字节（JPEG/PNG）与 MIME 类型。
     * @returns 与输入顺序一致的向量；不可用时为 `null`。
     */
    public async embedImages(
        images: ReadonlyArray<{ data: Buffer; mimeType: string }>,
    ): Promise<number[][] | null> {
        if (images.length === 0) {
            return [];
        }
        if (!await this.isMultimodalReady()) {
            return null;
        }
        const endpoint = await this.ensureStarted();
        if (!endpoint || this.endpoint !== endpoint) {
            return null;
        }
        this.touch();
        const results = new Array<number[] | null>(images.length).fill(null);
        let cursor = 0;
        let failed = false;
        let hasError = false;
        let firstError: unknown = null;
        const workerCount = Math.min(IMAGE_EMBEDDING_CONCURRENCY, images.length);

        const runWorker = async (): Promise<void> => {
            while (!failed && !hasError) {
                if (this.endpoint !== endpoint) {
                    failed = true;
                    return;
                }
                const index = cursor++;
                if (index >= images.length) {
                    return;
                }
                try {
                    const vector = await this.requestImageEmbedding(endpoint, images[index]);
                    if (!vector) {
                        failed = true;
                        return;
                    }
                    results[index] = vector;
                } catch (error) {
                    if (!hasError) {
                        hasError = true;
                        firstError = error;
                    }
                    return;
                }
            }
        };

        await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
        if (hasError) {
            throw firstError;
        }
        if (failed || this.endpoint !== endpoint) {
            return null;
        }
        return results as number[][];
    }

    private async terminateChildProcess(child: ChildProcess, exited: Promise<void> | null): Promise<void> {
        if (this.child === child) {
            this.child = null;
            this.endpoint = null;
            this.childExit = null;
        }
        child.kill();
        const forceTimer = setTimeout(() => child.kill('SIGKILL'), 3000);
        try {
            await exited;
        } finally {
            clearTimeout(forceTimer);
        }
        this.logger.info('embedding runtime stopped', { pid: child.pid });
    }

    /**
     * 停止模型进程；应用退出、空闲卸载或显式删除时调用。
     *
     * 等待子进程真正退出（3 秒后强制 SIGKILL）：Windows 下不等待就删文件会
     * 静默失败；应用退出链也依赖 shutdown 完成后不再留进程。
     */
    public async shutdown(): Promise<void> {
        this.generation += 1;
        if (this.idleTimer) {
            clearTimeout(this.idleTimer);
            this.idleTimer = null;
        }
        const child = this.child;
        const exited = this.childExit;
        this.child = null;
        this.endpoint = null;
        this.starting = null;
        this.childExit = null;
        if (!child) {
            return;
        }
        await this.terminateChildProcess(child, exited);
    }

    /**
     * 惰性启动：并发调用共享同一个启动 Promise，失败后允许下次重试。
     */
    private async ensureStarted(): Promise<string | null> {
        if (this.endpoint) {
            return this.endpoint;
        }
        if (this.starting) {
            return this.starting;
        }
        this.starting = this.start();
        try {
            return await this.starting;
        } finally {
            this.starting = null;
        }
    }

    private async start(): Promise<string | null> {
        // 生命周期代数：本代启动若被 shutdown 叫停，必须停止并清理已启动进程。
        const generation = ++this.generation;
        if (!await this.isReady() || generation !== this.generation) {
            this.logger.debug('embedding model not installed, skip semantic index');
            return null;
        }
        // 加载前强制完整性校验：同尺寸的损坏文件不得进入推理进程。
        // 校验失败（损坏文件已被删除）按不可用降级，语义推荐回到词面相似度。
        const modelPath = await this.modelPath();
        try {
            await this.verifyModelIntegrity(LOCAL_EMBEDDING_MODEL, modelPath);
        } catch (error) {
            this.logger.warn('embedding model integrity check failed', { error });
            return null;
        }
        if (generation !== this.generation) {
            return null;
        }
        const runtimePath = await this.resolveRuntimeExecutablePath();
        if (!runtimePath) {
            this.logger.warn('embedding runtime missing, skip semantic index');
            return null;
        }
        ensureLlamaSonameAliases(path.dirname(runtimePath), process.platform);
        // 多模态投影只在已安装时挂载：未安装时纯文本向量照常工作，
        // 不会因为缺文件而让整个语义能力不可用。
        let mmprojFilePath: string | null = null;
        if (await this.isMultimodalReady()) {
            try {
                const candidate = await this.mmprojPath();
                await this.verifyModelIntegrity(LOCAL_EMBEDDING_MMPROJ, candidate);
                mmprojFilePath = candidate;
            } catch (error) {
                this.logger.warn('embedding mmproj integrity check failed, skip multimodal', { error });
                await fs.promises.rm(await this.mmprojPath(), { force: true }).catch(() => undefined);
            }
        }
        if (generation !== this.generation) {
            return null;
        }

        // 与 gpuAcceleration.ts 保持一致：支持 GPU 后端的平台优先传 `--n-gpu-layers 99`
        // 将全部层卸载到 GPU，兼容各版本 llama.cpp CLI；失败时自动回退到 `--n-gpu-layers 0`。
        const tryGpu = !this.gpuFallbackToCpu && supportsLlamaGpuLayers();
        const firstAttempt = await this.launchServer({
            runtimePath,
            modelPath,
            mmprojFilePath,
            gpuLayers: tryGpu ? 99 : 0,
            generation,
        });
        if (firstAttempt.endpoint || firstAttempt.aborted) {
            return firstAttempt.endpoint;
        }
        if (!tryGpu) {
            return null;
        }

        this.gpuFallbackToCpu = true;
        this.logger.warn('embedding runtime GPU launch failed, retrying with CPU fallback (--n-gpu-layers 0)');
        const cpuAttempt = await this.launchServer({
            runtimePath,
            modelPath,
            mmprojFilePath,
            gpuLayers: 0,
            generation,
        });
        return cpuAttempt.endpoint;
    }

    private async launchServer(params: {
        runtimePath: string;
        modelPath: string;
        mmprojFilePath: string | null;
        gpuLayers: number;
        generation: number;
    }): Promise<{ endpoint: string | null; aborted: boolean }> {
        const port = await this.reservePort();
        if (!port || params.generation !== this.generation) {
            return { endpoint: null, aborted: params.generation !== this.generation };
        }
        const args = [
            '--model', params.modelPath,
            '--host', '127.0.0.1',
            '--port', String(port),
            '--embeddings',
            '--pooling', 'mean',
            '--ctx-size', '512',
            '--n-gpu-layers', String(params.gpuLayers),
            '--no-webui',
        ];
        if (params.mmprojFilePath) {
            args.push('--mmproj', params.mmprojFilePath);
        }
        if (params.generation !== this.generation) {
            return { endpoint: null, aborted: true };
        }

        const child = spawn(params.runtimePath, args, {
            windowsHide: true,
            stdio: ['ignore', 'ignore', 'pipe'],
            env: buildLlamaChildEnv(process.env, this.apiKey),
        });
        trackActiveChildProcess(child);
        this.child = child;
        const stderrDecoder = new StringDecoder('utf8');
        let stderrTail = '';
        child.stderr?.on('data', (chunk: Buffer | string) => {
            const text = typeof chunk === 'string' ? chunk : stderrDecoder.write(chunk);
            stderrTail = appendStderrTail(stderrTail, text);
        });
        const exited = new Promise<void>((resolve) => child.once('close', () => {
            stderrTail = appendStderrTail(stderrTail, stderrDecoder.end());
            resolve();
        }));
        this.childExit = exited;
        const failureRef: { current: Error | null } = { current: null };
        child.once('error', (error) => {
            failureRef.current = error;
        });
        child.once('close', (code) => {
            if (this.child === child) {
                this.child = null;
                this.endpoint = null;
                this.childExit = null;
            }
            failureRef.current = failureRef.current ?? new Error(`本地向量进程退出：${code}`);
        });
        const endpoint = `http://127.0.0.1:${port}`;
        const deadline = Date.now() + 30_000;
        while (Date.now() < deadline) {
            if (params.generation !== this.generation) {
                // 启动期间被 shutdown 叫停：显式杀掉刚 spawn 的子进程，防止孤儿进程驻留。
                await this.terminateChildProcess(child, exited);
                return { endpoint: null, aborted: true };
            }
            if (failureRef.current) {
                await this.terminateChildProcess(child, exited);
                this.logger.warn('embedding runtime failed to start', {
                    gpuLayers: params.gpuLayers,
                    error: failureRef.current.message,
                    stderrTail: stderrTail.trim(),
                });
                return { endpoint: null, aborted: false };
            }
            try {
                const response = await undiciFetch(`${endpoint}/health`, {
                    dispatcher: this.directLoopbackAgent,
                    signal: AbortSignal.timeout(1_000),
                    headers: { Authorization: `Bearer ${this.apiKey}` },
                });
                if (response.ok) {
                    if (params.generation !== this.generation) {
                        await this.terminateChildProcess(child, exited);
                        return { endpoint: null, aborted: true };
                    }
                    this.endpoint = endpoint;
                    return { endpoint, aborted: false };
                }
                await response.body?.cancel();
            } catch {
                // 模型仍在加载，继续等待。
            }
            await delay(250);
        }
        await this.terminateChildProcess(child, exited);
        this.logger.warn('embedding runtime start timed out', {
            gpuLayers: params.gpuLayers,
            stderrTail: stderrTail.trim(),
        });
        return { endpoint: null, aborted: false };
    }

    private async requestBatch(endpoint: string, batch: string[]): Promise<number[][] | null> {
        try {
            const response = await undiciFetch(`${endpoint}/v1/embeddings`, {
                method: 'POST',
                dispatcher: this.directLoopbackAgent,
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.apiKey}` },
                body: JSON.stringify({ input: batch }),
                signal: AbortSignal.timeout(15_000),
            });
            if (!response.ok) {
                await response.body?.cancel();
                this.logger.warn('embedding request failed', { status: response.status });
                return null;
            }
            const parsed = embeddingResponseSchema.safeParse(await response.json());
            if (!parsed.success || parsed.data.data.length !== batch.length) {
                this.logger.warn('embedding response invalid');
                return null;
            }
            return parsed.data.data.map((item) => item.embedding);
        } catch (error) {
            this.logger.warn('embedding request error', {
                error: error instanceof Error ? error.message : String(error),
            });
            return null;
        }
    }

    /**
     * 请求单张图像的向量。
     *
     * llama-server 的多模态 embedding 用 `content` 数组表达一条输入
     * （`{ content: [{ type: 'image_url', ... }] }`），而不是 OpenAI 的
     * `{ type: 'image_url' }` 顶层项；后者会被当成非法 prompt 拒绝。
     * 解析与文本共用同一套维度校验，维度不符即视为失败并降级。
     */
    private async requestImageEmbedding(
        endpoint: string,
        image: { data: Buffer; mimeType: string },
    ): Promise<number[] | null> {
        try {
            const response = await undiciFetch(`${endpoint}/v1/embeddings`, {
                method: 'POST',
                dispatcher: this.directLoopbackAgent,
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.apiKey}` },
                body: JSON.stringify({
                    input: [{
                        content: [{
                            type: 'image_url',
                            image_url: {
                                url: `data:${image.mimeType};base64,${image.data.toString('base64')}`,
                            },
                        }],
                    }],
                }),
                signal: AbortSignal.timeout(30_000),
            });
            if (!response.ok) {
                await response.body?.cancel();
                this.logger.warn('image embedding request failed', { status: response.status });
                return null;
            }
            const parsed = embeddingResponseSchema.safeParse(await response.json());
            if (!parsed.success || parsed.data.data.length !== 1) {
                this.logger.warn('image embedding response invalid');
                return null;
            }
            return parsed.data.data[0].embedding;
        } catch (error) {
            this.logger.warn('image embedding request error', {
                error: error instanceof Error ? error.message : String(error),
            });
            return null;
        }
    }

    /** 每次成功请求后重置空闲计时；到期后主动卸载，下次按需重启。 */
    private touch(): void {
        if (this.idleTimer) {
            clearTimeout(this.idleTimer);
        }
        this.idleTimer = setTimeout(() => {
            this.logger.debug('embedding runtime idle unload');
            void this.shutdown();
        }, IDLE_UNLOAD_MS);
        this.idleTimer.unref?.();
    }

    /**
     * 优先解析用户模型目录下按需安装的 `llama-server`，若开发机手动预置了
     * 遗留的 `resources/lib/llama` 目录则回退读取，兼容离线开发调试。
     */
    private async resolveRuntimeExecutablePath(): Promise<string | null> {
        const modelsDir = await this.directories.provideDirectory(StorageDirectoryTarget.MODELS);
        const userRuntimeDir = getLlamaRuntimeDir(modelsDir);
        if (isLlamaRuntimeReady(userRuntimeDir)) {
            return getLlamaExecutablePath(userRuntimeDir);
        }
        const legacyRuntimeDir = getRuntimeResourcePath(
            'lib',
            'llama',
            LLAMA_RUNTIME_VERSION,
            `${process.platform}-${process.arch}`,
        );
        if (isLlamaRuntimeReady(legacyRuntimeDir)) {
            return getLlamaExecutablePath(legacyRuntimeDir);
        }
        return null;
    }

    private async reservePort(): Promise<number | null> {
        return new Promise((resolve) => {
            const server = net.createServer();
            server.unref();
            server.on('error', () => resolve(null));
            server.listen(0, '127.0.0.1', () => {
                const address = server.address();
                if (!address || typeof address === 'string') {
                    server.close(() => resolve(null));
                    return;
                }
                const { port } = address;
                server.close(() => resolve(port));
            });
        });
    }
}
