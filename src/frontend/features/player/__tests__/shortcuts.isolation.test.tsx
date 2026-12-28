import { fireEvent, render } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockSetSetting = vi.fn();
const mockTogglePlay = vi.fn();
const mockNextSentence = vi.fn();
const mockPrevSentence = vi.fn();
const mockSlowReplayCurrent = vi.fn();
const mockPlayerUiState = {
    showEn: false,
    showCn: false,
    showSourceZh: false,
    peekLevel: 0 as 0 | 1 | 2,
    changeShowEn: vi.fn(),
    changeShowCn: vi.fn(),
    changeShowEnCn: vi.fn(),
    changeShowWordLevel: vi.fn(),
    setPeekLevel: vi.fn((level: 0 | 1 | 2) => {
        mockPlayerUiState.peekLevel = level;
    }),
};
const mockCurrentSentence = {
    fileHash: 'hash-s',
    index: 0,
    start: 1,
    end: 3,
    adjustedStart: null,
    adjustedEnd: null,
    text: 'Hello world.',
    textZH: '',
    key: 'hash-s-0',
    transGroup: 1,
    translationKey: 'hash-s:0',
    struct: { original: 'Hello world.', blocks: [] },
};

vi.mock('@/frontend/features/settings/settingsStore', () => ({
    default: (selector: (s: { values: Map<string, string>; setSetting: typeof mockSetSetting }) => unknown) => selector({
        values: new Map([
            ['shortcut.nextTheme', 't'],
            ['appearance.theme', 'light'],
            ['appearance.themeFamily', 'neutral'],
            ['shortcut.playPause', 'space'],
            ['shortcut.nextSentence', 'right'],
            ['shortcut.previousSentence', 'left'],
            ['shortcut.repeatSentence', 'down'],
            ['shortcut.repeatSingleSentence', 'r'],
            ['shortcut.autoPause', 'u'],
            ['shortcut.toggleEnglishDisplay', 'e'],
            ['shortcut.toggleChineseDisplay', 'c'],
            ['shortcut.toggleBilingualDisplay', 'b'],
            ['shortcut.adjustBeginMinus', 'z'],
            ['shortcut.adjustBeginPlus', 'x'],
            ['shortcut.adjustEndMinus', 'n'],
            ['shortcut.adjustEndPlus', 'm'],
            ['shortcut.clearAdjust', 'k'],
            ['shortcut.toggleWordLevelDisplay', 'l'],
            ['shortcut.nextPlaybackRate', 'p'],
            ['shortcut.volumeUp', 'up'],
            ['shortcut.volumeDown', 'alt+down'],
            ['shortcut.seekBackward', 'j'],
            ['shortcut.seekForward', 'l'],
            ['shortcut.openControlPanel', 'o'],
            ['shortcut.aiChat', '/'],
            ['shortcut.peekSubtitle', '\\'],
            ['shortcut.slowReplaySentence', 'q'],
        ]),
        setSetting: mockSetSetting,
    }),
}));

vi.mock('@/frontend/features/player/playerStore', () => ({
    usePlayer: Object.assign(
        (selector: (s: Record<string, unknown>) => unknown) => selector({
            singleRepeat: false,
            autoPause: false,
        }),
        {
            getState: () => ({
                togglePlay: mockTogglePlay,
                nextSentence: mockNextSentence,
                prevSentence: mockPrevSentence,
                repeatCurrent: vi.fn(),
                slowReplayCurrent: mockSlowReplayCurrent,
                setSingleRepeat: vi.fn(),
                setAutoPause: vi.fn(),
                adjustCurrentBegin: vi.fn(),
                adjustCurrentEnd: vi.fn(),
                clearAdjust: vi.fn(),
                cyclePlaybackRate: vi.fn(),
                setVolume: vi.fn(),
                seekTo: vi.fn(),
                volume: 1,
                duration: 100,
                sentences: [mockCurrentSentence],
                currentSentence: mockCurrentSentence,
                getFocusedSentencePublic: () => mockCurrentSentence,
                internal: { exactPlayTime: 0 },
            }),
        },
    ),
}));

vi.mock('@/frontend/features/chat/chatStore', () => ({
    default: Object.assign(
        (selector: (s: { learningVisible: boolean }) => unknown) => selector({ learningVisible: false }),
        { getState: () => ({ learningVisible: false, createFromCurrent: vi.fn().mockResolvedValue(undefined) }) },
    ),
}));

vi.mock('@/frontend/features/practice/practiceStore', () => ({
    default: (selector: (s: { visible: boolean; recorderPhase: string }) => unknown) => selector({
        visible: false,
        recorderPhase: 'idle',
    }),
}));

vi.mock('@/frontend/app/stores/layoutStore', () => ({
    default: (selector: (s: { showSideBar: boolean; changeSideBar: () => void }) => unknown) => selector({
        showSideBar: false,
        changeSideBar: vi.fn(),
    }),
}));

vi.mock('@/frontend/features/player/lib/player-view-controller', () => ({
    exitOverlayView: vi.fn(),
}));

vi.mock('@/frontend/features/player/playerUiStore', () => ({
    usePlayerUi: Object.assign(
        (selector: (s: typeof mockPlayerUiState) => unknown) => selector(mockPlayerUiState),
        { getState: () => mockPlayerUiState },
    ),
}));

vi.mock('@/frontend/features/player/hooks/useSubtitleScroll', () => ({
    useSubtitleScrollState: (selector: (s: Record<string, unknown>) => unknown) => selector({
        onUserFinishScrolling: vi.fn(),
        scrollState: 'AUTO',
    }),
}));

import GlobalShortCut from '@/frontend/components/shared/shortcuts/GlobalShortCut';
import PlayerShortcut from '@/frontend/features/player/components/PlayerShortcut';
import { usePlaybackSession } from '@/frontend/features/player/playbackSessionStore';
import { useSentenceFrictionStore } from '@/frontend/features/player/sentenceFrictionStore';

describe('快捷键录制与浮层隔离', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockPlayerUiState.showEn = false;
        mockPlayerUiState.showCn = false;
        mockPlayerUiState.showSourceZh = false;
        mockPlayerUiState.peekLevel = 0;
        usePlaybackSession.setState({ videoId: 'vid-peek', srtHash: 'hash-s' });
        useSentenceFrictionStore.getState().clear();
    });

    it('存在快捷键录制面板 [data-shortcut-recorder="true"] 时，按 T 不翻转全局主题', () => {
        render(
            <>
                <GlobalShortCut />
                <button type="button" data-shortcut-recorder="true">
                    Press key
                </button>
            </>,
        );

        fireEvent.keyDown(document, { key: 't', code: 'KeyT' });
        expect(mockSetSetting).not.toHaveBeenCalled();
    });

    it('事件已被 defaultPrevented 或焦点在浮层/模态 dialog 内时，PlayerShortcut 不触发后台播放与跳句', () => {
        const { container } = render(
            <>
                <PlayerShortcut />
                <div role="dialog">
                    <button type="button">Reveal</button>
                </div>
                <div role="radiogroup">
                    <button type="button" role="radio" aria-checked="true">Option</button>
                </div>
            </>,
        );

        const dialogButton = container.querySelector('[role="dialog"] button') as HTMLButtonElement;
        dialogButton.focus();
        fireEvent.keyDown(dialogButton, { key: ' ', code: 'Space' });
        expect(mockTogglePlay).not.toHaveBeenCalled();

        // 模拟 TrainingMenuButton 仅调用 preventDefault() 拦截方向键
        const radio = container.querySelector('[role="radio"]') as HTMLButtonElement;
        radio.focus();
        const preventedEvent = new KeyboardEvent('keydown', {
            key: 'ArrowRight',
            code: 'ArrowRight',
            bubbles: true,
            cancelable: true,
        });
        preventedEvent.preventDefault();
        radio.dispatchEvent(preventedEvent);
        expect(mockNextSentence).not.toHaveBeenCalled();
    });

    it('按住 \\ 触发 Hold-to-Peek（盲听透出英文 1，仅隐中文透出中文 2），松键或 blur 复位并记录偷看摩擦', () => {
        render(<PlayerShortcut />);

        // 1) 盲听态：按住 \ -> peekLevel = 1，重复 keydown 不重复记摩擦
        fireEvent.keyDown(window, { key: '\\', code: 'Backslash' });
        fireEvent.keyDown(window, { key: '\\', code: 'Backslash', repeat: true });
        expect(mockPlayerUiState.peekLevel).toBe(1);
        expect(useSentenceFrictionStore.getState().entries['hash-s-0']?.peekCount).toBe(1);

        fireEvent.keyUp(window, { key: '\\', code: 'Backslash' });
        expect(mockPlayerUiState.peekLevel).toBe(0);

        // 2) 仅显示英文态：按住 \ -> peekLevel = 2，window.blur 自动复位 0
        mockPlayerUiState.showEn = true;
        mockPlayerUiState.showCn = false;
        fireEvent.keyDown(window, { key: '\\', code: 'Backslash' });
        expect(mockPlayerUiState.peekLevel).toBe(2);
        expect(useSentenceFrictionStore.getState().entries['hash-s-0']?.peekCount).toBe(2);

        fireEvent.blur(window);
        expect(mockPlayerUiState.peekLevel).toBe(0);

        // 3) 双语全显态：按 \ 不触发透出也不记摩擦
        mockPlayerUiState.showEn = true;
        mockPlayerUiState.showCn = true;
        fireEvent.keyDown(window, { key: '\\', code: 'Backslash' });
        expect(mockPlayerUiState.peekLevel).toBe(0);
        expect(useSentenceFrictionStore.getState().entries['hash-s-0']?.peekCount).toBe(2);
    });

    it('按 Q 触发当前句慢速回弹 slowReplayCurrent', () => {
        render(<PlayerShortcut />);

        fireEvent.keyDown(document, { key: 'q', code: 'KeyQ' });
        expect(mockSlowReplayCurrent).toHaveBeenCalledTimes(1);
    });
});
