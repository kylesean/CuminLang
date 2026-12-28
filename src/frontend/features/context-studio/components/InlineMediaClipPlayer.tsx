import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@astryxdesign/core/Button';
import { AudioLines, Gauge, Pause, Play, RotateCcw } from 'lucide-react';

import MediaUtil from '@/common/utils/MediaUtil';
import UrlUtil from '@/common/utils/UrlUtil';
import { stopActiveAudio } from '@/frontend/infrastructure/audio/AudioPlayer';
import { useAudioVolume } from '@/frontend/infrastructure/audio/audioVolume';
import { cn } from '@/frontend/lib/utils';

const CLIP_LEAD_IN_SECONDS = 0.2;
const CLIP_TAIL_PAD_SECONDS = 0.25;
const FALLBACK_CLIP_DURATION_SECONDS = 6;
const STOP_TIMER_BUFFER_SECONDS = 0.35;

export interface InlineMediaClipPlayerProps {
    videoPath: string;
    startTime: number;
    endTime?: number;
    autoPlay?: boolean;
    playbackRate?: 1 | 0.8;
    /** 外部快捷键（R / Space / S）触发重播的递增信号。 */
    replaySignal?: number;
    /** 速率切换回调，便于与外部快捷键 S 同步。 */
    onPlaybackRateChange?: (rate: 1 | 0.8) => void;
    /** 媒体加载失败时的降级回调（如回退至 TTS）。 */
    onErrorFallback?: () => void;
    className?: string;
}

const formatSeconds = (seconds: number): string => {
    const clamped = Math.max(0, Math.floor(seconds));
    const mins = Math.floor(clamped / 60);
    const secs = clamped % 60;
    return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
};

const safeResetMediaHandle = (media: HTMLMediaElement | null): void => {
    if (!media) return;
    try {
        media.pause();
    } catch {
        // 忽略受限环境下的 pause 异常
    }
    media.removeAttribute('src');
    if (typeof media.load === 'function') {
        try {
            media.load();
        } catch {
            // jsdom 等无媒体引擎环境可能未实现 load()
        }
    }
};

/**
 * 语境工坊闪卡内联原声切片播放器（Video-Clip SRS）。
 *
 * 直接基于 `UrlUtil.toUrl(videoPath)` 流式定位 `[startTime - 0.2, endTime + 0.25]` 播放，
 * 无需切分物理文件；切卡或卸载时立即释放媒体句柄，开始播放时调用 `stopActiveAudio()` 防止叠音。
 */
export function InlineMediaClipPlayer({
    videoPath,
    startTime,
    endTime,
    autoPlay = false,
    playbackRate,
    replaySignal = 0,
    onPlaybackRateChange,
    onErrorFallback,
    className,
}: InlineMediaClipPlayerProps) {
    const { t } = useTranslation('pages');
    const mediaUrl = UrlUtil.toUrl(videoPath);
    const isAudio = MediaUtil.isAudio(videoPath);
    const clipStart = Math.max(0, startTime - CLIP_LEAD_IN_SECONDS);
    const clipEnd =
        typeof endTime === 'number' && Number.isFinite(endTime) && endTime > startTime
            ? endTime + CLIP_TAIL_PAD_SECONDS
            : clipStart + FALLBACK_CLIP_DURATION_SECONDS;

    const mediaRef = useRef<HTMLMediaElement | null>(null);
    const stopTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const autoPlayedKeyRef = useRef<string | null>(null);
    const prevReplaySignalRef = useRef<number>(replaySignal);

    const [isPlaying, setIsPlaying] = useState(false);
    const [hasError, setHasError] = useState(false);
    const [prevMediaKey, setPrevMediaKey] = useState(`${mediaUrl}:${clipStart}:${clipEnd}`);
    const [internalRate, setInternalRate] = useState<1 | 0.8>(playbackRate ?? 1);
    const [prevPropRate, setPrevPropRate] = useState<1 | 0.8 | undefined>(playbackRate);

    const mediaKey = `${mediaUrl}:${clipStart}:${clipEnd}`;
    if (mediaKey !== prevMediaKey) {
        setPrevMediaKey(mediaKey);
        setHasError(false);
        setIsPlaying(false);
    }

    if (playbackRate !== prevPropRate) {
        setPrevPropRate(playbackRate);
        if (playbackRate !== undefined) {
            setInternalRate(playbackRate);
        }
    }

    const effectiveRate = internalRate;

    const clearStopTimer = useCallback(() => {
        if (stopTimerRef.current !== null) {
            clearTimeout(stopTimerRef.current);
            stopTimerRef.current = null;
        }
    }, []);

    const pauseClip = useCallback(() => {
        clearStopTimer();
        const media = mediaRef.current;
        if (media) {
            try {
                media.pause();
            } catch {
                // 忽略测试环境无实现时的异常
            }
        }
        setIsPlaying(false);
    }, [clearStopTimer]);

    const playClipFromStart = useCallback(
        (targetRate: 1 | 0.8 = effectiveRate) => {
            const media = mediaRef.current;
            if (!media || !mediaUrl || hasError) return;

            stopActiveAudio();
            clearStopTimer();

            media.volume = useAudioVolume.getState().ttsVolume;
            media.playbackRate = targetRate;
            try {
                media.currentTime = clipStart;
            } catch {
                // 部分环境下未就绪时赋 currentTime 可能抛错，等待 loadedmetadata 后重设
            }

            const durationSeconds = Math.max(0.5, clipEnd - clipStart);
            const timeoutMs = Math.max(
                400,
                Math.round(((durationSeconds / targetRate) + STOP_TIMER_BUFFER_SECONDS) * 1000),
            );
            stopTimerRef.current = setTimeout(() => {
                pauseClip();
            }, timeoutMs);

            try {
                const playResult = media.play();
                if (playResult && typeof playResult.then === 'function') {
                    void playResult
                        .then(() => {
                            setIsPlaying(true);
                        })
                        .catch(() => {
                            clearStopTimer();
                            setIsPlaying(false);
                        });
                }
            } catch {
                clearStopTimer();
            }
        },
        [clearStopTimer, clipEnd, clipStart, effectiveRate, hasError, mediaUrl, pauseClip],
    );

    const handleLoadedMetadata = useCallback(() => {
        const media = mediaRef.current;
        if (!media) return;
        try {
            media.currentTime = clipStart;
        } catch {
            // 忽略非法时间边界
        }
        if (autoPlay && autoPlayedKeyRef.current !== mediaKey) {
            autoPlayedKeyRef.current = mediaKey;
            playClipFromStart(effectiveRate);
        }
    }, [autoPlay, clipStart, effectiveRate, mediaKey, playClipFromStart]);

    const handleTimeUpdate = useCallback(() => {
        const media = mediaRef.current;
        if (!media) return;
        if (media.currentTime >= clipEnd) {
            pauseClip();
        }
    }, [clipEnd, pauseClip]);

    const handleEnded = useCallback(() => {
        pauseClip();
    }, [pauseClip]);

    const handleMediaError = useCallback(() => {
        clearStopTimer();
        setIsPlaying(false);
        setHasError(true);
        onErrorFallback?.();
    }, [clearStopTimer, onErrorFallback]);

    // 外部键盘快捷键（R / Space / S）递增 replaySignal 时立即重播切片
    useEffect(() => {
        if (replaySignal === prevReplaySignalRef.current) {
            return;
        }
        prevReplaySignalRef.current = replaySignal;
        if (replaySignal > 0) {
            playClipFromStart(effectiveRate);
        }
    }, [effectiveRate, playClipFromStart, replaySignal]);

    // 切卡或卸载时立即暂停并清空 src 释放底层媒体句柄
    useEffect(() => {
        const media = mediaRef.current;
        return () => {
            clearStopTimer();
            safeResetMediaHandle(media);
        };
    }, [clearStopTimer, mediaKey]);

    const handleTogglePlayOrReplay = () => {
        if (isPlaying) {
            pauseClip();
            return;
        }
        playClipFromStart(effectiveRate);
    };

    const handleToggleSlowRate = () => {
        const nextRate: 1 | 0.8 = effectiveRate === 0.8 ? 1 : 0.8;
        setInternalRate(nextRate);
        onPlaybackRateChange?.(nextRate);
        playClipFromStart(nextRate);
    };

    if (!mediaUrl || hasError) {
        return null;
    }

    const timeRangeLabel = `${formatSeconds(startTime)} – ${formatSeconds(
        typeof endTime === 'number' && Number.isFinite(endTime) && endTime > startTime
            ? endTime
            : startTime + FALLBACK_CLIP_DURATION_SECONDS,
    )}`;

    const replayLabel = t('contextStudio.clipReplay', { defaultValue: '重播 (R)' });
    const slowLabel = t('contextStudio.clipSlowRate', { defaultValue: '0.8× (S)' });

    if (isAudio) {
        return (
            <div
                data-testid="inline-media-clip-player"
                data-media-kind="audio"
                className={cn(
                    'rounded-lg border border-border/50 bg-muted/40 px-3 py-2.5 flex items-center justify-between gap-3',
                    className,
                )}
            >
                <audio
                    key={mediaKey}
                    ref={(el) => {
                        mediaRef.current = el;
                    }}
                    src={mediaUrl}
                    preload="metadata"
                    onPlay={() => setIsPlaying(true)}
                    onPause={() => setIsPlaying(false)}
                    onLoadedMetadata={handleLoadedMetadata}
                    onTimeUpdate={handleTimeUpdate}
                    onEnded={handleEnded}
                    onError={handleMediaError}
                >
                    <track kind="captions" />
                </audio>
                <div className="flex items-center gap-2 min-w-0">
                    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-accent-bg/15 text-accent">
                        <AudioLines className="h-4 w-4" />
                    </span>
                    <div className="min-w-0 flex items-center gap-2">
                        <span className="text-sm font-medium text-primary whitespace-nowrap">
                            {t('contextStudio.clipNativeAudioLabel', { defaultValue: '原声切片' })}
                        </span>
                        <span className="text-metadata text-secondary tabular-nums whitespace-nowrap">
                            {timeRangeLabel}
                        </span>
                    </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                    <Button
                        size="sm"
                        variant="secondary"
                        icon={isPlaying ? <Pause className="h-3.5 w-3.5" /> : <RotateCcw className="h-3.5 w-3.5" />}
                        label={replayLabel}
                        aria-keyshortcuts="r"
                        onClick={handleTogglePlayOrReplay}
                    />
                    <Button
                        size="sm"
                        variant={effectiveRate === 0.8 ? 'primary' : 'secondary'}
                        icon={<Gauge className="h-3.5 w-3.5" />}
                        label={slowLabel}
                        aria-keyshortcuts="s"
                        aria-pressed={effectiveRate === 0.8}
                        onClick={handleToggleSlowRate}
                    />
                </div>
            </div>
        );
    }

    return (
        <div
            data-testid="inline-media-clip-player"
            data-media-kind="video"
            className={cn(
                'rounded-lg border border-border/50 bg-muted/40 overflow-hidden flex flex-col',
                className,
            )}
        >
            <div className="relative aspect-video max-h-56 w-full bg-media-bg overflow-hidden flex items-center justify-center">
                <video
                    key={mediaKey}
                    ref={(el) => {
                        mediaRef.current = el;
                    }}
                    src={mediaUrl}
                    playsInline
                    preload="metadata"
                    className="h-full w-full object-contain"
                    onPlay={() => setIsPlaying(true)}
                    onPause={() => setIsPlaying(false)}
                    onLoadedMetadata={handleLoadedMetadata}
                    onTimeUpdate={handleTimeUpdate}
                    onEnded={handleEnded}
                    onError={handleMediaError}
                    onClick={handleTogglePlayOrReplay}
                >
                    <track kind="captions" />
                </video>
            </div>
            <div className="px-3 py-2 border-t border-border/40 bg-surface/85 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0 text-metadata text-secondary">
                    <span className="inline-flex items-center gap-1 whitespace-nowrap">
                        {isPlaying ? (
                            <Pause className="h-3.5 w-3.5 text-accent" />
                        ) : (
                            <Play className="h-3.5 w-3.5 text-secondary" />
                        )}
                        <span>{t('contextStudio.clipNativeVideoLabel', { defaultValue: '原片切片' })}</span>
                    </span>
                    <span className="tabular-nums whitespace-nowrap">{timeRangeLabel}</span>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                    <Button
                        size="sm"
                        variant="secondary"
                        icon={<RotateCcw className="h-3.5 w-3.5" />}
                        label={replayLabel}
                        aria-keyshortcuts="r"
                        onClick={() => playClipFromStart(effectiveRate)}
                    />
                    <Button
                        size="sm"
                        variant={effectiveRate === 0.8 ? 'primary' : 'secondary'}
                        icon={<Gauge className="h-3.5 w-3.5" />}
                        label={slowLabel}
                        aria-keyshortcuts="s"
                        aria-pressed={effectiveRate === 0.8}
                        onClick={handleToggleSlowRate}
                    />
                </div>
            </div>
        </div>
    );
}
