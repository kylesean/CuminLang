import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { computeResumeTime } from '@/frontend/features/player/lib/playerResume';
import { usePlayerBridge } from '@/frontend/features/player/hooks/usePlayerBridge';
import { usePlaybackSession } from '@/frontend/features/player/playbackSessionStore';
import { usePlayer } from '@/frontend/features/player/playerStore';
import useSetting from '@/frontend/features/settings/settingsStore';
import { useRecapPromptStore } from '@/frontend/features/player/components/learning-toolbar/recapPromptStore';
import { buildLearningSessionKey } from '@/frontend/features/player/learningSessionStore';
import { useSentenceFrictionStore } from '@/frontend/features/player/sentenceFrictionStore';

vi.mock('@/frontend/features/player/playerApi', () => ({
    playerApi: {
        parseSubtitleToSentences: vi.fn().mockResolvedValue(null),
        matchSubtitleVocabulary: vi.fn().mockResolvedValue({ cancelled: true }),
        updateProgress: vi.fn().mockResolvedValue(undefined),
        getPlayerDetail: vi.fn().mockResolvedValue(null),
        getNextVideo: vi.fn().mockResolvedValue(null),
    },
}));

describe('computeResumeTime', () => {
    it('returns 0 for no progress', () => {
        expect(computeResumeTime({ progress: 0, duration: 100 })).toBe(0);
    });

    it('keeps progress when not near end', () => {
        expect(computeResumeTime({ progress: 50, duration: 100 })).toBe(50);
    });

    it('resets to 0 when progress is near end', () => {
        expect(computeResumeTime({ progress: 98, duration: 100 })).toBe(0);
        expect(computeResumeTime({ progress: 100, duration: 100 })).toBe(0);
    });

    it('resets to 0 for short media near end', () => {
        expect(computeResumeTime({ progress: 19, duration: 20 })).toBe(0);
    });

    it('handles invalid numbers safely', () => {
        expect(computeResumeTime({ progress: NaN, duration: 100 })).toBe(0);
        expect(computeResumeTime({ progress: 20, duration: NaN })).toBe(20);
    });
});

describe('usePlayerBridge 片尾 90% 轻战报触发与去重', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        useRecapPromptStore.setState({ promptKey: null, promptedKeys: {}, recapOpen: false });
        useSentenceFrictionStore.getState().clear();
        usePlaybackSession.setState({
            videoId: 'v-90',
            videoPath: '/tmp/v-90.mp4',
            subtitlePath: '',
            srtHash: 'h-90',
            subtitleSessionId: null,
            videoLoaded: true,
            preloadedHash: 'h-90',
        });
        usePlayer.setState({
            duration: 100,
            playing: true,
            sentences: [{
                fileHash: 'h-90',
                index: 0,
                start: 0,
                end: 5,
                adjustedStart: null,
                adjustedEnd: null,
                text: 'Sample line.',
                textZH: '',
                key: 'h-90-0',
                transGroup: 1,
                translationKey: 'h-90:0',
                struct: { original: 'Sample line.', blocks: [] },
            }],
            internal: { ...usePlayer.getState().internal, exactPlayTime: 50 },
        });
        useSetting.setState({ values: new Map([['learning.endRecapMode', 'banner']]) });
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('从 <90% 跨过 >=90% 且模式为 banner 时请求一次轻战报横幅，后续 ended 不重复弹出', () => {
        const navigate = vi.fn();
        const { unmount } = renderHook(() => usePlayerBridge(navigate));
        const sessionKey = buildLearningSessionKey('v-90', 'h-90');

        // 模拟媒体 metadata 就绪后从 50% (< 90%) 开始播放
        usePlayer.getState().setDuration(100);
        usePlayer.getState().internal.exactPlayTime = 50;
        act(() => {
            vi.advanceTimersByTime(1000);
        });
        expect(useRecapPromptStore.getState().promptKey).toBeNull();

        // 推进播放到 91% 并走下一秒 tick
        usePlayer.getState().internal.exactPlayTime = 91;
        act(() => {
            vi.advanceTimersByTime(1000);
        });

        expect(useRecapPromptStore.getState().promptKey).toBe(sessionKey);

        // 用户关闭横幅后，即使视频 ended 再次 requestPrompt 也不会重复弹出
        useRecapPromptStore.getState().dismiss();
        useRecapPromptStore.getState().requestPrompt(sessionKey);
        expect(useRecapPromptStore.getState().promptKey).toBeNull();

        unmount();
    });

    it('一打开就从 95% 续播（未经历 <90%）时不误弹轻战报', () => {
        const { unmount } = renderHook(() => usePlayerBridge(vi.fn()));
        usePlayer.getState().setDuration(100);
        usePlayer.getState().internal.exactPlayTime = 95;
        act(() => {
            vi.advanceTimersByTime(3000);
        });

        expect(useRecapPromptStore.getState().promptKey).toBeNull();
        expect(useRecapPromptStore.getState().recapOpen).toBe(false);
        unmount();
    });

    it('模式为 auto 时跨过 90% 直接打开 LearningRecapDialog 且不留横幅', () => {
        useSetting.setState({ values: new Map([['learning.endRecapMode', 'auto']]) });
        const { unmount } = renderHook(() => usePlayerBridge(vi.fn()));

        usePlayer.getState().setDuration(100);
        usePlayer.getState().internal.exactPlayTime = 60;
        act(() => {
            vi.advanceTimersByTime(1000);
        });

        usePlayer.getState().internal.exactPlayTime = 92;
        act(() => {
            vi.advanceTimersByTime(1000);
        });

        expect(useRecapPromptStore.getState().recapOpen).toBe(true);
        expect(useRecapPromptStore.getState().promptKey).toBeNull();
        unmount();
    });

    it('模式为 off 时跨过 90% 不触发横幅也不自动弹窗', () => {
        useSetting.setState({ values: new Map([['learning.endRecapMode', 'off']]) });
        const { unmount } = renderHook(() => usePlayerBridge(vi.fn()));

        usePlayer.getState().setDuration(100);
        usePlayer.getState().internal.exactPlayTime = 60;
        act(() => {
            vi.advanceTimersByTime(1000);
        });

        usePlayer.getState().internal.exactPlayTime = 92;
        act(() => {
            vi.advanceTimersByTime(1000);
        });

        expect(useRecapPromptStore.getState().recapOpen).toBe(false);
        expect(useRecapPromptStore.getState().promptKey).toBeNull();
        unmount();
    });
});
