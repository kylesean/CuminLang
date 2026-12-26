import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { inject, injectable } from 'inversify';

import { getMainLogger } from '@/backend/infrastructure/logger';
import TYPES from '@/backend/ioc/types';
import type FfmpegService from '@/backend/services/FfmpegService';
import type StorageDirectoryProvider from '@/backend/services/gateways/storage/StorageDirectoryProvider';
import { StorageDirectoryTarget } from '@/backend/services/gateways/storage/StorageDirectoryProvider';

/**
 * 共享 WAV 句柄：持有期间保证底层临时文件不被清理，使用完毕必须在 `finally` 中调用 `release()`。
 */
export interface AcquiredMediaWav {
    /** 16kHz 单声道 16-bit PCM WAV 临时文件绝对路径。 */
    wavPath: string;
    /** 释放一次引用；可安全重复调用（幂等）。 */
    release: () => Promise<void>;
}

interface WavCacheEntry {
    key: string;
    wavPath: string;
    ready: Promise<string>;
    settled: boolean;
    refCount: number;
    cleanupTimer: ReturnType<typeof setTimeout> | null;
    disposed: boolean;
}

/** 全部持有者释放后短暂保留的宽限窗口（ms），方便声纹与韵律服务错峰复用同一份整片 WAV。 */
export const SHARED_WAV_IDLE_TTL_MS = 15_000;

/**
 * 整片 16kHz 单声道 WAV 共享提供器。
 *
 * 同一视频被 `SpeakerDiarizationService`、`ProsodySignalService` 等服务并发或短时连续消费时，
 * 单飞复用同一次 `ffmpegService.convertToWav` 解码产物，并通过引用计数 + 短窗口延迟回收确保绝不泄漏临时文件。
 */
@injectable()
export default class SharedMediaWavProvider {
    private readonly logger = getMainLogger('SharedMediaWavProvider');
    private readonly entries = new Map<string, WavCacheEntry>();

    public constructor(
        @inject(TYPES.FfmpegService) private readonly ffmpegService: FfmpegService,
        @inject(TYPES.StorageDirectoryProvider)
        private readonly directories: StorageDirectoryProvider,
    ) {}

    /**
     * 获取指定视频的共享全片 WAV；同一视频文件（路径 + 大小 + mtime 一致）并发调用单飞复用。
     *
     * @param videoPath 视频文件绝对路径。
     * @returns WAV 路径与幂等释放函数。
     */
    public async acquireWav(videoPath: string): Promise<AcquiredMediaWav> {
        const key = await this.buildCacheKey(videoPath);

        while (true) {
            const existing = this.entries.get(key);
            if (existing && !existing.disposed) {
                if (existing.cleanupTimer) {
                    clearTimeout(existing.cleanupTimer);
                    existing.cleanupTimer = null;
                }
                existing.refCount += 1;
                try {
                    const resolvedPath = await existing.ready;
                    // 空闲期被外部清理工具删掉临时文件时，丢弃旧条目重新解码。
                    if (existing.settled) {
                        const accessible = await this.isFileAccessible(resolvedPath);
                        if (!accessible) {
                            existing.refCount = Math.max(0, existing.refCount - 1);
                            existing.disposed = true;
                            if (this.entries.get(key) === existing) {
                                this.entries.delete(key);
                            }
                            continue;
                        }
                    }
                    return {
                        wavPath: resolvedPath,
                        release: this.createRelease(key, existing),
                    };
                } catch (error) {
                    existing.refCount = Math.max(0, existing.refCount - 1);
                    throw error;
                }
            }

            const entry = this.createEntry(key, videoPath);
            this.entries.set(key, entry);
            try {
                const resolvedPath = await entry.ready;
                return {
                    wavPath: resolvedPath,
                    release: this.createRelease(key, entry),
                };
            } catch (error) {
                entry.refCount = Math.max(0, entry.refCount - 1);
                throw error;
            }
        }
    }

    /**
     * 立即清理当前所有处于空闲状态的临时 WAV（主要用于测试收尾或显式释放磁盘）。
     */
    public async disposeIdle(): Promise<void> {
        const pending: Promise<void>[] = [];
        for (const [key, entry] of [...this.entries.entries()]) {
            if (entry.refCount === 0) {
                if (entry.cleanupTimer) {
                    clearTimeout(entry.cleanupTimer);
                    entry.cleanupTimer = null;
                }
                pending.push(this.evictEntry(key, entry));
            }
        }
        await Promise.all(pending);
    }

    private createEntry(key: string, videoPath: string): WavCacheEntry {
        const entry: WavCacheEntry = {
            key,
            wavPath: '',
            ready: Promise.resolve(''),
            settled: false,
            refCount: 1,
            cleanupTimer: null,
            disposed: false,
        };

        entry.ready = (async () => {
            const tempDirectory = await this.directories.provideDirectory(StorageDirectoryTarget.TEMP);
            const wavPath = path.join(
                tempDirectory,
                `shared-audio-${createHash('sha1').update(videoPath).digest('hex')}-${randomUUID()}.wav`,
            );
            entry.wavPath = wavPath;
            await this.ffmpegService.convertToWav(videoPath, wavPath);
            entry.settled = true;
            return wavPath;
        })().catch(async (error) => {
            entry.disposed = true;
            if (this.entries.get(key) === entry) {
                this.entries.delete(key);
            }
            if (entry.wavPath) {
                await this.removeWavQuietly(entry.wavPath);
            }
            throw error;
        });

        return entry;
    }

    private createRelease(key: string, entry: WavCacheEntry): () => Promise<void> {
        let released = false;
        return async () => {
            if (released) {
                return;
            }
            released = true;
            entry.refCount = Math.max(0, entry.refCount - 1);
            if (entry.refCount > 0 || entry.disposed) {
                return;
            }
            if (entry.cleanupTimer) {
                clearTimeout(entry.cleanupTimer);
            }
            // unref 避免短窗口定时器在应用退出时阻塞主进程生命周期。
            entry.cleanupTimer = setTimeout(() => {
                void this.evictEntry(key, entry);
            }, SHARED_WAV_IDLE_TTL_MS);
            entry.cleanupTimer.unref?.();
        };
    }

    private async evictEntry(key: string, entry: WavCacheEntry): Promise<void> {
        if (entry.refCount > 0 || entry.disposed) {
            return;
        }
        entry.disposed = true;
        entry.cleanupTimer = null;
        if (this.entries.get(key) === entry) {
            this.entries.delete(key);
        }
        if (entry.wavPath) {
            await this.removeWavQuietly(entry.wavPath);
        }
    }

    /**
     * 将文件大小与 mtime 纳入键，防止同名视频被替换后误复用旧音频。
     */
    private async buildCacheKey(videoPath: string): Promise<string> {
        try {
            const stat = await fs.stat(videoPath);
            return `${videoPath}\u001f${stat.size}\u001f${stat.mtimeMs}`;
        } catch {
            return videoPath;
        }
    }

    private async isFileAccessible(filePath: string): Promise<boolean> {
        try {
            await fs.access(filePath);
            return true;
        } catch {
            return false;
        }
    }

    private async removeWavQuietly(wavPath: string): Promise<void> {
        try {
            await fs.rm(wavPath, { force: true });
        } catch (error) {
            this.logger.warn('failed to cleanup shared wav', {
                wavPath,
                error: error instanceof Error ? error.message : String(error),
            });
        }
    }
}
