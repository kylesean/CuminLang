import React, { useEffect } from 'react';
import useSWR from 'swr';
import { useForm, useWatch, type PathValue } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { AudioLines, Captions, ListChecks } from 'lucide-react';

import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Divider } from '@astryxdesign/core/Divider';
import { HStack } from '@astryxdesign/core/HStack';
import type { IconType } from '@astryxdesign/core/Icon';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Slider } from '@astryxdesign/core/Slider';
import { Switch } from '@astryxdesign/core/Switch';
import { Text } from '@astryxdesign/core/Text';
import { VStack } from '@astryxdesign/core/VStack';

import {
    CHUNK_HIGHLIGHT_MODES,
    DAILY_GOAL_MINUTES_OPTIONS,
    END_RECAP_MODES,
    PRONUNCIATION_COACH_LEVELS,
    SLOW_REPLAY_RATES,
    type ChunkHighlightMode,
    type DailyGoalMinutes,
    type EndRecapMode,
    type PronunciationCoachLevel,
    type SlowReplayRate,
} from '@/common/contracts/runtime-settings';
import { VOCABULARY_GUIDANCE_LEVELS, type VocabularyGuidance } from '@/common/types/vocabulary';
import type { LearningSettingDetailVO, LearningSettingSaveVO } from '@/common/types/vo/learning-setting-vo';
import { useTrainingModeStore } from '@/frontend/features/player/trainingStore';
import {
    SettingField,
    SettingSection,
    SettingsLoadingSkeleton,
} from '@/frontend/features/settings/components/form';
import SettingsPageShell from '@/frontend/features/settings/components/form/SettingsPageShell';
import { SETTINGS_DETAIL_SWR_OPTIONS, settingsApi } from '@/frontend/features/settings/settingsApi';
import { useAutoSaveSettingsForm } from '@/frontend/features/settings/useAutoSaveSettingsForm';
import { getRendererLogger } from '@/frontend/log/simple-logger';

const logger = getRendererLogger('LearningPlaybackSetting');

const REPEAT_TIMES_OPTIONS = ['2', '3', '4', '5'] as const;

/**
 * 统一卡片行容器：保证每张 `Card padding={0}` 内部行内边距一致且分隔线拉通到卡片边缘。
 */
const SettingCardRow: React.FC<{ children: React.ReactNode }> = ({ children }) => (
    <div className="px-4 py-3">{children}</div>
);

/**
 * 学习与播放设置页：收口字幕体验、听觉训练与发音私教、片尾战报与每日主线三类策略。
 */
const LearningPlaybackSetting: React.FC = () => {
    const { t } = useTranslation('settings');
    const navigate = useNavigate();

    const { data: detail, error: loadError } = useSWR<LearningSettingDetailVO>(
        'settings/learning/detail',
        () => settingsApi.getLearning(),
        SETTINGS_DETAIL_SWR_OPTIONS,
    );

    const form = useForm<LearningSettingSaveVO>();
    const { setValue } = form;
    const watched = useWatch({ control: form.control });

    const { ready, error: autoSaveError, initialize, flush } = useAutoSaveSettingsForm<LearningSettingSaveVO>({
        form,
        detailKey: 'settings/learning/detail',
        onSave: async (values) => {
            logger.debug('saving learning settings', { values });
            await settingsApi.saveLearning(values);
        },
    });

    const trainingConfig = useTrainingModeStore((s) => s.config);
    const updateTrainingConfig = useTrainingModeStore((s) => s.updateConfig);
    const skipGap = useTrainingModeStore((s) => s.skipGap);
    const setSkipGap = useTrainingModeStore((s) => s.setSkipGap);
    const rewindOnResume = useTrainingModeStore((s) => s.rewindOnResume);
    const setRewindOnResume = useTrainingModeStore((s) => s.setRewindOnResume);

    useEffect(() => {
        if (!detail) {
            return;
        }
        initialize(detail);
    }, [detail, initialize]);

    if (loadError && !detail) {
        return (
            <SettingsPageShell
                title={t('learning.title')}
                description={t('learning.description')}
            >
                <Banner
                    role="alert"
                    status="error"
                    title={loadError instanceof Error ? loadError.message : String(loadError)}
                />
            </SettingsPageShell>
        );
    }

    if (!ready || !detail || watched.vocabularyGuidance === undefined) {
        return (
            <SettingsLoadingSkeleton
                title={t('learning.title')}
                description={t('learning.description')}
            />
        );
    }

    const updateField = <K extends keyof LearningSettingSaveVO>(
        key: K,
        value: LearningSettingSaveVO[K],
    ) => {
        setValue(key, value as PathValue<LearningSettingSaveVO, K>, {
            shouldDirty: true,
            shouldTouch: true,
        });
    };

    const vocabularyGuidanceLabels: Record<VocabularyGuidance, string> = {
        off: t('learning.vocabularyGuidanceOff'),
        calm: t('learning.vocabularyGuidanceCalm'),
        coach: t('learning.vocabularyGuidanceCoach'),
        intensive: t('learning.vocabularyGuidanceIntensive'),
    };

    const chunkHighlightLabels: Record<ChunkHighlightMode, string> = {
        off: t('learning.chunkHighlightOff'),
        subtle: t('learning.chunkHighlightSubtle'),
        active: t('learning.chunkHighlightActive'),
    };

    const coachLevelLabels: Record<PronunciationCoachLevel, string> = {
        basic: t('learning.coachLevelBasic'),
        phoneme: t('learning.coachLevelPhoneme'),
    };

    const endRecapLabels: Record<EndRecapMode, string> = {
        banner: t('learning.endRecapModeBanner'),
        auto: t('learning.endRecapModeAuto'),
        off: t('learning.endRecapModeOff'),
    };

    const shadowingRatio = Math.min(3.0, Math.max(0.5, trainingConfig.shadowingRatio));
    const clampedRepeatTimes = String(Math.min(5, Math.max(2, Math.round(trainingConfig.repeatTimes))));

    return (
        <form
            onSubmit={(event) => {
                event.preventDefault();
                flush().catch((error) => {
                    logger.error('flush learning settings failed', { error });
                });
            }}
        >
            <SettingsPageShell
                title={t('learning.title')}
                description={t('learning.description')}
            >
                <VStack gap={6} width="100%">
                    {autoSaveError && (
                        <Banner
                            role="alert"
                            status="error"
                            title={autoSaveError}
                        />
                    )}

                    {/* ① 字幕与播放体验 */}
                    <SettingSection
                        title={t('learning.sections.playback')}
                        description={t('learning.sections.playbackDesc')}
                        icon={Captions as unknown as IconType}
                    >
                        <Card variant="default" padding={0} width="100%">
                            <SettingCardRow>
                                <SettingField
                                    title={t('learning.autoPlayNextTitle')}
                                    description={t('learning.autoPlayNextDescription')}
                                >
                                    <Switch
                                        label={t('learning.autoPlayNextTitle')}
                                        isLabelHidden
                                        value={Boolean(watched.autoPlayNext)}
                                        onChange={(checked) => updateField('autoPlayNext', checked)}
                                    />
                                </SettingField>
                            </SettingCardRow>

                            <Divider variant="subtle" />

                            <SettingCardRow>
                                <SettingField
                                    title={t('learning.pauseOnWordHoverTitle')}
                                    description={t('learning.pauseOnWordHoverDescription')}
                                >
                                    <Switch
                                        label={t('learning.pauseOnWordHoverTitle')}
                                        isLabelHidden
                                        value={Boolean(watched.pauseOnWordHover)}
                                        onChange={(checked) => updateField('pauseOnWordHover', checked)}
                                    />
                                </SettingField>
                            </SettingCardRow>

                            <Divider variant="subtle" />

                            <SettingCardRow>
                                <SettingField
                                    title={t('learning.vocabularyGuidanceTitle')}
                                    description={t('learning.vocabularyGuidanceDescription')}
                                >
                                    <div className="shrink-0">
                                        <SegmentedControl
                                            label={t('learning.vocabularyGuidanceTitle')}
                                            value={watched.vocabularyGuidance}
                                            onChange={(val) => updateField('vocabularyGuidance', val as VocabularyGuidance)}
                                            size="sm"
                                        >
                                            {VOCABULARY_GUIDANCE_LEVELS.map((level) => (
                                                <SegmentedControlItem
                                                    key={level}
                                                    value={level}
                                                    label={vocabularyGuidanceLabels[level]}
                                                />
                                            ))}
                                        </SegmentedControl>
                                    </div>
                                </SettingField>
                            </SettingCardRow>

                            <Divider variant="subtle" />

                            <SettingCardRow>
                                <SettingField
                                    title={t('learning.adaptiveChineseTitle')}
                                    description={t('learning.adaptiveChineseDescription')}
                                >
                                    <Switch
                                        label={t('learning.adaptiveChineseTitle')}
                                        isLabelHidden
                                        value={Boolean(watched.adaptiveChinese)}
                                        onChange={(checked) => updateField('adaptiveChinese', checked)}
                                    />
                                </SettingField>
                            </SettingCardRow>

                            <Divider variant="subtle" />

                            <SettingCardRow>
                                <SettingField
                                    title={t('learning.chunkHighlightTitle')}
                                    description={t('learning.chunkHighlightDescription')}
                                >
                                    <div className="shrink-0">
                                        <SegmentedControl
                                            label={t('learning.chunkHighlightTitle')}
                                            value={watched.chunkHighlight ?? 'subtle'}
                                            onChange={(val) => updateField('chunkHighlight', val as ChunkHighlightMode)}
                                            size="sm"
                                        >
                                            {CHUNK_HIGHLIGHT_MODES.map((mode) => (
                                                <SegmentedControlItem
                                                    key={mode}
                                                    value={mode}
                                                    label={chunkHighlightLabels[mode]}
                                                />
                                            ))}
                                        </SegmentedControl>
                                    </div>
                                </SettingField>
                            </SettingCardRow>

                            <Divider variant="subtle" />

                            <SettingCardRow>
                                <SettingField
                                    title={t('learning.sceneCuesTitle')}
                                    description={t('learning.sceneCuesDescription')}
                                >
                                    <Switch
                                        label={t('learning.sceneCuesTitle')}
                                        isLabelHidden
                                        value={Boolean(watched.sceneCues)}
                                        onChange={(checked) => updateField('sceneCues', checked)}
                                    />
                                </SettingField>
                            </SettingCardRow>

                            <Divider variant="subtle" />

                            <SettingCardRow>
                                <SettingField
                                    title={t('learning.autoRefineWithLocalAsrTitle')}
                                    description={t('learning.autoRefineWithLocalAsrDescription')}
                                >
                                    <Switch
                                        label={t('learning.autoRefineWithLocalAsrTitle')}
                                        isLabelHidden
                                        value={Boolean(watched.autoRefineWithLocalAsr)}
                                        onChange={(checked) => updateField('autoRefineWithLocalAsr', checked)}
                                    />
                                </SettingField>
                            </SettingCardRow>
                        </Card>
                    </SettingSection>

                    <Divider />

                    {/* ② 听觉训练与发音私教 */}
                    <SettingSection
                        title={t('learning.sections.training')}
                        description={t('learning.sections.trainingDesc')}
                        icon={AudioLines as unknown as IconType}
                    >
                        <Card variant="default" padding={0} width="100%">
                            <SettingCardRow>
                                <SettingField
                                    title={t('learning.slowReplayRateTitle')}
                                    description={t('learning.slowReplayRateDescription')}
                                >
                                    <div className="shrink-0">
                                        <SegmentedControl
                                            label={t('learning.slowReplayRateTitle')}
                                            value={watched.slowReplayRate ?? '0.8'}
                                            onChange={(val) => updateField('slowReplayRate', val as SlowReplayRate)}
                                            size="sm"
                                        >
                                            {SLOW_REPLAY_RATES.map((rate) => (
                                                <SegmentedControlItem
                                                    key={rate}
                                                    value={rate}
                                                    label={`${rate}×`}
                                                />
                                            ))}
                                        </SegmentedControl>
                                    </div>
                                </SettingField>
                            </SettingCardRow>

                            <Divider variant="subtle" />

                            <SettingCardRow>
                                <SettingField
                                    title={t('learning.coachLevelTitle')}
                                    description={t('learning.coachLevelDescription')}
                                >
                                    <div className="shrink-0">
                                        <SegmentedControl
                                            label={t('learning.coachLevelTitle')}
                                            value={watched.coachLevel ?? 'phoneme'}
                                            onChange={(val) => updateField('coachLevel', val as PronunciationCoachLevel)}
                                            size="sm"
                                        >
                                            {PRONUNCIATION_COACH_LEVELS.map((level) => (
                                                <SegmentedControlItem
                                                    key={level}
                                                    value={level}
                                                    label={coachLevelLabels[level]}
                                                />
                                            ))}
                                        </SegmentedControl>
                                    </div>
                                </SettingField>
                            </SettingCardRow>

                            <Divider variant="subtle" />

                            <SettingCardRow>
                                <SettingField
                                    title={t('learning.connectedSpeechHintsTitle')}
                                    description={t('learning.connectedSpeechHintsDescription')}
                                >
                                    <Switch
                                        label={t('learning.connectedSpeechHintsTitle')}
                                        isLabelHidden
                                        value={Boolean(watched.connectedSpeechHints)}
                                        onChange={(checked) => updateField('connectedSpeechHints', checked)}
                                    />
                                </SettingField>
                            </SettingCardRow>

                            <Divider variant="subtle" />

                            <SettingCardRow>
                                <SettingField
                                    title={t('learning.shadowingRatioTitle')}
                                    description={t('learning.shadowingRatioDescription', {
                                        ratio: shadowingRatio.toFixed(1),
                                    })}
                                >
                                    <HStack gap={3} vAlign="center" className="shrink-0">
                                        <Slider
                                            label={t('learning.shadowingRatioTitle')}
                                            isLabelHidden
                                            valueDisplay="none"
                                            value={shadowingRatio}
                                            min={0.5}
                                            max={3.0}
                                            step={0.1}
                                            width={160}
                                            onChange={(val: number | [number, number]) => {
                                                const next = typeof val === 'number' ? val : val[0];
                                                updateTrainingConfig({
                                                    shadowingRatio: Math.round(next * 10) / 10,
                                                });
                                            }}
                                        />
                                        <Text
                                            type="supporting"
                                            weight="medium"
                                            hasTabularNumbers
                                            className="shrink-0 whitespace-nowrap"
                                        >
                                            {shadowingRatio.toFixed(1)}×
                                        </Text>
                                    </HStack>
                                </SettingField>
                            </SettingCardRow>

                            <Divider variant="subtle" />

                            <SettingCardRow>
                                <SettingField
                                    title={t('learning.repeatTimesTitle')}
                                    description={t('learning.repeatTimesDescription')}
                                >
                                    <div className="shrink-0">
                                        <SegmentedControl
                                            label={t('learning.repeatTimesTitle')}
                                            value={clampedRepeatTimes}
                                            onChange={(val) => {
                                                updateTrainingConfig({ repeatTimes: Number(val) });
                                            }}
                                            size="sm"
                                        >
                                            {REPEAT_TIMES_OPTIONS.map((count) => (
                                                <SegmentedControlItem
                                                    key={count}
                                                    value={count}
                                                    label={t('learning.repeatTimesOption', { count })}
                                                />
                                            ))}
                                        </SegmentedControl>
                                    </div>
                                </SettingField>
                            </SettingCardRow>

                            <Divider variant="subtle" />

                            <SettingCardRow>
                                <SettingField
                                    title={t('learning.skipGapTitle')}
                                    description={t('learning.skipGapDescription')}
                                >
                                    <Switch
                                        label={t('learning.skipGapTitle')}
                                        isLabelHidden
                                        value={skipGap}
                                        onChange={(checked) => setSkipGap(checked)}
                                    />
                                </SettingField>
                            </SettingCardRow>

                            <Divider variant="subtle" />

                            <SettingCardRow>
                                <SettingField
                                    title={t('learning.rewindOnResumeTitle')}
                                    description={t('learning.rewindOnResumeDescription')}
                                >
                                    <Switch
                                        label={t('learning.rewindOnResumeTitle')}
                                        isLabelHidden
                                        value={rewindOnResume}
                                        onChange={(checked) => setRewindOnResume(checked)}
                                    />
                                </SettingField>
                            </SettingCardRow>

                            <Divider variant="subtle" />

                            <div className="flex items-center justify-between gap-3 bg-muted/30 px-4 py-3">
                                <Text type="supporting" color="secondary" className="min-w-0 flex-1">
                                    {t('learning.phonemeGopHint')}
                                </Text>
                                <div className="shrink-0">
                                    <Button
                                        size="sm"
                                        variant="secondary"
                                        label={t('learning.openResourcesAction')}
                                        onClick={() => navigate('/settings/resources')}
                                    />
                                </div>
                            </div>
                        </Card>
                    </SettingSection>

                    <Divider />

                    {/* ③ 片尾战报与每日主线 */}
                    <SettingSection
                        title={t('learning.sections.recap')}
                        description={t('learning.sections.recapDesc')}
                        icon={ListChecks as unknown as IconType}
                    >
                        <Card variant="default" padding={0} width="100%">
                            <SettingCardRow>
                                <SettingField
                                    title={t('learning.endRecapModeTitle')}
                                    description={t('learning.endRecapModeDescription')}
                                >
                                    <div className="shrink-0">
                                        <SegmentedControl
                                            label={t('learning.endRecapModeTitle')}
                                            value={watched.endRecapMode ?? 'banner'}
                                            onChange={(val) => updateField('endRecapMode', val as EndRecapMode)}
                                            size="sm"
                                        >
                                            {END_RECAP_MODES.map((mode) => (
                                                <SegmentedControlItem
                                                    key={mode}
                                                    value={mode}
                                                    label={endRecapLabels[mode]}
                                                />
                                            ))}
                                        </SegmentedControl>
                                    </div>
                                </SettingField>
                            </SettingCardRow>

                            <Divider variant="subtle" />

                            <SettingCardRow>
                                <SettingField
                                    title={t('learning.dailyGoalMinutesTitle')}
                                    description={t('learning.dailyGoalMinutesDescription')}
                                >
                                    <div className="shrink-0">
                                        <SegmentedControl
                                            label={t('learning.dailyGoalMinutesTitle')}
                                            value={watched.dailyGoalMinutes ?? '10'}
                                            onChange={(val) => updateField('dailyGoalMinutes', val as DailyGoalMinutes)}
                                            size="sm"
                                        >
                                            {DAILY_GOAL_MINUTES_OPTIONS.map((minutes) => (
                                                <SegmentedControlItem
                                                    key={minutes}
                                                    value={minutes}
                                                    label={t('learning.dailyGoalMinutesOption', { minutes })}
                                                />
                                            ))}
                                        </SegmentedControl>
                                    </div>
                                </SettingField>
                            </SettingCardRow>
                        </Card>
                    </SettingSection>
                </VStack>
            </SettingsPageShell>
        </form>
    );
};

export default LearningPlaybackSetting;
