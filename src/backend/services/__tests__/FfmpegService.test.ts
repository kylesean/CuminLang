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

describe('FfmpegServiceImpl.extractFrames', () => {
    it('按单帧有界并发（concurrency = 4）抽帧、仅探测一次时长并严格保持输入顺序', async () => {
        let inFlight = 0;
        let maxInFlight = 0;
        const gates = new Map<number, () => void>();

        const durationMock = vi.fn(async () => 120);
        const extractFramesMock = vi.fn(async (args: {
            timeSeconds: readonly number[];
            outputFilePattern: string;
        }) => {
            const time = args.timeSeconds[0];
            inFlight += 1;
            maxInFlight = Math.max(maxInFlight, inFlight);
            await new Promise<void>((resolve) => {
                gates.set(time, resolve);
            });
            inFlight -= 1;
            return [{ time, path: args.outputFilePattern }];
        });

        const service = new FfmpegServiceImpl(
            {
                duration: durationMock,
                extractFrames: extractFramesMock,
            } as unknown as FfmpegGateway,
            {
                ensurePathAccessPermissionIfExists: vi.fn(async () => undefined),
            } as unknown as StorageDirectoryProvider,
            {
                ensureDirectory: vi.fn(async () => undefined),
            } as unknown as FileSystemGateway,
        );

        const times = [10, 20, 30, 40, 50, 60];
        const task = service.extractFrames({
            inputFile: '/media/scene.mp4',
            times,
            outputFolder: '/tmp/frames',
            job: 'visual:test',
        });

        await vi.waitFor(() => expect(gates.size).toBe(4));
        expect(maxInFlight).toBe(4);
        // 故意倒序放行前 4 帧，验证返回结果仍严格按输入顺序排列。
        gates.get(40)?.();
        gates.get(30)?.();
        gates.get(20)?.();
        gates.get(10)?.();

        await vi.waitFor(() => expect(gates.size).toBe(6));
        expect(maxInFlight).toBe(4);
        gates.get(60)?.();
        gates.get(50)?.();

        const frames = await task;
        expect(durationMock).toHaveBeenCalledTimes(1);
        expect(frames).toEqual(times.map((time, idx) => ({
            time,
            path: path.join('/tmp/frames', `frame_${String(idx + 1).padStart(4, '0')}.jpg`),
        })));
    });
});
