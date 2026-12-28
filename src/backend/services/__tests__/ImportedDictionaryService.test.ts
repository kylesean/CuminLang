import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { adler32, ripemd128 } from '@/backend/utils/dictionary/parseMdictMdx';

const tempRoots: string[] = [];
const mockAppStateRoot = { current: '' };

vi.mock('@/backend/infrastructure/logger', () => ({
    getMainLogger: () => ({ info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

vi.mock('@/backend/infrastructure/system/AppStatePath', () => ({
    AppStateDirectoryType: { DICTIONARIES: 'dictionaries' },
    getAppStatePath: () => mockAppStateRoot.current,
}));

import ImportedDictionaryService from '@/backend/services/ImportedDictionaryService';

const makeTempRoot = (): string => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-imported-dict-test-'));
    tempRoots.push(dir);
    return dir;
};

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

const u64be = (val: number): Buffer => {
    const buf = Buffer.allocUnsafe(8);
    buf.writeBigUInt64BE(BigInt(val), 0);
    return buf;
};

const wrapZlibBlock = (raw: Buffer, encryptKeyInfo = false): Buffer => {
    const header = Buffer.alloc(8);
    header[0] = 0x02;
    header.writeUInt32BE(adler32(raw), 4);
    let payload: Buffer = zlib.deflateSync(raw);
    if (encryptKeyInfo) {
        const key = ripemd128(Buffer.concat([header.subarray(4, 8), Buffer.from([0x95, 0x36, 0x00, 0x00])]));
        payload = fastEncryptMdict(payload, key);
    }
    return Buffer.concat([header, payload]);
};

const createMdxFixture = (
    filePath: string,
    options: { title?: string; entries: Array<{ word: string; record: string }> },
): void => {
    const titleAttr = options.title ? ` Title="${options.title}"` : '';
    const headerXml = `<Dictionary GeneratedByEngineVersion="2.0" Encrypted="2" Encoding="UTF-8"${titleAttr}/>\0`;
    const headerBytes = Buffer.from(headerXml, 'utf16le');
    const headerLen = Buffer.allocUnsafe(4);
    headerLen.writeUInt32BE(headerBytes.length, 0);
    const headerChecksum = Buffer.allocUnsafe(4);
    headerChecksum.writeUInt32LE(adler32(headerBytes), 0);

    const recordParts: Buffer[] = [];
    const offsets: number[] = [];
    let running = 0;
    for (const entry of options.entries) {
        offsets.push(running);
        const rec = Buffer.concat([Buffer.from(entry.record, 'utf8'), Buffer.from([0])]);
        recordParts.push(rec);
        running += rec.length;
    }
    const rawRecords = Buffer.concat(recordParts);
    const wrappedRecords = wrapZlibBlock(rawRecords, false);

    const rawKeys = Buffer.concat(
        options.entries.flatMap((entry, idx) => [
            u64be(offsets[idx]),
            Buffer.from(entry.word, 'utf8'),
            Buffer.from([0]),
        ]),
    );
    const wrappedKeys = wrapZlibBlock(rawKeys, false);

    const firstWord = Buffer.from(options.entries[0].word, 'utf8');
    const lastWord = Buffer.from(options.entries[options.entries.length - 1].word, 'utf8');
    const firstLen = Buffer.allocUnsafe(2);
    firstLen.writeUInt16BE(firstWord.length, 0);
    const lastLen = Buffer.allocUnsafe(2);
    lastLen.writeUInt16BE(lastWord.length, 0);

    const rawKeyInfo = Buffer.concat([
        u64be(options.entries.length),
        firstLen,
        firstWord,
        Buffer.from([0]),
        lastLen,
        lastWord,
        Buffer.from([0]),
        u64be(wrappedKeys.length),
        u64be(rawKeys.length),
    ]);
    const wrappedKeyInfo = wrapZlibBlock(rawKeyInfo, true);

    const keyHeader = Buffer.concat([
        u64be(1),
        u64be(options.entries.length),
        u64be(rawKeyInfo.length),
        u64be(wrappedKeyInfo.length),
        u64be(wrappedKeys.length),
    ]);
    const keyHeaderChecksum = Buffer.allocUnsafe(4);
    keyHeaderChecksum.writeUInt32BE(adler32(keyHeader), 0);

    const recordInfo = Buffer.concat([u64be(wrappedRecords.length), u64be(rawRecords.length)]);
    const recordHeader = Buffer.concat([
        u64be(1),
        u64be(options.entries.length),
        u64be(recordInfo.length),
        u64be(wrappedRecords.length),
    ]);

    const fileBuf = Buffer.concat([
        headerLen,
        headerBytes,
        headerChecksum,
        keyHeader,
        keyHeaderChecksum,
        wrappedKeyInfo,
        wrappedKeys,
        recordHeader,
        recordInfo,
        wrappedRecords,
    ]);
    fs.writeFileSync(filePath, fileBuf);
};

describe('ImportedDictionaryService (.mdx)', () => {
    afterEach(() => {
        while (tempRoots.length > 0) {
            fs.rmSync(tempRoots.pop()!, { recursive: true, force: true });
        }
    });

    it('支持导入 MDict (.mdx) 词典、保留 Title 与 format="mdx"，并端到端查词（含重定向与词形还原）', async () => {
        const root = makeTempRoot();
        mockAppStateRoot.current = path.join(root, 'dictionaries');
        const mdxPath = path.join(root, 'oxford-mini.mdx');

        createMdxFixture(mdxPath, {
            title: 'Oxford Mini MDX',
            entries: [
                { word: 'sprint', record: '<div>v. 冲刺；全速奔跑<br/>n. 短距离赛跑</div>' },
                { word: 'dashes', record: '@@@LINK=sprint' },
                { word: 'ubiquitous', record: '<p>adj. 无处不在的</p>' },
            ],
        });

        const service = new ImportedDictionaryService();
        const vo = await service.importFromFile(mdxPath);
        try {
            expect(vo.format).toBe('mdx');
            expect(vo.name).toBe('Oxford Mini MDX');
            expect(vo.entryCount).toBe(3);
            expect(vo.enabled).toBe(true);
            expect(service.list()).toHaveLength(1);

            const directHit = service.lookup('ubiquitous');
            expect(directHit).not.toBeNull();
            expect(directHit?.source).toBe('imported');
            expect(directHit?.definitions).toEqual([
                { partOfSpeech: 'adj.', meaning: '无处不在的', examples: [] },
            ]);

            // 命中 @@@LINK= 跳转词条
            const linkHit = service.lookup('dashes');
            expect(linkHit?.definitions).toEqual([
                { partOfSpeech: 'v.', meaning: '冲刺；全速奔跑', examples: [] },
                { partOfSpeech: 'n.', meaning: '短距离赛跑', examples: [] },
            ]);

            // 命中词形还原回退（sprinting -> sprint）
            const lemmaHit = service.lookup('sprinting');
            expect(lemmaHit?.word).toBe('sprint');
            expect(lemmaHit?.definitions[0]?.meaning).toBe('冲刺；全速奔跑');

            // 停用后不再命中
            service.setEnabled(vo.id, false);
            expect(service.lookup('ubiquitous')).toBeNull();
        } finally {
            service.remove(vo.id);
        }

        expect(service.list()).toHaveLength(0);
    });

    it('MDict 文件头未提供 Title 时自动回退为文件名', async () => {
        const root = makeTempRoot();
        mockAppStateRoot.current = path.join(root, 'dictionaries');
        const mdxPath = path.join(root, 'Custom-Vocab-2025.mdx');

        createMdxFixture(mdxPath, {
            entries: [{ word: 'lucid', record: 'adj. 清晰的' }],
        });

        const service = new ImportedDictionaryService();
        const vo = await service.importFromFile(mdxPath);
        try {
            expect(vo.format).toBe('mdx');
            expect(vo.name).toBe('Custom-Vocab-2025');
        } finally {
            service.remove(vo.id);
        }
    });

    it('遇到不支持的扩展名时在错误提示中包含 MDict(.mdx)', async () => {
        const root = makeTempRoot();
        mockAppStateRoot.current = path.join(root, 'dictionaries');
        const badPath = path.join(root, 'unknown.txt');
        fs.writeFileSync(badPath, 'hello', 'utf8');

        const service = new ImportedDictionaryService();
        await expect(service.importFromFile(badPath)).rejects.toThrow('MDict(.mdx)');
    });

    it('registryCache 消除高频 lookup 重复同步读盘，并在切换词典根目录或调用 closeAll 后保持隔离与可重连', async () => {
        const rootA = makeTempRoot();
        const rootB = makeTempRoot();
        mockAppStateRoot.current = path.join(rootA, 'dictionaries');
        const csvPath = path.join(rootA, 'sample.csv');
        fs.writeFileSync(csvPath, 'word,phonetic,translation\nlucid,/luːsɪd/,adj. 清晰的\n', 'utf8');

        const service = new ImportedDictionaryService();
        const vo = await service.importFromFile(csvPath);
        const readFileSyncSpy = vi.spyOn(fs, 'readFileSync');
        try {
            // 导入后缓存已就绪，多次 lookup 不应再次同步读取 index.json。
            expect(service.lookup('lucid')?.word).toBe('lucid');
            expect(service.lookup('lucid')?.word).toBe('lucid');
            expect(service.lookup('missing')).toBeNull();
            expect(readFileSyncSpy).not.toHaveBeenCalled();

            // closeAll 关闭连接后再次 lookup 仍可自动重建连接命中。
            service.closeAll();
            expect(service.lookup('lucid')?.word).toBe('lucid');

            // 切换到空目录后缓存自动 miss，不串台。
            mockAppStateRoot.current = path.join(rootB, 'dictionaries');
            expect(service.list()).toEqual([]);
            expect(service.lookup('lucid')).toBeNull();
        } finally {
            readFileSyncSpy.mockRestore();
            mockAppStateRoot.current = path.join(rootA, 'dictionaries');
            service.remove(vo.id);
            service.closeAll();
        }
    });
});
