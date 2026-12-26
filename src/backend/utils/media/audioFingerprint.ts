import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';

/** 首/中/尾各采样字节数（8KB），大文件总读取量控制在 ~24KB。 */
const SAMPLE_BYTES = 8 * 1024;
const FULL_READ_THRESHOLD = SAMPLE_BYTES * 3;

async function readSlice(
    handle: fs.FileHandle,
    offset: number,
    length: number,
): Promise<Buffer> {
    const buffer = Buffer.allocUnsafe(length);
    let totalRead = 0;
    while (totalRead < length) {
        const { bytesRead } = await handle.read(
            buffer,
            totalRead,
            length - totalRead,
            offset + totalRead,
        );
        if (bytesRead === 0) {
            break;
        }
        totalRead += bytesRead;
    }
    return buffer.subarray(0, totalRead);
}

/**
 * 计算媒体文件的稳定内容寻址指纹（SHA-256）。
 *
 * 采样文件大小、舍入到 0.1s 的时长以及首/中/尾各 8KB（小于 24KB 时全读），
 * 不包含路径与 mtime，保证同一音视频重命名或重新导入后命中同一缓存键且仅消耗 O(1) I/O。
 *
 * @param filePath 媒体文件绝对路径。
 * @param durationSec 媒体时长（秒）。
 * @returns 64 位十六进制 SHA-256 指纹；文件不可读或时长非法时返回 `null`。
 */
export async function computeAudioFingerprint(
    filePath: string,
    durationSec: number,
): Promise<string | null> {
    if (!filePath || !Number.isFinite(durationSec) || durationSec <= 0) {
        return null;
    }
    let handle: fs.FileHandle | null = null;
    try {
        handle = await fs.open(filePath, 'r');
        const stat = await handle.stat();
        if (!stat.isFile()) {
            return null;
        }

        const roundedDuration = (Math.round(durationSec * 10) / 10).toFixed(1);
        const hash = createHash('sha256');
        hash.update(`v1:${stat.size}:${roundedDuration}\n`);

        if (stat.size > 0) {
            if (stat.size <= FULL_READ_THRESHOLD) {
                hash.update(await readSlice(handle, 0, stat.size));
            } else {
                const middleOffset = Math.floor((stat.size - SAMPLE_BYTES) / 2);
                const tailOffset = stat.size - SAMPLE_BYTES;
                hash.update(await readSlice(handle, 0, SAMPLE_BYTES));
                hash.update(await readSlice(handle, middleOffset, SAMPLE_BYTES));
                hash.update(await readSlice(handle, tailOffset, SAMPLE_BYTES));
            }
        }
        return hash.digest('hex');
    } catch {
        return null;
    } finally {
        await handle?.close().catch(() => undefined);
    }
}
