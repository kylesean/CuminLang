import { useEffect, useState } from 'react';
import {
    Minus,
    Pause,
    Play,
    Plus,
    RotateCcw,
    SkipForward,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@astryxdesign/core/Button';
import { usePlayer } from '@/frontend/features/player/playerStore';
import { useTrainingModeStore } from '@/frontend/features/player/trainingStore';
import { isInteractiveTarget, isTextEntryTarget } from '@/frontend/lib/keyboard';
import type { PracticeUnit } from '../practiceUnit';
import PracticeDiffSentence from './PracticeDiffSentence';

/** 节拍跟读倒计时进度条：按 rAF 流畅刷新剩余留白时间。 */
function BeatPauseMeter({
    untilTs,
    durationMs,
    onSkip,
}: {
    untilTs: number;
    durationMs: number;
    onSkip: () => void;
}) {
    const { t } = useTranslation('practice');
    const [remainingMs, setRemainingMs] = useState(() => Math.max(0, untilTs - Date.now()));

    useEffect(() => {
        let rafId = 0;
        const tick = () => {
            const left = Math.max(0, untilTs - Date.now());
            setRemainingMs(left);
            if (left > 0) {
                rafId = requestAnimationFrame(tick);
            }
        };
        rafId = requestAnimationFrame(tick);
        return () => cancelAnimationFrame(rafId);
    }, [untilTs]);

    const ratio = durationMs > 0 ? Math.max(0, Math.min(1, 1 - remainingMs / durationMs)) : 1;

    return (
        <div className="flex items-center gap-3 rounded-xl border border-success/30 bg-success/8 px-3 py-2">
            <div className="flex-1 flex flex-col gap-1 min-w-0">
                <div className="flex items-center justify-between text-sm font-medium text-success-text">
                    <span>{t('shadowing.beatWaiting', { defaultValue: '请开口跟读 · 停顿倒计时' })}</span>
                    <span className="tabular-nums font-mono">{(remainingMs / 1000).toFixed(1)}s</span>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-success/20">
                    <div
                        className="h-full rounded-full bg-success transition-[width] duration-75"
                        style={{ width: `${Math.round(ratio * 100)}%` }}
                    />
                </div>
            </div>
            <Button
                variant="ghost"
                size="sm"
                icon={<SkipForward className="h-3.5 w-3.5" />}
                label={t('shadowing.beatSkip', { defaultValue: '跳过' })}
                onClick={onSkip}
            />
        </div>
    );
}

export interface BeatShadowingViewProps {
    unit: PracticeUnit;
    translationText: string;
}

/**
 * 节拍留白跟读视图（原训练菜单中的「影子跟读」合流于此）。
 * 无需下载语音识别模型，按句末留白倍率留出跟读停顿后顺畅过渡下一句。
 */
export function BeatShadowingView({
    unit,
    translationText,
}: BeatShadowingViewProps) {
    const { t } = useTranslation('practice');
    const playing = usePlayer((s) => s.playing);
    const shadowingPause = usePlayer((s) => s.shadowingPause);
    const shadowingRatio = useTrainingModeStore((s) => s.config.shadowingRatio);
    const updateConfig = useTrainingModeStore((s) => s.updateConfig);

    useEffect(() => {
        usePlayer.getState().setShadowing?.(true);
        return () => {
            usePlayer.getState().setShadowing?.(false);
        };
    }, []);

    // 节拍跟读支持 Space 一键启停，与禁用后播放器热键形成无缝衔接
    useEffect(() => {
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.defaultPrevented) return;
            if (e.key !== ' ' || e.repeat) return;
            const target = e.target as HTMLElement | null;
            if (isTextEntryTarget(target) || isInteractiveTarget(target)) return;
            e.preventDefault();
            const player = usePlayer.getState();
            if (player.playing || player.shadowingPause !== null) {
                player.pause();
            } else {
                player.gotoSentence(unit.anchor);
                player.play();
            }
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [unit.anchor]);

    const adjustRatio = (delta: number): void => {
        const next = Math.round(Math.max(0.5, Math.min(3.0, shadowingRatio + delta)) * 10) / 10;
        updateConfig({ shadowingRatio: next });
    };

    const isBeatActive = playing || shadowingPause !== null;

    return (
        <div className="flex flex-col gap-3">
            <PracticeDiffSentence unit={unit} />
            {translationText ? (
                <p className="text-sm text-secondary leading-relaxed">{translationText}</p>
            ) : null}

            {shadowingPause && (
                <BeatPauseMeter
                    key={shadowingPause.untilTs}
                    untilTs={shadowingPause.untilTs}
                    durationMs={shadowingPause.durationMs}
                    onSkip={() => usePlayer.getState().nextSentence?.()}
                />
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                <div className="flex items-center gap-2">
                    <Button
                        variant="primary"
                        size="sm"
                        icon={isBeatActive ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                        label={isBeatActive
                            ? t('panel.stop')
                            : t('shadowing.beatStart', { defaultValue: '开始节拍连读' })}
                        onClick={() => {
                            if (isBeatActive) {
                                usePlayer.getState().pause();
                            } else {
                                usePlayer.getState().gotoSentence(unit.anchor);
                                usePlayer.getState().play();
                            }
                        }}
                    />
                    <Button
                        variant="ghost"
                        size="sm"
                        icon={<RotateCcw className="h-3.5 w-3.5" />}
                        label={t('panel.replay')}
                        onClick={() => {
                            usePlayer.getState().gotoSentence(unit.anchor);
                            usePlayer.getState().play();
                        }}
                    />
                </div>

                {/* 句末停顿倍率行内微调 */}
                <div
                    title={t('shadowing.beatRatioTooltip', {
                        defaultValue: '每句播完自动暂停 [原句时长 × {{ratio}}] 留给你跟读（例：4秒原句停 {{ex}}秒）',
                        ratio: shadowingRatio.toFixed(1),
                        ex: (4 * shadowingRatio).toFixed(1),
                    })}
                    className="inline-flex h-[var(--size-element-sm)] items-center gap-1 rounded-lg border border-border/60 bg-muted/40 px-1.5 text-[length:var(--text-supporting-size)] text-secondary"
                >
                    <button
                        type="button"
                        aria-label={t('shadowing.ratioDecrease', { defaultValue: '缩短停顿倍率' })}
                        onClick={() => adjustRatio(-0.2)}
                        className="rounded p-1 hover:bg-muted hover:text-primary transition-colors cursor-pointer"
                    >
                        <Minus className="h-3 w-3" />
                    </button>
                    <span className="px-1 font-mono tabular-nums text-primary">
                        {t('shadowing.beatRatioLabel', { defaultValue: '句末停顿 {{ratio}}×', ratio: shadowingRatio.toFixed(1) })}
                    </span>
                    <button
                        type="button"
                        aria-label={t('shadowing.ratioIncrease', { defaultValue: '延长停顿倍率' })}
                        onClick={() => adjustRatio(0.2)}
                        className="rounded p-1 hover:bg-muted hover:text-primary transition-colors cursor-pointer"
                    >
                        <Plus className="h-3 w-3" />
                    </button>
                </div>
            </div>
        </div>
    );
}
