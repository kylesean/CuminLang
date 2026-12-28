import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Worker } from 'node:worker_threads';
import Database from 'better-sqlite3';
import { inject, injectable } from 'inversify';
import { extractZipFile } from '@/backend/infrastructure/ai/llamaRuntimeInstaller';
import { getMainLogger } from '@/backend/infrastructure/logger';
import { AppStateDirectoryType, getAppStatePath } from '@/backend/infrastructure/system/AppStatePath';
import TYPES from '@/backend/ioc/types';
import type DpTaskService from '@/backend/services/DpTaskService';
import { CancelByUserError } from '@/backend/utils/errors/errors';
import { lemmatizeWord } from '@/backend/utils/language/VocabularyMatcher';
import { DpTaskState } from '@/common/contracts/dp-task';
import type { EnglishDictionarySense, EnglishDictionaryStatusVO } from '@/common/contracts/english-dictionary';

/** Open English WordNet 2025+ 官方 WNDB 归档地址（CC BY 4.0）。 */
const SOURCE_URL = 'https://en-word.net/static/english-wordnet-2025-plus.zip';
/** 归档 sha256，下载后强校验。 */
const SOURCE_SHA256 = '8360c45a8e066d9f73ff7682172d70ffae48a2604ac23e5ca7f43abcabc004a6';
/** 归档字节数。 */
const SOURCE_BYTES = 10979359;

/** 英英词典增强包官方源坐标（供测试与外部状态核对）。 */
export const ENGLISH_DICTIONARY_SOURCE = {
    url: SOURCE_URL,
    sha256: SOURCE_SHA256,
    bytes: SOURCE_BYTES,
} as const;
/** 增强包安装目录名（位于 userData/dictionaries 下）。 */
const INSTALL_DIRECTORY = 'oewn-english';
/** 构建出的 SQLite 文件名。 */
const DB_FILE = 'english.sqlite';
/** 安装完成标记文件。 */
const MARKER_FILE = '.complete';

/** WordNet 数据文件与词性映射。 */
const DATA_FILES: ReadonlyArray<{ file: string; pos: string }> = [
    { file: 'data.noun', pos: 'noun' },
    { file: 'data.verb', pos: 'verb' },
    { file: 'data.adj', pos: 'adj' },
    { file: 'data.adv', pos: 'adv' },
];

/** SQLite 查询行。 */
interface SenseRow {
    synset_key: string;
    pos: string;
    gloss: string;
    examples: string;
}

/** 英英词典只读连接的 SQLite 性能 PRAGMA（16MB 页缓存、内存临时表、64MB mmap）。 */
const ENGLISH_DICT_READONLY_PRAGMAS = [
    'cache_size = -16000',
    'temp_store = MEMORY',
    'mmap_size = 67108864',
] as const;

/** 每个义项最多返回的同义词条数。 */
const MAX_SYNONYMS_PER_SENSE = 8;

/**
 * 在解压目录中自动定位包含 WNDB `data.noun` 的数据目录。
 *
 * 兼容 Open English WordNet 2025+（`oewn2025-plus/`）、经典 WordNet（`dict/`）、
 * 根目录平铺及最多 4 层嵌套子目录。
 */
export const findWordNetDictDir = (extractDir: string, maxDepth = 4): string | null => {
    if (!fs.existsSync(extractDir)) return null;
    const preferredCandidates = [
        extractDir,
        path.join(extractDir, 'oewn2025-plus'),
        path.join(extractDir, 'dict'),
    ];
    for (const candidate of preferredCandidates) {
        if (fs.existsSync(path.join(candidate, 'data.noun'))) {
            return candidate;
        }
    }

    const queue: Array<{ dir: string; depth: number }> = [{ dir: extractDir, depth: 0 }];
    while (queue.length > 0) {
        const current = queue.shift()!;
        if (current.depth >= maxDepth) continue;
        let entries: fs.Dirent[];
        try {
            entries = fs.readdirSync(current.dir, { withFileTypes: true });
        } catch {
            continue;
        }
        for (const entry of entries) {
            if (!entry.isDirectory()) continue;
            const childDir = path.join(current.dir, entry.name);
            if (fs.existsSync(path.join(childDir, 'data.noun'))) {
                return childDir;
            }
            queue.push({ dir: childDir, depth: current.depth + 1 });
        }
    }
    return null;
};

/**
 * 解析 `better-sqlite3` 绝对路径，优先基于当前模块上下文以避免打包后 `process.cwd()` 偏离应用目录。
 */
const resolveBetterSqlitePath = (): string => {
    if (typeof require === 'function' && typeof require.resolve === 'function') {
        return require.resolve('better-sqlite3');
    }
    const base = typeof __filename === 'string' && __filename
        ? __filename
        : path.join(process.cwd(), 'package.json');
    return createRequire(base).resolve('better-sqlite3');
};

/**
 * 英英释义增强包服务。
 *
 * 数据源为 Open English WordNet 2025+（CC BY 4.0），仅在用户主动下载后
 * 解压并构建为本地 SQLite；不随主安装包分发。查询结果附加到单词卡。
 */
type DictionaryInstallPhase = 'idle' | 'starting' | 'downloading' | 'extracting' | 'building' | 'cancelling';

@injectable()
export default class EnglishDictionaryService {
    private readonly logger = getMainLogger('EnglishDictionaryService');
    private installPhase: DictionaryInstallPhase = 'idle';
    private downloadedBytes = 0;
    private lastError: string | null = null;
    private activeAbort: AbortController | null = null;
    private activeRunPromise: Promise<void> | null = null;
    private activeTaskId: number | null = null;
    private readonly cancelledTasks = new Set<number>();
    private installedCache: { root: string; installed: boolean } | null = null;
    private db: Database.Database | null = null;
    private senseStmt: Database.Statement | null = null;
    private readonly synonymBatchStmts = new Map<number, Database.Statement>();
    private antonymStmt: Database.Statement | null = null;

    constructor(
        @inject(TYPES.DpTaskService) private readonly dpTaskService: DpTaskService,
    ) {}

    /** 当前安装/下载状态。 */
    public status(): EnglishDictionaryStatusVO {
        return {
            installed: this.isInstalled(),
            downloading: this.installPhase !== 'idle',
            downloadedBytes: this.downloadedBytes,
            totalBytes: SOURCE_BYTES,
            error: this.lastError,
        };
    }

    /**
     * 启动安装任务：下载归档 → 解压 → 构建 SQLite。
     *
     * @returns 后台任务 ID。
     * @throws 已安装或正在下载时抛出。
     */
    public async install(): Promise<number> {
        if (this.isInstalled()) {
            throw new Error('英英释义包已安装');
        }
        if (this.installPhase !== 'idle') {
            throw new Error('英英释义包正在下载');
        }
        // 在首个 await 前同步占位 `'starting'`，关闭并发 install() 双入窗口。
        this.installPhase = 'starting';
        this.downloadedBytes = 0;
        this.lastError = null;
        let taskId: number;
        try {
            taskId = await this.dpTaskService.create();
        } catch (error) {
            this.installPhase = 'idle';
            throw error;
        }
        this.activeTaskId = taskId;
        this.dpTaskService.registerTask(taskId, {
            cancel: () => {
                if (this.activeTaskId === taskId) {
                    this.installPhase = 'cancelling';
                    this.cancelledTasks.add(taskId);
                    this.abortActiveRequest(new CancelByUserError('任务已取消'));
                }
            },
        });
        this.activeRunPromise = this.run(taskId);
        return taskId;
    }

    /**
     * 取消安装任务。
     *
     * @param taskId 后台任务 ID。
     */
    public cancel(taskId: number): void {
        if (this.activeTaskId !== taskId) {
            return;
        }
        this.installPhase = 'cancelling';
        this.cancelledTasks.add(taskId);
        this.dpTaskService.cancel(taskId);
        this.abortActiveRequest(new CancelByUserError('任务已取消'));
    }

    /** 删除已安装的增强包；若有在途安装任务则先取消并等待其收尾再清理目录。 */
    public remove(): Promise<void> {
        const inflight = this.activeRunPromise;
        if (inflight) {
            if (this.activeTaskId !== null) {
                this.cancel(this.activeTaskId);
            } else {
                this.abortActiveRequest(new CancelByUserError('任务已取消'));
            }
            return inflight.catch(() => undefined).then(() => {
                this.cleanupInstalledDirectory();
            });
        }
        this.cleanupInstalledDirectory();
        return Promise.resolve();
    }

    private cleanupInstalledDirectory(): void {
        this.closeDb();
        const root = this.installRoot();
        fs.rmSync(path.join(root, INSTALL_DIRECTORY), { recursive: true, force: true });
        this.installedCache = { root, installed: false };
        this.downloadedBytes = 0;
        this.lastError = null;
    }

    /** 关闭已打开的只读词典连接，便于应用优雅退出与测试清理。 */
    public close(): void {
        this.closeDb();
    }

    /**
     * 查询单词的英英释义（含同义/反义）。
     *
     * @param word 查询词。
     * @returns 释义列表；未安装或未命中返回 null。
     */
    public lookup(word: string): EnglishDictionarySense[] | null {
        if (!this.isInstalled()) {
            return null;
        }
        const normalized = (word ?? '').trim().toLowerCase();
        if (!normalized) return null;
        try {
            this.openDb();
            const rows = (this.senseStmt!.all(normalized) as SenseRow[]);
            const lookupKey = rows.length > 0 ? normalized : lemmatizeWord(normalized);
            const usedRows = rows.length > 0
                ? rows
                : (lookupKey !== normalized ? (this.senseStmt!.all(lookupKey) as SenseRow[]) : []);
            if (usedRows.length === 0) return null;

            const topRows = usedRows.slice(0, 8);
            const antonyms = (this.antonymStmt!.all(lookupKey) as Array<{ antonym: string }>)
                .map((item) => item.antonym);

            const uniqueSynsetKeys = Array.from(new Set(topRows.map((row) => row.synset_key)));
            const synonymsBySynset = new Map<string, string[]>();
            if (uniqueSynsetKeys.length > 0) {
                const synonymStmt = this.getSynonymBatchStmt(uniqueSynsetKeys.length);
                const synonymRows = synonymStmt.all(...uniqueSynsetKeys, lookupKey) as Array<{
                    synset_key: string;
                    lemma: string;
                }>;
                for (const item of synonymRows) {
                    let list = synonymsBySynset.get(item.synset_key);
                    if (!list) {
                        list = [];
                        synonymsBySynset.set(item.synset_key, list);
                    }
                    if (list.length < MAX_SYNONYMS_PER_SENSE) {
                        list.push(item.lemma);
                    }
                }
            }

            return topRows.map((row) => ({
                partOfSpeech: row.pos,
                definition: row.gloss,
                examples: JSON.parse(row.examples) as string[],
                synonyms: synonymsBySynset.get(row.synset_key) ?? [],
                antonyms: [...antonyms],
            }));
        } catch (error) {
            this.installedCache = null;
            this.logger.warn('english dictionary lookup failed', { word, error });
            return null;
        }
    }

    /** 安装目录根。 */
    private installRoot(): string {
        return getAppStatePath(AppStateDirectoryType.DICTIONARIES);
    }

    /** 是否已安装（按 installRoot 缓存，避免高频查词反复触发同步 existsSync）。 */
    private isInstalled(): boolean {
        const root = this.installRoot();
        if (this.installedCache && this.installedCache.root === root) {
            return this.installedCache.installed;
        }
        if (this.installedCache && this.installedCache.root !== root) {
            this.closeDb();
        }
        const installDir = path.join(root, INSTALL_DIRECTORY);
        const installed = fs.existsSync(path.join(installDir, MARKER_FILE))
            && fs.existsSync(path.join(installDir, DB_FILE));
        this.installedCache = { root, installed };
        return installed;
    }

    /** 终止当前下载请求。 */
    private abortActiveRequest(error: Error): void {
        this.activeAbort?.abort(error);
        this.activeAbort = null;
    }

    /** 安装任务主体。 */
    private async run(taskId: number): Promise<void> {
        const tempDir = path.join(this.installRoot(), `tmp-${taskId}`);
        try {
            fs.mkdirSync(tempDir, { recursive: true });
            const archivePath = path.join(tempDir, 'oewn2025-plus.zip');
            this.installPhase = 'downloading';
            this.dpTaskService.process(taskId, {
                progress: '下载 Open English WordNet 2025+…',
                progressMeta: { code: 'wordnetPreparing' },
            });
            await this.download(taskId, archivePath);
            this.dpTaskService.checkCancel(taskId);

            const actualSha256 = await this.sha256(archivePath);
            if (actualSha256 !== SOURCE_SHA256) {
                throw new Error(`WordNet 归档 sha256 不匹配：${actualSha256}`);
            }

            this.installPhase = 'extracting';
            this.dpTaskService.process(taskId, {
                progress: '解压 WordNet 数据…',
                progressMeta: { code: 'wordnetExtracting' },
            });
            const extractDir = path.join(tempDir, 'extract');
            fs.mkdirSync(extractDir, { recursive: true });
            const extractAbort = new AbortController();
            this.activeAbort = extractAbort;
            await extractZipFile(archivePath, extractDir, extractAbort.signal);
            this.activeAbort = null;
            this.dpTaskService.checkCancel(taskId);

            const dictDir = findWordNetDictDir(extractDir);
            if (!dictDir) {
                throw new Error('WordNet 归档缺少 WNDB 数据目录（未找到 data.noun）');
            }

            const targetDir = path.join(this.installRoot(), INSTALL_DIRECTORY);
            fs.mkdirSync(targetDir, { recursive: true });
            const dbPath = path.join(targetDir, DB_FILE);
            this.installPhase = 'building';
            this.dpTaskService.process(taskId, {
                progress: '构建本地词典…',
                progressMeta: { code: 'wordnetBuilding' },
            });
            await this.buildDatabaseInWorker(taskId, dictDir, dbPath);
            fs.writeFileSync(path.join(targetDir, MARKER_FILE), new Date().toISOString(), 'utf8');
            this.installedCache = { root: this.installRoot(), installed: true };

            this.dpTaskService.finish(taskId, {
                progress: '英英释义包安装完成',
                progressMeta: { code: 'done' },
                result: targetDir,
            });
            this.logger.info('english dictionary installed', { dbPath });
        } catch (error) {
            if (error instanceof CancelByUserError || this.cancelledTasks.has(taskId)) {
                this.dpTaskService.update({
                    id: taskId,
                    status: DpTaskState.CANCELLED,
                    progress: '任务取消',
                    progressMeta: { code: 'cancelled' },
                });
                return;
            }
            const message = error instanceof Error ? error.message : String(error);
            this.lastError = message;
            this.logger.error('english dictionary install failed', { taskId, error: message });
            this.dpTaskService.fail(taskId, {
                progress: '英英释义包安装失败',
                progressMeta: { code: 'failed' },
                result: message,
            });
        } finally {
            this.installPhase = 'idle';
            this.activeAbort = null;
            this.activeRunPromise = null;
            this.activeTaskId = null;
            this.cancelledTasks.delete(taskId);
            try {
                await fs.promises.rm(tempDir, { recursive: true, force: true });
            } catch (cleanupError) {
                this.logger.warn('english dictionary temp cleanup failed', { taskId, error: cleanupError });
            }
        }
    }

    /** 下载归档并回报进度（走全局 fetch / ProxyService 代理链路）。 */
    private async download(taskId: number, dest: string): Promise<void> {
        const controller = new AbortController();
        this.activeAbort = controller;
        const response = await fetch(SOURCE_URL, {
            signal: controller.signal,
            headers: { 'User-Agent': 'CuminLang-dictionary-enhancement' },
        });
        if (!response.ok || !response.body) {
            await response.body?.cancel();
            throw new Error(`下载失败 HTTP ${response.status}`);
        }
        const total = Number(response.headers.get('content-length') ?? 0) || SOURCE_BYTES;
        let received = 0;
        let lastPercent = -1;
        const bodyStream = Readable.fromWeb(
            response.body as unknown as import('node:stream/web').ReadableStream<Uint8Array>,
        );
        bodyStream.on('data', (chunk: Buffer) => {
            received += chunk.length;
            this.downloadedBytes = received;
            const percent = Math.min(99, Math.floor((received / total) * 100));
            if (percent !== lastPercent) {
                lastPercent = percent;
                this.dpTaskService.process(taskId, {
                    progress: `下载中 ${percent}%`,
                    progressMeta: { code: 'wordnetDownloading', percent },
                });
            }
        });
        const out = fs.createWriteStream(dest);
        await pipeline(bodyStream, out, { signal: controller.signal });
    }

    /** 计算文件 sha256。 */
    private sha256(filePath: string): Promise<string> {
        return new Promise((resolve, reject) => {
            const hash = createHash('sha256');
            fs.createReadStream(filePath)
                .on('error', reject)
                .on('data', (chunk) => hash.update(chunk))
                .on('end', () => resolve(hash.digest('hex')));
        });
    }

    /**
     * 在独立 Worker 线程中解析 WordNet data.* 文件并写入 SQLite，避免阻塞主进程事件循环。
     *
     * @param taskId 后台任务 ID（用于取消检查与进度汇报）。
     * @param dictDir 解压后的 dict 目录。
     * @param dbPath 目标 SQLite 路径。
     */
    private async buildDatabaseInWorker(taskId: number, dictDir: string, dbPath: string): Promise<void> {
        fs.rmSync(dbPath, { force: true });
        const betterSqlitePath = resolveBetterSqlitePath();

        await new Promise<void>((resolve, reject) => {
            let settled = false;
            const worker = new Worker(WORDNET_BUILD_WORKER_SCRIPT, {
                eval: true,
                workerData: {
                    dictDir,
                    dbPath,
                    dataFiles: DATA_FILES,
                    betterSqlitePath,
                },
            });

            const finishWithError = (error: Error): void => {
                if (settled) return;
                settled = true;
                clearInterval(cancelCheckTimer);
                try {
                    fs.rmSync(dbPath, { force: true });
                } catch {
                    // ignore cleanup failures on locked db file
                }
                reject(error);
            };

            const terminateAndFail = async (error: Error): Promise<void> => {
                if (settled) return;
                settled = true;
                clearInterval(cancelCheckTimer);
                await worker.terminate().catch(() => undefined);
                await fs.promises.rm(dbPath, { force: true }).catch(() => undefined);
                reject(error);
            };

            const cancelCheckTimer = setInterval(() => {
                if (this.cancelledTasks.has(taskId)) {
                    void terminateAndFail(new CancelByUserError('任务已取消'));
                }
            }, 250);

            worker.on('message', (msg: { type: 'progress'; file: string } | { type: 'done' }) => {
                if (msg.type === 'progress') {
                    try {
                        this.dpTaskService.checkCancel(taskId);
                    } catch (err) {
                        void terminateAndFail(err instanceof Error ? err : new CancelByUserError('任务已取消'));
                        return;
                    }
                    this.dpTaskService.process(taskId, {
                        progress: `解析 ${msg.file}…`,
                        progressMeta: { code: 'wordnetParsingFile', params: { file: msg.file } },
                    });
                } else if (msg.type === 'done') {
                    clearInterval(cancelCheckTimer);
                    if (!settled) {
                        settled = true;
                        resolve();
                    }
                }
            });

            worker.on('error', (err) => {
                clearInterval(cancelCheckTimer);
                finishWithError(err instanceof Error ? err : new Error(String(err)));
            });

            worker.on('exit', (code) => {
                clearInterval(cancelCheckTimer);
                if (!settled) {
                    finishWithError(new Error(`WordNet 构建线程异常退出（code=${code}）`));
                }
            });
        });
    }

    /** 打开查询连接与预编译语句。 */
    private openDb(): void {
        if (this.db) return;
        const dbPath = path.join(this.installRoot(), INSTALL_DIRECTORY, DB_FILE);
        const db = new Database(dbPath, { readonly: true, fileMustExist: true });
        for (const pragma of ENGLISH_DICT_READONLY_PRAGMAS) {
            try {
                db.pragma(pragma);
            } catch {
                // 忽略不支持特定 PRAGMA 的环境。
            }
        }
        this.db = db;
        this.senseStmt = db.prepare(`
            SELECT se.synset_key, s.pos, s.gloss, s.examples
            FROM senses se
            JOIN synsets s ON s.synset_key = se.synset_key
            WHERE se.word_key = ?
            LIMIT 8
        `);
        this.antonymStmt = db.prepare('SELECT antonym FROM antonyms WHERE word_key = ? LIMIT 8');
    }

    /** 按 synset 数量复用预编译的批量同义词查询语句（最多 1..8 种占位符形状）。 */
    private getSynonymBatchStmt(count: number): Database.Statement {
        let stmt = this.synonymBatchStmts.get(count);
        if (!stmt) {
            const placeholders = new Array<string>(count).fill('?').join(', ');
            stmt = this.db!.prepare(
                `SELECT synset_key, lemma FROM senses WHERE synset_key IN (${placeholders}) AND word_key != ?`
            );
            this.synonymBatchStmts.set(count, stmt);
        }
        return stmt;
    }

    /** 关闭查询连接。 */
    private closeDb(): void {
        this.senseStmt = null;
        this.synonymBatchStmts.clear();
        this.antonymStmt = null;
        this.db?.close();
        this.db = null;
    }
}

/** Worker 线程脚本：独立解析 WordNet data.* 并构建 SQLite 索引库。 */
export const WORDNET_BUILD_WORKER_SCRIPT = `
const fs = require('node:fs');
const path = require('node:path');
const { parentPort, workerData } = require('node:worker_threads');
const Database = require(workerData.betterSqlitePath);

const mapPos = (ssType) => {
    if (ssType === 'n') return 'noun';
    if (ssType === 'v') return 'verb';
    if (ssType === 'a' || ssType === 's') return 'adj';
    if (ssType === 'r') return 'adv';
    return ssType;
};

const parseSynsetLine = (raw, defaultPos, synsetWords, pendingAntonyms) => {
    const line = raw.trim();
    if (!/^\\d{8}\\s/u.test(line)) return null;
    const barIndex = line.indexOf(' | ');
    if (barIndex < 0) return null;
    const left = line.slice(0, barIndex).trim();
    const glossPart = line.slice(barIndex + 3).trim();
    const tokens = left.split(/\\s+/u);

    let cursor = 0;
    const offset = tokens[cursor++];
    cursor += 1;
    const ssType = tokens[cursor++];
    const wordCountHex = tokens[cursor++];
    if (!wordCountHex || !/^[0-9a-fA-F]+$/u.test(wordCountHex)) return null;
    const wordCount = Number.parseInt(wordCountHex, 16);
    if (!Number.isInteger(wordCount) || wordCount < 0) return null;

    const lemmas = [];
    for (let index = 0; index < wordCount; index++) {
        const word = tokens[cursor++];
        cursor += 1;
        if (!word) return null;
        // 剥离 WNDB data.adj 词尾附带的句法位置标记 (p)/(a)/(ip)，确保词头可正常检索
        const cleanWord = word.replace(/\\((?:p|a|ip)\\)$/u, '').replaceAll('_', ' ');
        lemmas.push(cleanWord);
    }

    const pos = mapPos(ssType) || defaultPos;
    const key = pos + ':' + offset;
    synsetWords.set(key, lemmas);

    const pointerCount = Number(tokens[cursor++]);
    if (Number.isInteger(pointerCount) && pointerCount > 0) {
        for (let index = 0; index < pointerCount; index++) {
            const symbol = tokens[cursor++];
            const targetOffset = tokens[cursor++];
            const targetPosToken = tokens[cursor++];
            const sourceTarget = tokens[cursor++];
            if (symbol !== '!' || !targetOffset || !sourceTarget || !/^[0-9a-fA-F]{4}$/u.test(sourceTarget)) continue;
            const sourceIndex = Number.parseInt(sourceTarget.slice(0, 2), 16) - 1;
            const targetIndex = Number.parseInt(sourceTarget.slice(2, 4), 16) - 1;
            if (sourceIndex < 0 || targetIndex < 0) continue;
            pendingAntonyms.push({
                sourceKey: key,
                sourceIndex,
                targetKey: mapPos(targetPosToken) + ':' + targetOffset,
                targetIndex,
            });
        }
    }

    const firstExample = glossPart.indexOf('; "');
    const definition = (firstExample >= 0 ? glossPart.slice(0, firstExample) : glossPart).trim();
    if (!definition) return null;
    const examples = [...glossPart.matchAll(/"([^"]*)"/gu)].map((match) => match[1]);
    return { key, pos, gloss: definition, examples, lemmas };
};

const { dictDir, dbPath, dataFiles } = workerData;
const db = new Database(dbPath);
const synsetWords = new Map();
const pendingAntonyms = [];
try {
    db.exec(\`
        CREATE TABLE synsets (
            synset_key TEXT PRIMARY KEY,
            pos TEXT NOT NULL,
            gloss TEXT NOT NULL,
            examples TEXT NOT NULL DEFAULT '[]'
        );
        CREATE TABLE senses (
            word_key TEXT NOT NULL,
            synset_key TEXT NOT NULL,
            lemma TEXT NOT NULL,
            PRIMARY KEY (word_key, synset_key)
        );
        CREATE INDEX idx_senses_word ON senses(word_key);
        CREATE INDEX idx_senses_synset ON senses(synset_key);
        CREATE TABLE antonyms (
            word_key TEXT NOT NULL,
            antonym TEXT NOT NULL,
            PRIMARY KEY (word_key, antonym)
        );
        CREATE INDEX idx_antonyms_word ON antonyms(word_key);
    \`);
    const insertSynset = db.prepare(
        'INSERT OR REPLACE INTO synsets (synset_key, pos, gloss, examples) VALUES (?, ?, ?, ?)'
    );
    const insertSense = db.prepare(
        'INSERT OR IGNORE INTO senses (word_key, synset_key, lemma) VALUES (?, ?, ?)'
    );
    const insertAntonym = db.prepare(
        'INSERT OR IGNORE INTO antonyms (word_key, antonym) VALUES (?, ?)'
    );

    db.exec('BEGIN');
    for (const { file, pos } of dataFiles) {
        const filePath = path.join(dictDir, file);
        if (!fs.existsSync(filePath)) {
            throw new Error('WordNet 数据文件缺失：' + file);
        }
        const content = fs.readFileSync(filePath, 'utf8');
        for (const line of content.split('\\n')) {
            const parsed = parseSynsetLine(line, pos, synsetWords, pendingAntonyms);
            if (!parsed) continue;
            insertSynset.run(parsed.key, parsed.pos, parsed.gloss, JSON.stringify(parsed.examples));
            for (const lemma of parsed.lemmas) {
                insertSense.run(lemma.toLowerCase(), parsed.key, lemma);
            }
        }
        parentPort.postMessage({ type: 'progress', file });
    }

    for (const pointer of pendingAntonyms) {
        const source = synsetWords.get(pointer.sourceKey)?.[pointer.sourceIndex];
        const target = synsetWords.get(pointer.targetKey)?.[pointer.targetIndex];
        if (source && target) {
            insertAntonym.run(source.toLowerCase(), target);
        }
    }
    db.exec('COMMIT');
    parentPort.postMessage({ type: 'done' });
} finally {
    db.close();
}
`;
