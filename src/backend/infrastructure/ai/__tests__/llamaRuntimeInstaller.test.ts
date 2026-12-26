import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';

import {
    cleanupOldLlamaVersions,
    ensureLlamaSonameAliases,
    extractZipFile,
    getLlamaExecutablePath,
    getLlamaRuntimeDir,
    installLlamaRuntimeFromArchive,
    isLlamaRuntimeReady,
    isRequiredLlamaRuntimeFile,
} from '@/backend/infrastructure/ai/llamaRuntimeInstaller';
import { LLAMA_RUNTIME_VERSION } from '@/common/contracts/local-ai';

/**
 * 构造仅含 Stored / Deflate 条目的最小真实 ZIP 文件，用于在单元测试中验证解压与防越界逻辑。
 */
function buildTestZip(entries: Array<{ name: string; content: string; deflate?: boolean }>): Buffer {
    const localParts: Buffer[] = [];
    const centralParts: Buffer[] = [];
    let offset = 0;

    for (const entry of entries) {
        const nameBuf = Buffer.from(entry.name, 'utf8');
        const rawBuf = Buffer.from(entry.content, 'utf8');
        const method = entry.deflate ? 8 : 0;
        const payload = entry.deflate ? zlib.deflateRawSync(rawBuf) : rawBuf;

        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0);
        local.writeUInt16LE(20, 4);
        local.writeUInt16LE(method, 8);
        local.writeUInt32LE(payload.length, 18);
        local.writeUInt32LE(rawBuf.length, 22);
        local.writeUInt16LE(nameBuf.length, 26);

        localParts.push(local, nameBuf, payload);

        const central = Buffer.alloc(46);
        central.writeUInt32LE(0x02014b50, 0);
        central.writeUInt16LE(20, 4);
        central.writeUInt16LE(20, 6);
        central.writeUInt16LE(method, 10);
        central.writeUInt32LE(payload.length, 20);
        central.writeUInt32LE(rawBuf.length, 24);
        central.writeUInt16LE(nameBuf.length, 28);
        central.writeUInt32LE(offset, 42);

        centralParts.push(central, nameBuf);
        offset += local.length + nameBuf.length + payload.length;
    }

    const centralBuf = Buffer.concat(centralParts);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(entries.length, 8);
    eocd.writeUInt16LE(entries.length, 10);
    eocd.writeUInt32LE(centralBuf.length, 12);
    eocd.writeUInt32LE(offset, 16);

    return Buffer.concat([...localParts, centralBuf, eocd]);
}

describe('llamaRuntimeInstaller', () => {
    let tmpDir: string | null = null;

    afterEach(async () => {
        if (tmpDir) {
            await fs.rm(tmpDir, { recursive: true, force: true });
            tmpDir = null;
        }
    });

    it.each([
        ['linux', 'llama-server', true],
        ['linux', 'libllama-server-impl.so', true],
        ['linux', 'libllama.so.0.9.0', true],
        ['linux', 'libllama-common.so.0.9.0', true],
        ['linux', 'libmtmd.so.0.9.0', true],
        ['linux', 'libggml-vulkan.so', true],
        ['linux', 'llama-cli', false],
        ['linux', 'llama-connect', false],
        ['linux', 'libllama-bench-impl.so', false],
        ['linux', 'libggml-rpc.so', false],
        ['darwin', 'llama-server', true],
        ['darwin', 'libllama-server-impl.dylib', true],
        ['darwin', 'libggml-metal.0.dylib', true],
        ['darwin', 'llama-bench', false],
        ['win32', 'llama-server.exe', true],
        ['win32', 'llama-server-impl.dll', true],
        ['win32', 'ggml-vulkan.dll', true],
        ['win32', 'llama-cli.exe', false],
        ['win32', 'ggml-rpc.dll', false],
    ])('按平台精确筛选 %s/%s -> %s', (platform, basename, expected) => {
        expect(isRequiredLlamaRuntimeFile(basename, platform)).toBe(expected);
    });

    it('从 Windows ZIP 归档提取并裁掉无关 CLI，且清理历史旧版本目录', async () => {
        tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'llama-inst-'));
        const modelsDir = path.join(tmpDir, 'models');
        const oldVersionDir = getLlamaRuntimeDir(modelsDir, 'b10819', 'win32', 'x64');
        await fs.mkdir(oldVersionDir, { recursive: true });
        await fs.writeFile(path.join(oldVersionDir, 'stale.txt'), 'old');

        const zipPath = path.join(tmpDir, 'llama-win.zip');
        const zipBuf = buildTestZip([
            { name: 'llama-b12292/llama-server.exe', content: 'server-exe', deflate: true },
            { name: 'llama-b12292/llama-server-impl.dll', content: 'server-dll', deflate: false },
            { name: 'llama-b12292/llama-common.dll', content: 'common-dll', deflate: true },
            { name: 'llama-b12292/mtmd.dll', content: 'mtmd-dll', deflate: true },
            { name: 'llama-b12292/llama.dll', content: 'llama-dll', deflate: true },
            { name: 'llama-b12292/ggml-vulkan.dll', content: 'vulkan-dll', deflate: true },
            { name: 'llama-b12292/llama-cli.exe', content: 'should-be-dropped', deflate: true },
            { name: 'llama-b12292/llama-bench.exe', content: 'should-be-dropped', deflate: false },
        ]);
        await fs.writeFile(zipPath, zipBuf);

        const installedDir = await installLlamaRuntimeFromArchive({
            archivePath: zipPath,
            modelsDir,
            platform: 'win32',
            arch: 'x64',
            version: LLAMA_RUNTIME_VERSION,
        });

        expect(isLlamaRuntimeReady(installedDir, 'win32', LLAMA_RUNTIME_VERSION)).toBe(true);
        expect(await fs.readFile(getLlamaExecutablePath(installedDir, 'win32'), 'utf8')).toBe('server-exe');

        const files = await fs.readdir(installedDir);
        expect(files).toContain('ggml-vulkan.dll');
        expect(files).not.toContain('llama-cli.exe');
        expect(files).not.toContain('llama-bench.exe');
        await expect(fs.stat(oldVersionDir)).rejects.toThrow();
    });

    it.each([
        ['../outside.txt'],
        ['..\\outside.txt'],
        ['/etc/passwd'],
        ['sub/../../outside.txt'],
    ])('拒绝包含 Zip Slip 路径穿越条目 %s 的归档', async (evilName) => {
        tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'llama-zipslip-'));
        const zipPath = path.join(tmpDir, 'evil.zip');
        await fs.writeFile(zipPath, buildTestZip([
            { name: evilName, content: 'evil' },
        ]));

        await expect(extractZipFile(zipPath, path.join(tmpDir, 'dest'))).rejects.toThrow('越界');
    });

    it('拒绝畸形越界偏移与 Stored 大小不一致的 ZIP 归档', async () => {
        tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'llama-malformed-'));
        const valid = buildTestZip([{ name: 'ok.txt', content: 'hello' }]);

        // 1) 篡改中央目录中的 compressedSize 使其超出中央目录边界
        const badCompressed = Buffer.from(valid);
        const cdOffset = badCompressed.readUInt32LE(badCompressed.length - 6);
        badCompressed.writeUInt32LE(999_999, cdOffset + 20);
        const badCompressedPath = path.join(tmpDir, 'bad-compressed.zip');
        await fs.writeFile(badCompressedPath, badCompressed);
        await expect(extractZipFile(badCompressedPath, path.join(tmpDir, 'dest1'))).rejects.toThrow('越界');

        // 2) Stored 条目声明的 uncompressedSize 与 compressedSize 不一致
        const mismatchStored = Buffer.from(valid);
        mismatchStored.writeUInt32LE(100, cdOffset + 24);
        const mismatchPath = path.join(tmpDir, 'mismatch-stored.zip');
        await fs.writeFile(mismatchPath, mismatchStored);
        await expect(extractZipFile(mismatchPath, path.join(tmpDir, 'dest2'))).rejects.toThrow('大小不一致');
    });

    it('拦截伪造头部声明的 Zip Bomb 以及累计总解压字节超限', async () => {
        tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'llama-zipbomb-'));

        // 1) Deflate 条目实际解压 2048 字节，但中央目录谎称只有 16 字节 -> 触发 maxOutputLength 拦截
        const bombBuf = buildTestZip([{ name: 'bomb.bin', content: 'A'.repeat(2048), deflate: true }]);
        const cdOffset = bombBuf.readUInt32LE(bombBuf.length - 6);
        bombBuf.writeUInt32LE(16, cdOffset + 24);
        const bombPath = path.join(tmpDir, 'bomb.zip');
        await fs.writeFile(bombPath, bombBuf);

        await expect(
            extractZipFile(bombPath, path.join(tmpDir, 'dest-bomb'), undefined, {
                maxEntryBytes: 512,
                maxTotalBytes: 1024,
            }),
        ).rejects.toThrow('超过上限');

        // 2) 单个条目在单文件上限内，但多条目累计超过总解压上限
        const multiBuf = buildTestZip([
            { name: 'a.bin', content: 'A'.repeat(400), deflate: true },
            { name: 'b.bin', content: 'B'.repeat(400), deflate: true },
        ]);
        const multiPath = path.join(tmpDir, 'multi.zip');
        await fs.writeFile(multiPath, multiBuf);

        await expect(
            extractZipFile(multiPath, path.join(tmpDir, 'dest-multi'), undefined, {
                maxEntryBytes: 512,
                maxTotalBytes: 600,
            }),
        ).rejects.toThrow('总解压大小超过上限');
    });

    it('Linux 运行时自动补齐缺失的 .so.0 SONAME 符号链接并支持手动清理旧版本', async () => {
        tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'llama-soname-'));
        const runtimeDir = path.join(tmpDir, 'runtime');
        await fs.mkdir(runtimeDir, { recursive: true });
        await fs.writeFile(path.join(runtimeDir, 'libllama.so.0.9.0'), 'so');

        ensureLlamaSonameAliases(runtimeDir, 'linux');
        expect(await fs.readlink(path.join(runtimeDir, 'libllama.so.0'))).toBe('libllama.so.0.9.0');

        const oldDir = getLlamaRuntimeDir(tmpDir, 'b00001');
        await fs.mkdir(oldDir, { recursive: true });
        await cleanupOldLlamaVersions(tmpDir, LLAMA_RUNTIME_VERSION);
        await expect(fs.stat(oldDir)).rejects.toThrow();
    });
});
