import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { SWRConfig } from 'swr';
import type { DailySessionPlanVO } from '@/common/contracts/daily-session-plan';
import type WatchHistoryVO from '@/common/types/WatchHistoryVO';
import { DailyStudySessionCard } from '../components/DailyStudySessionCard';

const mockGetDailySessionPlan = vi.fn<() => Promise<DailySessionPlanVO>>();
const mockGetLatestSavedReaderProgress = vi.fn();

vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (_key: string, opts?: { defaultValue?: string; [k: string]: unknown }) => {
            let text = opts?.defaultValue ?? _key;
            if (opts) {
                for (const [k, v] of Object.entries(opts)) {
                    if (k === 'defaultValue') continue;
                    text = text.replace(`{{${k}}}`, String(v));
                }
            }
            return text;
        },
    }),
}));

vi.mock('@/frontend/features/learning-data/learningDataApi', () => ({
    learningDataApi: {
        getDailySessionPlan: () => mockGetDailySessionPlan(),
    },
}));

vi.mock('@/frontend/features/script-reader/lib/readerProgress', () => ({
    getLatestSavedReaderProgress: () => mockGetLatestSavedReaderProgress(),
}));

function LocationProbe() {
    const loc = useLocation();
    return <div data-testid="location-probe">{`${loc.pathname}${loc.search}`}</div>;
}

const sampleVideo = {
    id: 'vid-latest',
    fileName: 'TED_Talk_2026.mp4',
    basePath: '/videos',
    current_position: 120,
    duration: 400,
    isFolder: false,
} as unknown as WatchHistoryVO;

describe('DailyStudySessionCard', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockGetLatestSavedReaderProgress.mockReturnValue(null);
    });

    afterEach(() => {
        cleanup();
    });

    it('无待复习、无最近视频、无卡壳句与精读文稿时不渲染卡片', async () => {
        mockGetDailySessionPlan.mockResolvedValue({
            goalMinutes: 10,
            dueWordCount: 0,
            dueSentenceCount: 0,
            stuckSentences: [],
            latestReader: null,
        });

        const { container } = render(
            <SWRConfig value={{ provider: () => new Map() }}>
                <MemoryRouter>
                    <DailyStudySessionCard latestVideo={null} />
                </MemoryRouter>
            </SWRConfig>,
        );

        await waitFor(() => {
            expect(mockGetDailySessionPlan).toHaveBeenCalledTimes(1);
        });
        expect(container.querySelector('[data-testid="daily-study-session-card"]')).toBeNull();
    });

    it('存在到期词与金句时主按钮优先直达复习，并展示全部三步与精读入口', async () => {
        mockGetDailySessionPlan.mockResolvedValue({
            goalMinutes: 15,
            dueWordCount: 4,
            dueSentenceCount: 2,
            stuckSentences: [
                {
                    videoId: 'vid-stuck',
                    videoTitle: 'Interview Clip',
                    sentenceIndex: 7,
                    text: 'Thoughtful preparation makes the difference.',
                    reason: 'low_score',
                    score: 58,
                },
            ],
            latestReader: { videoId: 'vid-reader', title: 'Stanford Talk' },
        });

        const onOpenVideo = vi.fn();

        render(
            <SWRConfig value={{ provider: () => new Map() }}>
                <MemoryRouter>
                    <LocationProbe />
                    <DailyStudySessionCard latestVideo={sampleVideo} onOpenVideo={onOpenVideo} />
                </MemoryRouter>
            </SWRConfig>,
        );

        const card = await screen.findByTestId('daily-study-session-card');
        expect(card.textContent).toContain('今日 15 分钟学习主线');
        expect(card.textContent).toContain('共 6 项到期');
        expect(card.textContent).toContain('已看 30%');
        expect(card.textContent).toContain('Thoughtful preparation makes the difference.');

        // 主按钮顺位 ①：原声闪卡复习
        fireEvent.click(screen.getByTestId('daily-session-primary-cta'));
        expect(screen.getByTestId('location-probe').textContent).toBe('/context-studio?view=review');

        // 点击 ② 续看上次视频透传 onOpenVideo
        fireEvent.click(screen.getByTestId('daily-session-step-continue'));
        expect(onOpenVideo).toHaveBeenCalledWith('vid-latest');

        // 点击 ③ 卡壳句跟读跳转至带 sentenceIndex 与 practice=1 的播放页
        fireEvent.click(screen.getByTestId('daily-session-step-stuck'));
        expect(screen.getByTestId('location-probe').textContent).toBe(
            '/player/vid-stuck?sentenceIndex=7&practice=1',
        );

        // 保留原继续精读入口
        fireEvent.click(screen.getByRole('button', { name: '继续精读' }));
        expect(screen.getByTestId('location-probe').textContent).toBe('/reader/vid-reader');
    });

    it('无到期复习时第 1 步展示清零鼓励态，主按钮平滑聚焦到继续观看最近视频', async () => {
        mockGetDailySessionPlan.mockResolvedValue({
            goalMinutes: 10,
            dueWordCount: 0,
            dueSentenceCount: 0,
            stuckSentences: [
                {
                    videoId: 'vid-stuck',
                    videoTitle: 'Interview Clip',
                    sentenceIndex: 3,
                    text: 'Let us take it step by step.',
                    reason: 'pronunciation_tag',
                },
            ],
            latestReader: null,
        });
        const onOpenVideo = vi.fn();

        render(
            <SWRConfig value={{ provider: () => new Map() }}>
                <MemoryRouter>
                    <DailyStudySessionCard latestVideo={sampleVideo} onOpenVideo={onOpenVideo} />
                </MemoryRouter>
            </SWRConfig>,
        );

        await screen.findByTestId('daily-study-session-card');
        const reviewStep = screen.getByTestId('daily-session-step-review');
        const continueStep = screen.getByTestId('daily-session-step-continue');
        const primaryCta = screen.getByTestId('daily-session-primary-cta');

        expect(reviewStep.textContent).toContain('今日复习已清零');
        expect(reviewStep.textContent).toContain('节奏很稳，继续看片保持语感吧');
        expect(screen.getByRole('img', { name: '今日复习已清零' })).toBeDefined();
        expect(continueStep.getAttribute('aria-current')).toBe('step');
        expect(reviewStep.className).toContain('duration-150');
        expect(reviewStep.className).toContain('motion-reduce:transition-none');

        expect(primaryCta.textContent).toContain('继续观看《TED_Talk_2026》');
        fireEvent.click(primaryCta);
        expect(onOpenVideo).toHaveBeenCalledWith('vid-latest');
    });

    it('超长视频标题在清零态主按钮中截断省略，避免窄视口横向溢出', async () => {
        mockGetDailySessionPlan.mockResolvedValue({
            goalMinutes: 10,
            dueWordCount: 0,
            dueSentenceCount: 0,
            stuckSentences: [],
            latestReader: null,
        });
        const longTitleVideo = {
            ...sampleVideo,
            id: 'vid-long',
            fileName: 'An_Extremely_Long_English_Lecture_Title_For_Overflow_Guard.mp4',
        } as unknown as WatchHistoryVO;

        render(
            <SWRConfig value={{ provider: () => new Map() }}>
                <MemoryRouter>
                    <DailyStudySessionCard latestVideo={longTitleVideo} />
                </MemoryRouter>
            </SWRConfig>,
        );

        await screen.findByTestId('daily-study-session-card');
        expect(screen.getByTestId('daily-session-primary-cta').textContent).toContain('继续观看《An_Extremely_Lon…》');
    });

    it('无到期复习且无最近视频时主按钮按顺位 ③ 直达卡壳句跟读', async () => {
        mockGetDailySessionPlan.mockResolvedValue({
            goalMinutes: 10,
            dueWordCount: 0,
            dueSentenceCount: 0,
            stuckSentences: [
                {
                    videoId: 'vid-stuck',
                    videoTitle: 'Podcast 1',
                    sentenceIndex: 9,
                    text: 'What would you like to try next?',
                    reason: 'frequent_replay',
                },
            ],
            latestReader: null,
        });

        render(
            <SWRConfig value={{ provider: () => new Map() }}>
                <MemoryRouter>
                    <LocationProbe />
                    <DailyStudySessionCard latestVideo={null} />
                </MemoryRouter>
            </SWRConfig>,
        );

        await screen.findByTestId('daily-study-session-card');
        fireEvent.click(screen.getByTestId('daily-session-primary-cta'));
        expect(screen.getByTestId('location-probe').textContent).toBe(
            '/player/vid-stuck?sentenceIndex=9&practice=1',
        );
    });
});
