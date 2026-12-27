import fs from 'node:fs';
import zlib from 'node:zlib';

/** 单个解析出的 MDict 词条。 */
export interface MdictEntry {
    word: string;
    phonetic: string;
    translation: string;
}

/** MDict (.mdx) 解析结果。 */
export interface MdictParseResult {
    title?: string;
    entries: MdictEntry[];
}

/** 解析安全上限（防解压炸弹与畸形头内存放大）。 */
export interface MdictParseLimits {
    maxSingleBlockBytes?: number;
    maxTotalDecompressedBytes?: number;
}

const MAX_HEADER_BYTES = 4 * 1024 * 1024;
const DEFAULT_MAX_SINGLE_BLOCK_BYTES = 32 * 1024 * 1024;
const DEFAULT_MAX_TOTAL_DECOMPRESSED_BYTES = 512 * 1024 * 1024;
const MAX_ENTRIES = 2_000_000;
const MAX_LINK_HOPS = 5;
const YIELD_INTERVAL = 1000;

const COMP_NONE = 0x00;
const COMP_LZO = 0x01;
const COMP_ZLIB = 0x02;

/** MDict v2.0 键索引混淆固定盐值（小端 0x00003695）。 */
const KEY_INFO_ENCRYPT_SALT = Buffer.from([0x95, 0x36, 0x00, 0x00]);
const DEFAULT_MDX_BUILDER_TITLE = 'Title (No HTML code allowed)';

const yieldEventLoop = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** 计算标准 Adler-32 校验和（无符号 32 位）。 */
export const adler32 = (data: Uint8Array): number => {
    const MOD_ADLER = 65521;
    let a = 1;
    let b = 0;
    let offset = 0;
    while (offset < data.length) {
        // 每 5552 字节取模一次，避免 32 位整数溢出同时减少取模开销
        const chunkEnd = Math.min(offset + 5552, data.length);
        for (; offset < chunkEnd; offset += 1) {
            a += data[offset];
            b += a;
        }
        a %= MOD_ADLER;
        b %= MOD_ADLER;
    }
    return ((b << 16) | a) >>> 0;
};

const RL = [
    0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15,
    7, 4, 13, 1, 10, 6, 15, 3, 12, 0, 9, 5, 2, 14, 11, 8,
    3, 10, 14, 4, 9, 15, 8, 1, 2, 7, 0, 6, 13, 11, 5, 12,
    1, 9, 11, 10, 0, 8, 12, 4, 13, 3, 7, 15, 14, 5, 6, 2,
] as const;

const RR = [
    5, 14, 7, 0, 9, 2, 11, 4, 13, 6, 15, 8, 1, 10, 3, 12,
    6, 11, 3, 7, 0, 13, 5, 10, 14, 15, 8, 12, 4, 9, 1, 2,
    15, 5, 1, 3, 7, 14, 6, 9, 11, 8, 12, 2, 10, 0, 4, 13,
    8, 6, 4, 1, 3, 11, 15, 0, 5, 12, 2, 13, 9, 7, 10, 14,
] as const;

const SL = [
    11, 14, 15, 12, 5, 8, 7, 9, 11, 13, 14, 15, 6, 7, 9, 8,
    7, 6, 8, 13, 11, 9, 7, 15, 7, 12, 15, 9, 11, 7, 13, 12,
    11, 13, 6, 7, 14, 9, 13, 15, 14, 8, 13, 6, 5, 12, 7, 5,
    11, 12, 14, 15, 14, 15, 9, 8, 9, 14, 5, 6, 8, 6, 5, 12,
] as const;

const SR = [
    8, 9, 9, 11, 13, 15, 15, 5, 7, 7, 8, 11, 14, 14, 12, 6,
    9, 13, 15, 7, 12, 8, 9, 11, 7, 7, 12, 7, 6, 15, 13, 11,
    9, 7, 15, 11, 8, 6, 6, 14, 12, 13, 5, 14, 13, 13, 7, 5,
    15, 5, 8, 11, 14, 14, 6, 14, 6, 9, 12, 9, 12, 5, 15, 8,
] as const;

const KL = [0x00000000, 0x5a827999, 0x6ed9eba1, 0x8f1bbcdc] as const;
const KR = [0x50a28be6, 0x5c4dd124, 0x6d703ef3, 0x00000000] as const;

const rotl32 = (value: number, shift: number): number => (value << shift) | (value >>> (32 - shift));

const ripemdBoolFn = (round: number, x: number, y: number, z: number): number => {
    if (round === 0) return x ^ y ^ z;
    if (round === 1) return (x & y) | (~x & z);
    if (round === 2) return (x | ~y) ^ z;
    return (x & z) | (y & ~z);
};

/**
 * 纯 TypeScript 实现 RIPEMD-128（ISO/IEC 10118-3）。
 *
 * Node.js OpenSSL 3 默认禁用 RIPEMD-128，因此内置轻量实现以零依赖支持 MDict v2.0
 * `Encrypted="2"` 键索引解密。
 */
export const ripemd128 = (input: Uint8Array): Buffer => {
    const bitLenLow = (input.length << 3) >>> 0;
    const bitLenHigh = Math.floor(input.length / 0x20000000) >>> 0;
    const padLen = ((55 - (input.length % 64)) + 64) % 64 + 1;
    const padded = Buffer.alloc(input.length + padLen + 8);
    padded.set(input, 0);
    padded[input.length] = 0x80;
    padded.writeUInt32LE(bitLenLow, padded.length - 8);
    padded.writeUInt32LE(bitLenHigh, padded.length - 4);

    let h0 = 0x67452301;
    let h1 = 0xefcdab89;
    let h2 = 0x98badcfe;
    let h3 = 0x10325476;

    const words = new Int32Array(16);
    for (let blockStart = 0; blockStart < padded.length; blockStart += 64) {
        for (let i = 0; i < 16; i += 1) {
            words[i] = padded.readInt32LE(blockStart + i * 4);
        }

        let a1 = h0;
        let b1 = h1;
        let c1 = h2;
        let d1 = h3;
        let a2 = h0;
        let b2 = h1;
        let c2 = h2;
        let d2 = h3;

        for (let j = 0; j < 64; j += 1) {
            const round = j >> 4;
            const leftTemp = rotl32(
                (a1 + ripemdBoolFn(round, b1, c1, d1) + words[RL[j]] + KL[round]) | 0,
                SL[j],
            );
            a1 = d1;
            d1 = c1;
            c1 = b1;
            b1 = leftTemp;

            const rightTemp = rotl32(
                (a2 + ripemdBoolFn(3 - round, b2, c2, d2) + words[RR[j]] + KR[round]) | 0,
                SR[j],
            );
            a2 = d2;
            d2 = c2;
            c2 = b2;
            b2 = rightTemp;
        }

        const nextH0 = (h1 + c1 + d2) | 0;
        h1 = (h2 + d1 + a2) | 0;
        h2 = (h3 + a1 + b2) | 0;
        h3 = (h0 + b1 + c2) | 0;
        h0 = nextH0;
    }

    const digest = Buffer.allocUnsafe(16);
    digest.writeUInt32LE(h0 >>> 0, 0);
    digest.writeUInt32LE(h1 >>> 0, 4);
    digest.writeUInt32LE(h2 >>> 0, 8);
    digest.writeUInt32LE(h3 >>> 0, 12);
    return digest;
};

/** MDict v2.0 `Encrypted="2"` 键索引快速 XOR 解密。 */
export const fastDecryptMdict = (data: Uint8Array, key: Uint8Array): Buffer => {
    const out = Buffer.from(data);
    let previous = 0x36;
    for (let i = 0; i < out.length; i += 1) {
        const byte = out[i];
        let decrypted = ((byte >> 4) | (byte << 4)) & 0xff;
        decrypted = decrypted ^ previous ^ (i & 0xff) ^ key[i % key.length];
        previous = byte;
        out[i] = decrypted;
    }
    return out;
};

const readExact = async (
    handle: fs.promises.FileHandle,
    offset: number,
    length: number,
    fileSize: number,
    label: string,
): Promise<Buffer> => {
    if (
        !Number.isSafeInteger(offset)
        || !Number.isSafeInteger(length)
        || offset < 0
        || length < 0
        || offset + length > fileSize
    ) {
        throw new Error(`MDict 文件结构损坏（${label}越界）`);
    }
    if (length === 0) return Buffer.alloc(0);
    const buf = Buffer.allocUnsafe(length);
    const { bytesRead } = await handle.read(buf, 0, length, offset);
    if (bytesRead !== length) {
        throw new Error(`MDict 文件读取不完整（${label}）`);
    }
    return buf;
};

const readUnsignedInt = (buf: Buffer, offset: number, width: 4 | 8, label: string): number => {
    if (offset + width > buf.length) {
        throw new Error(`MDict 文件结构损坏（读取 ${label} 越界）`);
    }
    if (width === 4) {
        return buf.readUInt32BE(offset);
    }
    const big = buf.readBigUInt64BE(offset);
    if (big > BigInt(Number.MAX_SAFE_INTEGER)) {
        throw new Error(`MDict 数值超出安全范围（${label}）`);
    }
    return Number(big);
};

const decodeXmlEntities = (raw: string): string => raw
    .replace(/&nbsp;/giu, ' ')
    .replace(/&quot;/giu, '"')
    .replace(/&apos;/giu, "'")
    .replace(/&#39;/gu, "'")
    .replace(/&lt;/giu, '<')
    .replace(/&gt;/giu, '>')
    .replace(/&#x([0-9a-fA-F]+);/gu, (_match, hex: string) => {
        const cp = Number.parseInt(hex, 16);
        return Number.isInteger(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    })
    .replace(/&#(\d+);/gu, (_match, dec: string) => {
        const cp = Number.parseInt(dec, 10);
        return Number.isInteger(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    })
    .replace(/&amp;/giu, '&');

/** 剥离 HTML 与 MDict 标记，输出清晰可读的纯文本释义。 */
export const stripMdictHtml = (raw: string): string => {
    const withoutHiddenBlocks = raw
        .replace(/<!--[\s\S]*?-->/gu, '')
        .replace(/<(script|style|head)\b[^>]*>[\s\S]*?<\/\1>/giu, '');

    const withLineBreaks = withoutHiddenBlocks
        .replace(/<br\s*\/?>/giu, '\n')
        .replace(/<hr\s*\/?>/giu, '\n')
        .replace(/<\/(p|div|li|tr|h[1-6]|dt|dd|section|article|blockquote)>/giu, '\n')
        .replace(/<[^>]+>/gu, '');

    const decoded = decodeXmlEntities(withLineBreaks).replace(/\r\n?/gu, '\n');
    const cleanedLines = decoded
        .split('\n')
        .map((line) => line.replace(/[ \t\f\v]+/gu, ' ').trim());

    return cleanedLines
        .join('\n')
        .replace(/\n{3,}/gu, '\n\n')
        .trim();
};

const parseHeaderAttributes = (xml: string): Map<string, string> => {
    const attrs = new Map<string, string>();
    const attrPattern = /([A-Za-z_][\w-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/gu;
    let match = attrPattern.exec(xml);
    while (match !== null) {
        const key = match[1];
        const value = decodeXmlEntities(match[2] ?? match[3] ?? '');
        attrs.set(key, value);
        match = attrPattern.exec(xml);
    }
    return attrs;
};

interface TextDecoderAdapter {
    isUtf16: boolean;
    unitBytes: 1 | 2;
    decode: (buf: Buffer) => string;
}

const createTextDecoder = (rawEncoding: string): TextDecoderAdapter => {
    const normalized = rawEncoding.trim().toUpperCase();
    if (normalized === 'UTF-16' || normalized === 'UTF-16LE' || normalized === 'UTF16' || normalized === 'UTF16LE') {
        return { isUtf16: true, unitBytes: 2, decode: (buf) => buf.toString('utf16le') };
    }
    if (!normalized || normalized === 'UTF-8' || normalized === 'UTF8') {
        return { isUtf16: false, unitBytes: 1, decode: (buf) => buf.toString('utf8') };
    }
    const labelMap: Record<string, string> = {
        GBK: 'gb18030',
        GB2312: 'gb18030',
        GB18030: 'gb18030',
        BIG5: 'big5',
        'ISO-8859-1': 'windows-1252',
        LATIN1: 'windows-1252',
    };
    const decoderLabel = labelMap[normalized] ?? normalized.toLowerCase();
    try {
        const decoder = new TextDecoder(decoderLabel);
        return { isUtf16: false, unitBytes: 1, decode: (buf) => decoder.decode(buf) };
    } catch {
        return { isUtf16: false, unitBytes: 1, decode: (buf) => buf.toString('utf8') };
    }
};

const parseEncryptFlag = (raw: string | undefined): number => {
    const trimmed = (raw ?? '').trim().toLowerCase();
    if (!trimmed || trimmed === '0' || trimmed === 'no') return 0;
    if (trimmed === 'yes') return 1;
    const parsed = Number.parseInt(trimmed, 10);
    if (!Number.isInteger(parsed) || parsed < 0) {
        throw new Error(`MDict 文件头 Encrypted 字段无效：${raw}`);
    }
    return parsed;
};

interface DecompressBudget {
    maxSingleBlockBytes: number;
    maxTotalBytes: number;
    totalDecompressedBytes: number;
}

const decompressMdictBlock = (
    block: Buffer,
    expectedDecompSize: number | null,
    budget: DecompressBudget,
    label: string,
    decryptKeyInfo = false,
): Buffer => {
    if (block.length < 8) {
        throw new Error(`MDict 数据块头损坏（${label}）`);
    }
    const compType = block[0];
    if (block[1] !== 0 || block[2] !== 0 || block[3] !== 0) {
        throw new Error(`MDict 压缩标志异常（${label}）`);
    }
    const expectedAdler32 = block.readUInt32BE(4);
    let payload: Buffer = block.subarray(8);

    if (decryptKeyInfo) {
        const key = ripemd128(Buffer.concat([block.subarray(4, 8), KEY_INFO_ENCRYPT_SALT]));
        payload = fastDecryptMdict(payload, key);
    }

    const remainingTotal = budget.maxTotalBytes - budget.totalDecompressedBytes;
    const allowedBytes = Math.min(budget.maxSingleBlockBytes, remainingTotal);
    if (allowedBytes < 0 || (expectedDecompSize !== null && expectedDecompSize > allowedBytes)) {
        throw new Error(`MDict 词典解压体积超过安全上限（${label}），拒绝导入`);
    }

    let decompressed: Buffer;
    if (compType === COMP_NONE) {
        if (payload.length > allowedBytes) {
            throw new Error(`MDict 词典解压体积超过安全上限（${label}），拒绝导入`);
        }
        decompressed = payload;
    } else if (compType === COMP_LZO) {
        throw new Error('暂不支持 LZO 压缩的 MDict 词典，请转换为标准 zlib 压缩或未压缩的 .mdx 文件后再导入');
    } else if (compType === COMP_ZLIB) {
        try {
            decompressed = zlib.inflateSync(payload, {
                maxOutputLength: Math.max(1, allowedBytes),
            });
        } catch (error) {
            const code = (error as NodeJS.ErrnoException | undefined)?.code;
            if (code === 'ERR_BUFFER_TOO_LARGE') {
                throw new Error(`MDict 词典解压体积超过安全上限（${label}），拒绝导入`, { cause: error });
            }
            throw new Error(`MDict zlib 解压失败（${label}）`, { cause: error });
        }
        if (decompressed.length > allowedBytes) {
            throw new Error(`MDict 词典解压体积超过安全上限（${label}），拒绝导入`);
        }
    } else {
        throw new Error(`不支持的 MDict 压缩类型 0x${compType.toString(16)}（${label}）`);
    }

    if (expectedDecompSize !== null && decompressed.length !== expectedDecompSize) {
        throw new Error(`MDict 解压长度与头部声明不一致（${label}）`);
    }
    if (adler32(decompressed) !== expectedAdler32) {
        throw new Error(`MDict 数据块校验失败（${label}）`);
    }

    budget.totalDecompressedBytes += decompressed.length;
    return decompressed;
};

interface KeyBlockDescriptor {
    entryCount: number;
    compSize: number;
    decompSize: number;
}

interface KeyIndexEntry {
    recordOffset: number;
    word: string;
}

interface RecordBlockDescriptor {
    fileOffset: number;
    compSize: number;
    decompSize: number;
    decompStart: number;
    decompEnd: number;
}

const findNullTerminator = (buf: Buffer, start: number, isUtf16: boolean): number => {
    if (!isUtf16) {
        return buf.indexOf(0, start);
    }
    for (let pos = start; pos + 1 < buf.length; pos += 2) {
        if (buf[pos] === 0 && buf[pos + 1] === 0) {
            return pos;
        }
    }
    return -1;
};

const stripTrailingNull = (buf: Buffer, isUtf16: boolean): Buffer => {
    if (isUtf16) {
        let end = buf.length;
        while (end >= 2 && buf[end - 2] === 0 && buf[end - 1] === 0) {
            end -= 2;
        }
        return buf.subarray(0, end);
    }
    let end = buf.length;
    while (end > 0 && buf[end - 1] === 0) {
        end -= 1;
    }
    return buf.subarray(0, end);
};

/**
 * 解析本地 MDict (`.mdx`) 词典文件（纯 TypeScript，零原生依赖）。
 *
 * 支持 MDict v1.2 / v2.0、无压缩与 zlib 压缩块、`Encrypted="2"` 键索引 RIPEMD-128 解密、
 * `@@@LINK=` 跳转解析与 HTML 清理，并内置单块及总解压体积上限防范解压炸弹。
 */
export const parseMdictMdx = async (
    filePath: string,
    limits?: MdictParseLimits,
): Promise<MdictParseResult> => {
    const budget: DecompressBudget = {
        maxSingleBlockBytes: limits?.maxSingleBlockBytes ?? DEFAULT_MAX_SINGLE_BLOCK_BYTES,
        maxTotalBytes: limits?.maxTotalDecompressedBytes ?? DEFAULT_MAX_TOTAL_DECOMPRESSED_BYTES,
        totalDecompressedBytes: 0,
    };

    const handle = await fs.promises.open(filePath, 'r');
    try {
        const stat = await handle.stat();
        const fileSize = stat.size;
        if (fileSize < 16) {
            throw new Error('无效的 MDict 文件：文件过小');
        }

        // 1. 解析文件头（4B 长度 + UTF-16LE XML + 4B 小端 Adler-32）
        const headerLenBuf = await readExact(handle, 0, 4, fileSize, '文件头长度');
        const headerByteLen = headerLenBuf.readUInt32BE(0);
        if (headerByteLen < 2 || headerByteLen > MAX_HEADER_BYTES || 4 + headerByteLen + 4 > fileSize) {
            throw new Error('无效的 MDict 文件：文件头长度非法');
        }
        const headerBytes = await readExact(handle, 4, headerByteLen, fileSize, '文件头内容');
        const headerChecksumBuf = await readExact(handle, 4 + headerByteLen, 4, fileSize, '文件头校验和');
        if (adler32(headerBytes) !== headerChecksumBuf.readUInt32LE(0)) {
            throw new Error('无效的 MDict 文件：文件头校验失败');
        }

        const headerXml = headerBytes.toString('utf16le').replace(/\0+$/u, '').trim();
        if (!/^<(?:Dictionary|Library_Data)\b/iu.test(headerXml)) {
            throw new Error('无效的 MDict 文件：缺少 <Dictionary> 文件头');
        }
        const attrs = parseHeaderAttributes(headerXml);
        const version = Number.parseFloat(attrs.get('GeneratedByEngineVersion') ?? '2.0');
        if (!Number.isFinite(version) || version <= 0) {
            throw new Error('无效的 MDict 文件：引擎版本号非法');
        }
        const isV2 = version >= 2.0;
        const numWidth: 4 | 8 = isV2 ? 8 : 4;

        const encryptFlag = parseEncryptFlag(attrs.get('Encrypted'));
        if ((encryptFlag & 1) !== 0) {
            throw new Error('暂不支持口令加密的 MDict 词典（Encrypted=1），请使用未加密或仅索引混淆的 .mdx 文件');
        }
        const isKeyInfoEncrypted = (encryptFlag & 2) !== 0;

        const decoder = createTextDecoder(attrs.get('Encoding') ?? 'UTF-8');
        const rawTitle = stripMdictHtml(attrs.get('Title') ?? '');
        const title = rawTitle && rawTitle !== DEFAULT_MDX_BUILDER_TITLE ? rawTitle : undefined;

        let cursorOffset = 4 + headerByteLen + 4;

        // 2. 解析键区块头
        let numKeyBlocks: number;
        let numEntries: number;
        let keyBlockInfoDecompSize: number | null;
        let keyBlockInfoSize: number;
        let keyBlocksTotalSize: number;

        if (isV2) {
            const keyHeaderBytes = await readExact(handle, cursorOffset, 40, fileSize, '键区块头');
            cursorOffset += 40;
            const keyHeaderChecksum = (await readExact(handle, cursorOffset, 4, fileSize, '键区块头校验和')).readUInt32BE(0);
            cursorOffset += 4;
            if (adler32(keyHeaderBytes) !== keyHeaderChecksum) {
                throw new Error('无效的 MDict 文件：键区块头校验失败');
            }
            numKeyBlocks = readUnsignedInt(keyHeaderBytes, 0, 8, 'numKeyBlocks');
            numEntries = readUnsignedInt(keyHeaderBytes, 8, 8, 'numEntries');
            keyBlockInfoDecompSize = readUnsignedInt(keyHeaderBytes, 16, 8, 'keyBlockInfoDecompSize');
            keyBlockInfoSize = readUnsignedInt(keyHeaderBytes, 24, 8, 'keyBlockInfoSize');
            keyBlocksTotalSize = readUnsignedInt(keyHeaderBytes, 32, 8, 'keyBlocksTotalSize');
        } else {
            const keyHeaderBytes = await readExact(handle, cursorOffset, 16, fileSize, '键区块头');
            cursorOffset += 16;
            numKeyBlocks = readUnsignedInt(keyHeaderBytes, 0, 4, 'numKeyBlocks');
            numEntries = readUnsignedInt(keyHeaderBytes, 4, 4, 'numEntries');
            keyBlockInfoDecompSize = null;
            keyBlockInfoSize = readUnsignedInt(keyHeaderBytes, 8, 4, 'keyBlockInfoSize');
            keyBlocksTotalSize = readUnsignedInt(keyHeaderBytes, 12, 4, 'keyBlocksTotalSize');
        }

        if (numEntries > MAX_ENTRIES || numKeyBlocks > MAX_ENTRIES) {
            throw new Error('MDict 词条数量超过安全上限，拒绝导入');
        }
        if (keyBlockInfoSize > budget.maxSingleBlockBytes) {
            throw new Error('MDict 键索引元信息块超过安全上限，拒绝导入');
        }

        // 3. 解析键索引元信息（key_block_info）
        const rawKeyBlockInfo = await readExact(handle, cursorOffset, keyBlockInfoSize, fileSize, '键索引元信息');
        cursorOffset += keyBlockInfoSize;

        let keyBlockInfoBuf: Buffer;
        if (isV2) {
            keyBlockInfoBuf = decompressMdictBlock(
                rawKeyBlockInfo,
                keyBlockInfoDecompSize,
                budget,
                'key_block_info',
                isKeyInfoEncrypted,
            );
        } else {
            if (rawKeyBlockInfo.length > budget.maxTotalBytes - budget.totalDecompressedBytes) {
                throw new Error('MDict 词典解压体积超过安全上限（key_block_info），拒绝导入');
            }
            budget.totalDecompressedBytes += rawKeyBlockInfo.length;
            keyBlockInfoBuf = rawKeyBlockInfo;
        }

        const keyBlockDescriptors: KeyBlockDescriptor[] = [];
        let infoPos = 0;
        const textTerm = isV2 ? 1 : 0;
        let sumKeyBlocksCompSize = 0;
        for (let i = 0; i < numKeyBlocks; i += 1) {
            const blockEntryCount = readUnsignedInt(keyBlockInfoBuf, infoPos, numWidth, 'keyBlock.entryCount');
            infoPos += numWidth;

            const keyLenWidth = isV2 ? 2 : 1;
            if (infoPos + keyLenWidth > keyBlockInfoBuf.length) {
                throw new Error('MDict 键索引元信息损坏（首词长度越界）');
            }
            const firstKeyLen = isV2 ? keyBlockInfoBuf.readUInt16BE(infoPos) : keyBlockInfoBuf.readUInt8(infoPos);
            infoPos += keyLenWidth + (firstKeyLen + textTerm) * decoder.unitBytes;

            if (infoPos + keyLenWidth > keyBlockInfoBuf.length) {
                throw new Error('MDict 键索引元信息损坏（尾词长度越界）');
            }
            const lastKeyLen = isV2 ? keyBlockInfoBuf.readUInt16BE(infoPos) : keyBlockInfoBuf.readUInt8(infoPos);
            infoPos += keyLenWidth + (lastKeyLen + textTerm) * decoder.unitBytes;

            const compSize = readUnsignedInt(keyBlockInfoBuf, infoPos, numWidth, 'keyBlock.compSize');
            infoPos += numWidth;
            const decompSize = readUnsignedInt(keyBlockInfoBuf, infoPos, numWidth, 'keyBlock.decompSize');
            infoPos += numWidth;

            sumKeyBlocksCompSize += compSize;
            keyBlockDescriptors.push({ entryCount: blockEntryCount, compSize, decompSize });
        }
        if (sumKeyBlocksCompSize !== keyBlocksTotalSize) {
            throw new Error('MDict 键块压缩总长度与头部声明不一致');
        }

        // 4. 逐块读取并解压键块（key_blocks）
        const keyEntries: KeyIndexEntry[] = [];
        let keyBlockFileOffset = cursorOffset;
        let yieldedCount = 0;
        for (let blockIdx = 0; blockIdx < keyBlockDescriptors.length; blockIdx += 1) {
            const desc = keyBlockDescriptors[blockIdx];
            const rawBlock = await readExact(handle, keyBlockFileOffset, desc.compSize, fileSize, `key_block[${blockIdx}]`);
            keyBlockFileOffset += desc.compSize;

            const decompBlock = decompressMdictBlock(rawBlock, desc.decompSize, budget, `key_block[${blockIdx}]`);
            let pos = 0;
            while (pos < decompBlock.length) {
                const recordOffset = readUnsignedInt(decompBlock, pos, numWidth, 'key.recordOffset');
                pos += numWidth;
                const nullPos = findNullTerminator(decompBlock, pos, decoder.isUtf16);
                if (nullPos < 0) {
                    throw new Error(`MDict 键块词条缺少结束符（key_block[${blockIdx}]）`);
                }
                const word = decoder.decode(decompBlock.subarray(pos, nullPos)).trim();
                pos = nullPos + decoder.unitBytes;
                keyEntries.push({ recordOffset, word });
                yieldedCount += 1;
                if (yieldedCount % YIELD_INTERVAL === 0) {
                    await yieldEventLoop();
                }
            }
        }
        cursorOffset += keyBlocksTotalSize;

        if (keyEntries.length === 0) {
            return { title, entries: [] };
        }

        // 5. 解析记录区块头与记录块元信息
        const recordHeaderBytes = await readExact(handle, cursorOffset, numWidth * 4, fileSize, '记录区块头');
        cursorOffset += numWidth * 4;
        const numRecordBlocks = readUnsignedInt(recordHeaderBytes, 0, numWidth, 'numRecordBlocks');
        const recordNumEntries = readUnsignedInt(recordHeaderBytes, numWidth, numWidth, 'recordNumEntries');
        const recordBlockInfoSize = readUnsignedInt(recordHeaderBytes, numWidth * 2, numWidth, 'recordBlockInfoSize');
        const recordBlocksTotalSize = readUnsignedInt(recordHeaderBytes, numWidth * 3, numWidth, 'recordBlocksTotalSize');

        if (recordNumEntries !== numEntries && numEntries > 0) {
            throw new Error('MDict 键区与记录区词条总数不一致');
        }
        if (recordBlockInfoSize !== numRecordBlocks * numWidth * 2) {
            throw new Error('MDict 记录块元信息长度不一致');
        }

        const recordBlockInfoBytes = await readExact(handle, cursorOffset, recordBlockInfoSize, fileSize, '记录块元信息');
        cursorOffset += recordBlockInfoSize;

        const recordBlocks: RecordBlockDescriptor[] = [];
        let recordFileOffset = cursorOffset;
        let runningDecompOffset = 0;
        let sumRecordCompSize = 0;
        for (let i = 0; i < numRecordBlocks; i += 1) {
            const base = i * numWidth * 2;
            const compSize = readUnsignedInt(recordBlockInfoBytes, base, numWidth, `recordBlock[${i}].compSize`);
            const decompSize = readUnsignedInt(recordBlockInfoBytes, base + numWidth, numWidth, `recordBlock[${i}].decompSize`);
            recordBlocks.push({
                fileOffset: recordFileOffset,
                compSize,
                decompSize,
                decompStart: runningDecompOffset,
                decompEnd: runningDecompOffset + decompSize,
            });
            recordFileOffset += compSize;
            runningDecompOffset += decompSize;
            sumRecordCompSize += compSize;
        }
        if (sumRecordCompSize !== recordBlocksTotalSize) {
            throw new Error('MDict 记录块压缩总长度与头部声明不一致');
        }
        const totalRecordDecompSize = runningDecompOffset;

        // 6. 按 recordOffset 升序流式解压记录块，支持多词条共享偏移与跨块记录
        const sortedIndices = keyEntries.map((_, index) => index);
        sortedIndices.sort((a, b) => keyEntries[a].recordOffset - keyEntries[b].recordOffset || a - b);

        // 为每个排序位置计算下一严格递增偏移作为记录结束边界
        const recordEndOffsets = new Array<number>(sortedIndices.length);
        let nextDistinctOffset = totalRecordDecompSize;
        for (let i = sortedIndices.length - 1; i >= 0; i -= 1) {
            const currentOffset = keyEntries[sortedIndices[i]].recordOffset;
            if (i + 1 < sortedIndices.length) {
                const rightOffset = keyEntries[sortedIndices[i + 1]].recordOffset;
                if (rightOffset > currentOffset) {
                    nextDistinctOffset = rightOffset;
                }
            }
            recordEndOffsets[i] = nextDistinctOffset;
        }

        interface LoadedRecordBlock {
            decompStart: number;
            decompEnd: number;
            data: Buffer;
        }
        const loadedBlocks: LoadedRecordBlock[] = [];
        let nextBlockIdx = 0;

        const ensureRecordRangeLoaded = async (start: number, end: number): Promise<void> => {
            while (loadedBlocks.length > 0 && loadedBlocks[0].decompEnd <= start) {
                loadedBlocks.shift();
            }
            while (
                nextBlockIdx < recordBlocks.length
                && (loadedBlocks.length === 0 || loadedBlocks[loadedBlocks.length - 1].decompEnd < end)
            ) {
                const desc = recordBlocks[nextBlockIdx];
                nextBlockIdx += 1;
                if (desc.decompEnd <= start) {
                    continue;
                }
                const rawBlock = await readExact(
                    handle,
                    desc.fileOffset,
                    desc.compSize,
                    fileSize,
                    `record_block[${nextBlockIdx - 1}]`,
                );
                const decompBlock = decompressMdictBlock(
                    rawBlock,
                    desc.decompSize,
                    budget,
                    `record_block[${nextBlockIdx - 1}]`,
                );
                loadedBlocks.push({
                    decompStart: desc.decompStart,
                    decompEnd: desc.decompEnd,
                    data: decompBlock,
                });
            }
        };

        const sliceRecordBytes = (start: number, end: number): Buffer => {
            const chunks: Buffer[] = [];
            for (const block of loadedBlocks) {
                if (block.decompEnd <= start || block.decompStart >= end) continue;
                const localStart = Math.max(0, start - block.decompStart);
                const localEnd = Math.min(block.data.length, end - block.decompStart);
                if (localEnd > localStart) {
                    chunks.push(block.data.subarray(localStart, localEnd));
                }
            }
            if (chunks.length === 0) return Buffer.alloc(0);
            if (chunks.length === 1) return chunks[0];
            return Buffer.concat(chunks);
        };

        const concreteEntries: MdictEntry[] = [];
        const resolvedByExact = new Map<string, string>();
        const resolvedByLower = new Map<string, string>();
        const linkMapExact = new Map<string, string>();
        const linkMapLower = new Map<string, string>();
        const pendingLinks: Array<{ word: string; target: string }> = [];

        for (let i = 0; i < sortedIndices.length; i += 1) {
            const entry = keyEntries[sortedIndices[i]];
            const start = entry.recordOffset;
            const end = recordEndOffsets[i];
            if (!entry.word || start < 0 || end <= start || end > totalRecordDecompSize) {
                continue;
            }

            await ensureRecordRangeLoaded(start, end);
            const rawRecordBuf = stripTrailingNull(sliceRecordBytes(start, end), decoder.isUtf16);
            const rawText = decoder.decode(rawRecordBuf);

            const linkMatch = rawText.match(/^\s*@@@LINK=([^\r\n]+)/u);
            if (linkMatch) {
                const target = linkMatch[1].trim();
                if (target) {
                    pendingLinks.push({ word: entry.word, target });
                    if (!linkMapExact.has(entry.word)) linkMapExact.set(entry.word, target);
                    const lowerWord = entry.word.toLowerCase();
                    if (!linkMapLower.has(lowerWord)) linkMapLower.set(lowerWord, target);
                }
            } else {
                const translation = stripMdictHtml(rawText);
                if (translation) {
                    concreteEntries.push({ word: entry.word, phonetic: '', translation });
                    if (!resolvedByExact.has(entry.word)) resolvedByExact.set(entry.word, translation);
                    const lowerWord = entry.word.toLowerCase();
                    if (!resolvedByLower.has(lowerWord)) resolvedByLower.set(lowerWord, translation);
                }
            }

            if ((i + 1) % YIELD_INTERVAL === 0) {
                await yieldEventLoop();
            }
        }

        // 7. 安全解析 @@@LINK= 跳转（限制最大跳数并防环路）
        for (let i = 0; i < pendingLinks.length; i += 1) {
            const item = pendingLinks[i];
            let currentTarget = item.target;
            const visited = new Set<string>([item.word.toLowerCase()]);
            let resolvedTranslation: string | undefined;

            for (let hop = 0; hop < MAX_LINK_HOPS; hop += 1) {
                const direct = resolvedByExact.get(currentTarget) ?? resolvedByLower.get(currentTarget.toLowerCase());
                if (direct) {
                    resolvedTranslation = direct;
                    break;
                }
                const targetKey = currentTarget.toLowerCase();
                if (visited.has(targetKey)) break;
                visited.add(targetKey);
                const nextTarget = linkMapExact.get(currentTarget) ?? linkMapLower.get(targetKey);
                if (!nextTarget) break;
                currentTarget = nextTarget;
            }

            if (resolvedTranslation) {
                concreteEntries.push({ word: item.word, phonetic: '', translation: resolvedTranslation });
            }

            if ((i + 1) % YIELD_INTERVAL === 0) {
                await yieldEventLoop();
            }
        }

        return { title, entries: concreteEntries };
    } finally {
        await handle.close().catch(() => undefined);
    }
};
