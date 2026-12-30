import { EventEmitter } from 'node:events';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CancelByUserError } from '@/backend/utils/errors/errors';

vi.mock('electron', () => ({
    app: {
        isPackaged: false,
        getPath: () => '/tmp/dashplayer-ytdlp-test',
        getVersion: () => '6.1.0',
    },
}));

const spawnMock = vi.fn();
const readdirSyncMock = vi.fn();
const statSyncMock = vi.fn();

vi.mock('fs', async (importOriginal) => {
    const actual = await importOriginal<typeof import('fs')>();
    return {
        ...actual,
        default: {
            ...actual,
            chmodSync: vi.fn(),
            readdirSync: (...args: unknown[]) => readdirSyncMock(...args),
            statSync: (...args: unknown[]) => statSyncMock(...args),
        },
        chmodSync: vi.fn(),
        readdirSync: (...args: unknown[]) => readdirSyncMock(...args),
        statSync: (...args: unknown[]) => statSyncMock(...args),
    };
});

vi.mock('child_process', async (importOriginal) => {
    const actual = await importOriginal<typeof import('child_process')>();
    return {
        ...actual,
        default: { ...actual, spawn: (...args: unknown[]) => spawnMock(...args) },
        spawn: (...args: unknown[]) => spawnMock(...args),
    };
});

vi.mock('@/backend/infrastructure/logger', () => ({
    getMainLogger: () => ({ info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

import { YtDlpProcessGatewayImpl } from '@/backend/infrastructure/ytdlp/YtDlpProcessGatewayImpl';

class FakeChildProcess extends EventEmitter {
    public readonly stdout = new EventEmitter();
    public readonly stderr = new EventEmitter();
    public killed = false;
    public readonly signals: Array<NodeJS.Signals | number | undefined> = [];

    public kill = vi.fn((signal?: NodeJS.Signals | number) => {
        // 真实 Node ChildProcess 语义：kill('SIGTERM') 后 killed 立刻变 true
        this.killed = true;
        this.signals.push(signal);
        return true;
    });
}

describe('YtDlpProcessGatewayImpl 取消与强杀状态机', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        spawnMock.mockReset();
        readdirSyncMock.mockReset();
        statSyncMock.mockReset();
        readdirSyncMock.mockImplementation(() => {
            throw new Error('ENOENT');
        });
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('SIGTERM 超时后即使 process.killed 为 true 仍应补发 SIGKILL', async () => {
        const child = new FakeChildProcess();
        spawnMock.mockReturnValue(child);
        const gateway = new YtDlpProcessGatewayImpl();

        const task = gateway.download({
            url: 'https://www.youtube.com/watch?v=abc',
            outputDir: '/tmp/non-existent-ytdlp-test',
            ytDlpBinaryPath: '/bin/yt-dlp',
        });

        task.cancel();
        expect(child.signals).toEqual(['SIGTERM']);
        expect(child.killed).toBe(true);

        vi.advanceTimersByTime(1200);
        expect(child.signals).toEqual(['SIGTERM', 'SIGKILL']);

        child.emit('close', 137);
        await expect(task.result).rejects.toBeInstanceOf(CancelByUserError);
    });

    it('取消请求与 code=0 退出竞态时，仍应判定为 CancelByUserError 而非成功', async () => {
        const child = new FakeChildProcess();
        spawnMock.mockReturnValue(child);
        const gateway = new YtDlpProcessGatewayImpl();

        const task = gateway.download({
            url: 'https://www.youtube.com/watch?v=abc',
            outputDir: '/tmp/non-existent-ytdlp-test',
            ytDlpBinaryPath: '/bin/yt-dlp',
        });

        task.cancel();
        child.emit('close', 0);

        await expect(task.result).rejects.toBeInstanceOf(CancelByUserError);
    });

    it('传递断点续传与分片重试参数（--continue / --retries 10 / --fragment-retries 10）', async () => {
        const child = new FakeChildProcess();
        spawnMock.mockReturnValue(child);
        const gateway = new YtDlpProcessGatewayImpl();

        const task = gateway.download({
            url: 'https://www.youtube.com/watch?v=abc',
            outputDir: '/tmp/non-existent-ytdlp-test',
            ytDlpBinaryPath: '/bin/yt-dlp',
        });

        const args = spawnMock.mock.calls[0][1] as string[];
        expect(args).toContain('--continue');
        expect(args.slice(args.indexOf('--retries'), args.indexOf('--retries') + 2)).toEqual(['--retries', '10']);
        expect(args.slice(args.indexOf('--fragment-retries'), args.indexOf('--fragment-retries') + 2))
            .toEqual(['--fragment-retries', '10']);

        child.stdout.emit('data', Buffer.from('/tmp/out/video.mp4\n'));
        child.emit('close', 0);
        await expect(task.result).resolves.toEqual({ videoPath: '/tmp/out/video.mp4', srtPaths: [] });
    });

    it('stdout 跨块断行时按完整行解析进度与最终产物路径，并在 close 时 flush 无换行尾行', async () => {
        const child = new FakeChildProcess();
        spawnMock.mockReturnValue(child);
        const gateway = new YtDlpProcessGatewayImpl();
        const progressEvents: Array<{ percent: number; line: string }> = [];

        const task = gateway.download({
            url: 'https://www.youtube.com/watch?v=abc',
            outputDir: '/tmp/non-existent-ytdlp-test',
            ytDlpBinaryPath: '/bin/yt-dlp',
            onProgress: (percent, line) => progressEvents.push({ percent, line }),
        });

        // 进度行与产物路径均在 chunk 边界被截断，且产物路径无尾随换行
        child.stdout.emit('data', Buffer.from('[download]  4'));
        child.stdout.emit('data', Buffer.from('5.2% of 10.00MiB\n/tmp/out/My '));
        child.stdout.emit('data', Buffer.from('Video [abc].mp4'));
        child.emit('close', 0);

        const result = await task.result;
        expect(progressEvents).toEqual([
            { percent: 45.2, line: '[download]  45.2% of 10.00MiB' },
        ]);
        expect(result).toEqual({
            videoPath: '/tmp/out/My Video [abc].mp4',
            srtPaths: [],
        });
    });

    it('audio 模式切换为音频优先格式参数，不传 mp4 合并参数且保留英语字幕参数', async () => {
        const child = new FakeChildProcess();
        spawnMock.mockReturnValue(child);
        const gateway = new YtDlpProcessGatewayImpl();

        const task = gateway.download({
            url: 'https://www.youtube.com/watch?v=abc',
            outputDir: '/tmp/out',
            ytDlpBinaryPath: '/bin/yt-dlp',
            mode: 'audio',
        });

        const args = spawnMock.mock.calls[0][1] as string[];
        expect(args.slice(args.indexOf('-f'), args.indexOf('-f') + 2)).toEqual(['-f', 'ba[ext=m4a]/ba']);
        expect(args).not.toContain('--merge-output-format');
        expect(args).toContain('--write-subs');
        expect(args).toContain('--write-auto-subs');
        expect(args.slice(args.indexOf('--sub-langs'), args.indexOf('--sub-langs') + 2))
            .toEqual(['--sub-langs', 'en,en-orig']);
        expect(args.slice(args.indexOf('--convert-subs'), args.indexOf('--convert-subs') + 2))
            .toEqual(['--convert-subs', 'srt']);

        child.stdout.emit('data', Buffer.from('/tmp/out/Podcast [abc].m4a\n'));
        readdirSyncMock.mockReturnValue(['Podcast [abc].m4a', 'Podcast [abc].en.srt']);
        child.emit('close', 0);

        await expect(task.result).resolves.toEqual({
            videoPath: '/tmp/out/Podcast [abc].m4a',
            srtPaths: [path.join('/tmp/out', 'Podcast [abc].en.srt')],
        });
    });

    it.each(['.m4a', '.opus', '.webm', '.mp3', '.aac'])(
        '字幕失败导致非零退出时，输出目录存在完整 %s 音频产物仍视为成功',
        async (ext) => {
            const child = new FakeChildProcess();
            spawnMock.mockReturnValue(child);
            const fileName = `Talk [abc]${ext}`;
            readdirSyncMock.mockReturnValue([fileName]);
            statSyncMock.mockReturnValue({ isFile: () => true, size: 1024 });

            const gateway = new YtDlpProcessGatewayImpl();
            const task = gateway.download({
                url: 'https://www.youtube.com/watch?v=abc',
                outputDir: '/tmp/out',
                ytDlpBinaryPath: '/bin/yt-dlp',
                mode: 'audio',
            });

            child.stderr.emit('data', Buffer.from('ERROR: HTTP Error 429 on subtitle'));
            child.emit('close', 1);

            await expect(task.result).resolves.toEqual({
                videoPath: path.join('/tmp/out', fileName),
                srtPaths: [],
            });
        },
    );

    it('非零退出时分轨中间音频产物（.f140.m4a）不得被视为完成成品', async () => {
        const child = new FakeChildProcess();
        spawnMock.mockReturnValue(child);
        readdirSyncMock.mockReturnValue(['Talk [abc].f140.m4a']);
        statSyncMock.mockReturnValue({ isFile: () => true, size: 1024 });

        const gateway = new YtDlpProcessGatewayImpl();
        const task = gateway.download({
            url: 'https://www.youtube.com/watch?v=abc',
            outputDir: '/tmp/out',
            ytDlpBinaryPath: '/bin/yt-dlp',
        });

        child.stderr.emit('data', Buffer.from('ERROR: merge failed'));
        child.emit('close', 1);

        await expect(task.result).rejects.toThrow('yt-dlp 下载失败');
    });
});
