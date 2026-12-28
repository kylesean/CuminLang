import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Sentence } from '@/common/types/SentenceC';
import { usePlaybackSession } from '@/frontend/features/player/playbackSessionStore';
import { buildLearningSessionKey } from '@/frontend/features/player/learningSessionStore';
import { usePlayer } from '@/frontend/features/player/playerStore';
import useSetting from '@/frontend/features/settings/settingsStore';
import { useSentenceFrictionStore } from '@/frontend/features/player/sentenceFrictionStore';
import usePracticePanel from '@/frontend/features/practice/practiceStore';
import { contextStudioApi } from '@/frontend/features/context-studio/contextStudioApi';
import { useRecapPromptStore } from '../recapPromptStore';
import RecapEndedPrompt from '../RecapEndedPrompt';

vi.mock('react-i18next', async (importOriginal) => {
    const actual = await importOriginal<typeof import('react-i18next')>();
    return {
        ...actual,
        useTranslation: (ns?: string) => ({
            t: (key: string, opts?: Record<string, unknown>) => {
                const base = ns ? `${ns}:${key}` : key;
                if (opts && 'lookups' in opts && 'struggles' in opts) {
                    return `${base}(${String(opts.lookups)},${String(opts.struggles)})`;
                }
                return base;
            },
        }),
    };
});

vi.mock('@/frontend/features/context-studio/contextStudioApi', () => ({
    contextStudioApi: {
        saveSentence: vi.fn().mockResolvedValue({ id: 1 }),
    },
}));

vi.mock('react-hot-toast', () => ({
    toast: {
        success: vi.fn(),
        error: vi.fn(),
    },
}));

const makeSentence = (index: number, text: string): Sentence => ({
    fileHash: 'srt-1',
    index,
    start: index * 4,
    end: index * 4 + 3,
    adjustedStart: null,
    adjustedEnd: null,
    text,
    textZH: `中文 ${index}`,
    key: `srt-1-${index}`,
    transGroup: index + 1,
    translationKey: `srt-1:${index}`,
    struct: { original: text, blocks: [] },
});

describe('RecapEndedPrompt 本集 10 秒轻战报', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        usePlaybackSession.setState({ videoId: 'video-1', srtHash: 'srt-1' });
        useRecapPromptStore.setState({ promptKey: null, promptedKeys: {}, recapOpen: false });
        useSetting.setState({ values: new Map([['learning.endRecapMode', 'banner']]) });
        useSentenceFrictionStore.getState().clear();
        usePracticePanel.setState({ visible: false, mode: 'dictation' });
        const sentences = [
            makeSentence(0, 'First tricky sentence.'),
            makeSentence(1, 'Second tricky sentence.'),
            makeSentence(2, 'Third tricky sentence.'),
            makeSentence(3, 'Fourth less tricky sentence.'),
        ];
        usePlayer.getState().setSource('file:///video-1.mp4');
        usePlayer.getState().loadSubtitles(sentences);
    });

    it('会话不匹配或 learning.endRecapMode 为 off 时不展示', () => {
        const key = buildLearningSessionKey('video-1', 'srt-1');
        useRecapPromptStore.setState({
            promptKey: buildLearningSessionKey('other-video', 'srt-1'),
        });

        const { rerender } = render(<RecapEndedPrompt />);
        expect(screen.queryByTestId('recap-ended-prompt')).toBeNull();

        act(() => {
            useRecapPromptStore.setState({ promptKey: key });
            useSetting.setState({ values: new Map([['learning.endRecapMode', 'off']]) });
        });
        rerender(<RecapEndedPrompt />);
        expect(screen.queryByTestId('recap-ended-prompt')).toBeNull();
    });

    it('无卡壳句时回退为轻量复盘提示卡并支持打开复盘与关闭隐藏', () => {
        const key = buildLearningSessionKey('video-1', 'srt-1');
        useRecapPromptStore.setState({ promptKey: key, recapOpen: false });

        render(<RecapEndedPrompt />);

        expect(screen.getByText('player:learningSummary.endedTitle')).toBeInTheDocument();
        expect(screen.getByText('player:learningSummary.endedHint')).toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: 'recap:cta' }));
        expect(useRecapPromptStore.getState().recapOpen).toBe(true);
        expect(useRecapPromptStore.getState().promptKey).toBeNull();

        act(() => {
            useRecapPromptStore.setState({ promptKey: key, recapOpen: false });
        });
        fireEvent.click(screen.getByRole('button', { name: 'player:learningSummary.endedDismiss' }));
        expect(useRecapPromptStore.getState().recapOpen).toBe(false);
        expect(useRecapPromptStore.getState().promptKey).toBeNull();
    });

    it('有隐式卡壳句时展示查词数与 Top 3 卡壳句，支持重听原声、一键收藏与趁热跟读', async () => {
        const key = buildLearningSessionKey('video-1', 'srt-1');
        const sentences = usePlayer.getState().sentences;
        const friction = useSentenceFrictionStore.getState();

        // s1 分数最高(6)，s0 次之(4)，s2 第三(3)，s3(3 但更早) 不应挤出前三
        friction.recordReplay(key, sentences[3]);
        friction.recordPeek(key, sentences[3]);

        friction.recordLookup(key, sentences[1], 'nuance');
        friction.recordLookup(key, sentences[1], 'grasp');
        friction.recordReplay(key, sentences[1]);

        friction.recordReplay(key, sentences[0]);
        friction.recordLookup(key, sentences[0], 'subtle');

        friction.recordReplay(key, sentences[2]);
        friction.recordSlowPlay(key, sentences[2], 0.8);

        useRecapPromptStore.setState({ promptKey: key, recapOpen: false });

        render(<RecapEndedPrompt />);

        expect(screen.getByText('recap:quickBrief.title')).toBeInTheDocument();
        expect(screen.getByText('recap:quickBrief.stats(3,3)')).toBeInTheDocument();
        const items = screen.getAllByTestId('recap-struggle-item');
        expect(items).toHaveLength(3);
        expect(items[0]).toHaveTextContent('Second tricky sentence.');
        expect(items[0]).toHaveTextContent('nuance · grasp');

        // 一键重听原声（第 2 条 -> sentences[0]）
        const replayButtons = screen.getAllByRole('button', { name: 'recap:quickBrief.replayAudio' });
        fireEvent.click(replayButtons[1]);
        expect(usePlayer.getState().currentSentence?.key).toBe('srt-1-0');
        expect(usePlayer.getState().playing).toBe(true);

        // 一键收藏金句（第 1 条 -> sentences[1]）
        const saveButtons = screen.getAllByRole('button', { name: 'recap:quickBrief.saveSentence' });
        fireEvent.click(saveButtons[0]);
        await waitFor(() => {
            expect(contextStudioApi.saveSentence).toHaveBeenCalledWith(expect.objectContaining({
                sentenceKey: 'srt-1-1',
                videoId: 'video-1',
                fileHash: 'srt-1',
                sentenceIndex: 1,
                text: 'Second tricky sentence.',
            }));
        });

        // 主按钮「趁热跟读卡壳句」直开 PracticePanel 并定位首个卡壳句
        fireEvent.click(screen.getByRole('button', { name: 'recap:quickBrief.practiceStruggles' }));
        expect(usePracticePanel.getState().visible).toBe(true);
        expect(usePracticePanel.getState().mode).toBe('shadowing');
        expect(usePlayer.getState().currentSentence?.key).toBe('srt-1-1');
        expect(usePlayer.getState().playing).toBe(false);
        expect(useRecapPromptStore.getState().promptKey).toBeNull();

        // 重新唤出并点击次按钮「完整复盘」
        act(() => {
            useRecapPromptStore.setState({ promptKey: key, recapOpen: false });
        });
        fireEvent.click(screen.getByRole('button', { name: 'recap:quickBrief.fullRecap' }));
        expect(useRecapPromptStore.getState().recapOpen).toBe(true);
    });
});
