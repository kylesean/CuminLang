import { useMemo, useState } from 'react';
import { Bookmark, ListChecks, Volume2, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { toast } from 'react-hot-toast';
import { Button } from '@astryxdesign/core/Button';
import { IconButton } from '@astryxdesign/core/IconButton';

import { cn } from '@/frontend/lib/utils';
import { usePlaybackSession } from '@/frontend/features/player/playbackSessionStore';
import { buildLearningSessionKey } from '@/frontend/features/player/learningSessionStore';
import { usePlayer } from '@/frontend/features/player/playerStore';
import useTranslationStore from '@/frontend/features/player/translationStore';
import useSetting from '@/frontend/features/settings/settingsStore';
import {
    selectTopStruggleSentences,
    useSentenceFrictionStore,
    type SentenceFrictionEntry,
} from '@/frontend/features/player/sentenceFrictionStore';
import usePracticePanel from '@/frontend/features/practice/practiceStore';
import { setPlayerViewMode } from '@/frontend/features/player/lib/player-view-controller';
import { contextStudioApi } from '@/frontend/features/context-studio/contextStudioApi';
import { useRecapPromptStore } from './recapPromptStore';

/**
 * 片尾 10 秒轻战报（进度 >= 90% 或自然结束时出现）。
 *
 * 读取隐式卡壳句捕获结果，展示本集查词数与 Top 3 卡壳句；
 * 每句支持一键重听原声与一键收藏金句，主动作直开跟读工坊定位首个卡壳句，
 * 无卡壳句时优雅回退到完整复盘。
 */
export default function RecapEndedPrompt() {
    const { t } = useTranslation('player');
    const { t: tRecap } = useTranslation('recap');
    const videoId = usePlaybackSession((state) => state.videoId);
    const srtHash = usePlaybackSession((state) => state.srtHash);
    const promptKey = useRecapPromptStore((state) => state.promptKey);
    const dismiss = useRecapPromptStore((state) => state.dismiss);
    const setRecapOpen = useRecapPromptStore((state) => state.setRecapOpen);
    const endRecapMode = useSetting((state) => state.values.get('learning.endRecapMode') ?? 'banner');

    const frictionSessionKey = useSentenceFrictionStore((state) => state.sessionKey);
    const frictionEntries = useSentenceFrictionStore((state) => state.entries);
    const lookedUpWords = useSentenceFrictionStore((state) => state.lookedUpWords);

    const [savedKeys, setSavedKeys] = useState<Record<string, boolean>>({});
    const [savingKeys, setSavingKeys] = useState<Record<string, boolean>>({});

    const sessionKey = buildLearningSessionKey(videoId ?? null, srtHash ?? null);
    const isCurrentFriction = Boolean(sessionKey) && frictionSessionKey === sessionKey;

    const topStruggles = useMemo(
        () => (isCurrentFriction ? selectTopStruggleSentences(frictionEntries, 3) : []),
        [frictionEntries, isCurrentFriction],
    );
    const lookupCount = isCurrentFriction ? lookedUpWords.length : 0;

    if (endRecapMode === 'off' || promptKey === null || promptKey !== sessionKey) {
        return null;
    }

    const hasBriefData = topStruggles.length > 0 || lookupCount > 0;

    const jumpToSentence = (entry: SentenceFrictionEntry) => {
        const player = usePlayer.getState();
        const start = player.srtTender
            ? player.srtTender.mapSeekTime(entry.sentence).start
            : (entry.sentence.adjustedStart ?? entry.sentence.start);
        player.seekToTarget({ time: start, target: entry.sentence, play: true });
    };

    const handleSaveSentence = async (entry: SentenceFrictionEntry) => {
        const { sentence } = entry;
        if (!videoId || savedKeys[sentence.key] || savingKeys[sentence.key]) {
            return;
        }
        setSavingKeys((prev) => ({ ...prev, [sentence.key]: true }));
        try {
            const translation = useTranslationStore.getState().translations.get(sentence.translationKey) ?? '';
            await contextStudioApi.saveSentence({
                sentenceKey: sentence.key,
                videoId,
                fileHash: sentence.fileHash,
                sentenceIndex: sentence.index,
                startTime: sentence.adjustedStart ?? sentence.start,
                endTime: sentence.adjustedEnd ?? sentence.end,
                text: sentence.text,
                textZh: sentence.textZH || translation || '',
            });
            setSavedKeys((prev) => ({ ...prev, [sentence.key]: true }));
            toast.success(t('sideSentence.sentenceSaved'));
        } catch {
            toast.error(t('sideSentence.sentenceSaveFailed'));
        } finally {
            setSavingKeys((prev) => ({ ...prev, [sentence.key]: false }));
        }
    };

    const handleOpenFullRecap = () => {
        dismiss();
        setRecapOpen(true);
    };

    const handlePracticeStruggles = () => {
        const first = topStruggles[0];
        if (!first) {
            handleOpenFullRecap();
            return;
        }
        const player = usePlayer.getState();
        const start = player.srtTender
            ? player.srtTender.mapSeekTime(first.sentence).start
            : (first.sentence.adjustedStart ?? first.sentence.start);
        player.seekToTarget({ time: start, target: first.sentence, play: false });
        player.pause();
        usePracticePanel.getState().setMode('shadowing');
        setPlayerViewMode('practice');
        dismiss();
    };

    return (
        <div className="px-3 pb-1.5" data-testid="recap-ended-prompt">
            <div className="flex flex-col gap-2 rounded-lg border border-border/70 bg-surface/95 px-3 py-2 text-primary shadow-xs">
                <div className="flex items-center justify-between gap-3">
                    <div className="flex min-w-0 items-center gap-2.5">
                        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-accent-bg/10 text-accent">
                            <ListChecks className="h-4 w-4" />
                        </span>
                        <div className="min-w-0">
                            <p className="truncate text-sm font-medium text-primary">
                                {hasBriefData ? tRecap('quickBrief.title') : t('learningSummary.endedTitle')}
                            </p>
                            <p className="truncate text-metadata text-secondary">
                                {hasBriefData
                                    ? tRecap('quickBrief.stats', {
                                        lookups: lookupCount,
                                        struggles: topStruggles.length,
                                    })
                                    : t('learningSummary.endedHint')}
                            </p>
                        </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                        {topStruggles.length > 0 ? (
                            <>
                                <Button
                                    variant="primary"
                                    size="sm"
                                    label={tRecap('quickBrief.practiceStruggles')}
                                    onClick={handlePracticeStruggles}
                                />
                                <Button
                                    variant="secondary"
                                    size="sm"
                                    label={tRecap('quickBrief.fullRecap')}
                                    onClick={handleOpenFullRecap}
                                />
                            </>
                        ) : (
                            <Button
                                variant="primary"
                                size="sm"
                                label={tRecap('cta')}
                                onClick={handleOpenFullRecap}
                            />
                        )}
                        <IconButton
                            variant="ghost"
                            size="sm"
                            icon={<X className="h-3.5 w-3.5" />}
                            label={t('learningSummary.endedDismiss')}
                            tooltip={t('learningSummary.endedDismiss')}
                            onClick={dismiss}
                        />
                    </div>
                </div>

                {topStruggles.length > 0 && (
                    <ul
                        className="divide-y divide-border/50 rounded-md border border-border/60 bg-muted/30"
                        data-testid="recap-struggle-list"
                    >
                        {topStruggles.map((entry) => {
                            const isSaved = Boolean(savedKeys[entry.sentence.key]);
                            const isSaving = Boolean(savingKeys[entry.sentence.key]);
                            return (
                                <li
                                    key={entry.sentenceKey}
                                    data-testid="recap-struggle-item"
                                    className="flex items-center justify-between gap-2 px-2.5 py-1.5"
                                >
                                    <div className="min-w-0 flex-1">
                                        <p className="truncate text-sm text-primary">
                                            {entry.sentence.text}
                                        </p>
                                        {entry.lookedUpWords.length > 0 && (
                                            <p className="truncate text-metadata text-secondary">
                                                {entry.lookedUpWords.join(' · ')}
                                            </p>
                                        )}
                                    </div>
                                    <div className="flex shrink-0 items-center gap-1">
                                        <IconButton
                                            variant="ghost"
                                            size="sm"
                                            icon={<Volume2 className="h-3.5 w-3.5" />}
                                            label={tRecap('quickBrief.replayAudio')}
                                            tooltip={tRecap('quickBrief.replayAudio')}
                                            onClick={() => jumpToSentence(entry)}
                                        />
                                        <IconButton
                                            variant="ghost"
                                            size="sm"
                                            isDisabled={isSaving}
                                            icon={(
                                                <Bookmark
                                                    className={cn(
                                                        'h-3.5 w-3.5',
                                                        isSaved && 'fill-current text-accent',
                                                    )}
                                                />
                                            )}
                                            label={isSaved ? tRecap('quickBrief.savedSentence') : tRecap('quickBrief.saveSentence')}
                                            tooltip={isSaved ? tRecap('quickBrief.savedSentence') : tRecap('quickBrief.saveSentence')}
                                            onClick={() => {
                                                void handleSaveSentence(entry);
                                            }}
                                        />
                                    </div>
                                </li>
                            );
                        })}
                    </ul>
                )}
            </div>
        </div>
    );
}
