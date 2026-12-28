import { ArrowRightLeft, AudioLines } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@astryxdesign/core/Button';
import type { PhonemeCoachTip } from '@/common/utils/practice/phonemeCoach';
import { cn } from '@/frontend/lib/utils';

export interface PhonemeCoachCardProps {
    tips: readonly PhonemeCoachTip[];
    /** 是否存在可回放的自录音频，决定是否展示「对比原声/录音」直触按钮。 */
    canCompareAudio?: boolean;
    /** 当前是否正在执行 A/B 对比播放。 */
    isComparing?: boolean;
    /** 录音或评分进行中时禁用播放触发。 */
    disabled?: boolean;
    /** 点击直触原声/录音 A/B 对比播放。 */
    onCompareAudio?: () => void;
}

/**
 * 音素级 GOP 口腔动作私教卡：展示问题词、目标/实测音标对比与一句话可执行口腔指导，
 * 并支持一键直触原声/录音 A/B 对比。
 */
export default function PhonemeCoachCard({
    tips,
    canCompareAudio = false,
    isComparing = false,
    disabled = false,
    onCompareAudio,
}: PhonemeCoachCardProps) {
    const { t } = useTranslation('practice');

    if (tips.length === 0) {
        return null;
    }

    return (
        <div
            data-testid="shadowing-phoneme-feedback"
            className="rounded-lg border border-border/60 bg-surface/60 px-3 py-2.5 space-y-2"
        >
            <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="inline-flex items-center gap-1.5 text-metadata font-medium text-primary">
                    <AudioLines className="h-3.5 w-3.5 text-accent shrink-0" />
                    <span>
                        {t('shadowing.phonemeCoachTitle', { defaultValue: '发音私教 · 口腔动作指导' })}
                    </span>
                </div>
                {canCompareAudio && onCompareAudio && (
                    <Button
                        variant={isComparing ? 'secondary' : 'ghost'}
                        size="sm"
                        icon={<ArrowRightLeft className="h-3.5 w-3.5" />}
                        label={isComparing
                            ? t('shadowing.abStop', { defaultValue: '停止对比' })
                            : t('shadowing.coachCompareAction', { defaultValue: '对比原声/录音' })}
                        isDisabled={disabled}
                        onClick={onCompareAudio}
                    />
                )}
            </div>

            <ul className="space-y-1.5">
                {tips.map((item, idx) => {
                    const contrast = item.heardIpa && item.heardIpa !== item.ipa
                        ? `/${item.ipa}/ → /${item.heardIpa}/`
                        : `/${item.ipa}/`;
                    const isError = item.status === 'error';
                    return (
                        <li
                            key={`${item.word}-${item.ipa}-${idx}`}
                            data-testid="phoneme-coach-tip"
                            className="flex flex-col gap-1 rounded-md border border-border/40 bg-body/60 px-2.5 py-2 sm:flex-row sm:items-baseline sm:gap-2.5"
                        >
                            <div className="flex items-center gap-1.5 shrink-0">
                                <span
                                    className={cn(
                                        'inline-flex items-center rounded-md px-1.5 py-0.5 text-metadata font-medium',
                                        isError
                                            ? 'bg-error/15 text-error-text'
                                            : 'bg-warning-muted text-warning-text',
                                    )}
                                >
                                    {item.word}
                                </span>
                                <span className="font-mono text-metadata font-medium text-primary">
                                    {contrast}
                                </span>
                            </div>
                            <p className="min-w-0 flex-1 text-sm text-secondary">
                                {item.tip}
                            </p>
                        </li>
                    );
                })}
            </ul>
        </div>
    );
}
