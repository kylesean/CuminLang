import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { computeAudioFingerprint } from '@/backend/utils/media/audioFingerprint';

describe('computeAudioFingerprint', () => {
    let tempDir: string | null = null;

    afterEach(async () => {
        if (tempDir) {
            await fs.rm(tempDir, { recursive: true, force: true });
            tempDir = null;
        }
    });

    const createTempDir = async (): Promise<string> => {
        tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cuminlang-audio-fp-'));
        return tempDir;
    };

    it('同一内容文件重命名/复制后指纹一致，且 0.1s 舍入容差内保持稳定', async () => {
        const dir = await createTempDir();
        const payload = Buffer.alloc(64 * 1024);
        for (let i = 0; i < payload.length; i++) {
            payload[i] = i % 251;
        }
        const fileA = path.join(dir, 'lesson-a.mp4');
        const fileB = path.join(dir, 'renamed-lesson.mp4');
        await fs.writeFile(fileA, payload);
        await fs.writeFile(fileB, payload);

        const fpA = await computeAudioFingerprint(fileA, 120.04);
        const fpB = await computeAudioFingerprint(fileB, 119.96);

        expect(fpA).toMatch(/^[a-f0-9]{64}$/);
        expect(fpB).toBe(fpA);

        const fpDifferentDuration = await computeAudioFingerprint(fileA, 120.3);
        expect(fpDifferentDuration).not.toBe(fpA);
    });

    it('大文件仅采样首/中/尾各 8KB，且三段任一变化都会改变指纹', async () => {
        const dir = await createTempDir();
        const size = 100 * 1024;
        const base = Buffer.alloc(size, 0x2a);
        const basePath = path.join(dir, 'base.mp4');
        await fs.writeFile(basePath, base);
        const baseFp = await computeAudioFingerprint(basePath, 60);
        expect(baseFp).not.toBeNull();

        const variants: Array<{ name: string; offset: number }> = [
            { name: 'head', offset: 128 },
            { name: 'middle', offset: Math.floor((size - 8 * 1024) / 2) + 64 },
            { name: 'tail', offset: size - 64 },
        ];
        for (const variant of variants) {
            const mutated = Buffer.from(base);
            mutated[variant.offset] ^= 0xff;
            const mutatedPath = path.join(dir, `${variant.name}.mp4`);
            await fs.writeFile(mutatedPath, mutated);
            const mutatedFp = await computeAudioFingerprint(mutatedPath, 60);
            expect(mutatedFp).not.toBe(baseFp);
        }
    });

    it('小文件（<= 24KB）全量纳入哈希，任意字节变动都会改变指纹', async () => {
        const dir = await createTempDir();
        const small = Buffer.from('small audio clip content for unit test');
        const fileA = path.join(dir, 'small-a.mp3');
        const fileB = path.join(dir, 'small-b.mp3');
        await fs.writeFile(fileA, small);

        const mutated = Buffer.from(small);
        mutated[Math.floor(mutated.length / 2)] ^= 0x01;
        await fs.writeFile(fileB, mutated);

        const fpA = await computeAudioFingerprint(fileA, 5.2);
        const fpB = await computeAudioFingerprint(fileB, 5.2);
        expect(fpA).not.toBeNull();
        expect(fpB).not.toBe(fpA);
    });

    it.each([
        { label: '文件不存在', filePath: '/nonexistent/path/video.mp4', duration: 10 },
        { label: '时长为 0', filePath: 'EXISTING', duration: 0 },
        { label: '时长为负数', filePath: 'EXISTING', duration: -5 },
        { label: '时长为 NaN', filePath: 'EXISTING', duration: Number.NaN },
    ])('异常输入返回 null：$label', async ({ filePath, duration }) => {
        const dir = await createTempDir();
        const existing = path.join(dir, 'ok.mp4');
        await fs.writeFile(existing, 'data');
        const target = filePath === 'EXISTING' ? existing : filePath;

        await expect(computeAudioFingerprint(target, duration)).resolves.toBeNull();
    });
});
