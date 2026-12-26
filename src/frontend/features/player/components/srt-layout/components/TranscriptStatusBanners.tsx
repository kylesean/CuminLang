import { useTranslation as useI18nTranslation } from 'react-i18next';
import { AudioLines, X } from 'lucide-react';
import type { SubtitleTrackOrigin } from '@/common/contracts/subtitle-resolution';
import type { TranscriptVocabularyFilter } from '@/frontend/features/player/transcriptVocabulary';

export interface TranscriptStatusBannersProps {
    showAutoAsrHint: boolean;
    subtitleOrigin: SubtitleTrackOrigin | null;
    isGenerating: boolean;
    generationProgress: string | null;
    cancelling: boolean;
    hasActiveTask: boolean;
    hasLocalAsrTrack: boolean;
    switchingTrack: boolean;
    onCancelGeneration: () => void;
    onSwitchToLocalAsr: () => void;
    onRegenerateLocalSubtitle: () => void;
    onDismissOriginHint: () => void;
    vocabularyFilter: TranscriptVocabularyFilter;
    shownSentenceCount: number;
    totalSentenceCount: number;
    onClearVocabularyFilter: () => void;
}

/**
 * 文稿顶部状态提示条：
 * - 自动字幕/时间轴异常质量提示条与本地重识入口；
 * - 词汇筛选生效时的可撤销状态条。
 */
export function TranscriptStatusBanners({
    showAutoAsrHint,
    subtitleOrigin,
    isGenerating,
    generationProgress,
    cancelling,
    hasActiveTask,
    hasLocalAsrTrack,
    switchingTrack,
    onCancelGeneration,
    onSwitchToLocalAsr,
    onRegenerateLocalSubtitle,
    onDismissOriginHint,
    vocabularyFilter,
    shownSentenceCount,
    totalSentenceCount,
    onClearVocabularyFilter,
}: TranscriptStatusBannersProps) {
    const { t } = useI18nTranslation('player');

    return (
        <>
            {showAutoAsrHint && (
                <div
                    className="shrink-0 px-3 py-1.5 border-b border-border/40 bg-muted/40 flex items-center justify-between gap-2 text-metadata"
                    data-testid="transcript-auto-asr-hint"
                >
                    <span className="min-w-0 flex-1 text-secondary truncate">
                        {isGenerating
                            ? (generationProgress ?? t('subtitleGeneration.running'))
                            /* 文案必须按「当前轨的真实来源」分流：
                               作者轨也可能带 timing_anomaly，此时说成「平台自动字幕」是错的。 */
                            : subtitleOrigin === 'auto_asr'
                                ? (hasLocalAsrTrack
                                    ? t('subtitleOrigin.autoAsrWithLocalReady')
                                    : t('subtitleOrigin.autoAsrHint'))
                                : (hasLocalAsrTrack
                                    ? t('subtitleOrigin.timingAnomalyWithLocalReady')
                                    : t('subtitleOrigin.timingAnomalyHint'))}
                    </span>
                    <div className="flex items-center gap-1 shrink-0">
                        {isGenerating ? (
                            <button
                                type="button"
                                disabled={cancelling || !hasActiveTask}
                                onClick={onCancelGeneration}
                                className="shrink-0 whitespace-nowrap rounded px-1.5 py-0.5 text-secondary hover:text-primary hover:bg-muted/80 transition-colors cursor-pointer disabled:opacity-50"
                            >
                                {t('subtitleGeneration.cancel')}
                            </button>
                        ) : hasLocalAsrTrack ? (
                            <button
                                type="button"
                                disabled={switchingTrack}
                                onClick={onSwitchToLocalAsr}
                                className="inline-flex items-center gap-1 shrink-0 whitespace-nowrap rounded px-1.5 py-0.5 font-medium text-accent hover:bg-accent-muted/20 transition-colors cursor-pointer disabled:opacity-50"
                            >
                                <AudioLines className="h-3.5 w-3.5 shrink-0" />
                                <span>{t('subtitleOrigin.switchToLocal')}</span>
                            </button>
                        ) : (
                            <button
                                type="button"
                                onClick={onRegenerateLocalSubtitle}
                                className="inline-flex items-center gap-1 shrink-0 whitespace-nowrap rounded px-1.5 py-0.5 font-medium text-accent hover:bg-accent-muted/20 transition-colors cursor-pointer"
                            >
                                <AudioLines className="h-3.5 w-3.5 shrink-0" />
                                <span>{t('subtitleOrigin.regenerate')}</span>
                            </button>
                        )}
                        <button
                            type="button"
                            onClick={onDismissOriginHint}
                            aria-label={t('subtitleOrigin.dismissHint')}
                            className="p-0.5 rounded text-secondary hover:text-primary hover:bg-muted/80 transition-colors cursor-pointer"
                        >
                            <X className="h-3.5 w-3.5" />
                        </button>
                    </div>
                </div>
            )}

            {/*
              筛选生效时给出可撤销的状态条：文稿突然变短却没有解释，用户会以为
              字幕丢了。条上直接写明筛掉了多少句，并保留一键回到全部。
            */}
            {vocabularyFilter !== 'all' && (
                <div
                    className="shrink-0 px-3 py-1.5 border-b border-border/40 bg-accent-muted/10 flex items-center justify-between gap-2 text-metadata"
                    data-testid="transcript-vocabulary-filter-active"
                >
                    <span className="text-secondary truncate">
                        {t('transcriptVocabulary.filteringHint', {
                            shown: shownSentenceCount,
                            total: totalSentenceCount,
                            defaultValue: '只显示 {{shown}} / {{total}} 句',
                        })}
                    </span>
                    <button
                        type="button"
                        onClick={onClearVocabularyFilter}
                        className="shrink-0 rounded px-1.5 py-0.5 text-accent hover:bg-accent-muted/20 transition-colors cursor-pointer"
                    >
                        {t('transcriptVocabulary.clearFilter', { defaultValue: '显示全部' })}
                    </button>
                </div>
            )}
        </>
    );
}
