import { beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'path';

import { MediaServiceImpl } from '@/backend/services/MediaService';
import MediaPathRegistry from '@/backend/services/MediaPathRegistry';
import { StorageDirectoryTarget } from '@/backend/services/gateways/storage/StorageDirectoryProvider';
import type StorageDirectoryProvider from '@/backend/services/gateways/storage/StorageDirectoryProvider';
import type FileSystemGateway from '@/backend/services/gateways/storage/FileSystemGateway';
import type FfmpegService from '@/backend/services/FfmpegService';
import FileSystemGatewayImpl from '@/backend/infrastructure/storage/FileSystemGatewayImpl';
import { MemoryFileSystemGateway } from '@/test/memory-file-system-gateway';

// 日志模块是系统边界：测试里静音，避免真实落盘和对 Electron app 的依赖。
vi.mock('@/backend/infrastructure/logger', () => ({
    getMainLogger: () => ({
        debug: vi.fn(),
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
    }),
}));

const LIBRARY_ROOT = path.join('/', 'library');

/** 只返回固定媒体库根、并把权限检查变成空操作的目录提供器。 */
const createProvider = (): StorageDirectoryProvider => ({
    provideDirectory: vi.fn(async (target: StorageDirectoryTarget) =>
        target === StorageDirectoryTarget.LIBRARY_ROOT ? LIBRARY_ROOT : path.join(LIBRARY_ROOT, 'temp')),
    ensurePathAccessPermissionIfExists: vi.fn(async () => undefined),
} as unknown as StorageDirectoryProvider);

/** 记录调用但不真正跑 ffmpeg 的服务替身。 */
const createFfmpeg = (): FfmpegService => ({
    thumbnail: vi.fn(async () => undefined),
    duration: vi.fn(async () => 10),
    getVideoInfo: vi.fn(async () => ({ filename: 'x', duration: 10 })),
} as unknown as FfmpegService);

describe('MediaService 媒体路径授权', () => {
    let gateway: MemoryFileSystemGateway;
    let registry: MediaPathRegistry;
    let service: MediaServiceImpl;

    beforeEach(async () => {
        gateway = new MemoryFileSystemGateway();
        registry = new MediaPathRegistry();
        service = new MediaServiceImpl(createProvider(), createFfmpeg(), gateway as unknown as FileSystemGateway, registry);
        // 媒体库外的用户文件：默认不应被这三条路由碰到
        await gateway.writeTextFile(path.join('/', 'home', 'user', 'private.mp4'), 'bytes');
    });

    it('媒体库内的路径直接放行', async () => {
        const inLibrary = path.join(LIBRARY_ROOT, 'videos', 'a.mp4');
        await gateway.writeTextFile(inLibrary, 'bytes');

        await expect(service.info(inLibrary)).resolves.toBeTruthy();
    });

    it('后端登记过的库外路径放行（用户自己挑的视频）', async () => {
        const outside = path.join('/', 'home', 'user', 'private.mp4');
        registry.allowFile(outside);

        await expect(service.info(outside)).resolves.toBeTruthy();
    });

    it('库外且未登记的路径被拒绝，不会交给 ffprobe 解析', async () => {
        const outside = path.join('/', 'home', 'user', 'private.mp4');

        await expect(service.info(outside)).rejects.toThrow('媒体路径未授权');
        await expect(service.duration(outside)).rejects.toThrow('媒体路径未授权');
        await expect(service.thumbnail(outside, 1)).rejects.toThrow('媒体路径未授权');
    });

    it('拒绝时不会在媒体库 temp 里留下缩略图', async () => {
        const outside = path.join('/', 'home', 'user', 'private.mp4');

        await expect(service.thumbnail(outside, 1)).rejects.toThrow('媒体路径未授权');

        const tempNames = await gateway.listFileNames(path.join(LIBRARY_ROOT, 'temp'));
        expect(tempNames).toEqual([]);
    });

    it('越界到媒体库父目录的路径不被当成库内路径', async () => {
        // /library-backup 以 /library 为前缀，但不是库内
        const sibling = path.join('/', 'library-backup', 'x.mp4');
        await gateway.writeTextFile(sibling, 'bytes');

        await expect(service.info(sibling)).rejects.toThrow('媒体路径未授权');
    });

    it('媒体库内指向库外真实文件的符号链接同样被拒绝', async () => {
        const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'cl-media-symlink-'));
        try {
            const realLib = path.join(tempRoot, 'library');
            const outsideDir = path.join(tempRoot, 'secret');
            await fs.mkdir(realLib, { recursive: true });
            await fs.mkdir(outsideDir, { recursive: true });
            const outsideFile = path.join(outsideDir, 'secret.mp4');
            await fs.writeFile(outsideFile, 'secret');
            const linkInsideLib = path.join(realLib, 'escape.mp4');
            await fs.symlink(outsideFile, linkInsideLib);

            const realProvider = {
                provideDirectory: vi.fn(async (target: StorageDirectoryTarget) =>
                    target === StorageDirectoryTarget.LIBRARY_ROOT ? realLib : path.join(realLib, 'temp')),
                ensurePathAccessPermissionIfExists: vi.fn(async () => undefined),
            } as unknown as StorageDirectoryProvider;
            const realService = new MediaServiceImpl(
                realProvider,
                createFfmpeg(),
                new FileSystemGatewayImpl(),
                new MediaPathRegistry(),
            );

            await expect(realService.info(linkInsideLib)).rejects.toThrow('媒体路径未授权');
        } finally {
            await fs.rm(tempRoot, { recursive: true, force: true });
        }
    });

    it('durationCache 记录 mtimeMs 防文件覆写读旧值，并在超过 512 条时按 LRU 淘汰', async () => {
        const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'cl-media-duration-cache-'));
        try {
            const mediaFile = path.join(tempRoot, 'clip.mp4');
            await fs.writeFile(mediaFile, 'v1');

            const durationMock = vi.fn()
                .mockResolvedValueOnce(12)
                .mockResolvedValueOnce(34);
            const realProvider = {
                provideDirectory: vi.fn(async (target: StorageDirectoryTarget) =>
                    target === StorageDirectoryTarget.LIBRARY_ROOT ? tempRoot : path.join(tempRoot, 'temp')),
                ensurePathAccessPermissionIfExists: vi.fn(async () => undefined),
            } as unknown as StorageDirectoryProvider;
            const realService = new MediaServiceImpl(
                realProvider,
                { duration: durationMock } as unknown as FfmpegService,
                new FileSystemGatewayImpl(),
                new MediaPathRegistry(),
            );

            expect(await realService.duration(mediaFile)).toBe(12);
            expect(await realService.duration(mediaFile)).toBe(12);
            expect(durationMock).toHaveBeenCalledTimes(1);

            // 覆写文件并变更 mtimeMs：旧缓存必须失效并重新探测。
            await fs.writeFile(mediaFile, 'v2-updated');
            const future = new Date(Date.now() + 5_000);
            await fs.utimes(mediaFile, future, future);

            expect(await realService.duration(mediaFile)).toBe(34);
            expect(durationMock).toHaveBeenCalledTimes(2);
        } finally {
            await fs.rm(tempRoot, { recursive: true, force: true });
        }

        // 超过 512 条时按 LRU 淘汰最久未访问路径
        const lruDurationMock = vi.fn(async () => 42);
        const lruService = new MediaServiceImpl(
            createProvider(),
            { duration: lruDurationMock } as unknown as FfmpegService,
            gateway as unknown as FileSystemGateway,
            registry,
        );
        for (let i = 0; i < 513; i++) {
            const filePath = path.join(LIBRARY_ROOT, 'videos', `v-${i}.mp4`);
            await gateway.writeTextFile(filePath, 'bytes');
            await lruService.duration(filePath);
        }
        expect(lruDurationMock).toHaveBeenCalledTimes(513);

        // 最早插入的 v-0.mp4 已被 LRU 淘汰，再次查询会触发重探测；较新的 v-512.mp4 仍命中缓存。
        await lruService.duration(path.join(LIBRARY_ROOT, 'videos', 'v-512.mp4'));
        expect(lruDurationMock).toHaveBeenCalledTimes(513);
        await lruService.duration(path.join(LIBRARY_ROOT, 'videos', 'v-0.mp4'));
        expect(lruDurationMock).toHaveBeenCalledTimes(514);
    });
});
