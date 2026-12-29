import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';

vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string, opts?: string | Record<string, unknown>) => {
            const template = typeof opts === 'string'
                ? opts
                : typeof opts?.defaultValue === 'string'
                    ? opts.defaultValue
                    : key;
            if (!opts || typeof opts === 'string') return template;
            return template.replace(/\{\{(\w+)\}\}/g, (_, k: string) =>
                opts[k] === undefined ? `{{${k}}}` : String(opts[k]),
            );
        },
        i18n: { language: 'zh-CN', changeLanguage: vi.fn() },
    }),
}));

import { InlineMediaClipPlayer } from '@/frontend/features/context-studio/components/InlineMediaClipPlayer';

const mockStopActiveAudio = vi.fn();

vi.mock('@/frontend/infrastructure/audio/AudioPlayer', () => ({
    stopActiveAudio: (...args: unknown[]) => mockStopActiveAudio(...args),
}));

describe('InlineMediaClipPlayer', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(() => Promise.resolve());
        vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
        vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => undefined);
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it('视频切片按 UrlUtil 转换地址、metadata 加载后定位到 startTime - 0.2，并在到达 endTime + 0.25 时精确暂停', async () => {
        const { container } = render(
            <InlineMediaClipPlayer
                videoPath="/videos/talk.mp4"
                startTime={10}
                endTime={14}
                autoPlay={true}
            />,
        );

        const player = screen.getByTestId('inline-media-clip-player');
        expect(player.getAttribute('data-media-kind')).toBe('video');

        const video = container.querySelector('video') as HTMLVideoElement;
        expect(video).not.toBeNull();
        expect(video.getAttribute('src')).toBe('media://local/media?p=%2Fvideos%2Ftalk.mp4');
        expect(video.hasAttribute('playsinline')).toBe(true);

        await act(async () => {
            fireEvent.loadedMetadata(video);
        });

        expect(mockStopActiveAudio).toHaveBeenCalledTimes(1);
        expect(video.currentTime).toBeCloseTo(9.8, 2);
        expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(1);

        // 未到 endTime + 0.25（14.25）时不暂停
        video.currentTime = 14.1;
        fireEvent.timeUpdate(video);
        expect(HTMLMediaElement.prototype.pause).not.toHaveBeenCalled();

        // 到达 endTime + 0.25 时精确暂停等待重播
        video.currentTime = 14.26;
        fireEvent.timeUpdate(video);
        expect(HTMLMediaElement.prototype.pause).toHaveBeenCalledTimes(1);
    });

    it('音频文件渲染紧凑原声播放条而非视频画框，并支持 0.8× 慢速切换与外部 replaySignal 触发重播', async () => {
        const onPlaybackRateChange = vi.fn();
        const { container, rerender } = render(
            <InlineMediaClipPlayer
                videoPath="/audio/podcast.mp3"
                startTime={0.1}
                endTime={4}
                autoPlay={false}
                replaySignal={0}
                onPlaybackRateChange={onPlaybackRateChange}
            />,
        );

        expect(screen.getByTestId('inline-media-clip-player').getAttribute('data-media-kind')).toBe('audio');
        expect(container.querySelector('video')).toBeNull();
        const audio = container.querySelector('audio') as HTMLAudioElement;
        expect(audio).not.toBeNull();

        fireEvent.loadedMetadata(audio);
        // startTime - 0.2 向下截断为 0，且 autoPlay=false 不自动播放
        expect(audio.currentTime).toBe(0);
        expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();

        // 点击 0.8× 按钮切换慢速并重播
        await act(async () => {
            fireEvent.click(screen.getByRole('button', { name: /0\.8×/i }));
        });
        expect(onPlaybackRateChange).toHaveBeenCalledWith(0.8);
        expect(audio.playbackRate).toBe(0.8);
        expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(1);

        // 外部快捷键递增 replaySignal 时重新触发播放
        await act(async () => {
            rerender(
                <InlineMediaClipPlayer
                    videoPath="/audio/podcast.mp3"
                    startTime={0.1}
                    endTime={4}
                    autoPlay={false}
                    playbackRate={1}
                    replaySignal={1}
                    onPlaybackRateChange={onPlaybackRateChange}
                />,
            );
        });
        expect(audio.playbackRate).toBe(1);
        expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(2);
    });

    it('超过切片时长时安全定时器兜底暂停，媒体报错时回调 onErrorFallback，卸载时清空 src 释放句柄', async () => {
        vi.useFakeTimers();
        const onErrorFallback = vi.fn();
        const { container, unmount } = render(
            <InlineMediaClipPlayer
                videoPath="/videos/scene.mp4"
                startTime={5}
                endTime={7}
                autoPlay={true}
                onErrorFallback={onErrorFallback}
            />,
        );

        const video = container.querySelector('video') as HTMLVideoElement;
        await act(async () => {
            fireEvent.loadedMetadata(video);
        });
        expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(1);

        // 2.45s 切片 + 0.35s 缓冲 = 2.8s，推进计时器应自动暂停
        act(() => {
            vi.advanceTimersByTime(3000);
        });
        expect(HTMLMediaElement.prototype.pause).toHaveBeenCalled();

        // 卸载释放句柄
        unmount();
        expect(video.hasAttribute('src')).toBe(false);
        expect(HTMLMediaElement.prototype.load).toHaveBeenCalled();

        // 重新渲染并触发媒体错误，验证降级回调
        const errRender = render(
            <InlineMediaClipPlayer
                videoPath="/videos/broken.mp4"
                startTime={2}
                endTime={5}
                onErrorFallback={onErrorFallback}
            />,
        );
        const brokenVideo = errRender.container.querySelector('video') as HTMLVideoElement;
        fireEvent.error(brokenVideo);
        expect(onErrorFallback).toHaveBeenCalledTimes(1);
        expect(errRender.queryByTestId('inline-media-clip-player')).toBeNull();
    });
});
