import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import type { Sentence } from '@/common/types/SentenceC';
import useTranslation, { EMPTY_TRANSLATIONS } from '@/frontend/features/player/translationStore';

export interface UseTranscriptSearchOptions {
    activeVideoId: string | null;
    showTranscript: boolean;
    displaySentences: readonly Sentence[];
    currentListPosition: number;
    onScrollToMatch: (targetListIndex: number, shouldSeek: boolean) => void;
}

export interface UseTranscriptSearchReturn {
    isSearchOpen: boolean;
    searchQuery: string;
    searchInputRef: React.RefObject<HTMLInputElement | null>;
    matchCount: number;
    safeMatchIndex: number;
    activeMatchedSentenceIndex: number;
    handleSearchChange: (val: string) => void;
    handleNextMatch: () => void;
    handlePrevMatch: () => void;
    handleCloseSearch: () => void;
    toggleSearch: () => void;
}

interface ScopedSearchState {
    videoId: string | null;
    isOpen: boolean;
    query: string;
    pinned: { query: string; index: number };
}

/**
 * 封装文稿面板全文搜索状态、匹配索引、上下跳转与 Cmd/Ctrl+F / Esc 快捷键。
 *
 * 状态绑定到 activeVideoId，切视频时自动归零，避免上一个视频的搜索词残留。
 */
export function useTranscriptSearch({
    activeVideoId,
    showTranscript,
    displaySentences,
    currentListPosition,
    onScrollToMatch,
}: UseTranscriptSearchOptions): UseTranscriptSearchReturn {
    const [state, setState] = useState<ScopedSearchState>({
        videoId: activeVideoId,
        isOpen: false,
        query: '',
        pinned: { query: '', index: -1 },
    });

    const isSameVideo = state.videoId === activeVideoId;
    const isSearchOpen = isSameVideo ? state.isOpen : false;
    const searchQuery = isSameVideo ? state.query : '';
    const deferredSearchQuery = useDeferredValue(searchQuery);
    const pinnedMatch = useMemo(
        () => (isSameVideo ? state.pinned : { query: '', index: -1 }),
        [isSameVideo, state.pinned],
    );

    const searchInputRef = useRef<HTMLInputElement>(null);

    // 搜索进行中才订阅整张译文表（全文匹配需要）；未搜索时退化为稳定空引用，
    // 避免流式翻译的每一批译文到达都触发宿主组件与全部可见行重渲染。
    const searchActive = isSearchOpen && deferredSearchQuery.trim() !== '';
    const translations = useTranslation((s) =>
        searchActive ? s.translations : EMPTY_TRANSLATIONS,
    );

    const matchedSentenceIndices = useMemo(() => {
        const q = deferredSearchQuery.trim().toLowerCase();
        if (!q) return [];
        const res: number[] = [];
        for (let i = 0; i < displaySentences.length; i++) {
            const s = displaySentences[i];
            const textMatch = s.text && s.text.toLowerCase().includes(q);
            const zhMatch = s.textZH && s.textZH.toLowerCase().includes(q);
            const dynamicZh = s.translationKey ? translations.get(s.translationKey) : '';
            const dynamicMatch = dynamicZh && dynamicZh.toLowerCase().includes(q);
            if (textMatch || zhMatch || dynamicMatch) {
                res.push(i);
            }
        }
        return res;
    }, [displaySentences, deferredSearchQuery, translations]);

    // 未被显式导航时，默认选中距离当前播放位置最近的匹配项。
    const autoMatchIndex = useMemo(() => {
        if (matchedSentenceIndices.length === 0) return -1;
        const closest = matchedSentenceIndices.findIndex((idx) => idx >= currentListPosition);
        return closest >= 0 ? closest : 0;
    }, [matchedSentenceIndices, currentListPosition]);

    const safeMatchIndex = useMemo(() => {
        if (matchedSentenceIndices.length === 0) return -1;
        const pinned = pinnedMatch.query === deferredSearchQuery ? pinnedMatch.index : autoMatchIndex;
        if (pinned >= 0 && pinned < matchedSentenceIndices.length) {
            return pinned;
        }
        return 0;
    }, [pinnedMatch, deferredSearchQuery, autoMatchIndex, matchedSentenceIndices]);

    const activeMatchedSentenceIndex = useMemo(() => {
        if (safeMatchIndex >= 0 && safeMatchIndex < matchedSentenceIndices.length) {
            return displaySentences[matchedSentenceIndices[safeMatchIndex]]?.index ?? -1;
        }
        return -1;
    }, [safeMatchIndex, matchedSentenceIndices, displaySentences]);

    const lastSearchQueryRef = useRef('');
    useEffect(() => {
        const q = deferredSearchQuery.trim().toLowerCase();
        if (!q) {
            lastSearchQueryRef.current = '';
            return;
        }
        if (q === lastSearchQueryRef.current) {
            return;
        }
        lastSearchQueryRef.current = q;
        if (matchedSentenceIndices.length === 0 || safeMatchIndex < 0) {
            return;
        }
        onScrollToMatch(matchedSentenceIndices[safeMatchIndex], false);
    }, [deferredSearchQuery, matchedSentenceIndices, safeMatchIndex, onScrollToMatch]);

    const handleSearchChange = useCallback((val: string) => {
        setState((prev) => ({
            videoId: activeVideoId,
            isOpen: prev.videoId === activeVideoId ? prev.isOpen : true,
            query: val,
            pinned: prev.videoId === activeVideoId ? prev.pinned : { query: '', index: -1 },
        }));
    }, [activeVideoId]);

    const handleNextMatch = useCallback(() => {
        if (matchedSentenceIndices.length === 0) return;
        const current = safeMatchIndex >= 0 ? safeMatchIndex : 0;
        const nextIdx = (current + 1) % matchedSentenceIndices.length;
        setState((prev) => ({
            videoId: activeVideoId,
            isOpen: prev.videoId === activeVideoId ? prev.isOpen : true,
            query: prev.videoId === activeVideoId ? prev.query : searchQuery,
            pinned: { query: deferredSearchQuery, index: nextIdx },
        }));
        onScrollToMatch(matchedSentenceIndices[nextIdx], true);
    }, [activeVideoId, deferredSearchQuery, matchedSentenceIndices, safeMatchIndex, searchQuery, onScrollToMatch]);

    const handlePrevMatch = useCallback(() => {
        if (matchedSentenceIndices.length === 0) return;
        const current = safeMatchIndex >= 0 ? safeMatchIndex : 0;
        const prevIdx = (current - 1 + matchedSentenceIndices.length) % matchedSentenceIndices.length;
        setState((prev) => ({
            videoId: activeVideoId,
            isOpen: prev.videoId === activeVideoId ? prev.isOpen : true,
            query: prev.videoId === activeVideoId ? prev.query : searchQuery,
            pinned: { query: deferredSearchQuery, index: prevIdx },
        }));
        onScrollToMatch(matchedSentenceIndices[prevIdx], true);
    }, [activeVideoId, deferredSearchQuery, matchedSentenceIndices, safeMatchIndex, searchQuery, onScrollToMatch]);

    const handleCloseSearch = useCallback(() => {
        setState({
            videoId: activeVideoId,
            isOpen: false,
            query: '',
            pinned: { query: '', index: -1 },
        });
    }, [activeVideoId]);

    const toggleSearch = useCallback(() => {
        if (isSearchOpen) {
            handleCloseSearch();
        } else {
            setState({
                videoId: activeVideoId,
                isOpen: true,
                query: '',
                pinned: { query: '', index: -1 },
            });
        }
    }, [activeVideoId, handleCloseSearch, isSearchOpen]);

    // 搜索栏挂载后聚焦并全选，替代散落的 setTimeout 延迟。
    useEffect(() => {
        if (isSearchOpen) {
            searchInputRef.current?.focus();
            searchInputRef.current?.select();
        }
    }, [isSearchOpen]);

    useEffect(() => {
        const handleKeyDown = (e: KeyboardEvent) => {
            if ((e.metaKey || e.ctrlKey) && (e.key === 'f' || e.key === 'F')) {
                if (!showTranscript) return;
                const active = document.activeElement;
                if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || (active as HTMLElement).isContentEditable)) {
                    if (active !== searchInputRef.current) {
                        return;
                    }
                }
                e.preventDefault();
                if (isSearchOpen) {
                    searchInputRef.current?.focus();
                    searchInputRef.current?.select();
                } else {
                    setState({
                        videoId: activeVideoId,
                        isOpen: true,
                        query: '',
                        pinned: { query: '', index: -1 },
                    });
                }
            } else if (e.key === 'Escape' && isSearchOpen) {
                e.preventDefault();
                e.stopPropagation();
                handleCloseSearch();
            }
        };
        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [activeVideoId, handleCloseSearch, isSearchOpen, showTranscript]);

    return {
        isSearchOpen,
        searchQuery,
        searchInputRef,
        matchCount: matchedSentenceIndices.length,
        safeMatchIndex,
        activeMatchedSentenceIndex,
        handleSearchChange,
        handleNextMatch,
        handlePrevMatch,
        handleCloseSearch,
        toggleSearch,
    };
}
