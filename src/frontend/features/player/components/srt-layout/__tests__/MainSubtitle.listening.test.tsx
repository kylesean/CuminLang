import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import type { Sentence } from '@/common/types/SentenceC';
import MainSubtitle from '../MainSubtitle';
import { usePlayer } from '@/frontend/features/player/playerStore';
import { usePlayerUi } from '@/frontend/features/player/playerUiStore';
import useTranslation from '@/frontend/features/player/translationStore';
import useSetting from '@/frontend/features/settings/settingsStore';

vi.mock('react-i18next', async (importOriginal) => {
    const actual = await importOriginal<typeof import('react-i18next')>();
    return {
        ...actual,
        useTranslation: () => ({
            t: (key: string, opts?: Record<string, unknown>) =>
                opts?.key ? `${key}:${String(opts.key)}` : key,
        }),
    };
});

vi.mock('@/frontend/features/player/playerApi', () => ({
    playerApi: {
        subtitleComprehension: vi.fn().mockResolvedValue(null),
    },
}));

vi.mock('../SubtitleLearningHints', () => ({
    default: () => null,
}));

vi.mock('../SceneCue', () => ({
    default: () => null,
}));

const makeSentence = (index: number, text: string, textZH = ''): Sentence => ({
    fileHash: 'hash-main',
    index,
    start: index * 3,
    end: index * 3 + 2.5,
    adjustedStart: null,
    adjustedEnd: null,
    text,
    textZH,
    key: `hash-main-${index}`,
    transGroup: index + 1,
    translationKey: `hash-main:${index}`,
    struct: {
        original: text,
        blocks: [{
            blockParts: text.split(' ').map((word) => ({
                content: word,
                isWord: true,
                lemma: word.toLowerCase(),
                implicit: '',
            })),
        }],
    },
});

describe('MainSubtitle 听觉训练交互（Hold-to-Peek 与跟读留白倒计时）', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        useSetting.setState({
            values: new Map([
                ['shortcut.peekSubtitle', '\\'],
                ['player.adaptiveChinese', 'false'],
            ]),
        });
        const s0 = makeSentence(0, 'Hello world.', '你好世界');
        const s1 = makeSentence(1, 'Next sentence.', '下一句');
        usePlayer.getState().setSource('file:///lesson.mp4');
        usePlayer.getState().loadSubtitles([s0, s1]);
        usePlayer.setState({ currentSentence: s0, shadowingPause: null });
        useTranslation.setState({
            translations: new Map([[s0.translationKey, 'AI 中文翻译']]),
            engine: 'none',
            activeFileHash: 'hash-main',
        });
        usePlayerUi.setState({
            showEn: true,
            showCn: true,
            showSourceZh: true,
            peekLevel: 0,
            subtitleContext: 'sentence',
        });
    });

    afterEach(() => {
        usePlayer.setState({ shadowingPause: null });
        usePlayerUi.setState({ peekLevel: 0 });
        vi.useRealTimers();
    });

    it('盲听模式下展示按住偷看提示，peekLevel=1 隐藏提示并透出英文，peekLevel=2 透出中文', () => {
        usePlayerUi.setState({
            showEn: false,
            showCn: false,
            showSourceZh: false,
            peekLevel: 0,
        });

        render(<MainSubtitle />);

        expect(screen.getByTestId('blind-peek-hint')).toHaveTextContent('subtitle.holdToPeekHint:\\');
        expect(screen.queryByText('AI 中文翻译')).toBeNull();
        expect(screen.queryByText('你好世界')).toBeNull();

        act(() => {
            usePlayerUi.getState().setPeekLevel(1);
        });
        expect(screen.queryByTestId('blind-peek-hint')).toBeNull();
        expect(screen.queryByText('AI 中文翻译')).toBeNull();

        act(() => {
            usePlayerUi.getState().setPeekLevel(2);
        });
        expect(screen.getByText('AI 中文翻译')).toBeInTheDocument();
        expect(screen.getByText('你好世界')).toBeInTheDocument();
    });

    it('shadowingPause 生效时显示留白倒计时进度条，点「跳过留白」切到下一句并继续播放', () => {
        const now = Date.now();
        usePlayer.setState({
            shadowing: true,
            playing: false,
            shadowingPause: { durationMs: 3000, untilTs: now + 3000 },
        });

        render(<MainSubtitle />);

        expect(screen.getByTestId('shadowing-gap-bar')).toBeInTheDocument();
        const bar = screen.getByRole('progressbar');
        expect(bar).toHaveAttribute('aria-valuenow', '100');

        act(() => {
            vi.advanceTimersByTime(1500);
        });
        expect(Number(bar.getAttribute('aria-valuenow'))).toBeLessThanOrEqual(55);

        fireEvent.click(screen.getByRole('button', { name: 'subtitle.skipShadowingGap' }));
        expect(usePlayer.getState().currentSentence?.index).toBe(1);
        expect(usePlayer.getState().playing).toBe(true);
        expect(usePlayer.getState().shadowingPause).toBeNull();
    });
});
