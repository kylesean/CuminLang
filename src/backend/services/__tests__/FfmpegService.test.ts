import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/backend/infrastructure/logger', () => ({
    getMainLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

import { FfmpegServiceImpl } from '@/backend/services/FfmpegService';
import type FfmpegGateway from '@/backend/services/gateways/media/FfmpegGateway';
import type FileSystemGateway from '@/backend/services/gateways/storage/FileSystemGateway';
import type StorageDirectoryProvider from '@/backend/services/gateways/storage/StorageDirectoryProvider';
import { CancelByUserError } from '@/backend/utils/errors/errors';
import { concurrency } from '@/backend/utils/concurrency';

describe('FfmpegServiceImpl.createRecognitionWavChunks', () => {
    it('按单个分片获取并释放 ffmpeg 信号量，允许高优短任务在分片间隙插入执行', async () => {
        const events: string[] = [];
        let releaseChunk1!: () => void;
        const chunk1Gate = new Promise<void>((resolve) => {
            releaseChunk1 = resolve;
        });

        const ffmpegGateway = {
            convertToWav: vi.fn(async (args: { outputFile: string }) => {
                const name = path.basename(args.outputFile);
                events.push(`start:${name}`);
                if (name === 'parakeet_001.wav') {
                    await chunk1Gate;
                }
                events.push(`end:${name}`);
            }),
        } as unknown as FfmpegGateway;

        const service = new FfmpegServiceImpl(
            ffmpegGateway,
            {
                ensurePathAccessPermissionIfExists: vi.fn(async () => undefined),
            } as unknown as StorageDirectoryProvider,
            {
                ensureDirectory: vi.fn(async () => undefined),
            } as unknown as FileSystemGateway,
        );

        // 占满除 1 个之外的全部 ffmpeg 并发槽位，模拟竞争环境（仅剩 1 槽）
        const ffmpegSem = concurrency.semaphore('ffmpeg');
        const fillerCount = Math.max(0, ffmpegSem.snapshot().capacity - 1);
        const fillerHolders: Array<() => void> = [];
        const fillerTasks = Array.from({ length: fillerCount }, () => concurrency.withSemaphore('ffmpeg', async () => {
            await new Promise<void>((resolve) => {
                fillerHolders.push(resolve);
            });
        }));

        try {
            await vi.waitFor(() => expect(fillerHolders).toHaveLength(fillerCount));

            const chunksTask = service.createRecognitionWavChunks({
                inputFile: '/media/long.mp4',
                ranges: [
                    { start: 0, end: 24 },
                    { start: 22.5, end: 48 },
                ],
                outputFolder: '/tmp/chunks',
                job: 'asr:test',
            });

            await vi.waitFor(() => expect(events).toEqual(['start:parakeet_001.wav']));

            // 在第 1 个分片占槽期间排入一个普通短任务（如韵律/跟读 WAV 转换）
            const shortTask = service.convertToWav('/media/short.mp4', '/tmp/short.wav');
            await Promise.resolve();

            // 释放第 1 个分片：若循环持有单个信号量，shortTask 必须等到 parakeet_002 结束；
            // 按分片获取释放时，shortTask 会在 parakeet_001 与 parakeet_002 之间插队执行。
            releaseChunk1();
            const [outputs] = await Promise.all([chunksTask, shortTask]);

            expect(outputs).toEqual([
                path.join('/tmp/chunks', 'parakeet_001.wav'),
                path.join('/tmp/chunks', 'parakeet_002.wav'),
            ]);
            expect(events.indexOf('end:parakeet_001.wav')).toBeLessThan(events.indexOf('start:short.wav'));
            expect(events.indexOf('end:short.wav')).toBeLessThan(events.indexOf('start:parakeet_002.wav'));
        } finally {
            fillerHolders.forEach((release) => release());
            await Promise.all(fillerTasks);
        }
    });

    it('在分片间隙收到取消标志后立即中止，不再执行后续分片', async () => {
        let cancelled = false;
        const convertToWav = vi.fn(async () => {
            cancelled = true;
        });
        const service = new FfmpegServiceImpl(
            { convertToWav } as unknown as FfmpegGateway,
            {
                ensurePathAccessPermissionIfExists: vi.fn(async () => undefined),
            } as unknown as StorageDirectoryProvider,
            {
                ensureDirectory: vi.fn(async () => undefined),
            } as unknown as FileSystemGateway,
        );

        await expect(service.createRecognitionWavChunks({
            inputFile: '/media/long.mp4',
            ranges: [
                { start: 0, end: 24 },
                { start: 22.5, end: 48 },
            ],
            outputFolder: '/tmp/chunks',
            isCancelled: () => cancelled,
        })).rejects.toBeInstanceOf(CancelByUserError);

        expect(convertToWav).toHaveBeenCalledTimes(1);
    });
});
