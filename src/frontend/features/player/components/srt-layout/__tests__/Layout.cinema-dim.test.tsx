import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import PlaybackLayout from '../Layout';
import { usePlayer } from '@/frontend/features/player/playerStore';
import { usePlaybackSession } from '@/frontend/features/player/playbackSessionStore';
import useLayout from '@/frontend/app/stores/layoutStore';
import useChatPanel from '@/frontend/features/chat/chatStore';
import usePracticePanel from '@/frontend/features/practice/practiceStore';

vi.mock('react-i18next', async (importOriginal) => {
    const actual = await importOriginal<typeof import('react-i18next')>();
    return {
        ...actual,
        useTranslation: () => ({
            t: (key: string, opts?: { defaultValue?: string }) => opts?.defaultValue || key,
        }),
    };
});

vi.mock('react-router-dom', () => ({
    useNavigate: () => vi.fn(),
}));

vi.mock('@astryxdesign/core/Tooltip', () => ({
    Tooltip: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

vi.mock('@/frontend/components/layout/SplitLayout', () => ({
    SplitLayout: ({ children, className }: { children: ReactNode; className?: string }) => (
        <div className={className}>{children}</div>
    ),
    SplitPane: ({ children, className }: { children: ReactNode; className?: string }) => (
        <div className={className}>{children}</div>
    ),
    SplitHandle: () => <div data-testid="mock-split-handle" />,
}));

vi.mock('../Stage', () => ({
    default: () => <div data-testid="mock-stage" />,
}));

vi.mock('../MainSubtitle', () => ({
    default: () => <div data-testid="mock-main-subtitle" />,
}));

vi.mock('../components/Subtitle', () => ({
    default: () => <div data-testid="mock-subtitle-panel" />,
}));

vi.mock('../SubtitleGenerationPanel', () => ({
    default: () => <div data-testid="mock-subtitle-gen" />,
}));

vi.mock('../EmptyState', () => ({
    default: () => <div data-testid="mock-empty-state" />,
}));

vi.mock('@/frontend/features/player/components/learning-toolbar/LearningToolbar', () => ({
    default: () => <div data-testid="mock-learning-toolbar" />,
}));

vi.mock('@/frontend/features/player/components/learning-toolbar/RecapEndedPrompt', () => ({
    default: () => null,
}));

vi.mock('@/frontend/features/player/hooks/usePlayerBridge', () => ({
    usePlayerBridge: () => ({
        handlePlayerReady: vi.fn(),
        handleAutoPlayNext: vi.fn(),
    }),
}));

vi.mock('@/frontend/features/player/hooks/useLearningRouteSync', () => ({
    useLearningRouteSync: vi.fn(),
}));

describe('PlaybackLayout 播放态影院退隐（Cinema Auto-Dim Chrome）', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        window.localStorage.clear();
        usePlaybackSession.setState({ subtitlePath: '/lesson.srt' });
        usePlayer.setState({
            src: 'file:///lesson.mp4',
            playing: false,
            mediaErrorCode: null,
        });
        useLayout.setState({
            fullScreen: false,
            podcastMode: false,
            showTranscript: true,
        });
        useChatPanel.setState({
            hasLearningContext: false,
            learningVisible: false,
            miniVideoCollapsed: false,
        });
        usePracticePanel.setState({
            visible: false,
            focusMode: false,
        });
    });

    afterEach(() => {
        expect(vi.getTimerCount()).toBe(0);
        vi.useRealTimers();
    });

    it('仅播放态静止 3 秒后使工具条退隐且保持可点可聚焦；移动鼠标、按键或暂停瞬间恢复清晰', () => {
        const { container, unmount } = render(<PlaybackLayout />);
        const chrome = () => screen.getByTestId('learning-toolbar-chrome');

        // 暂停态即使超过 3 秒也不退隐
        act(() => {
            vi.advanceTimersByTime(4000);
        });
        expect(chrome()).toHaveAttribute('data-cinema-dimmed', 'false');
        expect(chrome()).toHaveClass('opacity-100');
        expect(chrome().className).not.toContain('pointer-events-none');

        // 开始播放：2.9 秒时尚未退隐，满 3 秒进入影院退隐态
        act(() => {
            usePlayer.setState({ playing: true });
        });
        act(() => {
            vi.advanceTimersByTime(2900);
        });
        expect(chrome()).toHaveAttribute('data-cinema-dimmed', 'false');

        act(() => {
            vi.advanceTimersByTime(100);
        });
        expect(chrome()).toHaveAttribute('data-cinema-dimmed', 'true');
        expect(chrome()).toHaveClass(
            'opacity-45',
            'hover:opacity-100',
            'focus-within:opacity-100',
            'transition-opacity',
            'duration-300',
            'motion-reduce:transition-none',
        );
        expect(chrome().className).not.toContain('pointer-events-none');

        // 鼠标在播放区移动瞬间恢复 opacity-100 并重新计时 3 秒
        fireEvent.mouseMove(container.firstElementChild as HTMLElement);
        expect(chrome()).toHaveAttribute('data-cinema-dimmed', 'false');
        expect(chrome()).toHaveClass('opacity-100');

        act(() => {
            vi.advanceTimersByTime(3000);
        });
        expect(chrome()).toHaveAttribute('data-cinema-dimmed', 'true');

        // 键盘操作瞬间恢复 opacity-100
        fireEvent.keyDown(window, { key: 'ArrowRight' });
        expect(chrome()).toHaveAttribute('data-cinema-dimmed', 'false');
        expect(chrome()).toHaveClass('opacity-100');

        act(() => {
            vi.advanceTimersByTime(3000);
        });
        expect(chrome()).toHaveAttribute('data-cinema-dimmed', 'true');

        // 暂停瞬间恢复 opacity-100 且不再退隐
        act(() => {
            usePlayer.setState({ playing: false });
        });
        expect(chrome()).toHaveAttribute('data-cinema-dimmed', 'false');
        expect(chrome()).toHaveClass('opacity-100');

        act(() => {
            vi.advanceTimersByTime(4000);
        });
        expect(chrome()).toHaveAttribute('data-cinema-dimmed', 'false');

        // 暂停后重新播放：立即从清晰态重新计时 3 秒，不会残留上一次的退隐态
        act(() => {
            usePlayer.setState({ playing: true });
        });
        expect(chrome()).toHaveAttribute('data-cinema-dimmed', 'false');
        act(() => {
            vi.advanceTimersByTime(2900);
        });
        expect(chrome()).toHaveAttribute('data-cinema-dimmed', 'false');
        act(() => {
            vi.advanceTimersByTime(100);
        });
        expect(chrome()).toHaveAttribute('data-cinema-dimmed', 'true');

        unmount();
    });

    it('学习展开态、练习态、全屏态均不触发影院退隐，且卸载后零残留定时器', () => {
        const { unmount } = render(<PlaybackLayout />);

        act(() => {
            usePlayer.setState({ playing: true });
            useChatPanel.setState({ learningVisible: true });
        });
        act(() => {
            vi.advanceTimersByTime(4000);
        });
        expect(screen.getByTestId('learning-toolbar-chrome')).toHaveAttribute('data-cinema-dimmed', 'false');

        act(() => {
            useChatPanel.setState({ learningVisible: false });
            usePracticePanel.setState({ visible: true });
        });
        act(() => {
            vi.advanceTimersByTime(4000);
        });
        expect(vi.getTimerCount()).toBe(0);

        act(() => {
            usePracticePanel.setState({ visible: false });
            useLayout.setState({ fullScreen: true });
        });
        act(() => {
            vi.advanceTimersByTime(4000);
        });
        expect(vi.getTimerCount()).toBe(0);

        // 退出全屏重新计时后立即卸载，验证定时器被彻底清理
        act(() => {
            useLayout.setState({ fullScreen: false });
        });
        expect(vi.getTimerCount()).toBe(1);
        unmount();
        expect(vi.getTimerCount()).toBe(0);
    });
});
