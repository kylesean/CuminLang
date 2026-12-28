import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { SWRConfig } from 'swr';
import { Theme } from '@astryxdesign/core/theme';
import { themes } from '@/astryx-themes';
import i18n from '@/frontend/i18n';
import LearningPlaybackSetting from '@/frontend/features/settings/LearningPlaybackSetting';
import { useTrainingModeStore } from '@/frontend/features/player/trainingStore';
import type { LearningSettingDetailVO } from '@/common/types/vo/learning-setting-vo';

const DETAIL_KEY = 'settings/learning/detail';
const SAVE_KEY = 'settings/learning/save';
const originalElectron = typeof window !== 'undefined' ? window.electron : undefined;

const defaultDetail = (): LearningSettingDetailVO => ({
    autoPlayNext: false,
    pauseOnWordHover: false,
    vocabularyGuidance: 'calm',
    adaptiveChinese: true,
    sceneCues: false,
    autoRefineWithLocalAsr: true,
    chunkHighlight: 'subtle',
    slowReplayRate: '0.8',
    coachLevel: 'phoneme',
    connectedSpeechHints: true,
    endRecapMode: 'banner',
    dailyGoalMinutes: '10',
});

const renderPage = () =>
    render(
        <Theme theme={themes['dp-neutral']} mode="light">
            <MemoryRouter initialEntries={['/settings/learning']}>
                <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
                    <Routes>
                        <Route path="/settings/learning" element={<LearningPlaybackSetting />} />
                        <Route path="/settings/resources" element={<div data-testid="resources-route">resources</div>} />
                    </Routes>
                </SWRConfig>
            </MemoryRouter>
        </Theme>,
    );

beforeEach(async () => {
    await i18n.changeLanguage('zh-CN');
    useTrainingModeStore.setState({
        config: {
            shadowingRatio: 1.5,
            repeatTimes: 3,
            progressiveRates: [0.75, 1.0, 1.25],
        },
        skipGap: false,
        rewindOnResume: false,
    });
});

afterEach(() => {
    cleanup();
    if (typeof window !== 'undefined') {
        if (originalElectron === undefined) {
            delete (window as { electron?: unknown }).electron;
        } else {
            window.electron = originalElectron;
        }
    }
});

describe('LearningPlaybackSetting', () => {
    it('渲染三张高内聚卡片并在修改偏好后自动保存至 settings/learning/save', async () => {
        const savedPayloads: LearningSettingDetailVO[] = [];
        let detail = defaultDetail();

        window.electron = {
            call: vi.fn((path: string, params?: unknown) => {
                if (path === DETAIL_KEY) {
                    return Promise.resolve(detail);
                }
                if (path === SAVE_KEY) {
                    const next = params as LearningSettingDetailVO;
                    savedPayloads.push(next);
                    detail = { ...next };
                    return Promise.resolve(undefined);
                }
                return Promise.resolve(undefined);
            }),
        } as never;

        renderPage();

        expect(await screen.findByText('字幕与播放体验', {}, { timeout: 3000 })).toBeDefined();
        expect(screen.getByText('听觉训练与发音私教')).toBeDefined();
        expect(screen.getByText('片尾战报与每日主线')).toBeDefined();

        const chunkGroup = screen.getByRole('radiogroup', { name: '语块高亮强度' });
        expect(within(chunkGroup).getByRole('radio', { name: '柔和' })).toBeChecked();
        fireEvent.click(within(chunkGroup).getByRole('radio', { name: '醒目' }));

        const slowRateGroup = screen.getByRole('radiogroup', { name: '慢速回弹倍速' });
        fireEvent.click(within(slowRateGroup).getByRole('radio', { name: '0.75×' }));

        const recapGroup = screen.getByRole('radiogroup', { name: '片尾学习战报' });
        fireEvent.click(within(recapGroup).getByRole('radio', { name: '自动展开' }));

        const goalGroup = screen.getByRole('radiogroup', { name: '每日主线目标' });
        fireEvent.click(within(goalGroup).getByRole('radio', { name: '15 分钟' }));

        await waitFor(() => expect(savedPayloads.length).toBeGreaterThan(0), { timeout: 3000 });
        const latest = savedPayloads[savedPayloads.length - 1];
        expect(latest.chunkHighlight).toBe('active');
        expect(latest.slowReplayRate).toBe('0.75');
        expect(latest.endRecapMode).toBe('auto');
        expect(latest.dailyGoalMinutes).toBe('15');
    });

    it('同步读写 useTrainingModeStore 并支持跳转至 /settings/resources 管理音素模型', async () => {
        window.electron = {
            call: vi.fn((path: string) => {
                if (path === DETAIL_KEY) {
                    return Promise.resolve(defaultDetail());
                }
                return Promise.resolve(undefined);
            }),
        } as never;

        renderPage();

        const repeatGroup = await screen.findByRole('radiogroup', { name: '每句重复遍数' }, { timeout: 3000 });
        expect(within(repeatGroup).getByRole('radio', { name: '3 遍' })).toBeChecked();
        fireEvent.click(within(repeatGroup).getByRole('radio', { name: '5 遍' }));
        expect(useTrainingModeStore.getState().config.repeatTimes).toBe(5);

        fireEvent.click(screen.getByRole('switch', { name: '跳过句间空隙' }));
        expect(useTrainingModeStore.getState().skipGap).toBe(true);

        fireEvent.click(screen.getByRole('switch', { name: '暂停后回退句首' }));
        expect(useTrainingModeStore.getState().rewindOnResume).toBe(true);

        fireEvent.click(screen.getByRole('button', { name: '管理模型' }));
        expect(await screen.findByTestId('resources-route')).toBeDefined();
    });

    it('详情加载失败时显示错误 Banner 而非无限停留在骨架屏', async () => {
        window.electron = {
            call: vi.fn().mockRejectedValue(new Error('learning detail failed')),
        } as never;

        renderPage();

        const alert = await screen.findByRole('alert', {}, { timeout: 3000 });
        expect(alert.textContent).toContain('learning detail failed');
    });
});
