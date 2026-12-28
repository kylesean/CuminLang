import useSWR from 'swr';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { BookOpen, Brain, ListChecks, Mic, Play } from 'lucide-react';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Heading } from '@astryxdesign/core/Heading';
import { Text } from '@astryxdesign/core/Text';
import type { DailySessionPlanVO } from '@/common/contracts/daily-session-plan';
import type WatchHistoryVO from '@/common/types/WatchHistoryVO';
import MediaUtil from '@/common/utils/MediaUtil';
import TimeUtil from '@/common/utils/TimeUtil';
import { learningDataApi } from '@/frontend/features/learning-data/learningDataApi';
import { getLatestSavedReaderProgress } from '@/frontend/features/script-reader/lib/readerProgress';
import { cn } from '@/frontend/lib/utils';

export interface DailyStudySessionCardProps {
    /** 首页已加载的最近观看条目（零额外请求透传）。 */
    latestVideo?: WatchHistoryVO | null;
    /** 走首页统一窗口尺寸切换并打开播放器。 */
    onOpenVideo?: (videoId: string) => void;
    /** 打开文件夹聚合视图。 */
    onOpenFolder?: (folderPath: string) => void;
}

type DailyStepId = 'review' | 'continue' | 'stuck';

async function fetchDailySessionPlan(): Promise<DailySessionPlanVO | null> {
    if (typeof learningDataApi?.getDailySessionPlan !== 'function') {
        return null;
    }
    return learningDataApi.getDailySessionPlan();
}

/**
 * 首页「5 秒即启动的今日学习主线」卡片。
 *
 * 将「原声闪卡复习 → 续看上次视频 → 卡壳句跟读」收束为清晰三步流，
 * 并通过唯一醒目的主按钮按 ①→②→③ 顺位一步直达，同时保留精读文稿直达入口。
 */
export function DailyStudySessionCard({
    latestVideo = null,
    onOpenVideo,
    onOpenFolder,
}: DailyStudySessionCardProps) {
    const { t } = useTranslation('common');
    const navigate = useNavigate();

    const { data: plan } = useSWR<DailySessionPlanVO | null>(
        'learning-data/daily-session-plan',
        fetchDailySessionPlan,
        {
            dedupingInterval: 0,
            revalidateOnMount: true,
            revalidateOnFocus: false,
            shouldRetryOnError: false,
        },
    );

    const goalMinutes = plan?.goalMinutes ?? 10;
    const dueWordCount = plan?.dueWordCount ?? 0;
    const dueSentenceCount = plan?.dueSentenceCount ?? 0;
    const totalDue = dueWordCount + dueSentenceCount;
    const topStuck = plan?.stuckSentences?.[0] ?? null;

    const savedReaderProgress = getLatestSavedReaderProgress();
    const latestReader = plan?.latestReader
        ?? (savedReaderProgress && latestVideo && !latestVideo.isFolder && savedReaderProgress.videoId === latestVideo.id
            ? {
                videoId: latestVideo.id,
                title: MediaUtil.formatDisplayTitle(latestVideo.displayFileName ?? latestVideo.fileName),
            }
            : null);

    if (totalDue <= 0 && !latestVideo && !topStuck && !latestReader) {
        return null;
    }

    const openLatestVideo = (): void => {
        if (!latestVideo) return;
        if (latestVideo.isFolder) {
            if (onOpenFolder) {
                onOpenFolder(latestVideo.basePath);
            } else {
                navigate(`/folder/${encodeURIComponent(latestVideo.basePath)}`);
            }
            return;
        }
        if (onOpenVideo) {
            onOpenVideo(latestVideo.id);
        } else {
            navigate(`/player/${encodeURIComponent(latestVideo.id)}`);
        }
    };

    const openReview = (): void => {
        navigate('/context-studio?view=review');
    };

    const openStuckPractice = (): void => {
        if (topStuck) {
            navigate(
                `/player/${encodeURIComponent(topStuck.videoId)}?sentenceIndex=${topStuck.sentenceIndex}&practice=1`,
            );
            return;
        }
        navigate('/context-studio?view=sentences');
    };

    const primaryStep: DailyStepId | 'reader' = totalDue > 0
        ? 'review'
        : latestVideo
            ? 'continue'
            : topStuck
                ? 'stuck'
                : 'reader';

    const handlePrimaryStart = (): void => {
        if (primaryStep === 'review') {
            openReview();
            return;
        }
        if (primaryStep === 'continue') {
            openLatestVideo();
            return;
        }
        if (primaryStep === 'stuck') {
            openStuckPractice();
            return;
        }
        if (latestReader) {
            navigate(`/reader/${encodeURIComponent(latestReader.videoId)}`);
        }
    };

    const latestVideoTitle = latestVideo
        ? MediaUtil.formatDisplayTitle(latestVideo.displayFileName ?? latestVideo.fileName)
        : '';
    const latestVideoProgressText = (() => {
        if (!latestVideo) {
            return t('dailySession.stepContinueEmpty', { defaultValue: '暂无最近播放记录' });
        }
        if (!latestVideo.isFolder && latestVideo.duration > 0 && latestVideo.current_position > 0) {
            const percent = Math.min(100, Math.round((latestVideo.current_position / latestVideo.duration) * 100));
            return `${t('dailySession.stepContinueProgress', {
                percent,
                defaultValue: `已看 ${percent}%`,
            })} · ${TimeUtil.secondToTimeStrCompact(latestVideo.current_position)}`;
        }
        return t('dailySession.stepContinueStart', { defaultValue: '从头开始播放' });
    })();

    const stuckReasonText = (() => {
        if (!topStuck) {
            return t('dailySession.stepStuckEmpty', { defaultValue: '暂无待攻克卡壳句' });
        }
        if (topStuck.reason === 'low_score' && typeof topStuck.score === 'number') {
            return t('dailySession.reasonLowScore', {
                score: topStuck.score,
                defaultValue: `上次得分 ${topStuck.score}`,
            });
        }
        if (topStuck.reason === 'pronunciation_tag') {
            return t('dailySession.reasonPronunciationTag', { defaultValue: '发音收藏句' });
        }
        return t('dailySession.reasonFrequentReplay', { defaultValue: '高频回放句' });
    })();

    const stepCardClass = (step: DailyStepId, interactive: boolean) => cn(
        'flex flex-col gap-1.5 rounded-lg border px-3 py-2.5 text-left transition-colors',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:ring-offset-1 focus-visible:ring-offset-body',
        primaryStep === step
            ? 'border-accent/45 bg-accent-muted/30'
            : 'border-border/60 bg-surface/60',
        interactive ? 'cursor-pointer hover:border-border hover:bg-surface' : 'opacity-70 cursor-default',
    );

    return (
        <Card variant="default" padding={4}>
            <div data-testid="daily-study-session-card" className="flex flex-col gap-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5 min-w-0">
                        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-accent-muted text-accent">
                            <ListChecks className="h-4 w-4" />
                        </span>
                        <div className="min-w-0">
                            <Heading level={3}>
                                {t('dailySession.title', {
                                    minutes: goalMinutes,
                                    defaultValue: `今日 ${goalMinutes} 分钟学习主线`,
                                })}
                            </Heading>
                            <Text type="supporting" color="secondary">
                                {t('dailySession.subtitle', { defaultValue: '按顺位一步开练，5 秒进入状态' })}
                            </Text>
                        </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                        {latestReader && (
                            <Button
                                size="sm"
                                variant="ghost"
                                icon={<BookOpen className="h-3.5 w-3.5" />}
                                label={t('dailySession.continueReaderCta', { defaultValue: '继续精读' })}
                                onClick={() => navigate(`/reader/${encodeURIComponent(latestReader.videoId)}`)}
                            />
                        )}
                        <Button
                            data-testid="daily-session-primary-cta"
                            size="sm"
                            variant="primary"
                            icon={<Play className="h-3.5 w-3.5 fill-current" />}
                            label={t('dailySession.startPrimary', { defaultValue: '开始今日学习' })}
                            onClick={handlePrimaryStart}
                        />
                    </div>
                </div>

                <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                    {/* ① 原声闪卡复习 */}
                    <button
                        type="button"
                        data-testid="daily-session-step-review"
                        className={stepCardClass('review', true)}
                        onClick={openReview}
                    >
                        <div className="flex items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-1.5 text-sm font-medium text-primary whitespace-nowrap">
                                <Brain className="h-3.5 w-3.5 text-accent shrink-0" />
                                <span>{t('dailySession.stepReviewTitle', { defaultValue: '原声闪卡复习' })}</span>
                            </span>
                            <span className="rounded-md bg-muted px-1.5 py-0.5 text-metadata font-medium text-secondary tabular-nums">
                                1
                            </span>
                        </div>
                        <p className="text-sm text-primary truncate">
                            {totalDue > 0
                                ? t('dailySession.stepReviewDueTotal', {
                                    count: totalDue,
                                    defaultValue: `共 ${totalDue} 项到期`,
                                })
                                : t('dailySession.stepReviewClear', { defaultValue: '今日待复习已清空' })}
                        </p>
                        <p className="text-metadata text-secondary truncate">
                            {totalDue > 0
                                ? t('dailySession.stepReviewDue', {
                                    words: dueWordCount,
                                    sentences: dueSentenceCount,
                                    defaultValue: `${dueWordCount} 词 · ${dueSentenceCount} 金句待复习`,
                                })
                                : t('dailySession.stepReviewClear', { defaultValue: '今日待复习已清空' })}
                        </p>
                    </button>

                    {/* ② 续看上次视频 */}
                    <button
                        type="button"
                        data-testid="daily-session-step-continue"
                        className={stepCardClass('continue', Boolean(latestVideo))}
                        disabled={!latestVideo}
                        onClick={openLatestVideo}
                    >
                        <div className="flex items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-1.5 text-sm font-medium text-primary whitespace-nowrap">
                                <Play className="h-3.5 w-3.5 text-accent shrink-0" />
                                <span>{t('dailySession.stepContinueTitle', { defaultValue: '续看上次视频' })}</span>
                            </span>
                            <span className="rounded-md bg-muted px-1.5 py-0.5 text-metadata font-medium text-secondary tabular-nums">
                                2
                            </span>
                        </div>
                        <p className="text-sm text-primary truncate">
                            {latestVideo
                                ? latestVideoTitle
                                : t('dailySession.stepContinueEmpty', { defaultValue: '暂无最近播放记录' })}
                        </p>
                        <p className="text-metadata text-secondary truncate">
                            {latestVideoProgressText}
                        </p>
                    </button>

                    {/* ③ 卡壳句跟读 */}
                    <button
                        type="button"
                        data-testid="daily-session-step-stuck"
                        className={stepCardClass('stuck', Boolean(topStuck))}
                        onClick={openStuckPractice}
                    >
                        <div className="flex items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-1.5 text-sm font-medium text-primary whitespace-nowrap">
                                <Mic className="h-3.5 w-3.5 text-accent shrink-0" />
                                <span>{t('dailySession.stepStuckTitle', { defaultValue: '卡壳句跟读' })}</span>
                            </span>
                            <span className="rounded-md bg-muted px-1.5 py-0.5 text-metadata font-medium text-secondary tabular-nums">
                                3
                            </span>
                        </div>
                        <p className="text-sm text-primary truncate">
                            {topStuck
                                ? topStuck.text
                                : t('dailySession.stepStuckEmpty', { defaultValue: '暂无待攻克卡壳句' })}
                        </p>
                        <p className="text-metadata text-secondary truncate">
                            {topStuck?.videoTitle ? `${stuckReasonText} · ${topStuck.videoTitle}` : stuckReasonText}
                        </p>
                    </button>
                </div>
            </div>
        </Card>
    );
}
