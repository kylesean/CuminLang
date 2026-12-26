import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/backend/infrastructure/logger', () => ({
    getMainLogger: () => ({ info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

import SharedMediaWavProvider, {
    SHARED_WAV_IDLE_TTL_MS,
} from '@/backend/services/SharedMediaWavProvider';
import type FfmpegService from '@/backend/services/FfmpegService';
import type StorageDirectoryProvider from '@/backend/services/gateways/storage/StorageDirectoryProvider';

describe('SharedMediaWavProvider', () => {
    let tempDir: string | null = null;

    afterEach(async () => {
        vi.useRealTimers();
        if (tempDir) {
            await fs.rm(tempDir, { recursive: true, force: true });
            tempDir = null;
        }
    });

    const setupEnv = async () => {
        tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cuminlang-shared-wav-'));
        const videoPath = path.join(tempDir, 'movie.mp4');
        await fs.writeFile(videoPath, 'movie-bytes');
        return { tempDir, videoPath };
    };

    it('同一视频并发请求单飞复用同一次解码，并在全部 release 过宽限窗口后清理临时 WAV', async () => {
        vi.useFakeTimers();
        const { tempDir: dir, videoPath } = await setupEnv();
        let releaseDecode!: () => void;
        const decodeGate = new Promise<void>((resolve) => {
            releaseDecode = resolve;
        });
        const convertToWav = vi.fn(async (_input: string, output: string) => {
            await decodeGate;
            await fs.writeFile(output, 'decoded-wav');
        });
        const provider = new SharedMediaWavProvider(
            { convertToWav } as unknown as FfmpegService,
            { provideDirectory: async () => dir } as unknown as StorageDirectoryProvider,
        );

        const p1 = provider.acquireWav(videoPath);
        const p2 = provider.acquireWav(videoPath);
        await vi.waitFor(() => expect(convertToWav).toHaveBeenCalledTimes(1));
        releaseDecode();

        const [h1, h2] = await Promise.all([p1, p2]);
        expect(h1.wavPath).toBe(h2.wavPath);
        expect(convertToWav).toHaveBeenCalledTimes(1);

        // 释放第一个句柄（且重复释放保持幂等），仍有第二个持有者，临时文件不得被删。
        await h1.release();
        await h1.release();
        await vi.advanceTimersByTimeAsync(SHARED_WAV_IDLE_TTL_MS * 2);
        await expect(fs.stat(h1.wavPath)).resolves.toBeDefined();

        // 释放第二个句柄后进入短宽限窗口，窗口期内再次 acquire 可直接复用。
        await h2.release();
        await vi.advanceTimersByTimeAsync(Math.floor(SHARED_WAV_IDLE_TTL_MS / 2));
        const h3 = await provider.acquireWav(videoPath);
        expect(h3.wavPath).toBe(h1.wavPath);
        expect(convertToWav).toHaveBeenCalledTimes(1);

        // 全部释放并经过完整 TTL 后，临时 WAV 被自动清理。
        await h3.release();
        await vi.advanceTimersByTimeAsync(SHARED_WAV_IDLE_TTL_MS + 10);
        vi.useRealTimers();
        await vi.waitFor(async () => {
            await expect(fs.stat(h1.wavPath)).rejects.toThrow();
        });
    });

    it('同名视频内容与 mtime 变化后不复用旧 WAV', async () => {
        const { tempDir: dir, videoPath } = await setupEnv();
        const convertToWav = vi.fn(async (_input: string, output: string) => {
            await fs.writeFile(output, 'decoded-wav');
        });
        const provider = new SharedMediaWavProvider(
            { convertToWav } as unknown as FfmpegService,
            { provideDirectory: async () => dir } as unknown as StorageDirectoryProvider,
        );

        const first = await provider.acquireWav(videoPath);
        await first.release();

        await fs.writeFile(videoPath, 'replaced-movie-with-different-size');
        await fs.utimes(videoPath, new Date(), new Date(Date.now() + 5_000));

        const second = await provider.acquireWav(videoPath);
        expect(second.wavPath).not.toBe(first.wavPath);
        expect(convertToWav).toHaveBeenCalledTimes(2);

        await second.release();
        await provider.disposeIdle();
    });

    it('解码失败时向所有并发等待方透出错误且不遗留临时文件', async () => {
        const { tempDir: dir, videoPath } = await setupEnv();
        let generatedPath = '';
        const convertToWav = vi.fn(async (_input: string, output: string) => {
            generatedPath = output;
            await fs.writeFile(output, 'partial-corrupt');
            throw new Error('ffmpeg crashed');
        });
        const provider = new SharedMediaWavProvider(
            { convertToWav } as unknown as FfmpegService,
            { provideDirectory: async () => dir } as unknown as StorageDirectoryProvider,
        );

        const results = await Promise.allSettled([
            provider.acquireWav(videoPath),
            provider.acquireWav(videoPath),
        ]);

        expect(results[0].status).toBe('rejected');
        expect(results[1].status).toBe('rejected');
        expect(generatedPath).not.toBe('');
        await expect(fs.stat(generatedPath)).rejects.toThrow();
    });
});
