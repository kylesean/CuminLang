import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const spawnMock = vi.fn();

vi.mock('child_process', async (importOriginal) => {
    const actual = await importOriginal<typeof import('child_process')>();
    return {
        ...actual,
        default: { ...actual, spawn: (...args: unknown[]) => spawnMock(...args) },
        spawn: (...args: unknown[]) => spawnMock(...args),
    };
});

vi.mock('fs', async (importOriginal) => {
    const actual = await importOriginal<typeof import('fs')>();
    return {
        ...actual,
        default: { ...actual, existsSync: vi.fn(() => true) },
        existsSync: vi.fn(() => true),
    };
});

vi.mock('@/backend/utils/runtimeEnv', () => ({
    getRuntimeResourcePath: vi.fn(() => '/fake/sherpa-onnx-offline'),
}));

vi.mock('@/backend/infrastructure/logger', () => ({
    getMainLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

import { SherpaOnnxCli } from '@/backend/infrastructure/media/sherpa/SherpaOnnxCli';

class FakeChildProcess extends EventEmitter {
    public readonly pid = 12345;
    public readonly stdout = new EventEmitter();
    public readonly stderr = new EventEmitter();
    public kill = vi.fn();
}

describe('SherpaOnnxCli', () => {
    beforeEach(() => {
        spawnMock.mockReset();
    });

    it('使用 UTF-8 流式解码器拼接跨块拆分的多字节中文输出，不产生乱码', async () => {
        const child = new FakeChildProcess();
        spawnMock.mockReturnValue(child);
        const cli = new SherpaOnnxCli();

        const promise = cli.run({
            args: ['--model', 'demo'],
            audioPath: '/tmp/audio.wav',
            job: 'test:utf8',
        });

        const payload = JSON.stringify({
            text: '你好世界，语音识别测试',
            tokens: ['你', '好', '世界'],
            timestamps: [0.1, 0.2, 0.5],
        }) + '\n';
        const raw = Buffer.from(payload, 'utf8');
        // 故意在多字节 UTF-8 字符内部切分 chunk
        const splitPoint = raw.indexOf(Buffer.from('你', 'utf8')) + 1;
        const splitPoint2 = raw.indexOf(Buffer.from('世', 'utf8')) + 2;

        child.stdout.emit('data', raw.subarray(0, splitPoint));
        child.stdout.emit('data', raw.subarray(splitPoint, splitPoint2));
        child.stdout.emit('data', raw.subarray(splitPoint2));
        child.emit('close', 0, null);

        const result = await promise;
        expect(result).toEqual({
            text: '你好世界，语音识别测试',
            tokens: ['你', '好', '世界'],
            timestamps: [0.1, 0.2, 0.5],
        });
    });

    it('stderr 多字节 UTF-8 跨块拆分并在 close 时 flush 后保留完整错误文案', async () => {
        const child = new FakeChildProcess();
        spawnMock.mockReturnValue(child);
        const cli = new SherpaOnnxCli();

        const promise = cli.run({
            args: ['--model', 'demo'],
            audioPath: '/tmp/audio.wav',
            job: 'test:utf8-err',
        });

        const errBytes = Buffer.from('加载中文模型失败', 'utf8');
        child.stderr.emit('data', errBytes.subarray(0, 4));
        child.stderr.emit('data', errBytes.subarray(4));
        child.emit('close', 1, null);

        await expect(promise).rejects.toThrow('加载中文模型失败');
    });
});
