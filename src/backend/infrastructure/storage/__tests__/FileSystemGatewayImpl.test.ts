import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/backend/infrastructure/logger', () => ({
    getMainLogger: () => ({ info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

import FileSystemGatewayImpl from '@/backend/infrastructure/storage/FileSystemGatewayImpl';

describe('FileSystemGatewayImpl', () => {
    const tempDirs: string[] = [];

    afterEach(async () => {
        vi.restoreAllMocks();
        while (tempDirs.length > 0) {
            await fs.rm(tempDirs.pop()!, { recursive: true, force: true });
        }
    });

    it('当 jschardet 识别出 iconv-lite 不支持的编码名（如含 ~{ 触发 HZ-GB-2312）时安全回退 utf-8', async () => {
        const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cl-fs-gateway-'));
        tempDirs.push(dir);
        const filePath = path.join(dir, 'sample.srt');
        const content = '1\n00:00:01,000 --> 00:00:03,000\n~{<:Ky2;S{#,NpJ)l6HK!#~}\n';
        await fs.writeFile(filePath, content, 'utf8');

        const gateway = new FileSystemGatewayImpl();
        await expect(gateway.readTextFile(filePath)).resolves.toBe(content);
    });

    it('moveFile 遇到跨盘符 EXDEV 时自动退回复制再删除源文件', async () => {
        const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cl-fs-move-'));
        tempDirs.push(dir);
        const src = path.join(dir, 'src.txt');
        const dst = path.join(dir, 'dst.txt');
        await fs.writeFile(src, 'cross-volume-payload', 'utf8');

        const exdevError = Object.assign(new Error('EXDEV: cross-device link not permitted'), { code: 'EXDEV' });
        vi.spyOn(fs, 'rename').mockRejectedValueOnce(exdevError);

        const gateway = new FileSystemGatewayImpl();
        await gateway.moveFile(src, dst);

        await expect(fs.readFile(dst, 'utf8')).resolves.toBe('cross-volume-payload');
        await expect(fs.stat(src)).rejects.toMatchObject({ code: 'ENOENT' });
    });

    it.skipIf(process.platform !== 'win32')('Windows 下 writeTextFile 遇到瞬时 EBUSY 时退避重试并成功落盘', async () => {
        const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cl-fs-retry-'));
        tempDirs.push(dir);
        const target = path.join(dir, 'target.txt');
        const realRename = fs.rename.bind(fs);
        let failedOnce = false;
        vi.spyOn(fs, 'rename').mockImplementation(async (oldPath, newPath) => {
            if (!failedOnce) {
                failedOnce = true;
                throw Object.assign(new Error('EBUSY: resource busy'), { code: 'EBUSY' });
            }
            return realRename(oldPath, newPath);
        });

        const gateway = new FileSystemGatewayImpl();
        await gateway.writeTextFile(target, 'retried-content');

        expect(failedOnce).toBe(true);
        await expect(fs.readFile(target, 'utf8')).resolves.toBe('retried-content');
    });
});
