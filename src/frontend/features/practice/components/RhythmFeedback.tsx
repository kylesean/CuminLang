import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { SentencePracticeResultVO } from '@/common/contracts/sentence-practice';
import type { RhythmTrendVO } from '@/common/learning/rhythmTrend';
import { cn } from '@/frontend/lib/utils';

export interface RhythmFeedbackProps {
    feedback: NonNullable<SentencePracticeResultVO['rhythm']>;
    trend?: RhythmTrendVO | null;
}

/**
 * 跟读节奏反馈：语速、重读位置与可解释提示。
 *
 * 只展示本地声学信号，不冒充发音准确度评分。
 */
export function RhythmFeedback({
    feedback,
    trend,
}: RhythmFeedbackProps) {
    const { t } = useTranslation('practice');
    const [wordsExpanded, setWordsExpanded] = useState(false);
    const hasLongWordList = feedback.words.length > 10;
    const showWords = !hasLongWordList || wordsExpanded;
    const paceLabel = feedback.pace === 'fast'
        ? t('rhythm.paceFast', { defaultValue: '偏快' })
        : feedback.pace === 'slow'
            ? t('rhythm.paceSlow', { defaultValue: '偏慢' })
            : feedback.pace === 'steady'
                ? t('rhythm.paceSteady', { defaultValue: '接近原速' })
                : null;
    const noteText = (note: (typeof feedback.notes)[number]): string => {
        if (note === 'pace-fast') return t('rhythm.noteFast', { defaultValue: '整体语速偏快，重读容易糊在一起。' });
        if (note === 'pace-slow') return t('rhythm.noteSlow', { defaultValue: '整体语速偏慢，可以试着更连贯地连读。' });
        if (note === 'syllables-fewer') {
            return t('rhythm.noteSyllablesFewer', {
                defaultValue: '比参考音节少了一些，可能有音节被吞掉或连读过度。',
            });
        }
        if (note === 'syllables-more') {
            return t('rhythm.noteSyllablesMore', {
                defaultValue: '比参考音节多了一些，可能把辅音拆成了独立音节。',
            });
        }
        if (note === 'stress-shifted') {
            return t('rhythm.noteStressShifted', {
                defaultValue: '多数词的重音位置和词典不同，试着把重音放回标注的音节。',
            });
        }
        return t('rhythm.noteFlat', { defaultValue: '重音起伏不明显，找一两个关键词说得更重。' });
    };

    return (
        <div
            data-testid="practice-rhythm-feedback"
            className="flex flex-col gap-1.5 rounded-xl border border-border/50 bg-body/50 px-3 py-2"
        >
            <div className="flex flex-wrap items-center gap-2 text-sm text-secondary">
                <span className="font-medium text-primary">
                    {t('rhythm.title', { defaultValue: '节奏与重读' })}
                </span>
                {paceLabel && (
                    <span className="rounded-full bg-muted px-2 py-0.5 font-mono text-metadata tabular-nums">
                        {t('rhythm.pace', {
                            defaultValue: '语速 {{pace}}',
                            pace: paceLabel,
                        })}
                    </span>
                )}
                {feedback.paceRatio !== null && (
                    <span
                        className="rounded-full bg-muted px-2 py-0.5 font-mono text-metadata tabular-nums"
                        title={t('rhythm.paceRatioHint', {
                            defaultValue: '词均时长相对原声倍率（1.00× 为原速，>1.20× 偏慢，<0.85× 偏快）',
                        })}
                    >
                        {feedback.paceRatio.toFixed(2)}×
                    </span>
                )}
            </div>
            {showWords && (
                <div className="flex flex-wrap items-baseline gap-x-1.5 gap-y-1 text-metadata leading-relaxed">
                    {feedback.words.map((word, index) => (
                        <span
                            key={`${word.word}-${index}`}
                            title={word.durationSec === null
                                ? t('rhythm.missingWord', { defaultValue: '这句没有说完整' })
                                : word.phonetic
                                    ? `${word.phonetic}${word.stressAligned === false ? ` · ${t('rhythm.stressShiftedWord', { defaultValue: '重音位置与词典不同' })}` : ''}`
                                    : undefined}
                            className={cn(
                                'transition-colors',
                                word.stressAligned === false
                                    ? 'font-semibold text-warning-text underline decoration-warning/50 decoration-2 underline-offset-4'
                                    : word.stressed
                                    ? 'font-semibold text-accent underline decoration-accent/50 decoration-2 underline-offset-4'
                                    : word.durationSec === null
                                        ? 'text-secondary/50 line-through'
                                        : 'text-secondary',
                            )}
                        >
                            {word.word}
                        </span>
                    ))}
                </div>
            )}
            {feedback.notes.length > 0 && (
                <ul className="flex flex-col gap-0.5 text-sm leading-relaxed text-secondary">
                    {feedback.notes.map((note) => (
                        <li key={note}>{noteText(note)}</li>
                    ))}
                </ul>
            )}
            {hasLongWordList && (
                <div>
                    <button
                        type="button"
                        onClick={() => setWordsExpanded((prev) => !prev)}
                        className="text-metadata text-secondary hover:text-primary transition-colors cursor-pointer"
                    >
                        {wordsExpanded
                            ? t('rhythm.wordStressHide', { defaultValue: '收起逐词重读' })
                            : t('rhythm.wordStressShow', {
                                defaultValue: '查看逐词重读 ({{count}} 词)',
                                count: feedback.words.length,
                            })}
                    </button>
                </div>
            )}
            {trend && trend.verdict !== 'insufficient' && trend.points.length > 0 && (
                <div
                    data-testid="practice-rhythm-trend"
                    className="flex flex-wrap items-center gap-2 border-t border-border/40 pt-1.5 text-metadata text-secondary"
                >
                    <span className="font-medium text-primary">
                        {t('rhythm.trendTitle', { defaultValue: '最近几次' })}
                    </span>
                    <span
                        className={cn(
                            'rounded-full px-2 py-0.5 font-medium',
                            trend.verdict === 'improving'
                                ? 'bg-success/10 text-success-text'
                                : trend.verdict === 'regressing'
                                    ? 'bg-warning/10 text-warning-text'
                                    : 'bg-muted text-secondary',
                        )}
                    >
                        {trend.verdict === 'improving'
                            ? t('rhythm.trendImproving', { defaultValue: '在变稳' })
                            : trend.verdict === 'regressing'
                                ? t('rhythm.trendRegressing', { defaultValue: '有波动' })
                                : t('rhythm.trendSteady', { defaultValue: '基本持平' })}
                    </span>
                    <span className="font-mono tabular-nums">
                        {t('rhythm.trendSamples', {
                            defaultValue: '{{count}} 次有录音的练习',
                            count: trend.points.length,
                        })}
                    </span>
                    {trend.stressDelta !== null && trend.stressDelta !== 0 && (
                        <span className="font-mono tabular-nums">
                            {t('rhythm.trendStress', {
                                defaultValue: '重音错位 {{delta}}',
                                delta: trend.stressDelta > 0 ? `+${trend.stressDelta}` : trend.stressDelta,
                            })}
                        </span>
                    )}
                </div>
            )}
        </div>
    );
}
