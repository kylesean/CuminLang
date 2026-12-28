import { useCallback, useEffect, useMemo } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useHotkeys } from 'react-hotkeys-hook';
import { toast } from 'react-hot-toast';

import useSetting from '@/frontend/features/settings/settingsStore';
import { useSubtitleScrollState } from '@/frontend/features/player/hooks/useSubtitleScroll';
import useChatPanel from '@/frontend/features/chat/chatStore';
import usePracticePanel from '@/frontend/features/practice/practiceStore';
import { usePlayer } from '@/frontend/features/player/playerStore';
import { usePlayerUi, type PeekLevel } from '@/frontend/features/player/playerUiStore';
import { usePlaybackSession } from '@/frontend/features/player/playbackSessionStore';
import { buildLearningSessionKey } from '@/frontend/features/player/learningSessionStore';
import { useSentenceFrictionStore } from '@/frontend/features/player/sentenceFrictionStore';
import { exitOverlayView } from '@/frontend/features/player/lib/player-view-controller';
import useLayout from '@/frontend/app/stores/layoutStore';

/**
 * 规范化快捷键配置字符串，去除空白项。
 *
 * @param values 逗号分隔的快捷键配置字符串。
 * @returns 规范化的快捷键数组。
 */
const process = (values: string) => values
    .split(',')
    .map((k) => k.replaceAll(' ', ''))
    .filter((k) => k !== '');

interface ParsedKeySpec {
    key: string;
    ctrl: boolean;
    alt: boolean;
    shift: boolean;
    meta: boolean;
}

const KEY_ALIASES: Record<string, string> = {
    backslash: '\\',
    space: ' ',
    slash: '/',
    minus: '-',
    equal: '=',
    bracketleft: '[',
    bracketright: ']',
};

const parseKeySpec = (token: string): ParsedKeySpec | null => {
    const parts = token.toLowerCase().split('+').filter(Boolean);
    if (parts.length === 0) return null;
    const rawKey = parts[parts.length - 1];
    const key = KEY_ALIASES[rawKey] ?? rawKey;
    const mods = new Set(parts.slice(0, -1));
    return {
        key,
        ctrl: mods.has('ctrl') || mods.has('control'),
        alt: mods.has('alt') || mods.has('option'),
        shift: mods.has('shift'),
        meta: mods.has('meta') || mods.has('cmd') || mods.has('command'),
    };
};

const matchesEventKey = (event: KeyboardEvent, specKey: string): boolean => {
    if (specKey === '\\') {
        return event.key === '\\' || event.code === 'Backslash';
    }
    return event.key.toLowerCase() === specKey;
};

const matchesKeyDownSpec = (event: KeyboardEvent, spec: ParsedKeySpec): boolean => (
    matchesEventKey(event, spec.key)
    && event.ctrlKey === spec.ctrl
    && event.altKey === spec.alt
    && event.shiftKey === spec.shift
    && event.metaKey === spec.meta
);

const shouldIgnorePlayerShortcut = (event: KeyboardEvent): boolean => {
    if (event.defaultPrevented) {
        return true;
    }
    if (typeof document !== 'undefined' && document.querySelector('dialog[open]')) {
        return true;
    }
    const target = event.target;
    if (
        target instanceof HTMLElement
        && (
            target.tagName === 'INPUT'
            || target.tagName === 'TEXTAREA'
            || target.tagName === 'SELECT'
            || target.isContentEditable
        )
    ) {
        return true;
    }
    if (target instanceof Element && target.closest('[role="dialog"], [role="menu"], dialog')) {
        return true;
    }
    return false;
};

const ALWAYS_ENABLED_HOTKEY_OPTIONS = {
    ignoreEventWhen: shouldIgnorePlayerShortcut,
};

/**
 * 注册播放器页快捷键，并在快捷键配置变化后即时重绑。
 *
 * 学习页打开期间或跟读录音进行中，全部播放类快捷键停用（enabled: false），
 * 避免学习时误触改变播放状态、录音中被开播/切句导致评分挂错句与原声混录；
 * 只有开关学习页的快捷键保持可用，否则用户无法用键盘退出学习页。
 */
export default function PlayerShortCut() {
    const {
        changeShowEn,
        changeShowCn,
        changeShowEnCn,
        changeShowWordLevel
    } = usePlayerUi(
        useShallow((s) => ({
            changeShowEn: s.changeShowEn,
            changeShowCn: s.changeShowCn,
            changeShowEnCn: s.changeShowEnCn,
            changeShowWordLevel: s.changeShowWordLevel
        }))
    );

    const { onUserFinishScrolling, scrollState } = useSubtitleScrollState(
        useShallow((s) => ({
            onUserFinishScrolling: s.onUserFinishScrolling,
            scrollState: s.scrollState,
        }))
    );

    const shortcuts = useSetting(useShallow((s) => ({
        previousSentence: s.values.get('shortcut.previousSentence') ?? '',
        nextSentence: s.values.get('shortcut.nextSentence') ?? '',
        repeatSentence: s.values.get('shortcut.repeatSentence') ?? '',
        playPause: s.values.get('shortcut.playPause') ?? '',
        repeatSingleSentence: s.values.get('shortcut.repeatSingleSentence') ?? '',
        autoPause: s.values.get('shortcut.autoPause') ?? '',
        toggleEnglishDisplay: s.values.get('shortcut.toggleEnglishDisplay') ?? '',
        toggleChineseDisplay: s.values.get('shortcut.toggleChineseDisplay') ?? '',
        toggleBilingualDisplay: s.values.get('shortcut.toggleBilingualDisplay') ?? '',
        adjustBeginMinus: s.values.get('shortcut.adjustBeginMinus') ?? '',
        adjustBeginPlus: s.values.get('shortcut.adjustBeginPlus') ?? '',
        adjustEndMinus: s.values.get('shortcut.adjustEndMinus') ?? '',
        adjustEndPlus: s.values.get('shortcut.adjustEndPlus') ?? '',
        clearAdjust: s.values.get('shortcut.clearAdjust') ?? '',
        toggleWordLevelDisplay: s.values.get('shortcut.toggleWordLevelDisplay') ?? '',
        nextPlaybackRate: s.values.get('shortcut.nextPlaybackRate') ?? '',
        aiChat: s.values.get('shortcut.aiChat') ?? '',
        volumeUp: s.values.get('shortcut.volumeUp') ?? '',
        volumeDown: s.values.get('shortcut.volumeDown') ?? '',
        seekBackward: s.values.get('shortcut.seekBackward') ?? '',
        seekForward: s.values.get('shortcut.seekForward') ?? '',
        openControlPanel: s.values.get('shortcut.openControlPanel') ?? '',
        peekSubtitle: s.values.has('shortcut.peekSubtitle')
            ? (s.values.get('shortcut.peekSubtitle') ?? '')
            : '\\',
        slowReplaySentence: s.values.has('shortcut.slowReplaySentence')
            ? (s.values.get('shortcut.slowReplaySentence') ?? '')
            : 'q',
    })));

    const keys = useMemo(() => ({
        previousSentence: process(shortcuts.previousSentence),
        nextSentence: process(shortcuts.nextSentence),
        repeatSentence: process(shortcuts.repeatSentence),
        playPause: process(shortcuts.playPause),
        repeatSingleSentence: process(shortcuts.repeatSingleSentence),
        autoPause: process(shortcuts.autoPause),
        toggleEnglishDisplay: process(shortcuts.toggleEnglishDisplay),
        toggleChineseDisplay: process(shortcuts.toggleChineseDisplay),
        toggleBilingualDisplay: process(shortcuts.toggleBilingualDisplay),
        adjustBeginMinus: process(shortcuts.adjustBeginMinus),
        adjustBeginPlus: process(shortcuts.adjustBeginPlus),
        adjustEndMinus: process(shortcuts.adjustEndMinus),
        adjustEndPlus: process(shortcuts.adjustEndPlus),
        clearAdjust: process(shortcuts.clearAdjust),
        toggleWordLevelDisplay: process(shortcuts.toggleWordLevelDisplay),
        nextPlaybackRate: process(shortcuts.nextPlaybackRate),
        aiChat: process(shortcuts.aiChat),
        volumeUp: process(shortcuts.volumeUp),
        volumeDown: process(shortcuts.volumeDown),
        seekBackward: process(shortcuts.seekBackward),
        seekForward: process(shortcuts.seekForward),
        openControlPanel: process(shortcuts.openControlPanel),
        peekSubtitle: process(shortcuts.peekSubtitle),
        slowReplaySentence: process(shortcuts.slowReplaySentence),
    }), [shortcuts]);

    const learningVisible = useChatPanel((s) => s.learningVisible);
    const practiceVisible = usePracticePanel((s) => s.visible);
    // 跟读录音进行中（含学习页内的复述录音）全部播放类快捷键停用：
    // 开播/切句会改变播放状态或重挂录音视图，导致评分挂错句与原声混录。
    const practiceRecording = usePracticePanel((s) => s.recorderPhase === 'recording');
    const playbackKeysEnabled = !learningVisible && !practiceVisible && !practiceRecording;
    const showSideBar = useLayout((s) => s.showSideBar);
    const changeSideBar = useLayout((s) => s.changeSideBar);

    const playbackHotkeyOptions = useMemo(() => ({
        enabled: playbackKeysEnabled,
        ignoreEventWhen: shouldIgnorePlayerShortcut,
    }), [playbackKeysEnabled]);

    useHotkeys(keys.openControlPanel, () => {
        changeSideBar(!showSideBar);
    }, ALWAYS_ENABLED_HOTKEY_OPTIONS, [changeSideBar, showSideBar]);

    // 从 store 实时读取当前值以保持回调引用稳定，避免单句循环/自动暂停切换触发整组热键重绑
    const toggleSingleRepeat = useCallback(() => {
        const state = usePlayer.getState();
        state.setSingleRepeat(!state.singleRepeat);
    }, []);
    const toggleAutoPause = useCallback(() => {
        const state = usePlayer.getState();
        state.setAutoPause(!state.autoPause);
    }, []);

    useHotkeys(keys.previousSentence, (e) => {
        e.preventDefault();
        usePlayer.getState().prevSentence();
        if (scrollState === 'USER_BROWSING') {
            onUserFinishScrolling();
        }
    }, playbackHotkeyOptions, [onUserFinishScrolling, scrollState]);

    useHotkeys(keys.nextSentence, (e) => {
        e.preventDefault();
        usePlayer.getState().nextSentence();
        if (scrollState === 'USER_BROWSING') {
            onUserFinishScrolling();
        }
    }, playbackHotkeyOptions, [onUserFinishScrolling, scrollState]);

    useHotkeys(keys.repeatSentence, (e) => {
        e.preventDefault();
        usePlayer.getState().repeatCurrent({ loop: false });
        if (scrollState === 'USER_BROWSING') {
            onUserFinishScrolling();
        }
    }, playbackHotkeyOptions, [onUserFinishScrolling, scrollState]);

    useHotkeys(keys.slowReplaySentence, (e) => {
        e.preventDefault();
        usePlayer.getState().slowReplayCurrent();
        if (scrollState === 'USER_BROWSING') {
            onUserFinishScrolling();
        }
    }, playbackHotkeyOptions, [onUserFinishScrolling, scrollState]);

    // Hold-to-Peek（按住偷看字幕，默认 `\`）：盲听态透出英文（1），仅隐中文态透出中文（2）；
    // 松键、窗口失焦或快捷键停用时立即复位 0，防止永久卡在透出态。
    useEffect(() => {
        const resetPeek = () => {
            const ui = usePlayerUi.getState?.();
            if (ui && ui.peekLevel !== 0) {
                ui.setPeekLevel(0);
            }
        };

        if (!playbackKeysEnabled) {
            resetPeek();
            return;
        }

        const specs = keys.peekSubtitle
            .map(parseKeySpec)
            .filter((spec): spec is ParsedKeySpec => spec !== null);
        if (specs.length === 0) {
            return;
        }

        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.repeat || shouldIgnorePlayerShortcut(event)) {
                return;
            }
            if (!specs.some((spec) => matchesKeyDownSpec(event, spec))) {
                return;
            }
            const ui = usePlayerUi.getState?.();
            if (!ui) {
                return;
            }
            const player = usePlayer.getState();
            const sentences = player.sentences ?? [];
            const sourceZhAvailable = sentences.some((s) => Boolean(s.textZH && s.textZH.trim()));
            const zhVisible = ui.showCn || (ui.showSourceZh && sourceZhAvailable);
            let nextLevel: PeekLevel = 0;
            if (!ui.showEn) {
                nextLevel = 1;
            } else if (!zhVisible) {
                nextLevel = 2;
            }
            if (nextLevel === 0) {
                return;
            }
            event.preventDefault();
            const wasIdle = ui.peekLevel === 0;
            ui.setPeekLevel(nextLevel);
            if (wasIdle) {
                const { videoId, srtHash } = usePlaybackSession.getState();
                const sessionKey = buildLearningSessionKey(videoId ?? null, srtHash ?? null);
                const current = player.currentSentence ?? player.getFocusedSentencePublic?.() ?? null;
                useSentenceFrictionStore.getState().recordPeek(sessionKey, current);
            }
        };

        const handleKeyUp = (event: KeyboardEvent) => {
            if (!specs.some((spec) => matchesEventKey(event, spec.key))) {
                return;
            }
            resetPeek();
        };

        const handleVisibilityChange = () => {
            if (document.hidden) {
                resetPeek();
            }
        };

        window.addEventListener('keydown', handleKeyDown);
        window.addEventListener('keyup', handleKeyUp);
        window.addEventListener('blur', resetPeek);
        document.addEventListener('visibilitychange', handleVisibilityChange);
        return () => {
            window.removeEventListener('keydown', handleKeyDown);
            window.removeEventListener('keyup', handleKeyUp);
            window.removeEventListener('blur', resetPeek);
            document.removeEventListener('visibilitychange', handleVisibilityChange);
            resetPeek();
        };
    }, [keys.peekSubtitle, playbackKeysEnabled]);

    useHotkeys(keys.playPause, (e) => {
        e.preventDefault();
        usePlayer.getState().togglePlay();
    }, playbackHotkeyOptions);

    useHotkeys(keys.repeatSingleSentence, toggleSingleRepeat, playbackHotkeyOptions, [toggleSingleRepeat]);
    useHotkeys(keys.autoPause, toggleAutoPause, playbackHotkeyOptions, [toggleAutoPause]);
    useHotkeys(keys.toggleEnglishDisplay, changeShowEn, playbackHotkeyOptions);
    useHotkeys(keys.toggleChineseDisplay, changeShowCn, playbackHotkeyOptions);
    useHotkeys(keys.toggleBilingualDisplay, changeShowEnCn, playbackHotkeyOptions);

    useHotkeys(keys.adjustBeginMinus, () => {
        usePlayer.getState().adjustCurrentBegin(-0.2);
    }, playbackHotkeyOptions);
    useHotkeys(keys.adjustBeginPlus, () => {
        usePlayer.getState().adjustCurrentBegin(0.2);
    }, playbackHotkeyOptions);
    useHotkeys(keys.adjustEndMinus, () => {
        usePlayer.getState().adjustCurrentEnd(-0.2);
    }, playbackHotkeyOptions);
    useHotkeys(keys.adjustEndPlus, () => {
        usePlayer.getState().adjustCurrentEnd(0.2);
    }, playbackHotkeyOptions);
    useHotkeys(keys.clearAdjust, () => {
        void usePlayer.getState().clearAdjust();
    }, playbackHotkeyOptions);
    useHotkeys(keys.toggleWordLevelDisplay, changeShowWordLevel, playbackHotkeyOptions);
    useHotkeys(keys.nextPlaybackRate, () => {
        usePlayer.getState().cyclePlaybackRate();
    }, playbackHotkeyOptions);

    useHotkeys(keys.volumeUp, (e) => {
        e.preventDefault();
        const current = usePlayer.getState().volume;
        usePlayer.getState().setVolume(Math.min(1, Math.round((current + 0.1) * 10) / 10));
    }, playbackHotkeyOptions);

    useHotkeys(keys.volumeDown, (e) => {
        e.preventDefault();
        const current = usePlayer.getState().volume;
        usePlayer.getState().setVolume(Math.max(0, Math.round((current - 0.1) * 10) / 10));
    }, playbackHotkeyOptions);

    useHotkeys(keys.seekBackward, (e) => {
        e.preventDefault();
        const currentTime = usePlayer.getState().internal.exactPlayTime;
        usePlayer.getState().seekTo({ time: Math.max(0, currentTime - 5) });
    }, playbackHotkeyOptions);

    useHotkeys(keys.seekForward, (e) => {
        e.preventDefault();
        const currentTime = usePlayer.getState().internal.exactPlayTime;
        const duration = usePlayer.getState().duration;
        usePlayer.getState().seekTo({ time: Math.min(duration, currentTime + 5) });
    }, playbackHotkeyOptions);

    useHotkeys(keys.aiChat, () => {
        // 同一个快捷键开关学习页：进入时学习页会自行暂停播放，返回时不动播放状态。
        // 已打开时用 exitOverlayView 退出：音频文件原来在播客模式，必须回到播客，
        // 直接 hideLearning 会掉进没有画面的普通舞台。
        if (useChatPanel.getState().learningVisible) {
            exitOverlayView();
            return;
        }
        // 视图互斥（含播客模式）由 chatStore 的进入路径统一收口，
        // 否则播客模式下按这个键会「暂停了播放但页面被播客层盖住」。
        useChatPanel.getState().createFromCurrent().catch((error) => {
            toast.error(error instanceof Error ? error.message : String(error));
        });
    }, ALWAYS_ENABLED_HOTKEY_OPTIONS, []);

    return <></>;
}
