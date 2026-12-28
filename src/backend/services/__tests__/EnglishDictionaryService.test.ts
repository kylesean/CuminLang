import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
import { Worker } from 'node:worker_threads';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { extractZipFile } from '@/backend/infrastructure/ai/llamaRuntimeInstaller';

const tempRoots: string[] = [];
const mockAppStateRoot = { current: '' };

vi.mock('@/backend/infrastructure/logger', () => ({
    getMainLogger: () => ({ info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

vi.mock('@/backend/infrastructure/system/AppStatePath', () => ({
    AppStateDirectoryType: { DICTIONARIES: 'dictionaries' },
    getAppStatePath: () => mockAppStateRoot.current,
}));

import EnglishDictionaryService, {
    ENGLISH_DICTIONARY_SOURCE,
    findWordNetDictDir,
    WORDNET_BUILD_WORKER_SCRIPT,
} from '@/backend/services/EnglishDictionaryService';
import type DpTaskService from '@/backend/services/DpTaskService';

/** 构造标准 Deflate ZIP 归档字节流，用于测试 OEWN 2025+ `.zip` 解压与目录探测链路。 */
const buildZipBuffer = (files: Array<{ name: string; content: string }>): Buffer => {
    const localParts: Buffer[] = [];
    const centralParts: Buffer[] = [];
    let offset = 0;

    for (const file of files) {
        const nameBuf = Buffer.from(file.name, 'utf8');
        const rawBuf = Buffer.from(file.content, 'utf8');
        const deflated = zlib.deflateRawSync(rawBuf);

        const localHeader = Buffer.alloc(30);
        localHeader.writeUInt32LE(0x04034b50, 0);
        localHeader.writeUInt16LE(20, 4);
        localHeader.writeUInt16LE(8, 8); // Deflate
        localHeader.writeUInt32LE(deflated.length, 18);
        localHeader.writeUInt32LE(rawBuf.length, 22);
        localHeader.writeUInt16LE(nameBuf.length, 26);

        localParts.push(localHeader, nameBuf, deflated);

        const centralHeader = Buffer.alloc(46);
        centralHeader.writeUInt32LE(0x02014b50, 0);
        centralHeader.writeUInt16LE(20, 4);
        centralHeader.writeUInt16LE(20, 6);
        centralHeader.writeUInt16LE(8, 10); // Deflate
        centralHeader.writeUInt32LE(deflated.length, 20);
        centralHeader.writeUInt32LE(rawBuf.length, 24);
        centralHeader.writeUInt16LE(nameBuf.length, 28);
        centralHeader.writeUInt32LE(offset, 42);

        centralParts.push(centralHeader, nameBuf);
        offset += localHeader.length + nameBuf.length + deflated.length;
    }

    const centralDir = Buffer.concat(centralParts);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(files.length, 8);
    eocd.writeUInt16LE(files.length, 10);
    eocd.writeUInt32LE(centralDir.length, 12);
    eocd.writeUInt32LE(offset, 16);

    return Buffer.concat([...localParts, centralDir, eocd]);
};

const buildMiniWordNetDb = async (dictDir: string, dbPath: string): Promise<void> => {
    const requireFromHere = createRequire(import.meta.url);
    const betterSqlitePath = requireFromHere.resolve('better-sqlite3');
    await new Promise<void>((resolve, reject) => {
        const worker = new Worker(WORDNET_BUILD_WORKER_SCRIPT, {
            eval: true,
            workerData: {
                dictDir,
                dbPath,
                dataFiles: [
                    { file: 'data.noun', pos: 'noun' },
                    { file: 'data.verb', pos: 'verb' },
                    { file: 'data.adj', pos: 'adj' },
                    { file: 'data.adv', pos: 'adv' },
                ],
                betterSqlitePath,
            },
        });
        worker.on('message', (msg: { type: string }) => {
            if (msg.type === 'done') resolve();
        });
        worker.on('error', reject);
    });
};

describe('EnglishDictionaryService', () => {
    afterEach(() => {
        while (tempRoots.length > 0) {
            const dir = tempRoots.pop()!;
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    it('正确解析十六进制 w_cnt 与反义词指针，且 lookup 词形还原回退后正常返回同义词与反义词', async () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-wordnet-test-'));
        tempRoots.push(root);
        mockAppStateRoot.current = root;

        const dictDir = path.join(root, 'dict');
        const installDir = path.join(root, 'oewn-english');
        fs.mkdirSync(dictDir, { recursive: true });
        fs.mkdirSync(installDir, { recursive: true });

        // 构造 0a (10 个词) 的名词 synset 与目标反义词 synset（索引 0a 对 01）
        const tenWords = [
            'w1', '0', 'w2', '0', 'w3', '0', 'w4', '0', 'w5', '0',
            'w6', '0', 'w7', '0', 'w8', '0', 'w9', '0', 'bright', '0',
        ].join(' ');
        // w_cnt=0a, p_cnt=001, ! 00000200 n 0a01 (第10词 bright <-> 对方第1词 dim)
        fs.writeFileSync(
            path.join(dictDir, 'data.noun'),
            [
                `00000100 04 n 0a ${tenWords} 001 ! 00000200 n 0a01 | full of light`,
                '00000200 04 n 01 dim 0 000 | lacking light',
            ].join('\n'),
            'utf8',
        );
        // 动词 synset：run / dash（同义），反义 walk，用于测 lookup('running') 词形还原回退
        fs.writeFileSync(
            path.join(dictDir, 'data.verb'),
            [
                '00000300 29 v 02 run 0 dash 0 001 ! 00000400 v 0101 | move fast on foot',
                '00000400 29 v 01 walk 0 000 | move at regular pace',
            ].join('\n'),
            'utf8',
        );
        fs.writeFileSync(path.join(dictDir, 'data.adj'), '', 'utf8');
        fs.writeFileSync(path.join(dictDir, 'data.adv'), '', 'utf8');

        const dbPath = path.join(installDir, 'english.sqlite');
        await buildMiniWordNetDb(dictDir, dbPath);
        fs.writeFileSync(path.join(installDir, '.complete'), 'ok', 'utf8');

        const service = new EnglishDictionaryService({} as unknown as DpTaskService);
        try {
            const brightSenses = service.lookup('bright');
            expect(brightSenses).not.toBeNull();
            expect(brightSenses?.[0]?.antonyms).toEqual(['dim']);

            const runningSenses = service.lookup('running');
            expect(runningSenses).not.toBeNull();
            expect(runningSenses?.[0]?.synonyms).toEqual(['dash']);
            expect(runningSenses?.[0]?.antonyms).toEqual(['walk']);
        } finally {
            service.remove();
        }
    });

    it('install 下载期间调用 remove() 会取消在途任务并等待收尾，不残留半成品目录', async () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-wordnet-cancel-'));
        tempRoots.push(root);
        mockAppStateRoot.current = root;

        let aborted = false;
        let rejectFetch!: (reason?: unknown) => void;
        const fetchMock = vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
            rejectFetch = reject;
            init?.signal?.addEventListener('abort', () => {
                aborted = true;
                reject(init.signal?.reason ?? new Error('aborted'));
            }, { once: true });
        }));
        vi.stubGlobal('fetch', fetchMock);

        const dpTaskService = {
            create: vi.fn(async () => 42),
            registerTask: vi.fn(),
            process: vi.fn(),
            checkCancel: vi.fn(),
            finish: vi.fn(),
            fail: vi.fn(),
            update: vi.fn(),
            cancel: vi.fn(),
        } as unknown as DpTaskService;

        const service = new EnglishDictionaryService(dpTaskService);
        try {
            const taskId = await service.install();
            expect(taskId).toBe(42);
            await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

            const removePromise = Promise.resolve(service.remove());
            await vi.waitFor(() => expect(aborted).toBe(true));
            rejectFetch(new Error('aborted'));
            await removePromise;

            expect(dpTaskService.cancel).toHaveBeenCalledWith(42);
            expect(fs.existsSync(path.join(root, 'oewn-english'))).toBe(false);
            expect(service.status().downloading).toBe(false);
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('dpTaskService.create 尚未返回时并发调用 install() 同步拒绝第二次请求', async () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-wordnet-race-'));
        tempRoots.push(root);
        mockAppStateRoot.current = root;

        let resolveCreate!: (id: number) => void;
        let rejectFetch!: (reason?: unknown) => void;
        const fetchMock = vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
            rejectFetch = reject;
            init?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
        }));
        vi.stubGlobal('fetch', fetchMock);

        const dpTaskService = {
            create: vi.fn(() => new Promise<number>((resolve) => {
                resolveCreate = resolve;
            })),
            registerTask: vi.fn(),
            process: vi.fn(),
            checkCancel: vi.fn(),
            finish: vi.fn(),
            fail: vi.fn(),
            update: vi.fn(),
            cancel: vi.fn(),
        } as unknown as DpTaskService;

        const service = new EnglishDictionaryService(dpTaskService);
        try {
            const first = service.install();
            await vi.waitFor(() => expect(resolveCreate).toBeTypeOf('function'));
            await expect(service.install()).rejects.toThrow('英英释义包正在下载');

            resolveCreate(99);
            await expect(first).resolves.toBe(99);
            expect(dpTaskService.create).toHaveBeenCalledTimes(1);
            await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

            const removePromise = Promise.resolve(service.remove());
            rejectFetch?.(new Error('aborted'));
            await removePromise;
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('指向 Open English WordNet 2025+ 官方校验坐标并正确回报总字节数', () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-oewn-meta-'));
        tempRoots.push(root);
        mockAppStateRoot.current = root;

        expect(ENGLISH_DICTIONARY_SOURCE).toEqual({
            url: 'https://en-word.net/static/english-wordnet-2025-plus.zip',
            sha256: '8360c45a8e066d9f73ff7682172d70ffae48a2604ac23e5ca7f43abcabc004a6',
            bytes: 10979359,
        });

        const service = new EnglishDictionaryService({} as unknown as DpTaskService);
        expect(service.status().totalBytes).toBe(10979359);
    });

    it.each([
        ['oewn2025-plus', 'oewn2025-plus'],
        ['dict', 'dict'],
        ['根目录平铺', ''],
        ['多层嵌套目录', path.join('release', 'wndb')],
    ])('findWordNetDictDir 自动定位含 data.noun 的目录（%s）', (_label, relSubdir) => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-oewn-find-'));
        tempRoots.push(root);
        const target = relSubdir ? path.join(root, relSubdir) : root;
        fs.mkdirSync(target, { recursive: true });
        fs.writeFileSync(path.join(target, 'data.noun'), '', 'utf8');

        expect(findWordNetDictDir(root)).toBe(target);
        expect(findWordNetDictDir(path.join(root, 'nonexistent'))).toBeNull();
    });

    it('从 OEWN 2025+ 风格 .zip（oewn2025-plus/）解压并解析 WNDB 样本（含版权头、形容词句法标记与例句）', async () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-oewn-zip-'));
        tempRoots.push(root);
        mockAppStateRoot.current = root;

        const zipPath = path.join(root, 'english-wordnet-2025-plus.zip');
        const extractDir = path.join(root, 'extract');
        const installDir = path.join(root, 'oewn-english');
        fs.mkdirSync(installDir, { recursive: true });

        const zipBuf = buildZipBuffer([
            {
                name: 'oewn2025-plus/data.noun',
                content: [
                    '  1 Open English WordNet 2025+ (CC BY 4.0)',
                    '00001740 03 n 01 podcast 0 000 | a digital audio file made available on the internet; "she listened to a science podcast"',
                ].join('\n'),
            },
            {
                name: 'oewn2025-plus/data.verb',
                content: '  1 Open English WordNet 2025+\n',
            },
            {
                name: 'oewn2025-plus/data.adj',
                content: [
                    '  1 Open English WordNet 2025+',
                    '00005000 00 s 02 alone(p) 0 solitary 0 001 ! 00005100 a 0101 | isolated from others; "felt alone in the crowd"',
                    '00005100 00 a 01 accompanied 0 000 | having companions',
                ].join('\n'),
            },
            {
                name: 'oewn2025-plus/data.adv',
                content: '  1 Open English WordNet 2025+\n',
            },
        ]);
        fs.writeFileSync(zipPath, zipBuf);

        await extractZipFile(zipPath, extractDir);
        const dictDir = findWordNetDictDir(extractDir);
        expect(dictDir).toBe(path.join(extractDir, 'oewn2025-plus'));

        const dbPath = path.join(installDir, 'english.sqlite');
        await buildMiniWordNetDb(dictDir!, dbPath);
        fs.writeFileSync(path.join(installDir, '.complete'), 'ok', 'utf8');

        const service = new EnglishDictionaryService({} as unknown as DpTaskService);
        try {
            const podcastSenses = service.lookup('podcast');
            expect(podcastSenses).toEqual([
                {
                    partOfSpeech: 'noun',
                    definition: 'a digital audio file made available on the internet',
                    examples: ['she listened to a science podcast'],
                    synonyms: [],
                    antonyms: [],
                },
            ]);

            // data.adj 中的 alone(p) 句法标记应被剥离，可按 alone 正常命中并返回同义/反义词
            const aloneSenses = service.lookup('alone');
            expect(aloneSenses).toEqual([
                {
                    partOfSpeech: 'adj',
                    definition: 'isolated from others',
                    examples: ['felt alone in the crowd'],
                    synonyms: ['solitary'],
                    antonyms: ['accompanied'],
                },
            ]);
        } finally {
            await service.remove();
        }
    });

    it('多义项词按 synset 批量拉取同义词且仅查一次反义词，同时缓存安装状态并在切换目录后自动失效', async () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-oewn-batch-'));
        const emptyRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-oewn-empty-'));
        tempRoots.push(root, emptyRoot);
        mockAppStateRoot.current = root;

        const dictDir = path.join(root, 'dict');
        const installDir = path.join(root, 'oewn-english');
        fs.mkdirSync(dictDir, { recursive: true });
        fs.mkdirSync(installDir, { recursive: true });

        // 为同一词 light 构造 2 个义项（含超过 8 个同义词的 synset 测试每义项 8 个上限）及反义词 dark。
        const tenSynonyms = [
            'light', '0', 's1', '0', 's2', '0', 's3', '0', 's4', '0',
            's5', '0', 's6', '0', 's7', '0', 's8', '0', 's9', '0',
        ].join(' ');
        fs.writeFileSync(
            path.join(dictDir, 'data.noun'),
            [
                `00001000 04 n 0a ${tenSynonyms} 001 ! 00001200 n 0101 | visible illumination`,
                '00001100 04 n 02 light 0 lamp 0 000 | a source of illumination',
                '00001200 04 n 01 dark 0 000 | absence of light',
            ].join('\n'),
            'utf8',
        );
        fs.writeFileSync(path.join(dictDir, 'data.verb'), '', 'utf8');
        fs.writeFileSync(path.join(dictDir, 'data.adj'), '', 'utf8');
        fs.writeFileSync(path.join(dictDir, 'data.adv'), '', 'utf8');

        await buildMiniWordNetDb(dictDir, path.join(installDir, 'english.sqlite'));
        fs.writeFileSync(path.join(installDir, '.complete'), 'ok', 'utf8');

        const service = new EnglishDictionaryService({} as unknown as DpTaskService);
        const existsSpy = vi.spyOn(fs, 'existsSync');
        try {
            const first = service.lookup('light');
            expect(first).toHaveLength(2);
            expect(first?.[0]?.synonyms).toHaveLength(8);
            expect(first?.[0]?.synonyms).not.toContain('light');
            expect(first?.[1]?.synonyms).toEqual(['lamp']);
            expect(first?.[0]?.antonyms).toEqual(['dark']);
            expect(first?.[1]?.antonyms).toEqual(['dark']);

            // 第二次 lookup 命中 installedCache，不再调用 fs.existsSync。
            const callsAfterFirst = existsSpy.mock.calls.length;
            const second = service.lookup('light');
            expect(second).toHaveLength(2);
            expect(existsSpy.mock.calls.length).toBe(callsAfterFirst);

            // close() 后仍可重新打开查询。
            service.close();
            expect(service.lookup('light')).toHaveLength(2);

            // 切换到未安装目录后缓存自动 miss，不误判已安装。
            mockAppStateRoot.current = emptyRoot;
            expect(service.status().installed).toBe(false);
            expect(service.lookup('light')).toBeNull();
        } finally {
            existsSpy.mockRestore();
            mockAppStateRoot.current = root;
            await service.remove();
        }
    });
});
