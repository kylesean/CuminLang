import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Badge } from '@astryxdesign/core/Badge';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Switch } from '@astryxdesign/core/Switch';
import { Text } from '@astryxdesign/core/Text';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import {
    ArrowLeft,
    BookOpenText,
    CheckCircle2,
    ExternalLink,
    Eye,
    Headphones,
    NotebookPen,
    Video,
    Volume2,
} from 'lucide-react';
import { toast } from 'react-hot-toast';

import type { SavedSentenceVO, WordContextOccurrence } from '@/common/types/contextStudio';
import type { ReviewCardVO, ReviewRateResultVO, ReviewRating, ReviewSchedule } from '@/common/types/review';
import { createNewReviewSchedule, scheduleReview } from '@/common/learning/reviewScheduler';
import type { WordItem } from '@/frontend/features/video-learning/types';
import MediaUtil from '@/common/utils/MediaUtil';
import { contextStudioApi } from '@/frontend/features/context-studio/contextStudioApi';
import { videoLearningApi } from '@/frontend/features/video-learning/videoLearningApi';
import { playContextAudio, stopActiveAudio } from '@/frontend/infrastructure/audio/AudioPlayer';
import { ClozeContextSentence } from '@/frontend/features/review/ClozeContextSentence';
import { InlineMediaClipPlayer } from '@/frontend/features/context-studio/components/InlineMediaClipPlayer';
import { cn } from '@/frontend/lib/utils';

const AUTO_PLAY_CLIP_STORAGE_KEY = 'cuminlang.review.autoPlayClip';

interface ReviewSessionCanvasProps {
    cards: ReviewCardVO[];
    allWords: WordItem[];
    sentences?: SavedSentenceVO[];
    topicLabel?: string | null;
    onSwitchToDueQueue?: () => void;
    onRated: (word: string, result: ReviewRateResultVO) => void;
    onSentenceRated?: (updated: SavedSentenceVO) => void;
    onOpenWord: (word: string) => void;
    onExit: () => void;
}

const WORD_RATING_OPTIONS: ReadonlyArray<{
    rating: ReviewRating;
    keyHint: string;
    i18nKey: string;
    defaultLabel: string;
    variant: 'destructive' | 'secondary' | 'primary';
}> = [
    { rating: 'again', keyHint: '1', i18nKey: 'contextStudio.rateAgain', defaultLabel: '忘记了', variant: 'destructive' },
    { rating: 'hard', keyHint: '2', i18nKey: 'contextStudio.rateHard', defaultLabel: '有点模糊', variant: 'secondary' },
    { rating: 'good', keyHint: '3', i18nKey: 'contextStudio.rateGood', defaultLabel: '想起来了', variant: 'secondary' },
    { rating: 'easy', keyHint: '4', i18nKey: 'contextStudio.rateEasy', defaultLabel: '秒记', variant: 'primary' },
];

const SENTENCE_RATING_OPTIONS: ReadonlyArray<{
    rating: ReviewRating;
    keyHint: string;
    i18nKey: string;
    defaultLabel: string;
    variant: 'destructive' | 'secondary' | 'primary';
}> = [
    { rating: 'again', keyHint: '1', i18nKey: 'contextStudio.sentenceRateMiss', defaultLabel: '没想起', variant: 'destructive' },
    { rating: 'hard', keyHint: '2', i18nKey: 'contextStudio.sentenceRateHesitated', defaultLabel: '有点卡壳', variant: 'secondary' },
    { rating: 'good', keyHint: '3', i18nKey: 'contextStudio.sentenceRateFluent', defaultLabel: '脱口而出', variant: 'secondary' },
    { rating: 'easy', keyHint: '4', i18nKey: 'contextStudio.sentenceRateEasy', defaultLabel: '秒脱口', variant: 'primary' },
];

/**
 * 将 FSRS 预测的下一次到期时间格式化为紧凑的间隔标签（如 10m / 6h / 1d / 4d / 2mo）。
 */
export function formatNextReviewInterval(dueAtIso: string, now: Date): string {
    const dueMs = Date.parse(dueAtIso);
    if (!Number.isFinite(dueMs)) {
        return '1d';
    }
    const diffMs = Math.max(60 * 1000, dueMs - now.getTime());
    const diffMinutes = Math.round(diffMs / (60 * 1000));
    if (diffMinutes < 60) {
        return `${Math.max(1, diffMinutes)}m`;
    }
    if (diffMinutes < 24 * 60) {
        return `${Math.round(diffMinutes / 60)}h`;
    }
    const days = Math.max(1, Math.round(diffMs / (24 * 60 * 60 * 1000)));
    if (days < 30) {
        return `${days}d`;
    }
    if (days < 365) {
        return `${Math.max(1, Math.round(days / 30))}mo`;
    }
    return `${(days / 365).toFixed(1).replace(/\.0$/, '')}y`;
}

const buildSentenceSchedule = (item: SavedSentenceVO, now: Date): ReviewSchedule => {
    if ((item.reviewReps ?? 0) > 0 && item.dueAt) {
        return {
            dueAt: item.dueAt,
            state: item.reviewState ?? 'learning',
            reps: item.reviewReps ?? 0,
            lapses: item.reviewLapses ?? 0,
            stability: item.reviewStability ?? 0,
            difficulty: item.reviewDifficulty ?? 0,
            lastReviewAt: item.lastReviewAt ?? null,
            lastRating: item.lastRating ?? null,
        };
    }
    return createNewReviewSchedule(now);
};

const computeIntervalPreviews = (
    schedule: ReviewSchedule,
    now: Date,
): Record<ReviewRating, string> => ({
    again: formatNextReviewInterval(scheduleReview(schedule, 'again', now).dueAt, now),
    hard: formatNextReviewInterval(scheduleReview(schedule, 'hard', now).dueAt, now),
    good: formatNextReviewInterval(scheduleReview(schedule, 'good', now).dueAt, now),
    easy: formatNextReviewInterval(scheduleReview(schedule, 'easy', now).dueAt, now),
});

const readAutoPlayPreference = (): boolean => {
    try {
        const stored = window.localStorage.getItem(AUTO_PLAY_CLIP_STORAGE_KEY);
        return stored === null ? true : stored !== 'false';
    } catch {
        return true;
    }
};

const writeAutoPlayPreference = (enabled: boolean): void => {
    try {
        window.localStorage.setItem(AUTO_PLAY_CLIP_STORAGE_KEY, enabled ? 'true' : 'false');
    } catch {
        // 忽略隐私/沙箱环境下的 storage 写入限制
    }
};

/**
 * 语境工坊主动回忆（Active Recall）Video-Clip SRS 复习画布。
 *
 * 与精读文稿（输入理解）职责严格隔离：聚焦原片切片视听回忆、下一卡静默预取、
 * FSRS 四档间隔实时预览与纯键盘秒刷（Space / R / S / 1-4）。
 */
export function ReviewSessionCanvas({
    cards,
    allWords,
    sentences = [],
    topicLabel,
    onSwitchToDueQueue,
    onRated,
    onSentenceRated,
    onOpenWord,
    onExit,
}: ReviewSessionCanvasProps) {
    const { t } = useTranslation('pages');
    const navigate = useNavigate();

    // 锁定本轮复习队列，避免父组件因单卡评分移除到期列表而造成下标跳变；
    // 金句队列按到期状态优先排布（未首刷或已到期排前，未来到期按 dueAt 升序殿后）。
    const [sessionCards] = useState<ReviewCardVO[]>(() => cards);
    const [sessionSentences] = useState<SavedSentenceVO[]>(() => {
        const nowMs = Date.now();
        return sentences
            .filter((s) => Boolean(s.textZh?.trim() || s.note?.trim()))
            .slice()
            .sort((a, b) => {
                const aDueMs = a.dueAt ? Date.parse(a.dueAt) : Number.NEGATIVE_INFINITY;
                const bDueMs = b.dueAt ? Date.parse(b.dueAt) : Number.NEGATIVE_INFINITY;
                const aIsDue = !Number.isFinite(aDueMs) || aDueMs <= nowMs;
                const bIsDue = !Number.isFinite(bDueMs) || bDueMs <= nowMs;
                if (aIsDue !== bIsDue) {
                    return aIsDue ? -1 : 1;
                }
                return aDueMs - bDueMs;
            });
    });
    const [reviewMode, setReviewMode] = useState<'words' | 'sentences'>('words');
    const [currentIndex, setCurrentIndex] = useState(0);
    const [revealed, setRevealed] = useState(false);
    const [sentenceIndex, setSentenceIndex] = useState(0);
    const [sentenceRevealed, setSentenceRevealed] = useState(false);
    const [sentenceRecalled, setSentenceRecalled] = useState(0);
    const [submitting, setSubmitting] = useState(false);
    const [playingAudio, setPlayingAudio] = useState(false);
    const [recalledCount, setRecalledCount] = useState(0);
    const [lapseCount, setLapseCount] = useState(0);
    const [loadedContexts, setLoadedContexts] = useState<Map<string, WordContextOccurrence[]>>(
        () => new Map(),
    );
    const [autoPlayClip, setAutoPlayClip] = useState<boolean>(readAutoPlayPreference);
    const [clipPlaybackRate, setClipPlaybackRate] = useState<1 | 0.8>(1);
    const [clipReplaySignal, setClipReplaySignal] = useState(0);
    const [failedClipKeys, setFailedClipKeys] = useState<Set<string>>(() => new Set());

    const inFlightContextWordsRef = useRef<Set<string>>(new Set());
    const mountedRef = useRef(true);

    const currentCard = sessionCards[currentIndex] ?? null;
    const nextCard = sessionCards[currentIndex + 1] ?? null;
    const isCompleted = sessionCards.length > 0 && currentIndex >= sessionCards.length;
    const currentReviewSentence = sessionSentences[sentenceIndex] ?? null;
    const isSentenceCompleted = sessionSentences.length > 0 && sentenceIndex >= sessionSentences.length;

    const matchedWordItem = useMemo(() => {
        if (!currentCard) return null;
        return allWords.find((w) => w.word.toLowerCase() === currentCard.word.toLowerCase()) ?? null;
    }, [allWords, currentCard]);

    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
            stopActiveAudio();
        };
    }, []);

    const ensureWordContexts = useCallback(
        (word: string) => {
            if (!word || typeof contextStudioApi.getWordContexts !== 'function') {
                return;
            }
            const key = word.toLowerCase();
            if (loadedContexts.has(key) || inFlightContextWordsRef.current.has(key)) {
                return;
            }
            inFlightContextWordsRef.current.add(key);
            void contextStudioApi
                .getWordContexts(word)
                .then((items) => {
                    if (!mountedRef.current) return;
                    setLoadedContexts((prev) => {
                        if (prev.has(key)) return prev;
                        const next = new Map(prev);
                        next.set(key, items);
                        return next;
                    });
                })
                .catch(() => {
                    if (!mountedRef.current) return;
                    setLoadedContexts((prev) => {
                        if (prev.has(key)) return prev;
                        const next = new Map(prev);
                        next.set(key, []);
                        return next;
                    });
                })
                .finally(() => {
                    inFlightContextWordsRef.current.delete(key);
                });
        },
        [loadedContexts],
    );

    // 展示当前卡时立即加载当前卡语境，并静默预取下一张卡语境，消除切卡等待
    useEffect(() => {
        if (currentCard) {
            ensureWordContexts(currentCard.word);
        }
        if (nextCard) {
            ensureWordContexts(nextCard.word);
        }
    }, [currentCard, nextCard, ensureWordContexts]);

    const activeContexts = useMemo(() => {
        if (!currentCard) {
            return [];
        }
        return loadedContexts.get(currentCard.word.toLowerCase()) ?? [];
    }, [currentCard, loadedContexts]);

    // 优先选用带原生视频时间戳的语境，否则回退到卡片自带语境
    const primaryContext = useMemo(() => {
        const withClip = activeContexts.find(
            (item) => Boolean(item.videoPath && item.startTime !== undefined && item.endTime !== undefined),
        );
        if (withClip) {
            return {
                text: withClip.context,
                contextZh: withClip.contextZh,
                videoId: withClip.videoId,
                videoTitle: withClip.videoTitle,
                videoPath: withClip.videoPath,
                sentenceIndex: withClip.sentenceIndex,
                startTime: withClip.startTime,
                endTime: withClip.endTime,
            };
        }
        if (activeContexts[0]) {
            const first = activeContexts[0];
            return {
                text: first.context,
                contextZh: first.contextZh,
                videoId: first.videoId,
                videoTitle: first.videoTitle,
                videoPath: first.videoPath,
                sentenceIndex: first.sentenceIndex,
                startTime: first.startTime,
                endTime: first.endTime,
            };
        }
        if (currentCard?.context) {
            return {
                text: currentCard.context.text,
                contextZh: undefined,
                videoId: currentCard.context.videoId ?? undefined,
                videoTitle: currentCard.context.videoFileName ?? undefined,
                videoPath: undefined,
                sentenceIndex: currentCard.context.sentenceIndex ?? undefined,
                startTime: undefined,
                endTime: undefined,
            };
        }
        return null;
    }, [activeContexts, currentCard]);

    const wordClipKey =
        primaryContext?.videoPath && typeof primaryContext.startTime === 'number' && Number.isFinite(primaryContext.startTime)
            ? `word:${currentCard?.word ?? ''}:${primaryContext.videoPath}:${primaryContext.startTime}:${primaryContext.endTime ?? ''}`
            : null;
    const hasWordInlineClip = Boolean(wordClipKey && !failedClipKeys.has(wordClipKey));

    const sentenceClipKey =
        currentReviewSentence?.videoPath
        && typeof currentReviewSentence.startTime === 'number'
        && Number.isFinite(currentReviewSentence.startTime)
            ? `sentence:${currentReviewSentence.sentenceKey}:${currentReviewSentence.videoPath}:${currentReviewSentence.startTime}:${currentReviewSentence.endTime ?? ''}`
            : null;
    const hasSentenceInlineClip = Boolean(sentenceClipKey && !failedClipKeys.has(sentenceClipKey));

    const wordIntervalPreviews = useMemo(() => {
        if (!currentCard) return null;
        const now = new Date();
        return computeIntervalPreviews(currentCard.schedule ?? createNewReviewSchedule(now), now);
    }, [currentCard]);

    const sentenceIntervalPreviews = useMemo(() => {
        if (!currentReviewSentence) return null;
        const now = new Date();
        return computeIntervalPreviews(buildSentenceSchedule(currentReviewSentence, now), now);
    }, [currentReviewSentence]);

    const handleToggleAutoPlay = useCallback((checked: boolean) => {
        setAutoPlayClip(checked);
        writeAutoPlayPreference(checked);
    }, []);

    const handlePlayWord = useCallback(async () => {
        if (!currentCard) return;
        setPlayingAudio(true);
        try {
            await playContextAudio({ text: currentCard.word });
        } finally {
            setPlayingAudio(false);
        }
    }, [currentCard]);

    const handlePlayContext = useCallback(
        async (playbackRate: 1 | 0.8 = 1) => {
            if (!primaryContext) return;
            setPlayingAudio(true);
            try {
                await playContextAudio({
                    text: primaryContext.text,
                    videoPath: primaryContext.videoPath,
                    startTime: primaryContext.startTime,
                    endTime: primaryContext.endTime,
                    playbackRate,
                });
            } finally {
                setPlayingAudio(false);
            }
        },
        [primaryContext],
    );

    const handlePlayReviewSentence = useCallback(
        async (item: SavedSentenceVO, playbackRate: 1 | 0.8 = 1) => {
            setPlayingAudio(true);
            try {
                await playContextAudio({
                    text: item.text,
                    videoPath: item.videoPath,
                    startTime: item.startTime,
                    endTime: item.endTime,
                    playbackRate,
                });
            } finally {
                setPlayingAudio(false);
            }
        },
        [],
    );

    const triggerWordReplay = useCallback(
        (rate: 1 | 0.8) => {
            if (hasWordInlineClip) {
                setClipPlaybackRate(rate);
                setClipReplaySignal((prev) => prev + 1);
                return;
            }
            if (primaryContext) {
                void handlePlayContext(rate);
            } else {
                void handlePlayWord();
            }
        },
        [handlePlayContext, handlePlayWord, hasWordInlineClip, primaryContext],
    );

    const triggerSentenceReplay = useCallback(
        (rate: 1 | 0.8) => {
            if (hasSentenceInlineClip) {
                setClipPlaybackRate(rate);
                setClipReplaySignal((prev) => prev + 1);
                return;
            }
            if (currentReviewSentence) {
                void handlePlayReviewSentence(currentReviewSentence, rate);
            }
        },
        [currentReviewSentence, handlePlayReviewSentence, hasSentenceInlineClip],
    );

    const handleRate = useCallback(
        async (rating: ReviewRating) => {
            if (!currentCard || submitting) return;
            setSubmitting(true);
            stopActiveAudio();
            try {
                const res = await videoLearningApi.rateReview(
                    currentCard.word,
                    rating,
                    primaryContext?.videoId ? { videoId: primaryContext.videoId } : undefined,
                );
                onRated(currentCard.word, res);
                if (rating === 'good' || rating === 'easy') {
                    setRecalledCount((prev) => prev + 1);
                } else {
                    setLapseCount((prev) => prev + 1);
                }
                setRevealed(false);
                setClipPlaybackRate(1);
                setClipReplaySignal(0);
                setCurrentIndex((prev) => prev + 1);
            } catch {
                toast.error(t('contextStudio.reviewRateFailed', { defaultValue: '提交反馈失败' }));
            } finally {
                setSubmitting(false);
            }
        },
        [currentCard, submitting, primaryContext, onRated, t],
    );

    const handleRateSentence = useCallback(
        async (rating: ReviewRating) => {
            if (!currentReviewSentence || submitting) return;
            setSubmitting(true);
            stopActiveAudio();
            try {
                if (typeof contextStudioApi.rateSavedSentence === 'function') {
                    const updated = await contextStudioApi.rateSavedSentence({
                        sentenceKey: currentReviewSentence.sentenceKey,
                        rating,
                    });
                    if (updated) {
                        onSentenceRated?.(updated);
                    }
                }
                if (rating === 'good' || rating === 'easy') {
                    setSentenceRecalled((prev) => prev + 1);
                }
                setSentenceRevealed(false);
                setClipPlaybackRate(1);
                setClipReplaySignal(0);
                setSentenceIndex((prev) => prev + 1);
            } catch {
                toast.error(t('contextStudio.reviewRateFailed', { defaultValue: '提交反馈失败' }));
            } finally {
                setSubmitting(false);
            }
        },
        [currentReviewSentence, submitting, onSentenceRated, t],
    );

    // 在提交阶段同步最新状态到 ref：避免切卡后 DOM 已渲染新卡但异步 useEffect 尚未重绑
    // keydown 监听器时，快手按 1-4 -> Space 命中旧闭包里的 revealed=true 而漏翻面。
    const keydownStateRef = useRef({
        reviewMode,
        currentReviewSentence,
        isSentenceCompleted,
        sentenceRevealed,
        handleRateSentence,
        triggerSentenceReplay,
        currentCard,
        isCompleted,
        revealed,
        handleRate,
        triggerWordReplay,
    });
    useLayoutEffect(() => {
        keydownStateRef.current = {
            reviewMode,
            currentReviewSentence,
            isSentenceCompleted,
            sentenceRevealed,
            handleRateSentence,
            triggerSentenceReplay,
            currentCard,
            isCompleted,
            revealed,
            handleRate,
            triggerWordReplay,
        };
    });

    // 统一纯键盘秒刷：Space（揭示/重播）、R（1×重播）、S（0.8×慢速重播）、1-4（四档评分切卡）
    useEffect(() => {
        const isTypingOrSwitchTarget = (target: EventTarget | null): boolean => {
            if (!(target instanceof HTMLElement)) return false;
            return (
                target.tagName === 'INPUT'
                || target.tagName === 'TEXTAREA'
                || target.isContentEditable
                || target.getAttribute('role') === 'switch'
            );
        };

        const onKeyDown = (event: KeyboardEvent) => {
            if (event.ctrlKey || event.metaKey || event.altKey) return;
            if (isTypingOrSwitchTarget(event.target)) return;

            const state = keydownStateRef.current;
            const lower = event.key.toLowerCase();

            if (state.reviewMode === 'sentences') {
                if (!state.currentReviewSentence || state.isSentenceCompleted) return;
                if (event.code === 'Space') {
                    event.preventDefault();
                    if (!state.sentenceRevealed) {
                        setSentenceRevealed(true);
                    } else {
                        state.triggerSentenceReplay(1);
                    }
                    return;
                }
                if (lower === 'r') {
                    event.preventDefault();
                    state.triggerSentenceReplay(1);
                    return;
                }
                if (lower === 's') {
                    event.preventDefault();
                    state.triggerSentenceReplay(0.8);
                    return;
                }
                if (state.sentenceRevealed) {
                    if (event.key === '1') {
                        event.preventDefault();
                        void state.handleRateSentence('again');
                    } else if (event.key === '2') {
                        event.preventDefault();
                        void state.handleRateSentence('hard');
                    } else if (event.key === '3') {
                        event.preventDefault();
                        void state.handleRateSentence('good');
                    } else if (event.key === '4') {
                        event.preventDefault();
                        void state.handleRateSentence('easy');
                    }
                }
                return;
            }

            if (!state.currentCard || state.isCompleted) return;
            if (event.code === 'Space') {
                event.preventDefault();
                if (!state.revealed) {
                    setRevealed(true);
                } else {
                    state.triggerWordReplay(1);
                }
                return;
            }
            if (lower === 'r') {
                event.preventDefault();
                state.triggerWordReplay(1);
                return;
            }
            if (lower === 's') {
                event.preventDefault();
                state.triggerWordReplay(0.8);
                return;
            }
            if (state.revealed) {
                if (event.key === '1') {
                    event.preventDefault();
                    void state.handleRate('again');
                } else if (event.key === '2') {
                    event.preventDefault();
                    void state.handleRate('hard');
                } else if (event.key === '3') {
                    event.preventDefault();
                    void state.handleRate('good');
                } else if (event.key === '4') {
                    event.preventDefault();
                    void state.handleRate('easy');
                }
            }
        };

        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, []);

    const autoPlayToggle = (
        <div className="shrink-0">
            <Switch
                size="sm"
                label={t('contextStudio.autoPlayClip', { defaultValue: '自动播原声' })}
                labelPosition="start"
                value={autoPlayClip}
                onChange={handleToggleAutoPlay}
            />
        </div>
    );

    const watchVideoHomeButton = (
        <Button
            size="md"
            variant="ghost"
            icon={<Video className="w-4 h-4" />}
            label={t('contextStudio.reviewWatchVideoCta', { defaultValue: '回首页看 5 分钟视频' })}
            onClick={() => {
                stopActiveAudio();
                navigate('/');
            }}
        />
    );

    if (reviewMode === 'sentences') {
        if (isSentenceCompleted || !currentReviewSentence) {
            const total = sessionSentences.length;
            return (
                <Card padding={6} height="100%" className="h-full min-h-0 flex flex-col items-center justify-center">
                    <div className="max-w-md w-full flex flex-col items-center text-center gap-5 animate-in fade-in duration-200 motion-reduce:animate-none">
                        <div className="w-12 h-12 rounded-xl bg-accent-bg/15 text-accent flex items-center justify-center">
                            <CheckCircle2 className="w-6 h-6" />
                        </div>
                        <div className="flex flex-col gap-1.5">
                            <h2 className="text-xl font-semibold text-primary">
                                {t('contextStudio.sentenceReviewCompleteTitle', { defaultValue: '本轮金句表达回忆完成' })}
                            </h2>
                            <Text type="body" color="secondary">
                                {t('contextStudio.sentenceReviewCompleteDesc', {
                                    total,
                                    recalled: sentenceRecalled,
                                    defaultValue: `共回想 ${total} 句收藏表达，流畅回忆 ${sentenceRecalled} 句。`,
                                })}
                            </Text>
                        </div>
                        <div className="flex flex-wrap items-center justify-center gap-2">
                            {sessionCards.length > 0 && !isCompleted && (
                                <Button
                                    size="md"
                                    variant="secondary"
                                    label={t('contextStudio.reviewModeWords', {
                                        count: sessionCards.length,
                                        defaultValue: `生词 (${sessionCards.length})`,
                                    })}
                                    onClick={() => setReviewMode('words')}
                                />
                            )}
                            <Button
                                size="md"
                                variant="secondary"
                                label={t('contextStudio.backToWorkspace', { defaultValue: '返回工作台' })}
                                onClick={onExit}
                            />
                            <Button
                                size="md"
                                variant="primary"
                                label={t('contextStudio.restartSentenceReview', { defaultValue: '再练一遍' })}
                                onClick={() => {
                                    setSentenceIndex(0);
                                    setSentenceRecalled(0);
                                    setSentenceRevealed(false);
                                    setClipPlaybackRate(1);
                                    setClipReplaySignal(0);
                                }}
                            />
                            {watchVideoHomeButton}
                        </div>
                    </div>
                </Card>
            );
        }

        const sentenceProgress = Math.round(((sentenceIndex + 1) / sessionSentences.length) * 100);
        const isAudio = Boolean(currentReviewSentence.videoPath && MediaUtil.isAudio(currentReviewSentence.videoPath));

        return (
            <Card padding={0} height="100%" className="h-full min-h-0 flex flex-col overflow-hidden">
                <div className="px-5 py-3.5 border-b border-border/40 bg-surface/40 flex items-center justify-between gap-4 shrink-0">
                    <div className="flex items-center gap-3 min-w-0">
                        <Button
                            size="sm"
                            variant="secondary"
                            icon={<ArrowLeft className="w-3.5 h-3.5" />}
                            label={t('contextStudio.exitReview', { defaultValue: '退出复习' })}
                            onClick={onExit}
                        />
                        {sessionCards.length > 0 && (
                            <div className="shrink-0">
                                <SegmentedControl
                                    size="sm"
                                    value={reviewMode}
                                    onChange={(val) => {
                                        setClipPlaybackRate(1);
                                        setClipReplaySignal(0);
                                        setReviewMode(val as 'words' | 'sentences');
                                    }}
                                    label={t('contextStudio.reviewModeLabel', { defaultValue: '训练类型' })}
                                >
                                    <SegmentedControlItem
                                        value="words"
                                        label={t('contextStudio.reviewModeWords', {
                                            count: sessionCards.length,
                                            defaultValue: `生词 (${sessionCards.length})`,
                                        })}
                                    />
                                    <SegmentedControlItem
                                        value="sentences"
                                        label={t('contextStudio.reviewModeSentences', {
                                            count: sessionSentences.length,
                                            defaultValue: `金句 (${sessionSentences.length})`,
                                        })}
                                    />
                                </SegmentedControl>
                            </div>
                        )}
                        <span className="text-sm font-medium text-primary tabular-nums shrink-0">
                            {t('contextStudio.reviewProgress', {
                                current: sentenceIndex + 1,
                                total: sessionSentences.length,
                                defaultValue: `第 ${sentenceIndex + 1} / ${sessionSentences.length} 张`,
                            })}
                        </span>
                    </div>
                    <div className="flex items-center gap-3 shrink-0">
                        {autoPlayToggle}
                        <div className="w-28 h-1.5 rounded-full bg-border/40 overflow-hidden shrink-0">
                            <div className="h-full bg-accent transition-all duration-300 motion-reduce:transition-none" style={{ width: `${sentenceProgress}%` }} />
                        </div>
                    </div>
                </div>

                <div className="flex-1 min-h-0 overflow-y-auto scrollbar-thin scrollbar-thumb-rounded-full p-6 flex flex-col items-center justify-center">
                    <div
                        key={`sentence-card-${currentReviewSentence.sentenceKey}-${sentenceIndex}`}
                        className="w-full max-w-2xl rounded-xl border border-border/50 bg-surface p-6 shadow-xs flex flex-col gap-5 animate-in fade-in slide-in-from-right-2 duration-150 motion-reduce:animate-none"
                    >
                        <div className="flex items-center justify-between gap-2 text-metadata text-secondary border-b border-border/40 pb-3">
                            <span className="inline-flex items-center gap-1.5 truncate">
                                {isAudio && <Headphones className="w-3.5 h-3.5 shrink-0" />}
                                <span>{currentReviewSentence.videoTitle || t('contextStudio.unknownVideo', { defaultValue: '未知来源' })}</span>
                            </span>
                            {currentReviewSentence.tag && currentReviewSentence.tag !== 'general' && (
                                <Badge
                                    variant="info"
                                    label={t(`contextStudio.tag.${currentReviewSentence.tag}`, {
                                        defaultValue: currentReviewSentence.tag,
                                    })}
                                />
                            )}
                        </div>

                        {hasSentenceInlineClip && currentReviewSentence.videoPath && (
                            <InlineMediaClipPlayer
                                key={sentenceClipKey ?? currentReviewSentence.sentenceKey}
                                videoPath={currentReviewSentence.videoPath}
                                startTime={currentReviewSentence.startTime}
                                endTime={currentReviewSentence.endTime}
                                autoPlay={autoPlayClip}
                                playbackRate={clipPlaybackRate}
                                replaySignal={clipReplaySignal}
                                onPlaybackRateChange={setClipPlaybackRate}
                                onErrorFallback={() => {
                                    if (!sentenceClipKey) return;
                                    setFailedClipKeys((prev) => new Set(prev).add(sentenceClipKey));
                                }}
                            />
                        )}

                        <div className="flex flex-col gap-3">
                            <span className="text-metadata font-medium text-secondary">
                                {t('contextStudio.sentenceReviewCueLabel', { defaultValue: '中文语境与笔记线索' })}
                            </span>
                            {currentReviewSentence.textZh && (
                                <p className="text-lg font-medium text-primary leading-relaxed">
                                    {currentReviewSentence.textZh}
                                </p>
                            )}
                            {currentReviewSentence.note?.trim() && (
                                <div className="rounded-lg bg-muted/50 px-3 py-2 flex items-start gap-2 text-sm text-secondary">
                                    <NotebookPen className="w-3.5 h-3.5 text-accent mt-0.5 shrink-0" />
                                    <span className="whitespace-pre-wrap">{currentReviewSentence.note}</span>
                                </div>
                            )}
                        </div>

                        {!sentenceRevealed ? (
                            <div className="rounded-lg border border-border/40 bg-muted/40 p-5 flex flex-col items-center justify-center gap-3 text-center">
                                <p className="text-sm text-secondary">
                                    {t('contextStudio.sentenceReviewInstruction', {
                                        defaultValue: '先试着用英文说出这句话的表达，再点击揭示原文核对。',
                                    })}
                                </p>
                                <Button
                                    size="md"
                                    variant="primary"
                                    icon={<Eye className="w-4 h-4" />}
                                    label={t('contextStudio.sentenceReviewReveal', { defaultValue: '显示英文表达 (Space)' })}
                                    onClick={() => setSentenceRevealed(true)}
                                />
                            </div>
                        ) : (
                            <div className="flex flex-col gap-4 animate-in fade-in slide-in-from-bottom-1 duration-150 motion-reduce:animate-none">
                                <div className="rounded-lg border border-accent-bg/30 bg-accent-bg/8 p-4 flex flex-col gap-3">
                                    <p className="text-lg font-semibold text-primary leading-relaxed select-text">
                                        {currentReviewSentence.text}
                                    </p>
                                    <div className="flex flex-wrap items-center gap-2">
                                        {!hasSentenceInlineClip && (
                                            <Button
                                                size="sm"
                                                variant="secondary"
                                                icon={<Volume2 className="w-3.5 h-3.5" />}
                                                isDisabled={playingAudio}
                                                label={t('contextStudio.playNativeAudio', { defaultValue: '播放原声' })}
                                                onClick={() => void handlePlayReviewSentence(currentReviewSentence)}
                                            />
                                        )}
                                        {currentReviewSentence.videoId && (
                                            <Button
                                                size="sm"
                                                variant="ghost"
                                                icon={<BookOpenText className="w-3.5 h-3.5" />}
                                                label={t('contextStudio.openInReader', { defaultValue: '精读全文' })}
                                                onClick={() => {
                                                    stopActiveAudio();
                                                    navigate(`/reader/${currentReviewSentence.videoId}?sentence=${currentReviewSentence.sentenceIndex}`);
                                                }}
                                            />
                                        )}
                                    </div>
                                </div>
                                <div className="flex flex-col gap-2">
                                    <span className="text-metadata text-secondary">
                                        {t('contextStudio.reviewShortcutsHint', {
                                            defaultValue: '快捷键：Space 揭示/重播 · R 重播 · S 0.8×慢速 · 1-4 评分',
                                        })}
                                    </span>
                                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                                        {SENTENCE_RATING_OPTIONS.map((opt) => {
                                            const ratingLabel = t(opt.i18nKey, { defaultValue: opt.defaultLabel });
                                            const intervalLabel = sentenceIntervalPreviews?.[opt.rating] ?? '';
                                            return (
                                                <Button
                                                    key={opt.rating}
                                                    size="md"
                                                    variant={opt.variant}
                                                    className="justify-center py-1.5"
                                                    style={{ height: 'auto' }}
                                                    isDisabled={submitting}
                                                    aria-keyshortcuts={opt.keyHint}
                                                    label={ratingLabel}
                                                    onClick={() => void handleRateSentence(opt.rating)}
                                                >
                                                    <span className="flex flex-col items-center gap-0.5 leading-tight">
                                                        <span className="text-sm font-medium whitespace-nowrap">
                                                            {`${opt.keyHint} · ${ratingLabel}`}
                                                        </span>
                                                        {intervalLabel && (
                                                            <span
                                                                data-testid={`interval-preview-${opt.rating}`}
                                                                className="text-metadata opacity-80 tabular-nums"
                                                            >
                                                                {intervalLabel}
                                                            </span>
                                                        )}
                                                    </span>
                                                </Button>
                                            );
                                        })}
                                    </div>
                                </div>
                            </div>
                        )}
                    </div>
                </div>
            </Card>
        );
    }

    if (sessionCards.length === 0) {
        return (
            <Card padding={6} height="100%" className="h-full min-h-0 flex flex-col items-center justify-center">
                <div className="max-w-md flex flex-col items-center text-center gap-4 animate-in fade-in duration-200 motion-reduce:animate-none">
                    <div className="w-12 h-12 rounded-xl bg-success/10 text-success-text flex items-center justify-center">
                        <CheckCircle2 className="w-6 h-6" />
                    </div>
                    <div className="flex flex-col gap-1.5">
                        <h2 className="text-xl font-semibold text-primary">
                            {t('contextStudio.reviewAllClearTitle', { defaultValue: '今日待复习已全部清零' })}
                        </h2>
                        <Text type="body" color="secondary">
                            {t('contextStudio.reviewAllClearDesc', {
                                defaultValue: '当前没有到期需要巩固的生词，可以在工作台继续浏览词汇或金句。',
                            })}
                        </Text>
                    </div>
                    <div className="flex flex-wrap items-center justify-center gap-2">
                        {sessionSentences.length > 0 && (
                            <Button
                                size="md"
                                variant="secondary"
                                label={t('contextStudio.practiceSavedSentencesCta', {
                                    count: sessionSentences.length,
                                    defaultValue: `练练收藏金句 (${sessionSentences.length})`,
                                })}
                                onClick={() => setReviewMode('sentences')}
                            />
                        )}
                        <Button
                            size="md"
                            variant="primary"
                            icon={<ArrowLeft className="w-4 h-4" />}
                            label={t('contextStudio.backToWorkspace', { defaultValue: '返回工作台' })}
                            onClick={onExit}
                        />
                        {watchVideoHomeButton}
                    </div>
                </div>
            </Card>
        );
    }

    if (isCompleted) {
        const total = sessionCards.length;
        const retentionPct = Math.round((recalledCount / total) * 100);
        return (
            <Card padding={6} height="100%" className="h-full min-h-0 flex flex-col items-center justify-center">
                <div className="max-w-md w-full flex flex-col items-center text-center gap-5 animate-in fade-in duration-200 motion-reduce:animate-none">
                    <div className="w-12 h-12 rounded-xl bg-accent-bg/15 text-accent flex items-center justify-center">
                        <CheckCircle2 className="w-6 h-6" />
                    </div>
                    <div className="flex flex-col gap-1.5">
                        <h2 className="text-xl font-semibold text-primary">
                            {t('contextStudio.reviewCompleteTitle', { defaultValue: '本轮语境复习已完成' })}
                        </h2>
                        <Text type="body" color="secondary">
                            {t('contextStudio.reviewCompleteDesc', {
                                count: total,
                                defaultValue: `共完成 ${total} 个到期词汇的主动回忆训练，FSRS 已自动重排下次复习时间。`,
                            })}
                        </Text>
                    </div>

                    <div className="w-full grid grid-cols-3 gap-2.5">
                        <div className="rounded-lg border border-border/50 bg-surface p-3 flex flex-col gap-1">
                            <span className="text-metadata text-secondary">
                                {t('contextStudio.reviewStatTotal', { defaultValue: '本次完成' })}
                            </span>
                            <span className="text-lg font-semibold text-primary tabular-nums">{total}</span>
                        </div>
                        <div className="rounded-lg border border-border/50 bg-surface p-3 flex flex-col gap-1">
                            <span className="text-metadata text-secondary">
                                {t('contextStudio.reviewStatRecalled', { defaultValue: '回忆成功' })}
                            </span>
                            <span className="text-lg font-semibold text-success-text tabular-nums">{recalledCount}</span>
                        </div>
                        <div className="rounded-lg border border-border/50 bg-surface p-3 flex flex-col gap-1">
                            <span className="text-metadata text-secondary">
                                {t('contextStudio.reviewStatRetention', { defaultValue: '回忆率' })}
                            </span>
                            <span className="text-lg font-semibold text-primary tabular-nums">{retentionPct}%</span>
                        </div>
                    </div>

                    {lapseCount > 0 && (
                        <p className="text-metadata text-secondary">
                            {t('contextStudio.reviewLapseHint', {
                                count: lapseCount,
                                defaultValue: `其中 ${lapseCount} 个词汇已标记需短期加密巩固`,
                            })}
                        </p>
                    )}

                    <div className="flex flex-wrap items-center justify-center gap-2">
                        {sessionSentences.length > 0 && !topicLabel && (
                            <Button
                                size="md"
                                variant="secondary"
                                label={t('contextStudio.practiceSavedSentencesCta', {
                                    count: sessionSentences.length,
                                    defaultValue: `练练收藏金句 (${sessionSentences.length})`,
                                })}
                                onClick={() => {
                                    setSentenceIndex(0);
                                    setSentenceRecalled(0);
                                    setSentenceRevealed(false);
                                    setClipPlaybackRate(1);
                                    setClipReplaySignal(0);
                                    setReviewMode('sentences');
                                }}
                            />
                        )}
                        <Button
                            size="md"
                            variant="primary"
                            icon={<ArrowLeft className="w-4 h-4" />}
                            label={t('contextStudio.backToWorkspace', { defaultValue: '返回工作台' })}
                            onClick={onExit}
                        />
                        {watchVideoHomeButton}
                    </div>
                </div>
            </Card>
        );
    }

    const meaningText =
        matchedWordItem?.translate?.trim() ||
        currentCard.translate?.trim() ||
        t('contextStudio.noTranslation', { defaultValue: '暂无释义' });
    const progressPercent = Math.round(((currentIndex + 1) / sessionCards.length) * 100);

    return (
        <Card padding={0} height="100%" className="h-full min-h-0 flex flex-col overflow-hidden">
            {/* 复习顶栏与进度条 */}
            <div className="px-5 py-3.5 border-b border-border/40 bg-surface/40 flex items-center justify-between gap-4 shrink-0">
                <div className="flex items-center gap-3 min-w-0">
                    <Button
                        size="sm"
                        variant="secondary"
                        icon={<ArrowLeft className="w-3.5 h-3.5" />}
                        label={t('contextStudio.exitReview', { defaultValue: '退出复习' })}
                        onClick={onExit}
                    />
                    {sessionSentences.length > 0 && !topicLabel && (
                        <div className="shrink-0">
                            <SegmentedControl
                                size="sm"
                                value={reviewMode}
                                onChange={(val) => {
                                    setClipPlaybackRate(1);
                                    setClipReplaySignal(0);
                                    setReviewMode(val as 'words' | 'sentences');
                                }}
                                label={t('contextStudio.reviewModeLabel', { defaultValue: '训练类型' })}
                            >
                                <SegmentedControlItem
                                    value="words"
                                    label={t('contextStudio.reviewModeWords', {
                                        count: sessionCards.length,
                                        defaultValue: `生词 (${sessionCards.length})`,
                                    })}
                                />
                                <SegmentedControlItem
                                    value="sentences"
                                    label={t('contextStudio.reviewModeSentences', {
                                        count: sessionSentences.length,
                                        defaultValue: `金句 (${sessionSentences.length})`,
                                    })}
                                />
                            </SegmentedControl>
                        </div>
                    )}
                    {topicLabel && (
                        <div className="flex items-center gap-1.5 min-w-0">
                            <Badge
                                variant="info"
                                label={t('contextStudio.topicReviewBadge', {
                                    topic: topicLabel,
                                    defaultValue: `专题 · ${topicLabel}`,
                                })}
                            />
                            {onSwitchToDueQueue && (
                                <Button
                                    size="sm"
                                    variant="ghost"
                                    label={t('contextStudio.backToDueQueue', { defaultValue: '切回今日到期' })}
                                    onClick={onSwitchToDueQueue}
                                />
                            )}
                        </div>
                    )}
                    <div className="flex items-center gap-2 text-sm text-secondary shrink-0">
                        <span className="font-medium text-primary tabular-nums">
                            {t('contextStudio.reviewProgress', {
                                current: currentIndex + 1,
                                total: sessionCards.length,
                                defaultValue: `第 ${currentIndex + 1} / ${sessionCards.length} 张`,
                            })}
                        </span>
                        <span className="text-metadata text-secondary/80 tabular-nums">
                            ({progressPercent}%)
                        </span>
                    </div>
                </div>

                <div className="flex items-center gap-3 shrink-0">
                    {autoPlayToggle}
                    <div className="w-28 h-1.5 rounded-full bg-border/40 overflow-hidden">
                        <div
                            className="h-full bg-accent transition-all duration-300 motion-reduce:transition-none"
                            style={{ width: `${progressPercent}%` }}
                        />
                    </div>
                    <Badge
                        variant="info"
                        label={t('contextStudio.reviewRecallStatsBadge', {
                            recalled: recalledCount,
                            lapse: lapseCount,
                            defaultValue: `记住 ${recalledCount} · 重温 ${lapseCount}`,
                        })}
                    />
                </div>
            </div>

            {/* 中央主动回忆闪卡 */}
            <div className="flex-1 min-h-0 overflow-y-auto scrollbar-thin scrollbar-thumb-rounded-full p-6 flex flex-col items-center justify-center">
                <div className="w-full max-w-2xl flex flex-col gap-5">
                    <div
                        key={`word-card-${currentCard.word}-${currentIndex}`}
                        className="rounded-xl border border-border/50 bg-surface p-6 shadow-xs flex flex-col gap-5 animate-in fade-in slide-in-from-right-2 duration-150 motion-reduce:animate-none"
                    >
                        {/* 词头与调度元数据 */}
                        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border/40 pb-4">
                            <div className="flex flex-col gap-1.5">
                                <div className="flex items-center gap-2.5">
                                    <h2 className="text-xl font-semibold tracking-tight text-primary">
                                        {currentCard.word}
                                    </h2>
                                    <Tooltip content={t('contextStudio.speakWord', { defaultValue: '发音' })} placement="below">
                                        <button
                                            type="button"
                                            disabled={playingAudio}
                                            onClick={() => void handlePlayWord()}
                                            className="p-1.5 rounded-lg text-secondary hover:text-primary hover:bg-muted/80 transition-colors cursor-pointer disabled:opacity-50"
                                            aria-label={t('contextStudio.speakWord', { defaultValue: '发音' })}
                                        >
                                            <Volume2 className="w-4 h-4" />
                                        </button>
                                    </Tooltip>
                                    <Badge
                                        variant={(currentCard.schedule?.lapses ?? 0) > 0 ? 'warning' : 'neutral'}
                                        label={t(`contextStudio.status.${currentCard.status}`, {
                                            defaultValue:
                                                currentCard.status === 'learning'
                                                    ? '待学'
                                                    : currentCard.status === 'familiar'
                                                        ? '有印象'
                                                        : currentCard.status === 'known'
                                                            ? '已掌握'
                                                            : '已忽略',
                                        })}
                                    />
                                </div>
                                <div className="flex items-center gap-3 text-metadata text-secondary">
                                    <span>
                                        {t('contextStudio.reviewCount', {
                                            count: currentCard.schedule?.reps ?? 0,
                                            defaultValue: `已复习 ${currentCard.schedule?.reps ?? 0} 次`,
                                        })}
                                    </span>
                                    <span>
                                        {t('contextStudio.reviewStability', {
                                            days: (currentCard.schedule?.stability ?? 0).toFixed(1),
                                            defaultValue: `记忆稳定度 ${(currentCard.schedule?.stability ?? 0).toFixed(1)} 天`,
                                        })}
                                    </span>
                                </div>
                            </div>

                            <Button
                                size="sm"
                                variant="secondary"
                                label={t('contextStudio.reviewInspectWord', { defaultValue: '查看完整词条' })}
                                onClick={() => onOpenWord(currentCard.word)}
                            />
                        </div>

                        {/* 真实语境提示区（原片切片 + 遮罩模式优先测试回忆，揭示后高亮+附译文） */}
                        <div className="flex flex-col gap-2.5">
                            <div className="flex items-center justify-between gap-2">
                                <span className="text-metadata font-medium text-secondary">
                                    {t('contextStudio.reviewContextCue', { defaultValue: '真实视频语境' })}
                                </span>
                                {primaryContext && !hasWordInlineClip && (
                                    <Button
                                        size="sm"
                                        variant="secondary"
                                        icon={<Volume2 className="w-3.5 h-3.5" />}
                                        isDisabled={playingAudio}
                                        label={
                                            primaryContext.videoPath && primaryContext.startTime !== undefined
                                                ? t('contextStudio.playNativeAudio', { defaultValue: '播放原声' })
                                                : t('contextStudio.speakSentence', { defaultValue: '朗读语境' })
                                        }
                                        onClick={() => void handlePlayContext()}
                                    />
                                )}
                            </div>

                            {hasWordInlineClip && primaryContext?.videoPath && primaryContext.startTime !== undefined && (
                                <InlineMediaClipPlayer
                                    key={wordClipKey ?? currentCard.word}
                                    videoPath={primaryContext.videoPath}
                                    startTime={primaryContext.startTime}
                                    endTime={primaryContext.endTime}
                                    autoPlay={autoPlayClip}
                                    playbackRate={clipPlaybackRate}
                                    replaySignal={clipReplaySignal}
                                    onPlaybackRateChange={setClipPlaybackRate}
                                    onErrorFallback={() => {
                                        if (!wordClipKey) return;
                                        setFailedClipKeys((prev) => new Set(prev).add(wordClipKey));
                                    }}
                                />
                            )}

                            {primaryContext ? (
                                <div className="rounded-lg border border-border/40 bg-body/60 p-4 flex flex-col gap-2">
                                    <p className="text-base text-primary leading-relaxed">
                                        <ClozeContextSentence
                                            text={primaryContext.text}
                                            targetWord={currentCard.word}
                                            revealed={revealed}
                                        />
                                    </p>
                                    {revealed && primaryContext.contextZh && (
                                        <p className="text-sm text-secondary leading-relaxed animate-in fade-in duration-150 motion-reduce:animate-none">
                                            {primaryContext.contextZh}
                                        </p>
                                    )}
                                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-metadata text-secondary">
                                        <span className="truncate">
                                            {primaryContext.videoTitle || t('contextStudio.unknownVideo', { defaultValue: '未知视频' })}
                                        </span>
                                        {revealed && primaryContext.videoId && (
                                            <div className="flex items-center gap-2 shrink-0">
                                                <button
                                                    type="button"
                                                    onClick={() => {
                                                        stopActiveAudio();
                                                        const query = primaryContext.sentenceIndex !== undefined
                                                            ? `?sentence=${primaryContext.sentenceIndex}`
                                                            : '';
                                                        navigate(`/reader/${primaryContext.videoId}${query}`);
                                                    }}
                                                    className="inline-flex items-center gap-1 rounded-sm text-metadata text-accent hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring cursor-pointer"
                                                >
                                                    <BookOpenText className="w-3.5 h-3.5" />
                                                    <span>{t('contextStudio.openInReader', { defaultValue: '精读全文' })}</span>
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={() => {
                                                        stopActiveAudio();
                                                        const tParam = primaryContext.startTime !== undefined
                                                            ? `?t=${Math.floor(primaryContext.startTime)}`
                                                            : '';
                                                        navigate(`/player/${primaryContext.videoId}${tParam}`);
                                                    }}
                                                    className="inline-flex items-center gap-1 rounded-sm text-metadata text-accent hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring cursor-pointer"
                                                >
                                                    <ExternalLink className="w-3.5 h-3.5" />
                                                    <span>{t('contextStudio.openInPlayer', { defaultValue: '定位播放' })}</span>
                                                </button>
                                            </div>
                                        )}
                                    </div>
                                </div>
                            ) : (
                                <div className="rounded-lg border border-dashed border-border/50 bg-body/40 p-4 text-sm text-secondary">
                                    {t('contextStudio.emptyContexts', { defaultValue: '暂无关联视频语境，请先根据词形直接回忆释义。' })}
                                </div>
                            )}
                        </div>

                        {/* 释义遮罩 / 揭示区 */}
                        {!revealed ? (
                            <div className="rounded-lg border border-border/40 bg-muted/40 p-5 flex flex-col items-center justify-center gap-3 text-center">
                                <p className="text-sm text-secondary">
                                    {t('contextStudio.reviewRecallInstruction', {
                                        defaultValue: '先在脑海中回想词义与语境用法，再点击下方揭示答案。',
                                    })}
                                </p>
                                <Button
                                    size="md"
                                    variant="primary"
                                    icon={<Eye className="w-4 h-4" />}
                                    label={t('contextStudio.reviewReveal', { defaultValue: '显示答案 (Space)' })}
                                    onClick={() => setRevealed(true)}
                                />
                            </div>
                        ) : (
                            <div className="flex flex-col gap-4 animate-in fade-in slide-in-from-bottom-1 duration-150 motion-reduce:animate-none">
                                <div className="rounded-lg border border-accent-bg/30 bg-accent-bg/8 p-4 flex flex-col gap-1.5">
                                    <span className="text-metadata font-medium text-accent">
                                        {t('contextStudio.reviewAnswerLabel', { defaultValue: '词义答案' })}
                                    </span>
                                    <p className="text-base text-primary whitespace-pre-wrap leading-relaxed">
                                        {meaningText}
                                    </p>
                                </div>

                                <div className="flex flex-col gap-2">
                                    <span className="text-metadata font-medium text-secondary">
                                        {t('contextStudio.reviewShortcutsHint', {
                                            defaultValue: '快捷键：Space 揭示/重播 · R 重播 · S 0.8×慢速 · 1-4 评分',
                                        })}
                                    </span>
                                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                                        {WORD_RATING_OPTIONS.map((opt) => {
                                            const ratingLabel = t(opt.i18nKey, { defaultValue: opt.defaultLabel });
                                            const intervalLabel = wordIntervalPreviews?.[opt.rating] ?? '';
                                            return (
                                                <Button
                                                    key={opt.rating}
                                                    size="md"
                                                    variant={opt.variant}
                                                    isDisabled={submitting}
                                                    className={cn('justify-center py-1.5')}
                                                    style={{ height: 'auto' }}
                                                    aria-keyshortcuts={opt.keyHint}
                                                    label={ratingLabel}
                                                    onClick={() => void handleRate(opt.rating)}
                                                >
                                                    <span className="flex flex-col items-center gap-0.5 leading-tight">
                                                        <span className="text-sm font-medium whitespace-nowrap">
                                                            {`${opt.keyHint} · ${ratingLabel}`}
                                                        </span>
                                                        {intervalLabel && (
                                                            <span
                                                                data-testid={`interval-preview-${opt.rating}`}
                                                                className="text-metadata opacity-80 tabular-nums"
                                                            >
                                                                {intervalLabel}
                                                            </span>
                                                        )}
                                                    </span>
                                                </Button>
                                            );
                                        })}
                                    </div>
                                </div>
                            </div>
                        )}
                    </div>
                </div>
            </div>
        </Card>
    );
}
