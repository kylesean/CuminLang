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
    getRuntimeResourcePath: vi.fn(() => '/fake/sherpa-onnx-offline-tts'),
}));

vi.mock('@/backend/infrastructure/logger', () => ({
    getMainLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

import { SherpaOnnxTtsCli } from '@/backend/infrastructure/media/sherpa/SherpaOnnxTtsCli';

class FakeChildProcess extends EventEmitter {
    public readonly pid = 23456;
    public readonly stderr = new EventEmitter();
    public kill = vi.fn();
}

describe('SherpaOnnxTtsCli', () => {
    beforeEach(() => {
        spawnMock.mockReset();
    });

    it('vits 分支传递 --num-threads=2 且对短横线开头文本做安全转义', async () => {
        const child = new FakeChildProcess();
        spawnMock.mockReturnValue(child);
        const cli = new SherpaOnnxTtsCli();

        const promise = cli.run({
            engine: 'vits',
            modelPath: '/models/vits/model.onnx',
            tokensPath: '/models/vits/tokens.txt',
            dataDir: '/models/vits/espeak-ng-data',
            outputPath: '/tmp/out.wav',
            text: '--Wait a second!',
        });
        queueMicrotask(() => child.emit('close', 0, null));

        const output = await promise;
        expect(output).toBe('/tmp/out.wav');
        const spawnedArgs = spawnMock.mock.calls[0]?.[1] as string[];
        expect(spawnedArgs).toContain('--num-threads=2');
        expect(spawnedArgs).toContain('--vits-model=/models/vits/model.onnx');
        expect(spawnedArgs[spawnedArgs.length - 1]).toBe(' --Wait a second!');
    });

    it('kokoro 分支传递 --num-threads=2、voices 路径与 speakerId', async () => {
        const child = new FakeChildProcess();
        spawnMock.mockReturnValue(child);
        const cli = new SherpaOnnxTtsCli();

        const promise = cli.run({
            engine: 'kokoro',
            modelPath: '/models/kokoro/model.onnx',
            voicesPath: '/models/kokoro/voices.bin',
            tokensPath: '/models/kokoro/tokens.txt',
            dataDir: '/models/kokoro/espeak-ng-data',
            speakerId: 3,
            outputPath: '/tmp/kokoro.wav',
            text: 'Hello world',
        });
        queueMicrotask(() => child.emit('close', 0, null));

        await promise;
        const spawnedArgs = spawnMock.mock.calls[0]?.[1] as string[];
        expect(spawnedArgs).toContain('--num-threads=2');
        expect(spawnedArgs).toContain('--kokoro-voices=/models/kokoro/voices.bin');
        expect(spawnedArgs).toContain('--sid=3');
    });
});
