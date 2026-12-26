import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/backend/infrastructure/logger', () => ({
    getMainLogger: () => ({ info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

import type CacheService from '@/backend/services/CacheService';
import type MediaPathRegistry from '@/backend/services/MediaPathRegistry';
import type SrtTimeAdjustService from '@/backend/services/SrtTimeAdjustService';
import type SubtitleAssetMigrationService from '@/backend/services/SubtitleAssetMigrationService';
import { SubtitleServiceImpl } from '@/backend/services/SubtitleService';
import type { SubtitleVocabularyAnalysisService } from '@/backend/services/SubtitleVocabularyAnalysisService';
import type FileSystemGateway from '@/backend/services/gateways/storage/FileSystemGateway';
import type RendererGateway from '@/backend/services/gateways/renderer/RendererGateway';
import type StorageDirectoryProvider from '@/backend/services/gateways/storage/StorageDirectoryProvider';
import { ObjUtil } from '@/backend/utils/ObjUtil';

function createHarness(initialFiles: Record<string, string>, options?: { withRendererGateway?: boolean }) {
    const files = new Map<string, string>(
        Object.entries(initialFiles).map(([k, v]) => [path.normalize(k), v]),
    );
    const cache = new Map<string, unknown>();

    const srtTimeAdjustService = {
        getByHash: vi.fn(async () => []),
    } as unknown as SrtTimeAdjustService;

    const cacheService = {
        get: vi.fn((ns: string, key: string) => cache.get(`${ns}:${key}`) ?? null),
        set: vi.fn((ns: string, key: string, val: unknown) => {
            cache.set(`${ns}:${key}`, val);
        }),
    } as unknown as CacheService;

    const vocabularyAnalysisService = {
        analyze: vi.fn(),
        cancelActive: vi.fn(),
        invalidate: vi.fn(),
    } as unknown as SubtitleVocabularyAnalysisService;

    const storageDirectoryProvider = {
        ensurePathAccessPermissionIfExists: vi.fn(async () => undefined),
    } as unknown as StorageDirectoryProvider;

    const fileSystemGateway = {
        fileExists: vi.fn(async (target: string) => files.has(path.normalize(target))),
        readTextFile: vi.fn(async (target: string) => {
            const content = files.get(path.normalize(target));
            if (content === undefined) {
                throw new Error(`Missing file: ${target}`);
            }
            return content;
        }),
        writeTextFile: vi.fn(async (target: string, content: string) => {
            files.set(path.normalize(target), content);
        }),
        removeFileIfExists: vi.fn(async (target: string) => {
            files.delete(path.normalize(target));
        }),
    } as unknown as FileSystemGateway;

    const mediaPathRegistry = {
        allowFile: vi.fn(),
    } as unknown as MediaPathRegistry;

    const migrateTrackAssets = vi.fn(async () => ({
        savedSentencesMoved: 1,
        studyNotesMoved: 1,
        practiceRecordsMoved: 0,
        savedSentencesSkipped: 0,
        studyNotesSkipped: 0,
        practiceRecordsSkipped: 0,
        unmatchedCount: 0,
    }));
    const assetMigrationService = { migrateTrackAssets } as unknown as SubtitleAssetMigrationService;
    const fireAndForget = vi.fn();
    const rendererGateway = options?.withRendererGateway === false
        ? undefined
        : ({ fireAndForget, call: vi.fn() } as unknown as RendererGateway);

    const service = new SubtitleServiceImpl(
        srtTimeAdjustService,
        cacheService,
        vocabularyAnalysisService,
        storageDirectoryProvider,
        fileSystemGateway,
        mediaPathRegistry,
        assetMigrationService,
        rendererGateway,
    );

    return { service, files, migrateTrackAssets, fireAndForget };
}

describe('SubtitleService.saveEditedTrack', () => {
    const originalL1 = [
        '1',
        '00:00:01,000 --> 00:00:03,000',
        'Hello world today.',
        '',
    ].join('\n');

    it('writes L3 .edited.srt preserving exact lines, migrates learning assets, and tokenizes words', async () => {
        const videoPath = '/media/talk.mp4';
        const sourcePath = '/media/talk.en.srt';
        const editedPath = '/media/talk.edited.srt';
        const harness = createHarness({ [sourcePath]: originalL1 });

        const saved = await harness.service.saveEditedTrack({
            videoPath,
            sourceSubtitlePath: sourcePath,
            oldFileHash: ObjUtil.hash(originalL1),
            lines: [
                { start: 1, end: 2, contentEn: 'Hello', contentZh: '你好' },
                { start: 2, end: 3, contentEn: 'world today.' },
            ],
        });

        expect(saved.filePath).toBe(path.normalize(editedPath));
        expect(saved.sentences.map((s) => s.text)).toEqual(['Hello', 'world today.']);
        expect(saved.sentences[0].struct.blocks.length).toBeGreaterThan(0);

        const persistedContent = harness.files.get(path.normalize(editedPath))!;
        expect(persistedContent).toContain('Hello');
        expect(persistedContent).toContain('world today.');

        expect(harness.migrateTrackAssets).toHaveBeenCalledWith(expect.objectContaining({
            oldFileHash: ObjUtil.hash(originalL1),
            newFileHash: saved.fileHash,
            oldSentences: [expect.objectContaining({ contentEn: 'Hello world today.' })],
            newSentences: [
                expect.objectContaining({ contentEn: 'Hello' }),
                expect.objectContaining({ contentEn: 'world today.' }),
            ],
        }));
    });

    it('snapshots previous .edited.srt before overwriting so repeated edits still migrate assets cleanly', async () => {
        const editedPath = '/media/talk.edited.srt';
        const v1Content = [
            '1',
            '00:00:01,000 --> 00:00:03,000',
            'First edited sentence.',
            '',
        ].join('\n');
        const harness = createHarness({ [editedPath]: v1Content });

        const saved = await harness.service.saveEditedTrack({
            videoPath: '/media/talk.mp4',
            sourceSubtitlePath: editedPath,
            lines: [
                { start: 1, end: 3, contentEn: 'Second edited sentence.' },
            ],
        });

        expect(saved.fileHash).not.toBe(ObjUtil.hash(v1Content));
        expect(harness.migrateTrackAssets).toHaveBeenCalledWith(expect.objectContaining({
            oldFileHash: ObjUtil.hash(v1Content),
            newFileHash: saved.fileHash,
            oldSentences: [expect.objectContaining({ contentEn: 'First edited sentence.' })],
            newSentences: [expect.objectContaining({ contentEn: 'Second edited sentence.' })],
        }));
    });

    it('emits warning toast when asset migration fails or skips unmatched records, and degrades safely without rendererGateway', async () => {
        const sourcePath = '/media/talk.en.srt';
        const harness = createHarness({ [sourcePath]: originalL1 });
        harness.migrateTrackAssets.mockRejectedValueOnce(new Error('db write failed'));

        await harness.service.saveEditedTrack({
            videoPath: '/media/talk.mp4',
            sourceSubtitlePath: sourcePath,
            oldFileHash: ObjUtil.hash(originalL1),
            lines: [{ start: 1, end: 3, contentEn: 'Rewritten line.' }],
        });

        expect(harness.fireAndForget).toHaveBeenCalledWith('ui/show-toast', expect.objectContaining({
            variant: 'warning',
            title: expect.stringContaining('迁移失败'),
        }));

        harness.fireAndForget.mockClear();
        harness.migrateTrackAssets.mockResolvedValueOnce({
            savedSentencesMoved: 0,
            studyNotesMoved: 0,
            practiceRecordsMoved: 0,
            savedSentencesSkipped: 1,
            studyNotesSkipped: 0,
            practiceRecordsSkipped: 1,
            unmatchedCount: 2,
        });

        await harness.service.saveEditedTrack({
            videoPath: '/media/talk.mp4',
            sourceSubtitlePath: sourcePath,
            oldFileHash: ObjUtil.hash(originalL1),
            lines: [{ start: 1, end: 3, contentEn: 'Completely different line.' }],
        });

        expect(harness.fireAndForget).toHaveBeenCalledWith('ui/show-toast', expect.objectContaining({
            variant: 'warning',
            message: expect.stringContaining('2'),
        }));

        // 无 rendererGateway 时安全降级，不抛异常
        const noGatewayHarness = createHarness({ [sourcePath]: originalL1 }, { withRendererGateway: false });
        noGatewayHarness.migrateTrackAssets.mockRejectedValueOnce(new Error('db write failed'));
        await expect(noGatewayHarness.service.saveEditedTrack({
            videoPath: '/media/talk.mp4',
            sourceSubtitlePath: sourcePath,
            oldFileHash: ObjUtil.hash(originalL1),
            lines: [{ start: 1, end: 3, contentEn: 'Another line.' }],
        })).resolves.toBeDefined();
    });
});

describe('SubtitleService.discardEditedTrack', () => {
    const localL2 = [
        '1',
        '00:00:01,000 --> 00:00:03,000',
        'Local recognized line.',
        '',
    ].join('\n');
    const editedL3 = [
        '1',
        '00:00:01,000 --> 00:00:03,000',
        'Mistaken edited line.',
        '',
    ].join('\n');

    it('restores baseline .local.srt, migrates learning assets back, and deletes .edited.srt', async () => {
        const videoPath = '/media/talk.mp4';
        const localPath = '/media/talk.local.srt';
        const editedPath = '/media/talk.edited.srt';
        const harness = createHarness({
            [localPath]: localL2,
            [editedPath]: editedL3,
        });

        const restored = await harness.service.discardEditedTrack({
            videoPath,
            editedSubtitlePath: editedPath,
            targetSubtitlePath: localPath,
            currentFileHash: ObjUtil.hash(editedL3),
        });

        expect(restored.filePath).toBe(path.normalize(localPath));
        expect(restored.fileHash).toBe(ObjUtil.hash(localL2));
        expect(restored.sentences.map((s) => s.text)).toEqual(['Local recognized line.']);
        expect(harness.files.has(path.normalize(editedPath))).toBe(false);
        expect(harness.files.has(path.normalize(localPath))).toBe(true);
        expect(harness.migrateTrackAssets).toHaveBeenCalledWith(expect.objectContaining({
            oldFileHash: ObjUtil.hash(editedL3),
            newFileHash: ObjUtil.hash(localL2),
            oldSentences: [expect.objectContaining({ contentEn: 'Mistaken edited line.' })],
            newSentences: [expect.objectContaining({ contentEn: 'Local recognized line.' })],
        }));
    });

    it('does not delete .edited.srt when target baseline track is missing or points to .edited.srt', async () => {
        const editedPath = '/media/talk.edited.srt';
        const harness = createHarness({ [editedPath]: editedL3 });

        await expect(harness.service.discardEditedTrack({
            videoPath: '/media/talk.mp4',
            editedSubtitlePath: editedPath,
            targetSubtitlePath: '/media/talk.local.srt',
        })).rejects.toThrow();

        await expect(harness.service.discardEditedTrack({
            videoPath: '/media/talk.mp4',
            editedSubtitlePath: editedPath,
            targetSubtitlePath: editedPath,
        })).rejects.toThrow();

        expect(harness.files.has(path.normalize(editedPath))).toBe(true);
        expect(harness.migrateTrackAssets).not.toHaveBeenCalled();
    });

    it('preserves .edited.srt when asset migration fails and rejects out-of-scope paths', async () => {
        const videoPath = '/media/talk.mp4';
        const localPath = '/media/talk.local.srt';
        const editedPath = '/media/talk.edited.srt';
        const harness = createHarness({
            [localPath]: localL2,
            [editedPath]: editedL3,
            '/other/secret.srt': localL2,
        });
        harness.migrateTrackAssets.mockRejectedValueOnce(new Error('db busy'));

        await expect(harness.service.discardEditedTrack({
            videoPath,
            targetSubtitlePath: localPath,
            currentFileHash: ObjUtil.hash(editedL3),
        })).rejects.toThrow('db busy');
        expect(harness.files.has(path.normalize(editedPath))).toBe(true);

        await expect(harness.service.discardEditedTrack({
            videoPath,
            targetSubtitlePath: '/other/secret.srt',
        })).rejects.toThrow('目标恢复轨不在授权路径范围内');
    });
});
