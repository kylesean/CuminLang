import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import * as tarFs from 'tar-fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const spawnMock = vi.fn();
const undiciFetchMock = vi.fn();
const trackActiveChildProcessMock = vi.fn();
const loggerWarnMock = vi.fn();

vi.mock('electron', () => ({
    app: {
        isPackaged: false,
        getPath: () => '/tmp/dashplayer-embedding-test-userdata',
        getVersion: () => '6.1.0',
    },
    ipcMain: undefined,
    ipcRenderer: undefined,
}));

vi.mock('node:child_process', async (importOriginal) => {
    const actual = await importOriginal<typeof import('node:child_process')>();
    return {
        ...actual,
        default: { ...actual, spawn: (...args: unknown[]) => spawnMock(...args) },
        spawn: (...args: unknown[]) => spawnMock(...args),
    };
});

vi.mock('undici', async (importOriginal) => {
    const actual = await importOriginal<typeof import('undici')>();
    return {
        ...actual,
        fetch: (...args: unknown[]) => undiciFetchMock(...args),
    };
});

vi.mock('@/backend/infrastructure/system/ActiveChildProcessRegistry', () => ({
    trackActiveChildProcess: (...args: unknown[]) => trackActiveChildProcessMock(...args),
}));

vi.mock('@/backend/infrastructure/logger', () => ({
    getMainLogger: () => ({
        debug: vi.fn(),
        info: vi.fn(),
        warn: (...args: unknown[]) => loggerWarnMock(...args),
        error: vi.fn(),
    }),
}));

import {
    buildLlamaChildEnv,
    LocalEmbeddingRuntime,
    resolveLlamaRuntimeCandidateUrls,
    RUNTIME_DOWNLOAD_CHUNK_TIMEOUT_MS,
    RUNTIME_DOWNLOAD_HEADERS_TIMEOUT_MS,
    supportsLlamaGpuLayers,
} from '@/backend/infrastructure/ai/LocalEmbeddingRuntime';
import {
    getLlamaExecutablePath,
    getLlamaRuntimeDir,
    llamaDependencyPrefixesFor,
} from '@/backend/infrastructure/ai/llamaRuntimeInstaller';
import { StorageDirectoryTarget } from '@/backend/services/gateways/storage/StorageDirectoryProvider';
import {
    LOCAL_AI_INTEGRITY_MARKER_SUFFIX,
    LOCAL_EMBEDDING_DIMENSION,
    LOCAL_EMBEDDING_MODEL,
    LOCAL_EMBEDDING_MMPROJ,
    LLAMA_RUNTIME_VERSION,
    type LlamaRuntimeArchive,
} from '@/common/contracts/local-ai';

class FakeLlamaChildProcess extends EventEmitter {
    public readonly pid = 42424;
    public readonly stderr = new EventEmitter();
    public killed = false;
    public kill = vi.fn(() => {
        if (!this.killed) {
            this.killed = true;
            queueMicrotask(() => this.emit('close', 0));
        }
        return true;
    });
}

async function seedSparseVerifiedModel(modelsDir: string): Promise<string> {
    const modelDir = path.join(modelsDir, LOCAL_EMBEDDING_MODEL.id);
    await fs.mkdir(modelDir, { recursive: true });
    const modelPath = path.join(modelDir, LOCAL_EMBEDDING_MODEL.file);
    const handle = await fs.open(modelPath, 'w');
    try {
        await handle.truncate(LOCAL_EMBEDDING_MODEL.bytes);
    } finally {
        await handle.close();
    }
    const stat = await fs.stat(modelPath);
    await fs.writeFile(
        `${modelPath}${LOCAL_AI_INTEGRITY_MARKER_SUFFIX}`,
        JSON.stringify({
            modelId: LOCAL_EMBEDDING_MODEL.id,
            sha256: LOCAL_EMBEDDING_MODEL.sha256,
            size: stat.size,
            mtimeMs: stat.mtimeMs,
        }),
        'utf-8',
    );
    return modelPath;
}

async function seedMockRuntime(modelsDir: string): Promise<string> {
    const runtimeDir = getLlamaRuntimeDir(modelsDir);
    await fs.mkdir(runtimeDir, { recursive: true });
    await fs.writeFile(path.join(runtimeDir, '.complete'), `${LLAMA_RUNTIME_VERSION}\n`);
    await fs.writeFile(getLlamaExecutablePath(runtimeDir), 'stub-llama-server');
    for (const prefix of llamaDependencyPrefixesFor()) {
        const suffix = process.platform === 'win32' ? '.dll' : process.platform === 'darwin' ? '.dylib' : '.so';
        await fs.writeFile(path.join(runtimeDir, `${prefix}${suffix}`), 'stub-lib');
    }
    return runtimeDir;
}

/** 构造包含最小合法 llama-server 与必需动态库的真实 .tar.gz 归档字节与 SHA-256。 */
async function buildValidLlamaTarGzFixture(baseDir: string): Promise<{ bytes: Buffer; sha256: string }> {
    const srcDir = path.join(baseDir, '.fixture-llama-src');
    await fs.mkdir(srcDir, { recursive: true });
    await fs.writeFile(getLlamaExecutablePath(srcDir), 'stub-llama-server');
    for (const prefix of llamaDependencyPrefixesFor()) {
        const suffix = process.platform === 'win32' ? '.dll' : process.platform === 'darwin' ? '.dylib' : '.so';
        await fs.writeFile(path.join(srcDir, `${prefix}${suffix}`), 'stub-lib');
    }
    const tarChunks: Buffer[] = [];
    await new Promise<void>((resolve, reject) => {
        const stream = tarFs.pack(srcDir);
        stream.on('data', (chunk: Buffer) => tarChunks.push(chunk));
        stream.on('error', reject);
        stream.on('end', resolve);
    });
    const bytes = zlib.gzipSync(Buffer.concat(tarChunks));
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    await fs.rm(srcDir, { recursive: true, force: true });
    return { bytes, sha256 };
}

function invokeInstallRuntimeWithProgress(
    runtime: LocalEmbeddingRuntime,
    modelsDir: string,
    archive: LlamaRuntimeArchive,
    signal: AbortSignal,
    onProgress?: (downloaded: number) => void,
): Promise<number> {
    return (runtime as unknown as {
        installRuntimeWithProgress: (
            dir: string,
            targetArchive: LlamaRuntimeArchive,
            abortSignal: AbortSignal,
            progress?: (downloaded: number) => void,
        ) => Promise<number>;
    }).installRuntimeWithProgress(modelsDir, archive, signal, onProgress);
}

function extractRequestUrl(input: RequestInfo | URL): string {
    if (typeof input === 'string') return input;
    if (input instanceof URL) return input.toString();
    return input.url;
}

describe('LocalEmbeddingRuntime', () => {
    let directory: string | null = null;

    beforeEach(() => {
        spawnMock.mockReset();
        undiciFetchMock.mockReset();
        trackActiveChildProcessMock.mockReset();
        loggerWarnMock.mockReset();
    });

    afterEach(async () => {
        vi.useRealTimers();
        vi.restoreAllMocks();
        if (directory) {
            await fs.rm(directory, { recursive: true, force: true });
        }
        directory = null;
    });

    it('模型未安装时不启动进程，直接返回 null 供上层降级', async () => {
        directory = await fs.mkdtemp(path.join(os.tmpdir(), 'dashplayer-embedding-'));
        const runtime = new LocalEmbeddingRuntime({
            provideDirectory: async () => directory!,
            ensurePathAccessible: async () => undefined,
        } as never);

        expect(await runtime.isReady()).toBe(false);
        expect(await runtime.embed(['hello world'])).toBeNull();
        await runtime.shutdown();
    });

    it('模型尺寸不符时视为未安装', async () => {
        directory = await fs.mkdtemp(path.join(os.tmpdir(), 'dashplayer-embedding-'));
        const modelDir = path.join(directory, LOCAL_EMBEDDING_MODEL.id);
        await fs.mkdir(modelDir, { recursive: true });
        await fs.writeFile(path.join(modelDir, LOCAL_EMBEDDING_MODEL.file), 'truncated');
        const runtime = new LocalEmbeddingRuntime({
            provideDirectory: async (target: StorageDirectoryTarget) => {
                expect(target).toBe(StorageDirectoryTarget.MODELS);
                return directory!;
            },
            ensurePathAccessible: async () => undefined,
        } as never);

        expect(await runtime.isReady()).toBe(false);
        expect(await runtime.embed(['hello world'])).toBeNull();
    });

    it('空输入不触发任何推理', async () => {
        const runtime = new LocalEmbeddingRuntime({
            provideDirectory: async () => '/nonexistent',
            ensurePathAccessible: async () => undefined,
        } as never);

        expect(await runtime.embed([])).toEqual([]);
    });

    it('多模态投影未安装时图像向量返回 null，而不是零向量', async () => {
        directory = await fs.mkdtemp(path.join(os.tmpdir(), 'dashplayer-embedding-'));
        const runtime = new LocalEmbeddingRuntime({
            provideDirectory: async () => directory!,
            ensurePathAccessible: async () => undefined,
        } as never);

        expect(await runtime.isMultimodalReady()).toBe(false);
        expect(await runtime.embedImages([{
            data: Buffer.from('fake'),
            mimeType: 'image/png',
        }])).toBeNull();
    });

    it('多模态投影尺寸不符时视为未安装', async () => {
        directory = await fs.mkdtemp(path.join(os.tmpdir(), 'dashplayer-embedding-'));
        const mmprojDir = path.join(directory, LOCAL_EMBEDDING_MMPROJ.id);
        await fs.mkdir(mmprojDir, { recursive: true });
        await fs.writeFile(path.join(mmprojDir, LOCAL_EMBEDDING_MMPROJ.file), 'truncated');
        const runtime = new LocalEmbeddingRuntime({
            provideDirectory: async () => directory!,
            ensurePathAccessible: async () => undefined,
        } as never);

        expect(await runtime.isMultimodalReady()).toBe(false);
    });

    it('状态同时报告文本模型与多模态投影（缺失 llama-server 运行时视为未就绪）', async () => {
        directory = await fs.mkdtemp(path.join(os.tmpdir(), 'dashplayer-embedding-'));
        const modelDir = path.join(directory, LOCAL_EMBEDDING_MODEL.id);
        const mmprojDir = path.join(directory, LOCAL_EMBEDDING_MMPROJ.id);
        await fs.mkdir(modelDir, { recursive: true });
        await fs.mkdir(mmprojDir, { recursive: true });
        await fs.writeFile(path.join(modelDir, LOCAL_EMBEDDING_MODEL.file), Buffer.alloc(LOCAL_EMBEDDING_MODEL.bytes));
        await fs.writeFile(path.join(mmprojDir, LOCAL_EMBEDDING_MMPROJ.file), Buffer.alloc(LOCAL_EMBEDDING_MMPROJ.bytes));
        const runtime = new LocalEmbeddingRuntime({
            provideDirectory: async () => directory!,
            ensurePathAccessible: async () => undefined,
        } as never);

        const withoutRuntime = await runtime.getStatus();
        expect(withoutRuntime.ready).toBe(false);
        expect(withoutRuntime.runtimeReady).toBe(false);
        expect(await runtime.embed(['hello'])).toBeNull();

        await seedMockRuntime(directory);
        const status = await runtime.getStatus();

        expect(status.ready).toBe(true);
        expect(status.runtimeReady).toBe(true);
        expect(status.multimodalReady).toBe(true);
        expect(status.bytes).toBe(LOCAL_EMBEDDING_MODEL.bytes);
        expect(status.multimodalBytes).toBe(LOCAL_EMBEDDING_MMPROJ.bytes);
        expect(status.activeTarget).toBeNull();
        expect(status.multimodalModelPath).toBe(path.join(mmprojDir, LOCAL_EMBEDDING_MMPROJ.file));
    });

    it('删除模型会同时移除文本模型、多模态投影与按需下载的 llama 运行时', async () => {
        directory = await fs.mkdtemp(path.join(os.tmpdir(), 'dashplayer-embedding-'));
        const modelDir = path.join(directory, LOCAL_EMBEDDING_MODEL.id);
        const mmprojDir = path.join(directory, LOCAL_EMBEDDING_MMPROJ.id);
        await fs.mkdir(modelDir, { recursive: true });
        await fs.mkdir(mmprojDir, { recursive: true });
        await fs.writeFile(path.join(modelDir, LOCAL_EMBEDDING_MODEL.file), 'x');
        await fs.writeFile(path.join(mmprojDir, LOCAL_EMBEDDING_MMPROJ.file), 'y');
        const runtimeDir = await seedMockRuntime(directory);
        const runtime = new LocalEmbeddingRuntime({
            provideDirectory: async () => directory!,
            ensurePathAccessible: async () => undefined,
        } as never);

        const removed = await runtime.remove();

        expect(removed).toBe(2);
        expect(await runtime.isReady()).toBe(false);
        expect(await runtime.isMultimodalReady()).toBe(false);
        await expect(fs.stat(runtimeDir)).rejects.toThrow();
    });

    it('启动轮询健康检查期间若被 shutdown 叫停，必须终止已生成的子进程而不留孤儿进程', async () => {
        const runtime = new LocalEmbeddingRuntime({
            provideDirectory: async () => '/nonexistent',
            ensurePathAccessible: async () => undefined,
        } as never);

        const fakeChild = {
            pid: 99999,
            killed: false,
            kill: vi.fn(),
            once: vi.fn(),
        };
        const fakeExited = Promise.resolve();
        await (runtime as unknown as {
            terminateChildProcess: (child: unknown, exited: Promise<void>) => Promise<void>;
        }).terminateChildProcess(fakeChild, fakeExited);

        expect(fakeChild.kill).toHaveBeenCalledTimes(1);
    });

    it('裁剪代理环境变量且保留 API Key 与普通环境变量', () => {
        const sanitized = buildLlamaChildEnv(
            {
                PATH: '/usr/bin',
                HTTP_PROXY: 'http://user:pass@proxy:8080',
                HTTPS_PROXY: 'http://user:pass@proxy:8080',
                ALL_PROXY: 'socks5://proxy:1080',
                http_proxy: 'http://proxy:8080',
                https_proxy: 'http://proxy:8080',
                all_proxy: 'socks5://proxy:1080',
            },
            'secret-key',
        );

        expect(sanitized.LLAMA_API_KEY).toBe('secret-key');
        expect(sanitized.PATH).toBe('/usr/bin');
        expect(sanitized.HTTP_PROXY).toBeUndefined();
        expect(sanitized.HTTPS_PROXY).toBeUndefined();
        expect(sanitized.ALL_PROXY).toBeUndefined();
        expect(sanitized.http_proxy).toBeUndefined();
        expect(sanitized.https_proxy).toBeUndefined();
        expect(sanitized.all_proxy).toBeUndefined();
    });

    it.each([
        ['darwin', 'arm64', true],
        ['darwin', 'x64', false],
        ['win32', 'x64', true],
        ['win32', 'arm64', false],
        ['linux', 'x64', true],
        ['linux', 'arm64', true],
    ] as const)('GPU 平台能力判定：%s/%s => %s', (platform, arch, expected) => {
        expect(supportsLlamaGpuLayers(platform, arch)).toBe(expected);
    });

    it('启动时登记活跃子进程、屏蔽代理环境、采集有界 stderr，并在 GPU 启动失败后自动回退 CPU（后续启动直走 CPU）', async () => {
        directory = await fs.mkdtemp(path.join(os.tmpdir(), 'dashplayer-embedding-'));
        await seedSparseVerifiedModel(directory);
        await seedMockRuntime(directory);

        const prevHttpProxy = process.env.HTTP_PROXY;
        const prevHttpsProxy = process.env.https_proxy;
        process.env.HTTP_PROXY = 'http://user:secret@127.0.0.1:7890';
        process.env.https_proxy = 'http://user:secret@127.0.0.1:7890';

        const spawnedChildren: FakeLlamaChildProcess[] = [];
        let launchCount = 0;
        spawnMock.mockImplementation(() => {
            launchCount += 1;
            const child = new FakeLlamaChildProcess();
            spawnedChildren.push(child);
            if (launchCount === 1) {
                // 首次 GPU 模式立即崩溃并输出超过 4KB 的 stderr，验证尾部截断与回退
                queueMicrotask(() => {
                    child.stderr.emit('data', Buffer.from('A'.repeat(6000) + 'vulkan-oom-tail'));
                    child.emit('close', 1);
                });
            }
            return child;
        });

        const unitVector = Array.from({ length: LOCAL_EMBEDDING_DIMENSION }, (_, i) => (i === 0 ? 1 : 0));
        undiciFetchMock.mockImplementation(async (url: string) => {
            if (url.endsWith('/health')) {
                if (launchCount === 1) {
                    throw new Error('ECONNREFUSED');
                }
                return { ok: true, body: { cancel: vi.fn() } };
            }
            return {
                ok: true,
                json: async () => ({ data: [{ embedding: unitVector }] }),
            };
        });

        const runtime = new LocalEmbeddingRuntime({
            provideDirectory: async () => directory!,
            ensurePathAccessible: async () => undefined,
        } as never);

        try {
            const vectors = await runtime.embed(['hello world']);
            expect(vectors).toEqual([unitVector]);
            expect(spawnMock).toHaveBeenCalledTimes(2);
            expect(trackActiveChildProcessMock).toHaveBeenCalledTimes(2);
            expect(trackActiveChildProcessMock).toHaveBeenNthCalledWith(1, spawnedChildren[0]);
            expect(trackActiveChildProcessMock).toHaveBeenNthCalledWith(2, spawnedChildren[1]);

            const [firstCallArgs, firstCallOpts] = [
                spawnMock.mock.calls[0][1] as string[],
                spawnMock.mock.calls[0][2] as { stdio: unknown[]; env: Record<string, string | undefined> },
            ];
            const secondCallArgs = spawnMock.mock.calls[1][1] as string[];
            expect(firstCallOpts.stdio).toEqual(['ignore', 'ignore', 'pipe']);
            expect(firstCallOpts.env.HTTP_PROXY).toBeUndefined();
            expect(firstCallOpts.env.https_proxy).toBeUndefined();
            expect(firstCallOpts.env.LLAMA_API_KEY).toBeTruthy();

            expect(firstCallArgs.slice(firstCallArgs.indexOf('--n-gpu-layers'), firstCallArgs.indexOf('--n-gpu-layers') + 2))
                .toEqual(['--n-gpu-layers', '99']);
            expect(secondCallArgs.slice(secondCallArgs.indexOf('--n-gpu-layers'), secondCallArgs.indexOf('--n-gpu-layers') + 2))
                .toEqual(['--n-gpu-layers', '0']);

            const failedWarn = loggerWarnMock.mock.calls.find((call) => call[0] === 'embedding runtime failed to start');
            expect(failedWarn).toBeDefined();
            const loggedTail = (failedWarn?.[1] as { stderrTail?: string }).stderrTail ?? '';
            expect(loggedTail.length).toBeLessThanOrEqual(4096);
            expect(loggedTail.endsWith('vulkan-oom-tail')).toBe(true);

            // 卸载后再次启动应记住 GPU 回退状态，直接走 CPU（不再尝试 99）
            await runtime.shutdown();
            const vectorsAgain = await runtime.embed(['hello again']);
            expect(vectorsAgain).toEqual([unitVector]);
            expect(spawnMock).toHaveBeenCalledTimes(3);
            const thirdCallArgs = spawnMock.mock.calls[2][1] as string[];
            expect(thirdCallArgs.slice(thirdCallArgs.indexOf('--n-gpu-layers'), thirdCallArgs.indexOf('--n-gpu-layers') + 2))
                .toEqual(['--n-gpu-layers', '0']);
        } finally {
            await runtime.shutdown();
            if (prevHttpProxy === undefined) {
                delete process.env.HTTP_PROXY;
            } else {
                process.env.HTTP_PROXY = prevHttpProxy;
            }
            if (prevHttpsProxy === undefined) {
                delete process.env.https_proxy;
            } else {
                process.env.https_proxy = prevHttpsProxy;
            }
        }
    });

    it('resolveLlamaRuntimeCandidateUrls 为 GitHub Release 自动扩展国内镜像并支持显式 urls 去重保序', () => {
        const official = `https://github.com/ggml-org/llama.cpp/releases/download/${LLAMA_RUNTIME_VERSION}/llama-${LLAMA_RUNTIME_VERSION}-bin-ubuntu-vulkan-x64.tar.gz`;
        const expanded = resolveLlamaRuntimeCandidateUrls({ url: official });

        expect(expanded[0]).toBe(official);
        expect(expanded.length).toBeGreaterThan(1);
        expect(expanded.slice(1).every((candidate) => candidate.endsWith(official))).toBe(true);
        expect(new Set(expanded).size).toBe(expanded.length);

        const explicit = resolveLlamaRuntimeCandidateUrls({
            url: official,
            urls: ['https://custom-mirror.example/llama.tar.gz', official],
        });
        expect(explicit[0]).toBe('https://custom-mirror.example/llama.tar.gz');
        expect(explicit[1]).toBe(official);
        expect(new Set(explicit).size).toBe(explicit.length);
    });

    it('运行时下载先探测可达源，遇到被篡改镜像或 HTTP 失败时自动回退下一候选源并强制 SHA-256 校验通过后安装', async () => {
        directory = await fs.mkdtemp(path.join(os.tmpdir(), 'dashplayer-embedding-'));
        const fixture = await buildValidLlamaTarGzFixture(directory);
        const officialUrl = `https://github.com/ggml-org/llama.cpp/releases/download/${LLAMA_RUNTIME_VERSION}/llama-test.tar.gz`;
        const candidates = resolveLlamaRuntimeCandidateUrls({ url: officialUrl });
        const [official, firstMirror, secondMirror] = candidates;
        const archive: LlamaRuntimeArchive = {
            url: officialUrl,
            sha256: fixture.sha256,
            estimatedBytes: fixture.bytes.length,
        };

        const getAttemptOrder: string[] = [];
        vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
            const url = extractRequestUrl(input);
            const method = (init?.method ?? 'GET').toUpperCase();
            if (method === 'HEAD') {
                // 官方直连不可达，两个国内镜像可达 → 探测应优先选中 firstMirror
                if (url === official) {
                    throw new Error('connect ETIMEDOUT');
                }
                return new Response(null, { status: 200 });
            }
            getAttemptOrder.push(url);
            if (url === firstMirror) {
                // 首个镜像返回内容被篡改（SHA-256 不匹配），必须被拒绝并回退
                return new Response(Buffer.from('tampered-html-error-page'), { status: 200 });
            }
            if (url === official) {
                return new Response(null, { status: 502, statusText: 'Bad Gateway' });
            }
            if (url === secondMirror) {
                return new Response(new Uint8Array(fixture.bytes), {
                    status: 200,
                    headers: { 'content-length': String(fixture.bytes.length) },
                });
            }
            return new Response(null, { status: 404 });
        });

        const runtime = new LocalEmbeddingRuntime({
            provideDirectory: async () => directory!,
            ensurePathAccessible: async () => undefined,
        } as never);

        const downloaded = await invokeInstallRuntimeWithProgress(
            runtime,
            directory,
            archive,
            new AbortController().signal,
        );

        expect(downloaded).toBe(fixture.bytes.length);
        expect(getAttemptOrder).toEqual([firstMirror, official, secondMirror]);
        const status = await runtime.getStatus();
        expect(status.runtimeReady).toBe(true);
    });

    it('所有候选源 SHA-256 均不匹配时必须拒绝安装并清理临时归档', async () => {
        directory = await fs.mkdtemp(path.join(os.tmpdir(), 'dashplayer-embedding-'));
        const archive: LlamaRuntimeArchive = {
            url: 'https://primary.invalid/llama.tar.gz',
            urls: ['https://primary.invalid/llama.tar.gz', 'https://mirror.invalid/llama.tar.gz'],
            sha256: '0'.repeat(64),
            estimatedBytes: 128,
        };

        vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
            if ((init?.method ?? 'GET').toUpperCase() === 'HEAD') {
                return new Response(null, { status: 200 });
            }
            return new Response(Buffer.from('corrupted-payload'), { status: 200 });
        });

        const runtime = new LocalEmbeddingRuntime({
            provideDirectory: async () => directory!,
            ensurePathAccessible: async () => undefined,
        } as never);

        await expect(
            invokeInstallRuntimeWithProgress(runtime, directory, archive, new AbortController().signal),
        ).rejects.toThrow('SHA256');

        expect((await runtime.getStatus()).runtimeReady).toBe(false);
    });

    it('连接/响应头超时后自动中止当前源并回退到可用镜像', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        directory = await fs.mkdtemp(path.join(os.tmpdir(), 'dashplayer-embedding-'));
        const fixture = await buildValidLlamaTarGzFixture(directory);
        const primary = 'https://slow-headers.invalid/llama.tar.gz';
        const mirror = 'https://fast-mirror.invalid/llama.tar.gz';
        const archive: LlamaRuntimeArchive = {
            url: primary,
            urls: [primary, mirror],
            sha256: fixture.sha256,
            estimatedBytes: fixture.bytes.length,
        };

        const getAttemptOrder: string[] = [];
        vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
            const url = extractRequestUrl(input);
            const method = (init?.method ?? 'GET').toUpperCase();
            if (method === 'HEAD') {
                return Promise.resolve(new Response(null, { status: 200 }));
            }
            getAttemptOrder.push(url);
            if (url === primary) {
                return new Promise<Response>((_resolve, reject) => {
                    const onAbort = () => reject(init?.signal?.reason ?? new DOMException('Aborted', 'AbortError'));
                    if (init?.signal?.aborted) {
                        onAbort();
                        return;
                    }
                    init?.signal?.addEventListener('abort', onAbort, { once: true });
                });
            }
            return Promise.resolve(new Response(new Uint8Array(fixture.bytes), { status: 200 }));
        });

        const runtime = new LocalEmbeddingRuntime({
            provideDirectory: async () => directory!,
            ensurePathAccessible: async () => undefined,
        } as never);

        const installPromise = invokeInstallRuntimeWithProgress(
            runtime,
            directory,
            archive,
            new AbortController().signal,
        );
        await vi.waitFor(() => expect(getAttemptOrder).toEqual([primary]));
        await vi.advanceTimersByTimeAsync(RUNTIME_DOWNLOAD_HEADERS_TIMEOUT_MS);

        const downloaded = await installPromise;
        expect(downloaded).toBe(fixture.bytes.length);
        expect(getAttemptOrder).toEqual([primary, mirror]);
        expect((await runtime.getStatus()).runtimeReady).toBe(true);
    });

    it('流式分段读取长时间静默时触发读取超时并回退到下一候选源', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        directory = await fs.mkdtemp(path.join(os.tmpdir(), 'dashplayer-embedding-'));
        const fixture = await buildValidLlamaTarGzFixture(directory);
        const stallingUrl = 'https://stalling-stream.invalid/llama.tar.gz';
        const healthyMirror = 'https://healthy-mirror.invalid/llama.tar.gz';
        const archive: LlamaRuntimeArchive = {
            url: stallingUrl,
            urls: [stallingUrl, healthyMirror],
            sha256: fixture.sha256,
            estimatedBytes: fixture.bytes.length,
        };

        let firstChunkSent = false;
        const getAttemptOrder: string[] = [];
        vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
            const url = extractRequestUrl(input);
            const method = (init?.method ?? 'GET').toUpperCase();
            if (method === 'HEAD') {
                return new Response(null, { status: 200 });
            }
            getAttemptOrder.push(url);
            if (url === stallingUrl) {
                const stalledStream = new ReadableStream<Uint8Array>({
                    start(controller) {
                        controller.enqueue(new Uint8Array([1, 2, 3, 4]));
                        firstChunkSent = true;
                    },
                });
                return new Response(stalledStream, { status: 200 });
            }
            return new Response(new Uint8Array(fixture.bytes), { status: 200 });
        });

        const runtime = new LocalEmbeddingRuntime({
            provideDirectory: async () => directory!,
            ensurePathAccessible: async () => undefined,
        } as never);

        const installPromise = invokeInstallRuntimeWithProgress(
            runtime,
            directory,
            archive,
            new AbortController().signal,
        );
        await vi.waitFor(() => expect(firstChunkSent).toBe(true));
        await vi.advanceTimersByTimeAsync(RUNTIME_DOWNLOAD_CHUNK_TIMEOUT_MS);

        const downloaded = await installPromise;
        expect(downloaded).toBe(fixture.bytes.length);
        expect(getAttemptOrder).toEqual([stallingUrl, healthyMirror]);
        expect((await runtime.getStatus()).runtimeReady).toBe(true);
    });

    it('用户主动取消时立即终止当前下载且不再尝试后续镜像', async () => {
        directory = await fs.mkdtemp(path.join(os.tmpdir(), 'dashplayer-embedding-'));
        const primary = 'https://primary-cancel.invalid/llama.tar.gz';
        const mirror = 'https://mirror-cancel.invalid/llama.tar.gz';
        const archive: LlamaRuntimeArchive = {
            url: primary,
            urls: [primary, mirror],
            sha256: 'a'.repeat(64),
            estimatedBytes: 128,
        };

        const userController = new AbortController();
        const getAttemptOrder: string[] = [];
        vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
            const url = extractRequestUrl(input);
            const method = (init?.method ?? 'GET').toUpperCase();
            if (method === 'HEAD') {
                return Promise.resolve(new Response(null, { status: 200 }));
            }
            getAttemptOrder.push(url);
            return new Promise<Response>((_resolve, reject) => {
                const onAbort = () => reject(init?.signal?.reason ?? new DOMException('Aborted', 'AbortError'));
                if (init?.signal?.aborted) {
                    onAbort();
                    return;
                }
                init?.signal?.addEventListener('abort', onAbort, { once: true });
            });
        });

        const runtime = new LocalEmbeddingRuntime({
            provideDirectory: async () => directory!,
            ensurePathAccessible: async () => undefined,
        } as never);

        const installPromise = invokeInstallRuntimeWithProgress(
            runtime,
            directory,
            archive,
            userController.signal,
        );
        await vi.waitFor(() => expect(getAttemptOrder).toEqual([primary]));
        userController.abort(new Error('user-cancelled'));

        await expect(installPromise).rejects.toThrow();
        expect(getAttemptOrder).toEqual([primary]);
    });

    it('embedImages 以有界并发（concurrency = 3）处理图像批请求并严格保持返回顺序', async () => {
        directory = await fs.mkdtemp(path.join(os.tmpdir(), 'dashplayer-embedding-'));
        await seedSparseVerifiedModel(directory);
        await seedMockRuntime(directory);
        const mmprojDir = path.join(directory, LOCAL_EMBEDDING_MMPROJ.id);
        await fs.mkdir(mmprojDir, { recursive: true });
        const mmprojPath = path.join(mmprojDir, LOCAL_EMBEDDING_MMPROJ.file);
        const handle = await fs.open(mmprojPath, 'w');
        try {
            await handle.truncate(LOCAL_EMBEDDING_MMPROJ.bytes);
        } finally {
            await handle.close();
        }
        const mmStat = await fs.stat(mmprojPath);
        await fs.writeFile(
            `${mmprojPath}${LOCAL_AI_INTEGRITY_MARKER_SUFFIX}`,
            JSON.stringify({
                modelId: LOCAL_EMBEDDING_MMPROJ.id,
                sha256: LOCAL_EMBEDDING_MMPROJ.sha256,
                size: mmStat.size,
                mtimeMs: mmStat.mtimeMs,
            }),
            'utf-8',
        );

        spawnMock.mockImplementation(() => new FakeLlamaChildProcess());

        let inFlight = 0;
        let maxInFlight = 0;
        const pendingResolvers = new Map<string, () => void>();
        undiciFetchMock.mockImplementation(async (url: string, init?: { body?: string }) => {
            if (url.endsWith('/health')) {
                return { ok: true, body: { cancel: vi.fn() } };
            }
            const parsed = JSON.parse(init?.body ?? '{}') as {
                input?: Array<{ content?: Array<{ image_url?: { url?: string } }> }>;
            };
            const dataUrl = parsed.input?.[0]?.content?.[0]?.image_url?.url ?? '';
            const payload = Buffer.from(dataUrl.split(',')[1] ?? '', 'base64').toString('utf8');
            const id = Number(payload.replace('img-', ''));

            inFlight += 1;
            maxInFlight = Math.max(maxInFlight, inFlight);
            await new Promise<void>((resolve) => {
                pendingResolvers.set(payload, resolve);
            });
            inFlight -= 1;

            const vector = Array.from({ length: LOCAL_EMBEDDING_DIMENSION }, (_, idx) => (idx === 0 ? id : 0));
            return {
                ok: true,
                json: async () => ({ data: [{ embedding: vector }] }),
            };
        });

        const runtime = new LocalEmbeddingRuntime({
            provideDirectory: async () => directory!,
            ensurePathAccessible: async () => undefined,
        } as never);

        try {
            const images = Array.from({ length: 6 }, (_, idx) => ({
                data: Buffer.from(`img-${idx}`),
                mimeType: 'image/jpeg',
            }));
            const promise = runtime.embedImages(images);

            await vi.waitFor(() => expect(pendingResolvers.size).toBe(3));
            expect(maxInFlight).toBe(3);

            // 倒序完成第一批，验证后续任务被接力派发且最终结果按原始下标排序。
            pendingResolvers.get('img-2')?.();
            pendingResolvers.get('img-1')?.();
            pendingResolvers.get('img-0')?.();

            await vi.waitFor(() => expect(pendingResolvers.size).toBe(6));
            expect(maxInFlight).toBe(3);

            pendingResolvers.get('img-5')?.();
            pendingResolvers.get('img-4')?.();
            pendingResolvers.get('img-3')?.();

            const vectors = await promise;
            expect(vectors).not.toBeNull();
            expect(vectors!.map((v) => v[0])).toEqual([0, 1, 2, 3, 4, 5]);
        } finally {
            await runtime.shutdown();
        }
    });
});
