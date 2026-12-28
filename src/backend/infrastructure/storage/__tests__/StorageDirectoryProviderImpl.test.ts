import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const settingListeners = new Map<string, Set<() => void>>();

vi.mock('electron', () => ({
    app: {
        isPackaged: false,
        getPath: () => path.join(os.tmpdir(), 'cl-storage-provider-documents'),
        getVersion: () => '1.0.0',
    },
    dialog: {
        showOpenDialog: vi.fn(async () => ({ canceled: true, filePaths: [] })),
    },
}));

vi.mock('@/backend/infrastructure/settings/store', () => ({
    subscribeSettingChange: (key: string, callback: () => void) => {
        let listeners = settingListeners.get(key);
        if (!listeners) {
            listeners = new Set();
            settingListeners.set(key, listeners);
        }
        listeners.add(callback);
        return () => {
            listeners?.delete(callback);
        };
    },
}));

import StorageDirectoryProviderImpl from '@/backend/infrastructure/storage/StorageDirectoryProviderImpl';
import { StorageDirectoryTarget } from '@/backend/services/gateways/storage/StorageDirectoryProvider';
import type { SettingsStore } from '@/backend/services/gateways/SettingsStore';

describe('StorageDirectoryProviderImpl', () => {
    const tempDirs: string[] = [];
    const providers: StorageDirectoryProviderImpl[] = [];

    afterEach(() => {
        vi.restoreAllMocks();
        settingListeners.clear();
        while (providers.length > 0) {
            providers.pop()?.dispose();
        }
        while (tempDirs.length > 0) {
            fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
        }
    });

    const createTempDir = (prefix: string): string => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
        tempDirs.push(dir);
        return dir;
    };

    it('缓存已验证的 libraryRoot 与 target 路径，避免重复触发 stat/access/mkdir', async () => {
        const rootDir = createTempDir('cl-storage-cache-');
        const settingsStore: SettingsStore = {
            get: vi.fn(() => rootDir),
            set: vi.fn(() => true),
        };
        const provider = new StorageDirectoryProviderImpl(settingsStore);
        providers.push(provider);

        const statSpy = vi.spyOn(fsPromises, 'stat');
        const accessSpy = vi.spyOn(fsPromises, 'access');
        const mkdirSpy = vi.spyOn(fsPromises, 'mkdir');

        const firstRoot = await provider.provideDirectory(StorageDirectoryTarget.LIBRARY_ROOT);
        const firstVideos = await provider.provideDirectory(StorageDirectoryTarget.VIDEOS);
        const callsAfterWarmup = {
            stat: statSpy.mock.calls.length,
            access: accessSpy.mock.calls.length,
            mkdir: mkdirSpy.mock.calls.length,
        };

        // 第二次及后续调用命中缓存，不再产生任何文件系统 syscall。
        expect(await provider.provideDirectory(StorageDirectoryTarget.LIBRARY_ROOT)).toBe(firstRoot);
        expect(await provider.provideDirectory(StorageDirectoryTarget.VIDEOS)).toBe(firstVideos);
        expect(statSpy.mock.calls.length).toBe(callsAfterWarmup.stat);
        expect(accessSpy.mock.calls.length).toBe(callsAfterWarmup.access);
        expect(mkdirSpy.mock.calls.length).toBe(callsAfterWarmup.mkdir);
    });

    it('storage.path 变更或设置订阅触发时自动失效缓存并重检新目录', async () => {
        const rootA = createTempDir('cl-storage-a-');
        const rootB = createTempDir('cl-storage-b-');
        let currentRoot = rootA;
        const settingsStore: SettingsStore = {
            get: vi.fn(() => currentRoot),
            set: vi.fn(() => true),
        };
        const provider = new StorageDirectoryProviderImpl(settingsStore);
        providers.push(provider);

        const resolvedA = await provider.provideDirectory(StorageDirectoryTarget.VIDEOS);
        expect(path.dirname(resolvedA)).toContain(path.basename(rootA));

        // 切换路径并通知订阅回调。
        currentRoot = rootB;
        settingListeners.get('storage.path')?.forEach((cb) => cb());

        const resolvedB = await provider.provideDirectory(StorageDirectoryTarget.VIDEOS);
        expect(resolvedB).not.toBe(resolvedA);
        expect(path.dirname(resolvedB)).toContain(path.basename(rootB));
        expect(fs.existsSync(resolvedB)).toBe(true);
    });

    it('路径指向普通文件（not_directory）时持续拒绝且不污染缓存', async () => {
        const tempDir = createTempDir('cl-storage-invalid-');
        const fileAsRoot = path.join(tempDir, 'not-a-dir-dev');
        fs.writeFileSync(fileAsRoot, 'content', 'utf8');

        const settingsStore: SettingsStore = {
            get: vi.fn(() => fileAsRoot),
            set: vi.fn(() => true),
        };
        const provider = new StorageDirectoryProviderImpl(settingsStore);
        providers.push(provider);

        await expect(provider.provideDirectory(StorageDirectoryTarget.LIBRARY_ROOT)).rejects.toThrow();
        await expect(provider.provideDirectory(StorageDirectoryTarget.LIBRARY_ROOT)).rejects.toThrow();
    });
});
