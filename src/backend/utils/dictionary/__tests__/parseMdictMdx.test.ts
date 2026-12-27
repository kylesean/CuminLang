import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { adler32, parseMdictMdx, ripemd128, stripMdictHtml } from '@/backend/utils/dictionary/parseMdictMdx';

const tempDirs: string[] = [];

const makeTempDir = (): string => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-mdx-test-'));
    tempDirs.push(dir);
    return dir;
};

/** MDict v2.0 `_fast_decrypt` 的精确逆变换，用于合成真实的 `Encrypted="2"` 测试夹具。 */
const fastEncryptMdict = (plain: Uint8Array, key: Uint8Array): Buffer => {
    const out = Buffer.allocUnsafe(plain.length);
    let previous = 0x36;
    for (let i = 0; i < plain.length; i += 1) {
        const xored = (plain[i] ^ previous ^ (i & 0xff) ^ key[i % key.length]) & 0xff;
        const swapped = ((xored >> 4) | (xored << 4)) & 0xff;
        out[i] = swapped;
        previous = swapped;
    }
    return out;
};

const writeUInt = (value: number, width: 4 | 8): Buffer => {
    const buf = Buffer.allocUnsafe(width);
    if (width === 4) {
        buf.writeUInt32BE(value, 0);
    } else {
        buf.writeBigUInt64BE(BigInt(value), 0);
    }
    return buf;
};

interface SyntheticMdxOptions {
    version?: '1.2' | '2.0';
    encoding?: 'UTF-8' | 'UTF-16';
    encrypted?: '0' | '1' | '2';
    title?: string;
    compression?: 'none' | 'zlib' | 'lzo';
    keyBlockSize?: number;
    recordChunkSize?: number;
    entries: Array<{ word: string; record: string }>;
}

const encodeMdxText = (text: string, encoding: 'UTF-8' | 'UTF-16'): Buffer =>
    encoding === 'UTF-16' ? Buffer.from(text, 'utf16le') : Buffer.from(text, 'utf8');

const wrapMdxBlock = (
    raw: Buffer,
    compression: 'none' | 'zlib' | 'lzo',
    encryptKeyInfo = false,
): Buffer => {
    const checksum = adler32(raw);
    const header = Buffer.alloc(8);
    header[0] = compression === 'none' ? 0x00 : compression === 'lzo' ? 0x01 : 0x02;
    header.writeUInt32BE(checksum, 4);

    let payload = compression === 'zlib' ? zlib.deflateSync(raw) : raw;
    if (encryptKeyInfo) {
        const key = ripemd128(Buffer.concat([header.subarray(4, 8), Buffer.from([0x95, 0x36, 0x00, 0x00])]));
        payload = fastEncryptMdict(payload, key);
    }
    return Buffer.concat([header, payload]);
};

/** 构造严格符合 MDict v1.2 / v2.0 二进制规范的 `.mdx` 字节流。 */
export const buildSyntheticMdxBuffer = (options: SyntheticMdxOptions): Buffer => {
    const version = options.version ?? '2.0';
    const isV2 = version === '2.0';
    const numWidth: 4 | 8 = isV2 ? 8 : 4;
    const encoding = options.encoding ?? 'UTF-8';
    const encrypted = options.encrypted ?? '0';
    const compression = options.compression ?? 'zlib';
    const titleAttr = options.title !== undefined ? ` Title="${options.title}"` : '';
    const nullBuf = encoding === 'UTF-16' ? Buffer.from([0, 0]) : Buffer.from([0]);

    // 1. Header
    const headerXml = `<Dictionary GeneratedByEngineVersion="${version}" Encrypted="${encrypted}" Encoding="${encoding}"${titleAttr}/>\0`;
    const headerBytes = Buffer.from(headerXml, 'utf16le');
    const headerLenBuf = Buffer.allocUnsafe(4);
    headerLenBuf.writeUInt32BE(headerBytes.length, 0);
    const headerChecksumBuf = Buffer.allocUnsafe(4);
    headerChecksumBuf.writeUInt32LE(adler32(headerBytes), 0);

    // 2. Record stream & offsets
    const recordChunks: Buffer[] = [];
    const recordOffsets: number[] = [];
    let runningOffset = 0;
    for (const item of options.entries) {
        recordOffsets.push(runningOffset);
        const recBuf = Buffer.concat([encodeMdxText(item.record, encoding), nullBuf]);
        recordChunks.push(recBuf);
        runningOffset += recBuf.length;
    }
    const fullRecordStream = Buffer.concat(recordChunks);

    // 3. Split record stream into record blocks (supports cross-block records)
    const recordChunkSize = options.recordChunkSize ?? Math.max(fullRecordStream.length, 1);
    const recordBlockInfos: Array<{ compSize: number; decompSize: number }> = [];
    const encodedRecordBlocks: Buffer[] = [];
    for (let pos = 0; pos < fullRecordStream.length; pos += recordChunkSize) {
        const rawChunk = fullRecordStream.subarray(pos, Math.min(pos + recordChunkSize, fullRecordStream.length));
        const wrapped = wrapMdxBlock(rawChunk, compression, false);
        encodedRecordBlocks.push(wrapped);
        recordBlockInfos.push({ compSize: wrapped.length, decompSize: rawChunk.length });
    }
    const allRecordBlocksBuf = Buffer.concat(encodedRecordBlocks);

    // 4. Split entries into key blocks
    const entriesPerKeyBlock = options.keyBlockSize ?? Math.max(options.entries.length, 1);
    const keyBlockInfoParts: Buffer[] = [];
    const encodedKeyBlocks: Buffer[] = [];
    for (let start = 0; start < options.entries.length; start += entriesPerKeyBlock) {
        const slice = options.entries.slice(start, start + entriesPerKeyBlock);
        const rawKeyParts: Buffer[] = [];
        for (let i = 0; i < slice.length; i += 1) {
            rawKeyParts.push(writeUInt(recordOffsets[start + i], numWidth));
            rawKeyParts.push(encodeMdxText(slice[i].word, encoding));
            rawKeyParts.push(nullBuf);
        }
        const rawKeyBlock = Buffer.concat(rawKeyParts);
        const wrappedKeyBlock = wrapMdxBlock(rawKeyBlock, compression, false);
        encodedKeyBlocks.push(wrappedKeyBlock);

        const firstWordBuf = encodeMdxText(slice[0].word, encoding);
        const lastWordBuf = encodeMdxText(slice[slice.length - 1].word, encoding);
        const unitBytes = encoding === 'UTF-16' ? 2 : 1;
        const firstLen = firstWordBuf.length / unitBytes;
        const lastLen = lastWordBuf.length / unitBytes;

        const firstLenBuf = isV2
            ? Buffer.from([(firstLen >> 8) & 0xff, firstLen & 0xff])
            : Buffer.from([firstLen & 0xff]);
        const lastLenBuf = isV2
            ? Buffer.from([(lastLen >> 8) & 0xff, lastLen & 0xff])
            : Buffer.from([lastLen & 0xff]);

        keyBlockInfoParts.push(
            writeUInt(slice.length, numWidth),
            firstLenBuf,
            firstWordBuf,
            ...(isV2 ? [nullBuf] : []),
            lastLenBuf,
            lastWordBuf,
            ...(isV2 ? [nullBuf] : []),
            writeUInt(wrappedKeyBlock.length, numWidth),
            writeUInt(rawKeyBlock.length, numWidth),
        );
    }

    const rawKeyBlockInfo = Buffer.concat(keyBlockInfoParts);
    const allKeyBlocksBuf = Buffer.concat(encodedKeyBlocks);
    const keyBlockInfoSection = isV2
        ? wrapMdxBlock(rawKeyBlockInfo, compression, encrypted === '2')
        : rawKeyBlockInfo;

    // 5. Key header
    let keyHeaderSection: Buffer;
    if (isV2) {
        const kh = Buffer.concat([
            writeUInt(encodedKeyBlocks.length, 8),
            writeUInt(options.entries.length, 8),
            writeUInt(rawKeyBlockInfo.length, 8),
            writeUInt(keyBlockInfoSection.length, 8),
            writeUInt(allKeyBlocksBuf.length, 8),
        ]);
        const khChecksum = Buffer.allocUnsafe(4);
        khChecksum.writeUInt32BE(adler32(kh), 0);
        keyHeaderSection = Buffer.concat([kh, khChecksum]);
    } else {
        keyHeaderSection = Buffer.concat([
            writeUInt(encodedKeyBlocks.length, 4),
            writeUInt(options.entries.length, 4),
            writeUInt(keyBlockInfoSection.length, 4),
            writeUInt(allKeyBlocksBuf.length, 4),
        ]);
    }

    // 6. Record header + info
    const recordInfoBuf = Buffer.concat(
        recordBlockInfos.flatMap((info) => [
            writeUInt(info.compSize, numWidth),
            writeUInt(info.decompSize, numWidth),
        ]),
    );
    const recordHeaderBuf = Buffer.concat([
        writeUInt(recordBlockInfos.length, numWidth),
        writeUInt(options.entries.length, numWidth),
        writeUInt(recordInfoBuf.length, numWidth),
        writeUInt(allRecordBlocksBuf.length, numWidth),
    ]);

    return Buffer.concat([
        headerLenBuf,
        headerBytes,
        headerChecksumBuf,
        keyHeaderSection,
        keyBlockInfoSection,
        allKeyBlocksBuf,
        recordHeaderBuf,
        recordInfoBuf,
        allRecordBlocksBuf,
    ]);
};

describe('parseMdictMdx', () => {
    afterEach(() => {
        while (tempDirs.length > 0) {
            fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
        }
    });

    it.each([
        ['', 'cdf26213a150dc3ecb610f18f6b38b46'],
        ['a', '86be7afa339d0fc7cfc785e72f578d33'],
        ['abc', 'c14a12199c66e4ba84636b0f69144c77'],
        ['message digest', '9e327b3d6e523062afc1132d7df9d1b8'],
        ['abcdefghijklmnopqrstuvwxyz', 'fd2aa607f71dc8f510714922b371834e'],
        ['abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq', 'a1aa0689d0fafa2ddc22e88b49133a06'],
        ['ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789', 'd1e959eb179c911faea4624c60c5c702'],
    ])('RIPEMD-128 符合官方标准测试向量：%j', (input, expectedHex) => {
        expect(ripemd128(Buffer.from(input, 'utf8')).toString('hex')).toBe(expectedHex);
    });

    it('解析 MDict v2.0 UTF-8 无压缩文件并剥离 HTML / style / script 标记', async () => {
        const dir = makeTempDir();
        const mdxPath = path.join(dir, 'plain-v2.mdx');
        const buf = buildSyntheticMdxBuffer({
            version: '2.0',
            encoding: 'UTF-8',
            encrypted: '0',
            compression: 'none',
            title: 'Oxford &amp; Sample Dict',
            entries: [
                {
                    word: 'serendipity',
                    record: '<style>.x{color:red}</style><script>alert(1)</script><div class="def">n. 意外发现珍奇事物的本领<br/>a &quot;happy&quot; accident &amp; luck</div>',
                },
                {
                    word: 'ephemeral',
                    record: '<p>adj. 短暂的</p><p>lasting for a very short time</p>',
                },
            ],
        });
        fs.writeFileSync(mdxPath, buf);

        const result = await parseMdictMdx(mdxPath);
        expect(result.title).toBe('Oxford & Sample Dict');
        expect(result.entries).toEqual([
            {
                word: 'serendipity',
                phonetic: '',
                translation: 'n. 意外发现珍奇事物的本领\na "happy" accident & luck',
            },
            {
                word: 'ephemeral',
                phonetic: '',
                translation: 'adj. 短暂的\nlasting for a very short time',
            },
        ]);
    });

    it('解析 MDict v2.0 zlib 压缩 + Encrypted="2" 键索引解密 + 多块跨块记录', async () => {
        const dir = makeTempDir();
        const mdxPath = path.join(dir, 'encrypted-v2.mdx');
        const buf = buildSyntheticMdxBuffer({
            version: '2.0',
            encoding: 'UTF-8',
            encrypted: '2',
            compression: 'zlib',
            title: 'Compact Learner MDX',
            keyBlockSize: 2,
            recordChunkSize: 24,
            entries: [
                { word: 'apple', record: '<div>n. 苹果；苹果树</div>' },
                { word: 'banana', record: '<div>n. 香蕉；芭蕉属植物</div>' },
                { word: 'cherry', record: '<div>n. 樱桃；樱桃树</div>' },
                { word: 'date', record: '<div>n. 日期；枣子</div>' },
            ],
        });
        fs.writeFileSync(mdxPath, buf);

        const result = await parseMdictMdx(mdxPath);
        expect(result.title).toBe('Compact Learner MDX');
        expect(result.entries).toHaveLength(4);
        expect(result.entries.find((item) => item.word === 'cherry')?.translation).toBe('n. 樱桃；樱桃树');
        expect(result.entries.find((item) => item.word === 'date')?.translation).toBe('n. 日期；枣子');
    });

    it('解析 @@@LINK= 单跳/多跳重定向并安全跳过环路与断链', async () => {
        const dir = makeTempDir();
        const mdxPath = path.join(dir, 'links.mdx');
        const buf = buildSyntheticMdxBuffer({
            version: '2.0',
            encoding: 'UTF-8',
            encrypted: '2',
            compression: 'zlib',
            entries: [
                { word: 'colour', record: '@@@LINK=color\r\n' },
                { word: 'colours', record: '@@@LINK=colour' },
                { word: 'color', record: '<p>n. 颜色</p>' },
                { word: 'loopA', record: '@@@LINK=loopB' },
                { word: 'loopB', record: '@@@LINK=loopA' },
                { word: 'broken', record: '@@@LINK=nonexistent' },
            ],
        });
        fs.writeFileSync(mdxPath, buf);

        const result = await parseMdictMdx(mdxPath);
        const byWord = new Map(result.entries.map((entry) => [entry.word, entry.translation]));
        expect(byWord.get('color')).toBe('n. 颜色');
        expect(byWord.get('colour')).toBe('n. 颜色');
        expect(byWord.get('colours')).toBe('n. 颜色');
        expect(byWord.has('loopA')).toBe(false);
        expect(byWord.has('loopB')).toBe(false);
        expect(byWord.has('broken')).toBe(false);
    });

    it('支持 MDict v1.2（32 位整数字段）与 UTF-16LE 编码', async () => {
        const dir = makeTempDir();
        const mdxPath = path.join(dir, 'legacy-v12.mdx');
        const buf = buildSyntheticMdxBuffer({
            version: '1.2',
            encoding: 'UTF-16',
            encrypted: '0',
            compression: 'zlib',
            title: 'Legacy v1.2 Dict',
            entries: [
                { word: 'resilient', record: '<p>adj. 有弹性的；能迅速恢复的</p>' },
                { word: 'lucid', record: '<p>adj. 清晰的；易懂的</p>' },
            ],
        });
        fs.writeFileSync(mdxPath, buf);

        const result = await parseMdictMdx(mdxPath);
        expect(result.title).toBe('Legacy v1.2 Dict');
        expect(result.entries).toEqual([
            { word: 'resilient', phonetic: '', translation: 'adj. 有弹性的；能迅速恢复的' },
            { word: 'lucid', phonetic: '', translation: 'adj. 清晰的；易懂的' },
        ]);
    });

    it('对口令加密（Encrypted=1）与 LZO 压缩抛出清晰中文提示', async () => {
        const dir = makeTempDir();

        const encrypted1Path = path.join(dir, 'enc1.mdx');
        fs.writeFileSync(encrypted1Path, buildSyntheticMdxBuffer({
            version: '2.0',
            encrypted: '1',
            compression: 'zlib',
            entries: [{ word: 'secret', record: 'hidden' }],
        }));
        await expect(parseMdictMdx(encrypted1Path)).rejects.toThrow('口令加密');

        const lzoPath = path.join(dir, 'lzo.mdx');
        fs.writeFileSync(lzoPath, buildSyntheticMdxBuffer({
            version: '2.0',
            encrypted: '0',
            compression: 'lzo',
            entries: [{ word: 'fast', record: 'quick' }],
        }));
        await expect(parseMdictMdx(lzoPath)).rejects.toThrow('LZO');
    });

    it('拒绝畸形文件、损坏校验和与超限解压炸弹', async () => {
        const dir = makeTempDir();

        const truncatedPath = path.join(dir, 'truncated.mdx');
        fs.writeFileSync(truncatedPath, Buffer.from('not an mdx'));
        await expect(parseMdictMdx(truncatedPath)).rejects.toThrow('无效的 MDict 文件');

        const tamperedPath = path.join(dir, 'tampered.mdx');
        const validBuf = buildSyntheticMdxBuffer({
            version: '2.0',
            compression: 'zlib',
            entries: [{ word: 'hello', record: 'n. 你好' }],
        });
        validBuf[8] ^= 0xff; // 篡改文件头字节触发 Adler-32 校验失败
        fs.writeFileSync(tamperedPath, validBuf);
        await expect(parseMdictMdx(tamperedPath)).rejects.toThrow('文件头校验失败');

        const bombPath = path.join(dir, 'bomb.mdx');
        fs.writeFileSync(bombPath, buildSyntheticMdxBuffer({
            version: '2.0',
            compression: 'zlib',
            entries: [{ word: 'huge', record: 'A'.repeat(4096) }],
        }));
        await expect(
            parseMdictMdx(bombPath, { maxSingleBlockBytes: 512, maxTotalDecompressedBytes: 1024 }),
        ).rejects.toThrow('安全上限');
    });

    it('stripMdictHtml 清理注释、样式与多余空白并保留换行结构', () => {
        const cleaned = stripMdictHtml('<!-- c --><head><title>x</title></head><div>n.   测试&nbsp;词条</div><ul><li>v. 验证</li></ul>');
        expect(cleaned).toBe('n. 测试 词条\nv. 验证');
        expect(stripMdictHtml('<p>first</p><br/><br/><br/><p>second</p>')).toBe('first\n\nsecond');
    });
});
