import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import {
    ContextualHintStrip,
    DISMISSED_HINTS_STORAGE_KEY,
    dismissContextualHint,
    isContextualHintDismissed,
} from '../ContextualHintStrip';

describe('ContextualHintStrip 一次性场景轻提示原语', () => {
    beforeEach(() => {
        window.localStorage.clear();
    });

    afterEach(() => {
        window.localStorage.clear();
    });

    it('首次展示带键帽与关闭按钮的轻提示，点击关闭后写入单一持久化键并跨重挂载保持静音', () => {
        const onDismiss = vi.fn();
        const { unmount } = render(
            <ContextualHintStrip
                hintId="player-listening-shortcuts"
                data-testid="hint-strip"
                dismissLabel="关闭提示"
                onDismiss={onDismiss}
                items={[
                    { keys: 'q', label: '慢速回听' },
                    { prefix: '按住', keys: '\\', label: '偷看字幕' },
                ]}
            />,
        );

        const strip = screen.getByTestId('hint-strip');
        expect(strip).toHaveClass('text-metadata', 'text-secondary', 'motion-reduce:transition-none');
        expect(strip).toHaveTextContent('慢速回听');
        expect(strip).toHaveTextContent('按住');
        expect(strip).toHaveTextContent('偷看字幕');
        expect(isContextualHintDismissed('player-listening-shortcuts')).toBe(false);

        fireEvent.click(screen.getByRole('button', { name: '关闭提示' }));

        expect(onDismiss).toHaveBeenCalledTimes(1);
        expect(screen.queryByTestId('hint-strip')).toBeNull();
        expect(isContextualHintDismissed('player-listening-shortcuts')).toBe(true);
        expect(JSON.parse(window.localStorage.getItem(DISMISSED_HINTS_STORAGE_KEY) ?? '[]'))
            .toEqual(['player-listening-shortcuts']);

        unmount();

        render(
            <ContextualHintStrip
                hintId="player-listening-shortcuts"
                data-testid="hint-strip"
                dismissLabel="关闭提示"
            >
                提示内容
            </ContextualHintStrip>,
        );
        expect(screen.queryByTestId('hint-strip')).toBeNull();
    });

    it('外部调用 dismissContextualHint 时立即隐藏已挂载提示，并在同一 JSON 数组内去重记录多个 ID', () => {
        render(
            <>
                <ContextualHintStrip
                    hintId="hint-a"
                    data-testid="strip-a"
                    dismissLabel="关闭 A"
                >
                    提示 A
                </ContextualHintStrip>
                <ContextualHintStrip
                    hintId="hint-b"
                    data-testid="strip-b"
                    dismissLabel="关闭 B"
                >
                    提示 B
                </ContextualHintStrip>
            </>,
        );

        expect(screen.getByTestId('strip-a')).toBeInTheDocument();
        expect(screen.getByTestId('strip-b')).toBeInTheDocument();

        act(() => {
            dismissContextualHint('hint-a');
            dismissContextualHint('hint-a');
        });

        expect(screen.queryByTestId('strip-a')).toBeNull();
        expect(screen.getByTestId('strip-b')).toBeInTheDocument();

        act(() => {
            dismissContextualHint('hint-b');
        });

        expect(screen.queryByTestId('strip-b')).toBeNull();
        expect(JSON.parse(window.localStorage.getItem(DISMISSED_HINTS_STORAGE_KEY) ?? '[]'))
            .toEqual(['hint-a', 'hint-b']);
    });

    it('localStorage 存在损坏 JSON 时安全降级而不崩溃', () => {
        window.localStorage.setItem(DISMISSED_HINTS_STORAGE_KEY, '{broken-json');

        expect(isContextualHintDismissed('hint-recover')).toBe(false);

        render(
            <ContextualHintStrip
                hintId="hint-recover"
                data-testid="strip-recover"
                dismissLabel="关闭"
            >
                恢复展示
            </ContextualHintStrip>,
        );
        expect(screen.getByTestId('strip-recover')).toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: '关闭' }));
        expect(JSON.parse(window.localStorage.getItem(DISMISSED_HINTS_STORAGE_KEY) ?? '[]'))
            .toEqual(['hint-recover']);
    });
});
