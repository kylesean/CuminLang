import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Sentence } from '@/common/types/SentenceC';
import { usePlayer } from '@/frontend/features/player/playerStore';
import { PRACTICE_CLIP_TAIL_SECONDS } from '@/frontend/features/player/lib/practice-clip-range';
import { usePlaybackSession } from '@/frontend/features/player/playbackSessionStore';
import { useSentenceFrictionStore } from '@/frontend/features/player/sentenceFrictionStore';
import useSetting from '@/frontend/features/settings/settingsStore';
import {
    isContextualHintDismissed,
    PLAYER_LISTENING_SHORTCUTS_HINT_ID,
} from '@/frontend/components/shared/ContextualHintStrip';

vi.mock('@/frontend/features/player/playerApi', () => ({
    playerApi: {
        deleteTimestampAdjustmentByKey: vi.fn().mockResolvedValue(undefined),
    },
}));

vi.mock('@/frontend/infrastructure/electron/backendClient', () => ({
    backendClient: { call: vi.fn().mockResolvedValue({}) },
}));

vi.mock('@/frontend/log/simple-logger', () => ({
    getRendererLogger: () => ({ info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

const makeSentence = (index: number, start: number, end: number): Sentence => ({
    fileHash: 'hash-clip',
    index,
    start,
    end,
    adjustedStart: null,
    adjustedEnd: null,
    text: `Sentence ${index}`,
    textZH: '',
    key: `hash-clip-${index}`,
    transGroup: 1,
    translationKey: `hash-clip:${index}`,
    struct: { original: `Sentence ${index}`, blocks: [] },
});

describe('playerStore 练习受控区间试听 playPracticeClip', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        usePlayer.getState().setSource('file:///test.mp4');
        usePlayer.getState().loadSubtitles([
            makeSentence(0, 1, 3),
            makeSentence(1, 3.5, 6),
        ]);
        usePlayer.setState({ playbackRate: 1.0 });
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('播放越过句末时自动停在区间终点、不切到下一句，并恢复暂存倍速与触发回调', () => {
        const s0 = usePlayer.getState().sentences[0];
        const onEnded = vi.fn();

        usePlayer.getState().playPracticeClip({ start: 1, end: 3 }, s0, {
            rate: 0.75,
            onEnded,
        });
        expect(usePlayer.getState().playing).toBe(true);
        expect(usePlayer.getState().playbackRate).toBe(0.75);
        expect(usePlayer.getState().currentSentence?.index).toBe(0);

        // seek 落地：媒体真正到达片段起点后才允许按句尾截停
        usePlayer.getState().resolveSeek(1.0);

        // 先模拟一帧仍在 2.2s（进入片段区间，标记 settled）
        usePlayer.getState().updateExactPlayTime(2.2);
        vi.runAllTimers();
        expect(usePlayer.getState().playing).toBe(true);

        // 下一帧超过「句尾 + 留白」：立刻停播、高亮锁回第 0 句、倍速复原 1.0x
        // 留白是练习片段的固有语义（完整句子不能被切尾音），见 practice-clip-range。
        usePlayer.getState().updateExactPlayTime(3.05 + PRACTICE_CLIP_TAIL_SECONDS + 0.01);
        vi.runAllTimers();

        expect(usePlayer.getState().playing).toBe(false);
        expect(usePlayer.getState().currentSentence?.index).toBe(0);
        expect(usePlayer.getState().playbackRate).toBe(1.0);
        expect(onEnded).toHaveBeenCalledTimes(1);
    });

    it('未先进入目标区间的旧播放时间不会误触发提前截停', () => {
        const s0 = usePlayer.getState().sentences[0];
        const onEnded = vi.fn();

        // 假设视频原本停在第 2 句 5.2s
        usePlayer.getState().updateExactPlayTime(5.2);
        usePlayer.getState().playPracticeClip({ start: 1, end: 3 }, s0, { onEnded });

        // 异步 seek 尚未落地前收到的 5.2s 旧帧不应立刻截停
        usePlayer.getState().updateExactPlayTime(5.2);
        vi.runOnlyPendingTimers();
        expect(usePlayer.getState().playing).toBe(true);
        expect(onEnded).not.toHaveBeenCalled();

        // seek 落地进入片段后再到达句尾才正常停下
        usePlayer.getState().resolveSeek(1.05);
        usePlayer.getState().updateExactPlayTime(1.1);
        vi.runOnlyPendingTimers();
        usePlayer.getState().updateExactPlayTime(3.02 + PRACTICE_CLIP_TAIL_SECONDS + 0.01);
        vi.runOnlyPendingTimers();
        expect(usePlayer.getState().playing).toBe(false);
        expect(onEnded).toHaveBeenCalledTimes(1);
    });

    it('pause / setSource 中断受控片段试听时回调 onAbort 且恢复原倍速', () => {
        const s0 = usePlayer.getState().sentences[0];
        const onEnded = vi.fn();
        const onAbort = vi.fn();

        usePlayer.getState().playPracticeClip({ start: 1, end: 3 }, s0, {
            rate: 0.75,
            onEnded,
            onAbort,
        });
        expect(usePlayer.getState().playbackRate).toBe(0.75);

        usePlayer.getState().pause();

        expect(onAbort).toHaveBeenCalledTimes(1);
        expect(onEnded).not.toHaveBeenCalled();
        expect(usePlayer.getState().playbackRate).toBe(1.0);

        const onAbortOnSwitch = vi.fn();
        usePlayer.getState().playPracticeClip({ start: 1, end: 3 }, s0, {
            rate: 0.75,
            onAbort: onAbortOnSwitch,
        });
        usePlayer.getState().setSource('file:///next.mp4');

        expect(onAbortOnSwitch).toHaveBeenCalledTimes(1);
        expect(usePlayer.getState().playbackRate).toBe(1.0);
    });
});

describe('playerStore 慢速回弹 slowReplayCurrent 与隐式卡壳信号采集', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        window.localStorage.clear();
        useSentenceFrictionStore.getState().clear();
        usePlaybackSession.setState({ videoId: 'vid-slow', srtHash: 'hash-clip' });
        useSetting.setState({ values: new Map([['player.slowReplayRate', '0.75']]) });
        usePlayer.getState().setSource('file:///slow.mp4');
        usePlayer.getState().loadSubtitles([
            { ...makeSentence(0, 1, 3), text: 'Sentence zero.' },
            { ...makeSentence(1, 3.5, 6), text: 'Sentence one.' },
        ]);
        usePlayer.setState({ playbackRate: 1.25, currentSentence: usePlayer.getState().sentences[0] });
    });

    afterEach(() => {
        useSentenceFrictionStore.getState().clear();
        window.localStorage.clear();
        vi.useRealTimers();
    });

    it('慢速回弹按设置倍速从句首播放，同步切换 slowReplayActive、永久静音首次提示，并在句末自动恢复', () => {
        expect(usePlayer.getState().slowReplayActive).toBe(false);
        expect(isContextualHintDismissed(PLAYER_LISTENING_SHORTCUTS_HINT_ID)).toBe(false);

        usePlayer.getState().slowReplayCurrent();
        expect(usePlayer.getState().playing).toBe(true);
        expect(usePlayer.getState().playbackRate).toBe(0.75);
        expect(usePlayer.getState().slowReplayActive).toBe(true);
        expect(usePlayer.getState().seekTime.time).toBe(1);
        expect(isContextualHintDismissed(PLAYER_LISTENING_SHORTCUTS_HINT_ID)).toBe(true);

        // 连按不覆盖原倍速 1.25
        usePlayer.getState().slowReplayCurrent();
        expect(usePlayer.getState().playbackRate).toBe(0.75);
        expect(usePlayer.getState().slowReplayActive).toBe(true);

        usePlayer.getState().resolveSeek(1.0);
        usePlayer.getState().updateExactPlayTime(2.0);
        expect(usePlayer.getState().playbackRate).toBe(0.75);
        expect(usePlayer.getState().slowReplayActive).toBe(true);

        // 到达句末 3.0s：恢复 1.25x、关闭 slowReplayActive 且保持 playing = true
        usePlayer.getState().updateExactPlayTime(3.05);
        expect(usePlayer.getState().playbackRate).toBe(1.25);
        expect(usePlayer.getState().slowReplayActive).toBe(false);
        expect(usePlayer.getState().playing).toBe(true);

        // 向 sentenceFrictionStore 记录了 2 次慢速回放信号
        const entry = useSentenceFrictionStore.getState().entries['hash-clip-0'];
        expect(entry?.slowPlayCount).toBe(2);
    });

    it('慢速回弹中途手动改倍速或暂停会清理自动恢复钩子并复位 slowReplayActive', () => {
        usePlayer.getState().slowReplayCurrent();
        expect(usePlayer.getState().playbackRate).toBe(0.75);
        expect(usePlayer.getState().slowReplayActive).toBe(true);

        usePlayer.getState().resolveSeek(1.0);
        usePlayer.getState().setPlaybackRate(1.5);
        expect(usePlayer.getState().playbackRate).toBe(1.5);
        expect(usePlayer.getState().slowReplayActive).toBe(false);

        usePlayer.getState().updateExactPlayTime(3.1);
        expect(usePlayer.getState().playbackRate).toBe(1.5);

        usePlayer.getState().slowReplayCurrent();
        expect(usePlayer.getState().slowReplayActive).toBe(true);
        usePlayer.getState().pause();
        expect(usePlayer.getState().slowReplayActive).toBe(false);
    });

    it('repeatCurrent(play!==false) 与降速播放均写入隐式卡壳信号，repeatCurrent(play:false) 不计入', () => {
        usePlayer.getState().repeatCurrent({ loop: false, play: false });
        expect(useSentenceFrictionStore.getState().entries['hash-clip-0']).toBeUndefined();

        usePlayer.getState().repeatCurrent({ loop: false, play: true });
        usePlayer.getState().setPlaybackRate(0.8);

        const entry = useSentenceFrictionStore.getState().entries['hash-clip-0'];
        expect(entry?.replayCount).toBe(1);
        expect(entry?.slowPlayCount).toBe(1);
        expect(entry?.score).toBe(3);
    });
});
