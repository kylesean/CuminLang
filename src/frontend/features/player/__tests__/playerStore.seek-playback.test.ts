import { beforeEach, describe, expect, it, vi } from 'vitest';

import { usePlayer } from '@/frontend/features/player/playerStore';
import { getPlaybackClockTime, subscribePlaybackClock } from '@/frontend/features/player/playbackClock';
import { usePlaybackSession } from '@/frontend/features/player/playbackSessionStore';
import type { Sentence } from '@/common/types/SentenceC';

// playerStore 在模块加载时会拉取设置与窗口信息；这里只关心 seek 对播放意图的影响，
// 把外部 IPC 与音频能力全部替身掉，避免测试依赖真实后端。
vi.mock('@/frontend/features/player/playerApi', () => ({
    playerApi: {
        deleteTimestampAdjustmentByKey: vi.fn().mockResolvedValue(undefined),
        updateTimestampAdjustment: vi.fn().mockResolvedValue(undefined),
    },
}));

vi.mock('@/frontend/infrastructure/electron/backendClient', () => ({
    backendClient: { call: vi.fn().mockResolvedValue({}) },
}));

vi.mock('@/frontend/log/simple-logger', () => ({
    getRendererLogger: () => ({ info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

/**
 * 构造两句连续字幕，用于验证导航后的播放态。
 *
 * @returns 供 loadSubtitles 使用的句子数组。
 */
const sentences = (): Sentence[] => ([
    { key: 'h-0', index: 0, fileHash: 'h', text: 'first', start: 0, end: 1 },
    { key: 'h-1', index: 1, fileHash: 'h', text: 'second', start: 1, end: 2 },
] as unknown as Sentence[]);

/** 把播放器摆到「已加载字幕 + 指定播放态 + 第一句」的基线。 */
const arrange = (playing: boolean): void => {
    usePlayer.setState({ playing: false });
    usePlayer.getState().loadSubtitles(sentences());
    usePlayer.setState({ currentSentence: sentences()[0], playing });
};

describe('playerStore seek 与播放意图', () => {
    beforeEach(() => {
        usePlayer.setState({
            playing: false,
            autoPause: false,
            singleRepeat: false,
            shadowing: false,
            hoverRepeat: false,
            sentenceLoop: null,
            playbackRate: 1,
            seekTime: { time: 0 },
        });
    });

    it('暂停中跳到下一句不会起播', () => {
        arrange(false);

        usePlayer.getState().nextSentence();

        expect(usePlayer.getState().playing).toBe(false);
    });

    it('播放中跳到下一句保持播放', () => {
        arrange(true);

        usePlayer.getState().nextSentence();

        expect(usePlayer.getState().playing).toBe(true);
    });

    it('暂停中跳到上一句不会起播', () => {
        arrange(false);
        usePlayer.setState({ currentSentence: sentences()[1] });

        usePlayer.getState().prevSentence();

        expect(usePlayer.getState().playing).toBe(false);
    });

    it('暂停中拖动进度条不会起播', () => {
        arrange(false);

        usePlayer.getState().seekTo({ time: 1.5 });

        expect(usePlayer.getState().playing).toBe(false);
    });

    it('显式 play: true 的 seek 会起播（首次加载定位上次进度）', () => {
        arrange(false);

        usePlayer.getState().seekTo({ time: 1.5, play: true });

        expect(usePlayer.getState().playing).toBe(true);
    });

    it('暂停中点文稿跳句不会起播', () => {
        arrange(false);

        usePlayer.getState().gotoSentence(sentences()[1]);

        expect(usePlayer.getState().playing).toBe(false);
    });

    it('暂停中微调字幕时间不会起播', () => {
        arrange(false);

        usePlayer.getState().adjustCurrentBegin(0.2);

        expect(usePlayer.getState().playing).toBe(false);
    });

    it('用户主动「重复当前句」仍然是播放动作', () => {
        arrange(false);

        usePlayer.getState().repeatCurrent({ loop: false });

        expect(usePlayer.getState().playing).toBe(true);
    });

    it('连续缩短当前句结束时间不会跨过开始时间导致起止互换或负数持久化', () => {
        const shortSentences = [
            { key: 'h-0', index: 0, fileHash: 'h', text: 'short', start: 0.3, end: 0.8, adjustedStart: null, adjustedEnd: null },
        ] as unknown as Sentence[];
        usePlayer.setState({ playing: false });
        usePlayer.getState().loadSubtitles(shortSentences);
        usePlayer.setState({ currentSentence: shortSentences[0], playing: false });
        usePlaybackSession.setState({ subtitlePath: '/tmp/test.srt', srtHash: 'hash' });

        usePlayer.getState().adjustCurrentEnd(-1.0);

        const state = usePlayer.getState();
        const mapped = state.srtTender!.mapSeekTime(state.currentSentence!);
        expect(mapped.start).toBeCloseTo(0.3, 5);
        expect(mapped.end).toBeGreaterThanOrEqual(0.32 - 1e-6);
    });

    it('超短句单句循环在落点处不反复触发 seek（区间下限守卫）', () => {
        // 40ms 的畸形短句：1x 倍速下句末提前量 0.06s 大于句长本身。
        // 无守卫时循环落点（句首）自身满足 reachedLoopEnd，
        // 每个采样周期都会再发一次 seek——约 20 次/秒的忙循环。
        usePlayer.setState({ playing: true, singleRepeat: true });
        const shortSentence: Sentence = {
            key: 's-0', index: 0, fileHash: 's', text: 'Yes.', start: 0, end: 0.04,
            adjustedStart: null, adjustedEnd: null, textZH: '', transGroup: 1,
            translationKey: 's:0', struct: { original: 'Yes.', blocks: [] },
        };
        usePlayer.getState().loadSubtitles([
            shortSentence,
            { key: 's-1', index: 1, fileHash: 's', text: 'rest', start: 0.04, end: 2, adjustedStart: null, adjustedEnd: null },
        ] as unknown as Sentence[]);
        usePlayer.setState({ currentSentence: shortSentence });

        usePlayer.getState().seekTo({ time: 0 });
        const requestIdBefore = usePlayer.getState().seekTime?.requestId;
        usePlayer.getState().resolveSeek(0, requestIdBefore);

        // 守卫生效：落点处不再判定「已到句末」，不产生新的 seek。
        expect(usePlayer.getState().seekTime?.requestId).toBe(requestIdBefore);
    });

    it('过期的 seek 落点被忽略，新一轮落点正常结算', () => {
        arrange(true);

        usePlayer.getState().seekTo({ time: 1.5 });
        const staleId = usePlayer.getState().seekTime?.requestId;
        usePlayer.getState().seekTo({ time: 1.8 });
        const newId = usePlayer.getState().seekTime?.requestId;
        expect(newId).not.toBe(staleId);

        // 上一次 seek 的 seeked 迟到：不得解除新一轮的时间覆盖。
        usePlayer.getState().resolveSeek(1.5, staleId);
        expect(usePlayer.getState().internal.exactPlayTime).not.toBe(1.5);

        usePlayer.getState().resolveSeek(1.8, newId);
        expect(usePlayer.getState().internal.exactPlayTime).toBe(1.8);
    });

    it('pause / seekTo / clearSubtitles 会清理残留的句末微调预览，clearSubtitles 一并清空锁定与在途 seek', () => {
        arrange(true);

        usePlayer.getState().adjustCurrentEnd(0.3);
        expect(usePlayer.getState().internal.tailPreview).not.toBeNull();
        usePlayer.getState().pause();
        expect(usePlayer.getState().internal.tailPreview).toBeNull();

        usePlayer.getState().adjustCurrentEnd(0.2);
        expect(usePlayer.getState().internal.tailPreview).not.toBeNull();
        usePlayer.getState().seekTo({ time: 0.5 });
        expect(usePlayer.getState().internal.tailPreview).toBeNull();

        usePlayer.getState().adjustCurrentEnd(0.2);
        usePlayer.setState({
            internal: {
                ...usePlayer.getState().internal,
                currentLock: { active: true, untilTs: Date.now() + 500, key: 'h-0' },
                onPlaySeekTime: 1.1,
            },
        });
        usePlayer.getState().clearSubtitles();
        expect(usePlayer.getState().internal.tailPreview).toBeNull();
        expect(usePlayer.getState().internal.currentLock).toBeNull();
        expect(usePlayer.getState().internal.onPlaySeekTime).toBeNull();
        expect(usePlayer.getState().internal.seekInFlight).toBe(false);
        expect(usePlayer.getState().internal.timeOverride).toEqual({ active: false, time: 0 });
        expect(usePlayer.getState().internal.exactPlayTime).toBe(0);
        expect(getPlaybackClockTime()).toBe(0);
    });

    it('updateExactPlayTime 不触发无关 usePlayer 订阅者，仅通知 playbackClock 且实时更新 getExactPlayTime', () => {
        const timedSentences = [
            { key: 'h-0', index: 0, fileHash: 'h', text: 'first', start: 0, end: 1, adjustedStart: null, adjustedEnd: null },
            { key: 'h-1', index: 1, fileHash: 'h', text: 'second', start: 1, end: 2, adjustedStart: null, adjustedEnd: null },
        ] as unknown as Sentence[];
        usePlayer.setState({ playing: false });
        usePlayer.getState().loadSubtitles(timedSentences);
        usePlayer.setState({ currentSentence: timedSentences[0], playing: true });

        const storeListener = vi.fn();
        const clockListener = vi.fn();
        const unsubStore = usePlayer.subscribe(storeListener);
        const unsubClock = subscribePlaybackClock(clockListener);
        try {
            usePlayer.getState().updateExactPlayTime(0.42);
            usePlayer.getState().updateExactPlayTime(0.46);

            // 两帧都在同一句内：不触发 Zustand store 订阅扇出
            expect(storeListener).not.toHaveBeenCalled();
            expect(clockListener).toHaveBeenCalledTimes(2);
            expect(usePlayer.getState().getExactPlayTime()).toBe(0.46);
            expect(getPlaybackClockTime()).toBe(0.46);
        } finally {
            unsubStore();
            unsubClock();
        }
    });

    it('adjustCurrentEnd 仅触发一次目标尾部 seek，不再先跳句首造成双重 seek', () => {
        const timedSentences = [
            { key: 'h-0', index: 0, fileHash: 'h', text: 'first', start: 0, end: 1, adjustedStart: null, adjustedEnd: null },
            { key: 'h-1', index: 1, fileHash: 'h', text: 'second', start: 1, end: 2, adjustedStart: null, adjustedEnd: null },
        ] as unknown as Sentence[];
        usePlayer.setState({ playing: false });
        usePlayer.getState().loadSubtitles(timedSentences);
        usePlayer.setState({ currentSentence: timedSentences[0], playing: false });

        const seekEvents: Array<{ time: number; requestId: number | undefined }> = [];
        const unsub = usePlayer.subscribe((state, prev) => {
            if (state.seekTime?.requestId !== prev.seekTime?.requestId) {
                seekEvents.push({ time: state.seekTime.time, requestId: state.seekTime.requestId });
            }
        });
        try {
            usePlayer.getState().adjustCurrentEnd(0.2);

            expect(seekEvents).toHaveLength(1);
            expect(seekEvents[0]?.time).toBeCloseTo(1.15, 5);
        } finally {
            unsub();
        }
    });

    it('singleRepeat 分支在 getByTime 返回空值时安全跳过不抛错', () => {
        arrange(true);
        const origTender = usePlayer.getState().srtTender!;
        const nullableTender = {
            ...origTender,
            mapSeekTime: (s: Sentence) => origTender.mapSeekTime(s),
            getByTime: () => undefined as unknown as Sentence,
        };
        usePlayer.setState({
            singleRepeat: true,
            srtTender: nullableTender as never,
        });

        expect(() => {
            usePlayer.getState().updateExactPlayTime(0.5);
        }).not.toThrow();
    });
});
