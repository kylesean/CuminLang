import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
    app: {
        isPackaged: false,
        getPath: () => '/tmp/dashplayer-whisper-gateway-test-userdata',
        getVersion: () => '6.1.0',
    },
    ipcMain: undefined,
    ipcRenderer: undefined,
}));

// 模型文件存在性检查在真实环境依赖本地安装,单测里统一放行
vi.mock('fs', async (importOriginal) => ({
    ...(await importOriginal<typeof import('fs')>()),
    existsSync: vi.fn(() => true),
}));

import * as fs from 'fs';
import { CancelByUserError } from '@/backend/utils/errors/errors';
import WhisperCppGatewayImpl from '@/backend/infrastructure/media/whispercpp/WhisperCppGatewayImpl';
import { WhisperCppAbnormalExitError } from '@/backend/infrastructure/media/whispercpp/WhisperCppCli';
import type {
    WhisperCppBatchRunRequest,
    WhisperCppCli,
    WhisperCppOutput,
    WhisperCppRunRequest,
} from '@/backend/infrastructure/media/whispercpp/WhisperCppCli';
import type { SpeechRecognitionResult } from '@/backend/services/gateways/media/SpeechRecognitionGateway';

/** 构造网关实例与受控的 CLI 桩:按脚本依次返回结果或抛错,记录每次 run / runBatch 的请求。 */
const buildGateway = (
    script: Array<() => Promise<WhisperCppOutput>>,
    batchScript: Array<() => Promise<SpeechRecognitionResult[]>> = [],
) => {
    const calls: WhisperCppRunRequest[] = [];
    const batchCalls: WhisperCppBatchRunRequest[] = [];
    let index = 0;
    let batchIndex = 0;
    const cli = {
        run: vi.fn(async (request: WhisperCppRunRequest) => {
            calls.push(request);
            const step = script[Math.min(index, script.length - 1)];
            index += 1;
            return step();
        }),
        runBatch: vi.fn(async (request: WhisperCppBatchRunRequest) => {
            batchCalls.push(request);
            const step = batchScript[Math.min(batchIndex, batchScript.length - 1)];
            batchIndex += 1;
            return step();
        }),
        killActive: vi.fn(),
        resolveExecutablePath: vi.fn(),
    } as unknown as WhisperCppCli;
    return { gateway: new WhisperCppGatewayImpl(cli), calls, batchCalls };
};

const OUTPUT: WhisperCppOutput = {
    text: 'You can say, "No, thanks."',
    tokens: [{ text: ' You', start: 0, end: 0.2 }],
};

const REQUEST = {
    audioPath: '/tmp/a.wav',
    modelsRoot: '/models',
    job: 'practice:test',
};

describe('WhisperCppGatewayImpl GPU 崩溃回退 CPU', () => {
    it('GPU 尝试 SIGSEGV 后自动禁用 Vulkan 重试一次并返回结果', async () => {
        const { gateway, calls } = buildGateway([
            () => Promise.reject(new Error('whisper.cpp 被信号 SIGSEGV 终止：ggml_vulkan: Device memory allocation of size 334689568 failed. ErrorOutOfDeviceMemory')),
            () => Promise.resolve(OUTPUT),
        ]);

        const result = await gateway.transcribe(REQUEST);
        expect(result.text).toBe(OUTPUT.text);
        expect(calls).toHaveLength(2);
        expect(calls[0].disableGpu).toBe(false);
        expect(calls[1].disableGpu).toBe(true);
    });

    it('用户主动取消不触发 CPU 重试', async () => {
        const { gateway, calls } = buildGateway([
            () => Promise.reject(new CancelByUserError('Transcription cancelled by user')),
        ]);

        await expect(gateway.transcribe(REQUEST)).rejects.toBeInstanceOf(CancelByUserError);
        expect(calls).toHaveLength(1);
    });

    it('CPU 重试仍失败时抛出后一次的原始错误', async () => {
        const { gateway, calls } = buildGateway([
            () => Promise.reject(new Error('whisper.cpp 被信号 SIGSEGV 终止：ErrorOutOfDeviceMemory')),
            () => Promise.reject(new Error('whisper.cpp 未返回识别文本：audio format error')),
        ]);

        await expect(gateway.transcribe(REQUEST)).rejects.toThrow('未返回识别文本');
        expect(calls).toHaveLength(2);
    });

    it('首次就成功时不做额外重试', async () => {
        const { gateway, calls } = buildGateway([
            () => Promise.resolve(OUTPUT),
        ]);

        await expect(gateway.transcribe(REQUEST)).resolves.toMatchObject({ text: OUTPUT.text });
        expect(calls).toHaveLength(1);
        expect(calls[0].disableGpu).toBe(false);
    });

    it.each([
        ['无符号 0xC0000005', 3221225477],
        ['有符号 -1073741819', -1073741819],
    ])('Windows NTSTATUS 崩溃退出码（%s）同样触发 CPU 重试', async (_label, exitCode) => {
        const { gateway, calls } = buildGateway([
            () => Promise.reject(new WhisperCppAbnormalExitError(`whisper.cpp 退出码 ${exitCode}：内存访问冲突`, exitCode, null)),
            () => Promise.resolve(OUTPUT),
        ]);

        const result = await gateway.transcribe(REQUEST);
        expect(result.text).toBe(OUTPUT.text);
        expect(calls).toHaveLength(2);
        expect(calls[1].disableGpu).toBe(true);
    });

    it('确定性失败（输出契约解析失败）不做 CPU 重试，也不锁死后续分片到 CPU', async () => {
        const { gateway, calls } = buildGateway([
            () => Promise.reject(new Error('whisper.cpp 未返回识别文本：audio format error')),
            () => Promise.resolve(OUTPUT),
        ]);

        await expect(gateway.transcribe(REQUEST)).rejects.toThrow('未返回识别文本');
        await expect(gateway.transcribe(REQUEST)).resolves.toMatchObject({ text: OUTPUT.text });
        expect(calls).toHaveLength(2);
        expect(calls[0].disableGpu).toBe(false);
        expect(calls[1].disableGpu).toBe(false);
    });

    it('发生 GPU 崩溃并回退 CPU 后，同一网关实例的后续分片直接以 disableGpu=true 运行，不再反复撞崩 GPU', async () => {
        const { gateway, calls } = buildGateway([
            () => Promise.reject(new Error('whisper.cpp 被信号 SIGSEGV 终止：ErrorOutOfDeviceMemory')),
            () => Promise.resolve(OUTPUT),
            () => Promise.resolve(OUTPUT),
            () => Promise.resolve(OUTPUT),
        ]);

        await expect(gateway.transcribe(REQUEST)).resolves.toMatchObject({ text: OUTPUT.text });
        await expect(gateway.transcribe({ ...REQUEST, audioPath: '/tmp/b.wav' })).resolves.toMatchObject({ text: OUTPUT.text });
        await expect(gateway.transcribe({ ...REQUEST, audioPath: '/tmp/c.wav' })).resolves.toMatchObject({ text: OUTPUT.text });

        // 分片 1：GPU 崩溃 + CPU 重试（2 次）；分片 2、3：直接 CPU（各 1 次）
        expect(calls.map((c) => c.disableGpu)).toEqual([false, true, true, true]);
    });
});

describe('WhisperCppGatewayImpl 批量识别与 GPU 熔断', () => {
    const BATCH_REQUEST = {
        audioPaths: ['/tmp/chunk_0.wav', '/tmp/chunk_1.wav'],
        modelsRoot: '/models',
        job: 'subtitle-generation:7',
    };

    const BATCH_OUTPUT: SpeechRecognitionResult[] = [
        { text: 'First clip.', tokens: [{ text: ' First', start: 0.1, end: 0.4 }] },
        { text: 'Second clip.', tokens: [{ text: ' Second', start: 0.2, end: 0.5 }] },
    ];

    it('批量识别正常返回多文件结果并透传进度回调', async () => {
        const onFileProgress = vi.fn();
        const { gateway, batchCalls } = buildGateway([], [
            () => Promise.resolve(BATCH_OUTPUT),
        ]);

        const results = await gateway.transcribeBatch({
            ...BATCH_REQUEST,
            onFileProgress,
        });

        expect(results).toEqual(BATCH_OUTPUT);
        expect(batchCalls).toHaveLength(1);
        expect(batchCalls[0].audioPaths).toEqual(BATCH_REQUEST.audioPaths);
        expect(batchCalls[0].disableGpu).toBe(false);
        expect(batchCalls[0].onFileProgress).toBe(onFileProgress);
    });

    it('批量识别发生 GPU 崩溃时自动熔断并以 CPU 重试整批，后续批次与单片均直走 CPU', async () => {
        const { gateway, calls, batchCalls } = buildGateway(
            [() => Promise.resolve(OUTPUT)],
            [
                () => Promise.reject(new Error('whisper.cpp 被信号 SIGSEGV 终止：ErrorOutOfDeviceMemory')),
                () => Promise.resolve(BATCH_OUTPUT),
                () => Promise.resolve(BATCH_OUTPUT),
            ],
        );

        await expect(gateway.transcribeBatch(BATCH_REQUEST)).resolves.toEqual(BATCH_OUTPUT);
        await expect(gateway.transcribeBatch(BATCH_REQUEST)).resolves.toEqual(BATCH_OUTPUT);
        await expect(gateway.transcribe(REQUEST)).resolves.toMatchObject({ text: OUTPUT.text });

        expect(batchCalls.map((c) => c.disableGpu)).toEqual([false, true, true]);
        expect(calls.map((c) => c.disableGpu)).toEqual([true]);
    });

    it('批量识别遇到用户取消或确定性解析错误时不触发 CPU 重试', async () => {
        const { gateway, batchCalls } = buildGateway([], [
            () => Promise.reject(new CancelByUserError('Transcription cancelled by user')),
            () => Promise.reject(new Error('whisper.cpp 批量识别输出段数不匹配')),
            () => Promise.resolve(BATCH_OUTPUT),
        ]);

        await expect(gateway.transcribeBatch(BATCH_REQUEST)).rejects.toBeInstanceOf(CancelByUserError);
        await expect(gateway.transcribeBatch(BATCH_REQUEST)).rejects.toThrow('段数不匹配');
        await expect(gateway.transcribeBatch(BATCH_REQUEST)).resolves.toEqual(BATCH_OUTPUT);
        expect(batchCalls.map((c) => c.disableGpu)).toEqual([false, false, false]);
    });

    it('模型文件缺失时在调用批量 CLI 之前即显式报错', async () => {
        vi.mocked(fs.existsSync).mockReturnValueOnce(false);
        const { gateway, batchCalls } = buildGateway([], [
            () => Promise.resolve(BATCH_OUTPUT),
        ]);

        await expect(gateway.transcribeBatch(BATCH_REQUEST)).rejects.toThrow('模型文件缺失');
        expect(batchCalls).toHaveLength(0);
    });
});
