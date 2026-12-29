import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';

vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string, opts?: string | Record<string, unknown>) => {
            const template = typeof opts === 'string'
                ? opts
                : typeof opts?.defaultValue === 'string'
                    ? opts.defaultValue
                    : key;
            if (!opts || typeof opts === 'string') return template;
            return template.replace(/\{\{(\w+)\}\}/g, (_, k: string) =>
                opts[k] === undefined ? `{{${k}}}` : String(opts[k]),
            );
        },
        i18n: { language: 'zh-CN', changeLanguage: vi.fn() },
    }),
}));

import { ReviewSessionCanvas } from '@/frontend/features/context-studio/components/ReviewSessionCanvas';
import type { ReviewCardVO } from '@/common/types/review';
import type { SavedSentenceVO, WordContextOccurrence } from '@/common/types/contextStudio';

const mockGetWordContexts = vi.fn();
const mockRateSavedSentence = vi.fn();
const mockRateReview = vi.fn();
const mockPlayContextAudio = vi.fn();
const mockStopActiveAudio = vi.fn();

vi.mock('@/frontend/features/context-studio/contextStudioApi', () => ({
    contextStudioApi: {
        getWordContexts: (...args: unknown[]) => mockGetWordContexts(...args),
        rateSavedSentence: (...args: unknown[]) => mockRateSavedSentence(...args),
    },
}));

vi.mock('@/frontend/features/video-learning/videoLearningApi', () => ({
    videoLearningApi: {
        rateReview: (...args: unknown[]) => mockRateReview(...args),
    },
}));

vi.mock('@/frontend/infrastructure/audio/AudioPlayer', () => ({
    playContextAudio: (...args: unknown[]) => mockPlayContextAudio(...args),
    stopActiveAudio: (...args: unknown[]) => mockStopActiveAudio(...args),
}));

const makeCard = (word: string, translate: string, overrides?: Partial<ReviewCardVO['schedule']>): ReviewCardVO => ({
    id: word === 'serendipity' ? 1 : 2,
    word,
    translate,
    status: 'learning',
    mastery: 0.2,
    confidence: 0.5,
    schedule: {
        dueAt: '2026-12-28T00:00:00.000Z',
        state: 'new',
        reps: 0,
        lapses: 0,
        stability: 0,
        difficulty: 0,
        lastReviewAt: null,
        lastRating: null,
        ...overrides,
    },
    context: null,
});

const makeSentence = (overrides?: Partial<SavedSentenceVO>): SavedSentenceVO => ({
    id: 10,
    sentenceKey: 'hash-1:12',
    videoId: 'vid-1',
    videoTitle: 'Demo Clip',
    videoPath: '/videos/demo.mp4',
    fileHash: 'hash-1',
    sentenceIndex: 12,
    startTime: 20,
    endTime: 24,
    text: 'Stay hungry, stay foolish.',
    textZh: '求知若饥，虚心若愚。',
    note: '',
    tag: 'expression',
    createdAt: '2026-11-12T00:00:00.000Z',
    updatedAt: '2026-11-12T00:00:00.000Z',
    ...overrides,
});

describe('ReviewSessionCanvas - Video-Clip SRS & Keyboard Speed Review', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        window.localStorage.clear();
        vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(() => Promise.resolve());
        vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
        vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => undefined);
        mockRateReview.mockResolvedValue({ card: makeCard('serendipity', 'n. 机缘巧合'), status: 'familiar' });
        mockRateSavedSentence.mockResolvedValue(makeSentence({ reviewReps: 1, lastRating: 'easy' }));
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('挂载内联视频切片、静默预取下一张卡语境，并实时展示 FSRS 四档间隔与键盘 Space/R/S/1-4 秒刷', async () => {
        const contextsByWord: Record<string, WordContextOccurrence[]> = {
            serendipity: [
                {
                    id: 'ctx-1',
                    videoId: 'vid-1',
                    videoTitle: 'TED Talk',
                    videoPath: '/videos/ted.mp4',
                    startTime: 12,
                    endTime: 16,
                    context: 'It was pure serendipity.',
                    contextZh: '这纯粹是机缘巧合。',
                    createdAt: '2026-12-01T00:00:00.000Z',
                    source: 'encounter',
                },
            ],
            resilient: [
                {
                    id: 'ctx-2',
                    videoId: 'vid-2',
                    videoTitle: 'Keynote',
                    videoPath: '/videos/keynote.mp4',
                    startTime: 30,
                    endTime: 35,
                    context: 'Teams must stay resilient.',
                    contextZh: '团队必须保持韧性。',
                    createdAt: '2026-12-01T00:00:00.000Z',
                    source: 'encounter',
                },
            ],
        };
        mockGetWordContexts.mockImplementation(async (word: string) => contextsByWord[word] ?? []);

        const onRated = vi.fn();
        const { container } = render(
            <MemoryRouter>
                <ReviewSessionCanvas
                    cards={[
                        makeCard('serendipity', 'n. 机缘巧合'),
                        makeCard('resilient', 'adj. 有韧性的', { state: 'review', reps: 3, stability: 2.0 }),
                    ]}
                    allWords={[]}
                    onRated={onRated}
                    onOpenWord={vi.fn()}
                    onExit={vi.fn()}
                />
            </MemoryRouter>,
        );

        // 同时加载当前卡并静默预取下一张卡 resilient
        await waitFor(() => {
            expect(mockGetWordContexts).toHaveBeenCalledWith('serendipity');
            expect(mockGetWordContexts).toHaveBeenCalledWith('resilient');
        });

        // 具备 videoPath + startTime 时自动挂载内联视频切片
        const clipPlayer = await screen.findByTestId('inline-media-clip-player');
        expect(clipPlayer.getAttribute('data-media-kind')).toBe('video');
        const video = container.querySelector('video') as HTMLVideoElement;
        fireEvent.loadedMetadata(video);
        expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(1);

        // 未翻面时 Space 揭示答案，并实时展示新卡 FSRS 间隔预览（10m / 6h / 1d / 3d）
        fireEvent.keyDown(window, { code: 'Space', key: ' ' });
        expect(screen.getByText('n. 机缘巧合')).toBeDefined();
        expect(screen.getByTestId('interval-preview-again').textContent).toBe('10m');
        expect(screen.getByTestId('interval-preview-hard').textContent).toBe('6h');
        expect(screen.getByTestId('interval-preview-good').textContent).toBe('1d');
        expect(screen.getByTestId('interval-preview-easy').textContent).toBe('3d');

        // 翻面后 Space 重播切片，S 0.8× 慢速重播，R 恢复 1× 重播
        fireEvent.keyDown(window, { code: 'Space', key: ' ' });
        expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(2);
        expect(video.playbackRate).toBe(1);

        fireEvent.keyDown(window, { key: 's' });
        expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(3);
        expect(video.playbackRate).toBe(0.8);

        fireEvent.keyDown(window, { key: 'r' });
        expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(4);
        expect(video.playbackRate).toBe(1);

        // 数字键 4（easy）提交并切到第 2 张卡 resilient（已预取，不应重复请求 getWordContexts）
        const callCountBeforeAdvance = mockGetWordContexts.mock.calls.length;
        fireEvent.keyDown(window, { key: '4' });

        await waitFor(() => {
            expect(mockRateReview).toHaveBeenCalledWith('serendipity', 'easy', { videoId: 'vid-1' });
            expect(screen.getByRole('heading', { name: 'resilient' })).toBeDefined();
        });
        expect(mockGetWordContexts).toHaveBeenCalledTimes(callCountBeforeAdvance);

        // 第 2 张 review 卡（stability = 2.0）揭示后实时预览对应 FSRS 间隔（good -> 4d）
        fireEvent.keyDown(window, { code: 'Space', key: ' ' });
        expect(screen.getByTestId('interval-preview-again').textContent).toBe('10m');
        expect(screen.getByTestId('interval-preview-good').textContent).toBe('4d');
    });

    it('金句模式支持内联视频切片、第 4 档 easy（4 键）与 FSRS 间隔预览，并持久化自动播放开关', async () => {
        const onSentenceRated = vi.fn();
        render(
            <MemoryRouter>
                <ReviewSessionCanvas
                    cards={[]}
                    allWords={[]}
                    sentences={[makeSentence()]}
                    onRated={vi.fn()}
                    onSentenceRated={onSentenceRated}
                    onOpenWord={vi.fn()}
                    onExit={vi.fn()}
                />
            </MemoryRouter>,
        );

        fireEvent.click(screen.getByRole('button', { name: /练练收藏金句/i }));

        // 金句正面直接挂载内联视频切片
        expect(screen.getByTestId('inline-media-clip-player').getAttribute('data-media-kind')).toBe('video');

        // 切换「自动播原声」开关并写入 localStorage 持久化
        const autoPlaySwitch = screen.getByRole('switch', { name: /自动播原声/i }) as HTMLInputElement;
        expect(autoPlaySwitch.checked).toBe(true);
        fireEvent.click(autoPlaySwitch);
        expect(autoPlaySwitch.checked).toBe(false);
        expect(window.localStorage.getItem('cuminlang.review.autoPlayClip')).toBe('false');

        // Space 揭示金句并显示 4 档评分按钮及 FSRS 间隔预览
        fireEvent.keyDown(window, { code: 'Space', key: ' ' });
        expect(screen.getByText('Stay hungry, stay foolish.')).toBeDefined();
        expect(screen.getByRole('button', { name: '没想起' })).toBeDefined();
        expect(screen.getByRole('button', { name: '有点卡壳' })).toBeDefined();
        expect(screen.getByRole('button', { name: '脱口而出' })).toBeDefined();
        expect(screen.getByRole('button', { name: '秒脱口' })).toBeDefined();
        expect(screen.getByTestId('interval-preview-easy').textContent).toBe('3d');

        // 4 键直接以 easy 评分并完成金句轮次
        fireEvent.keyDown(window, { key: '4' });
        await waitFor(() => {
            expect(mockRateSavedSentence).toHaveBeenCalledWith({
                sentenceKey: 'hash-1:12',
                rating: 'easy',
            });
            expect(onSentenceRated).toHaveBeenCalledTimes(1);
            expect(screen.getByText('本轮金句表达回忆完成')).toBeDefined();
        });
    });

    it('待复习清零态与完成态均提供「回首页看 5 分钟视频」轻按钮并导航回首页 /', async () => {
        function LocationProbe() {
            const location = useLocation();
            return <div data-testid="location-probe">{`${location.pathname}${location.search}`}</div>;
        }

        // 1. 待复习清零态（reviewAllClear）
        const first = render(
            <MemoryRouter initialEntries={['/context-studio?view=review']}>
                <LocationProbe />
                <ReviewSessionCanvas
                    cards={[]}
                    allWords={[]}
                    onRated={vi.fn()}
                    onOpenWord={vi.fn()}
                    onExit={vi.fn()}
                />
            </MemoryRouter>,
        );

        expect(screen.getByText('今日待复习已全部清零')).toBeDefined();
        const allClearHomeBtn = screen.getByRole('button', { name: '回首页看 5 分钟视频' });
        expect(allClearHomeBtn.getAttribute('data-variant')).toBe('ghost');
        fireEvent.click(allClearHomeBtn);
        expect(screen.getByTestId('location-probe').textContent).toBe('/');
        expect(mockStopActiveAudio).toHaveBeenCalled();

        first.unmount();

        // 2. 本轮单词复习完成态（reviewComplete）
        mockGetWordContexts.mockResolvedValue([]);
        render(
            <MemoryRouter initialEntries={['/context-studio?view=review']}>
                <LocationProbe />
                <ReviewSessionCanvas
                    cards={[makeCard('serendipity', 'n. 机缘巧合')]}
                    allWords={[]}
                    onRated={vi.fn()}
                    onOpenWord={vi.fn()}
                    onExit={vi.fn()}
                />
            </MemoryRouter>,
        );

        fireEvent.keyDown(window, { code: 'Space', key: ' ' });
        fireEvent.keyDown(window, { key: '3' });

        await waitFor(() => {
            expect(screen.getByText('本轮语境复习已完成')).toBeDefined();
        });

        const completeHomeBtn = screen.getByRole('button', { name: '回首页看 5 分钟视频' });
        expect(completeHomeBtn.getAttribute('data-variant')).toBe('ghost');
        fireEvent.click(completeHomeBtn);
        expect(screen.getByTestId('location-probe').textContent).toBe('/');
    });
});
