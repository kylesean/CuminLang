import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MatchedWord, WordMatchService } from '@/backend/services/WordMatchService';
import { SubtitleVocabularyAnalysisServiceImpl } from '@/backend/services/SubtitleVocabularyAnalysisService';

vi.mock('@/backend/infrastructure/logger', () => ({
    getMainLogger: () => ({ info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

const makeService = (matchMock: ReturnType<typeof vi.fn>): SubtitleVocabularyAnalysisServiceImpl => {
    const wordMatchService = {
        getVocabularyRevision: vi.fn().mockReturnValue(1),
        matchWordsInTexts: matchMock,
    } as unknown as WordMatchService;
    return new SubtitleVocabularyAnalysisServiceImpl(wordMatchService);
};

/** 等待若干微任务，让 chunk0 的匹配与落缓存完成。 */
const flushMicrotasks = async (): Promise<void> => {
    for (let i = 0; i < 5; i += 1) {
        await Promise.resolve();
    }
};

/**
 * 回归背景：detectClipStatus 的轮询补跑用 isRunning 判定，而 isRunning 读
 * getStatus().status === 'analyzing'——被其它字幕取代的分析（有分块但已让位）
 * getStatus 仍返回 analyzing，补跑分支永不触发，状态永久卡在"分析中 99%"。
 * 现在 isRunning 走 isActive（是否挂 activeAnalysis）。
 */
describe('字幕生词分析：被取代任务的活跃判定', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
    });

    it('被取代后（有部分分块）getStatus 仍 analyzing，但 isActive 为 false', async () => {
        let releaseChunk1: () => void = () => {};
        const chunk1Gate = new Promise<MatchedWord[][]>((resolve) => {
            releaseChunk1 = () => resolve([]);
        });
        const matchMock = vi.fn()
            .mockResolvedValueOnce(new Array(50).fill([]))
            .mockImplementationOnce(() => chunk1Gate)
            .mockResolvedValue([]);
        const service = makeService(matchMock);

        const first = service.analyze('hash-A', new Array(100).fill('line'));
        await flushMicrotasks();
        expect(service.isActive('hash-A')).toBe(true);

        // 第二份字幕让第一份让位（analyze 同步登记 activeAnalysis，立即可断言）
        const second = service.analyze('hash-B', ['another']);
        expect(service.isActive('hash-B')).toBe(true);
        expect(service.isActive('hash-A')).toBe(false);

        // 释放挂起的 chunk1，A 的 run 在 assertCurrent 处中止
        releaseChunk1();
        await Promise.allSettled([first, second]);

        // 旧 isRunning 判定（status==='analyzing'）曾误把让位态标成 analyzing，现显式区分 paused
        expect(service.getStatus('hash-A').status).toBe('paused');
        expect(service.getStatus('hash-A').progress).toBe(50);

        // 续跑 hash-A 时保留已完成分块进度，不回退到 0%
        let releaseResumeChunk: (() => void) | undefined;
        matchMock.mockImplementationOnce(
            () => new Promise<MatchedWord[][]>((resolve) => {
                releaseResumeChunk = () => resolve([]);
            }),
        );
        const resumed = service.analyze('hash-A', new Array(100).fill('line'));
        expect(service.getStatus('hash-A').status).toBe('analyzing');
        expect(service.getStatus('hash-A').progress).toBe(50);
        await vi.waitFor(() => expect(releaseResumeChunk).toBeTypeOf('function'));
        releaseResumeChunk?.();
        await resumed;
    });

    it('invalidate 时联动通知下游监听器清理派生缓存，监听器重入 invalidate 不会无限递归', () => {
        const service = makeService(vi.fn().mockResolvedValue([]));
        const listener = vi.fn(() => {
            service.invalidate();
        });
        service.onInvalidate(listener);
        expect(() => service.invalidate()).not.toThrow();
        expect(listener).toHaveBeenCalledTimes(1);
    });

    it('初始状态与完成态的 isActive 均为 false', async () => {
        const service = makeService(vi.fn().mockResolvedValue([]));

        expect(service.isActive('hash-A')).toBe(false);

        const run = service.analyze('hash-A', ['hello world']);
        await run;
        expect(service.isActive('hash-A')).toBe(false);
        expect(service.getStatus('hash-A').status).toBe('completed');
    });

    it('同字幕并发调用时，后接入调用方能收到进度且首位取消不会误杀首位之后的订阅者', async () => {
        let releaseChunk0!: () => void;
        const matchMock = vi.fn().mockImplementation(
            () => new Promise<MatchedWord[][]>((resolve) => {
                releaseChunk0 = () => resolve([[]]);
            }),
        );
        const service = makeService(matchMock);

        let caller1Active = true;
        const caller1Progress: number[] = [];
        const caller2Progress: number[] = [];

        const p1 = service.analyze('hash-shared', ['one line'], (p) => { caller1Progress.push(p); }, () => caller1Active);
        const p2 = service.analyze('hash-shared', ['one line'], (p) => { caller2Progress.push(p); }, () => true);
        await flushMicrotasks();

        // 首位调用方随后失效（如组件卸载），第二位仍活跃
        caller1Active = false;
        releaseChunk0();

        await expect(p1).rejects.toThrow('SUBTITLE_VOCABULARY_ANALYSIS_CANCELLED');
        const res2 = await p2;
        expect(res2.fileHash).toBe('hash-shared');
        expect(caller2Progress).toContain(100);
    });

    it('states 缓存上限 16，超出时按 LRU 淘汰最久未用字幕状态且刷新访问可保活', async () => {
        const matchMock = vi.fn().mockResolvedValue([[]]);
        const service = makeService(matchMock);

        for (let i = 0; i < 16; i++) {
            await service.analyze(`hash-${i}`, ['hello']);
        }
        expect(matchMock).toHaveBeenCalledTimes(16);

        // 命中 hash-0 刷新其 LRU 顺序，使其不再是最旧条目。
        await service.analyze('hash-0', ['hello']);
        expect(matchMock).toHaveBeenCalledTimes(16);

        // 插入第 17 条时应淘汰真正最久未访问的 hash-1，而非被刷新过的 hash-0。
        await service.analyze('hash-16', ['hello']);
        expect(service.getStatus('hash-0').status).toBe('completed');
        expect(service.getStatus('hash-1').status).toBe('idle');
        expect(service.getStatus('hash-16').status).toBe('completed');
    });
});
