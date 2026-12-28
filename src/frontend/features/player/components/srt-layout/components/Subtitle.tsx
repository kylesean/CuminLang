import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Virtuoso, type VirtuosoHandle } from 'react-virtuoso';
import { useSWRConfig } from 'swr';
import { useShallow } from 'zustand/react/shallow';
import { twJoin } from 'tailwind-merge';
import { useTranslation as useI18nTranslation } from 'react-i18next';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import { ArrowUpToLine, Play } from 'lucide-react';
import SideSentence from '../SideSentence';
import ArticleBlock from './ArticleBlock';
import { TranscriptToolbar } from './TranscriptToolbar';
import { TranscriptSearchBar } from './TranscriptSearchBar';
import { TranscriptStatusBanners } from './TranscriptStatusBanners';
import { useTranscriptSearch } from '../hooks/useTranscriptSearch';
import { groupSentencesIntoParagraphs, type SentenceBlock } from '@/frontend/features/player/lib/sentence-grouping';
import { selectSceneDividers, type SceneBoundary } from '@/common/learning/sceneSegmentation';
import { useSceneBoundaries } from '@/frontend/features/player/hooks/useSceneBoundaries';
import { useSubtitleTrackActions } from '@/frontend/features/player/hooks/useSubtitleTrackActions';
import { sentenceEditKey, useTranscriptEditing } from '@/frontend/features/player/hooks/useTranscriptEditing';
import { usePlayer } from '@/frontend/features/player/playerStore';
import { usePlayerUi } from '@/frontend/features/player/playerUiStore';
import useLayout from '@/frontend/app/stores/layoutStore';
import { cn } from '@/frontend/lib/utils';
import useSubtitleScroll, { useSubtitleScrollState } from '@/frontend/features/player/hooks/useSubtitleScroll';
import { useSideTranslationHold } from '@/frontend/features/player/hooks/useSideTranslationHold';
import {
    PLAYER_SIDEBAR_SCROLLER_TESTID,
    SENTENCE_CARD_TESTID,
} from '@/common/constants/player-scroll-protocol';
import useBoundary from '@/frontend/features/player/hooks/useBoundary';
import useChatPanel from '@/frontend/features/chat/chatStore';
import useSetting from '@/frontend/features/settings/settingsStore';
import { exitOverlayView } from '@/frontend/features/player/lib/player-view-controller';
import type { Sentence } from '@/common/types/SentenceC';
import { splitWords, isWordToken, cleanWord } from '@/common/utils/subtitle';
import { isContentLemma } from '@/common/learning/contentWords';
import { usePlaybackSession } from '@/frontend/features/player/playbackSessionStore';
import { useSavedSentences } from '@/frontend/features/context-studio/savedSentencesStore';
import { videoLearningApi } from '@/frontend/features/video-learning/videoLearningApi';
import {
    EMPTY_SENTENCE_VOCABULARY_COUNT,
    filterTranscriptSentences,
    sentenceVocabularyKey,
    useTranscriptVocabularyCounts,
    type TranscriptVocabularyFilter,
} from '@/frontend/features/player/transcriptVocabulary';

const VIRTUOSO_COMPONENTS = {
    Footer: () => <div className="h-28" />,
    Header: () => <div className="h-1" />,
};

const formatSceneTime = (sec: number): string => {
    const total = Math.max(0, Math.floor(sec));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    const mm = String(m).padStart(2, '0');
    const ss = String(s).padStart(2, '0');
    return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
};

interface SubtitleRowProps {
    item: Sentence;
    listPosition: number;
    sceneDivider?: SceneBoundary;
    isTimeAdjusted: boolean;
    isRepeat: boolean;
    searchQuery: string;
    isActiveSearchMatch: boolean;
    isEditing: boolean;
    isSavingEdit: boolean;
    canMergeNext: boolean;
    isSelected: boolean;
    isGroupStart: boolean;
    isGroupEnd: boolean;
    onMouseDownItem: (sentence: Sentence, listPosition: number, event: React.MouseEvent) => void;
    onMouseEnterItem: (sentence: Sentence, listPosition: number) => void;
    onMouseUpItem: () => void;
    onResetTime: (sentence: Sentence) => void;
    onClick: (sentence: Sentence) => void;
    onReplay: (sentence: Sentence) => void;
    onToggleSingleRepeat: (sentence: Sentence) => void;
    onStartEdit: (sentence: Sentence) => void;
    onCancelEdit: () => void;
    onCommitEdit: (sentence: Sentence, nextText: string) => void;
    onSplitAtCursor: (sentence: Sentence, draftText: string, cursorOffset: number) => void;
    onMergeNext: (sentence: Sentence, draftText: string) => void;
    updateCurrentRef: (el: HTMLDivElement | null, listPosition: number) => void;
}

/**
 * 虚拟列表单句行包装器：在行内用精细 Zustand selector 订阅当前句布尔值，
 * 避免父组件切句时击穿 `memo(SideSentence)` 导致全部可见行整窗重绘。
 */
const SubtitleRow = memo(function SubtitleRow({
    item,
    listPosition,
    sceneDivider,
    isTimeAdjusted,
    isRepeat,
    searchQuery,
    isActiveSearchMatch,
    isEditing,
    isSavingEdit,
    canMergeNext,
    isSelected,
    isGroupStart,
    isGroupEnd,
    onMouseDownItem,
    onMouseEnterItem,
    onMouseUpItem,
    onResetTime,
    onClick,
    onReplay,
    onToggleSingleRepeat,
    onStartEdit,
    onCancelEdit,
    onCommitEdit,
    onSplitAtCursor,
    onMergeNext,
    updateCurrentRef,
}: SubtitleRowProps) {
    const { t } = useI18nTranslation('player');
    const isCurrent = usePlayer((s) => {
        const curr = s.currentSentence;
        return !!curr && curr.index === item.index && curr.fileHash === item.fileHash;
    });
    const rowElRef = useRef<HTMLDivElement | null>(null);

    useEffect(() => {
        if (isCurrent) {
            updateCurrentRef(rowElRef.current, listPosition);
        }
    }, [isCurrent, listPosition, updateCurrentRef]);

    const handleRowRef = useCallback((el: HTMLDivElement | null) => {
        rowElRef.current = el;
        if (isCurrent) {
            updateCurrentRef(el, listPosition);
        }
    }, [isCurrent, listPosition, updateCurrentRef]);

    const selectionState = useMemo(
        () => (
            isSelected
                ? {
                    isMember: true,
                    isGroupStart,
                    isGroupEnd,
                }
                : undefined
        ),
        [isSelected, isGroupStart, isGroupEnd],
    );

    return (
        // 拖拽选区容器：鼠标按下/进入/抬起用于区间选择，不承担点击交互
        // eslint-disable-next-line jsx-a11y/no-static-element-interactions
        <div
            onMouseDown={(event) => onMouseDownItem(item, listPosition, event)}
            onMouseEnter={() => onMouseEnterItem(item, listPosition)}
            onMouseUp={onMouseUpItem}
            data-testid={SENTENCE_CARD_TESTID}
            data-index={item.index}
            data-current={isCurrent ? 'true' : 'false'}
        >
            {sceneDivider && (
                <div
                    data-testid="scene-divider"
                    className="my-1.5 flex items-center gap-2 px-2"
                >
                    <div className="h-px flex-1 bg-border/50" />
                    <button
                        type="button"
                        title={t('sceneCue.jumpToScene')}
                        onMouseDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                            e.stopPropagation();
                            onClick(item);
                        }}
                        className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-metadata font-medium text-secondary transition-colors hover:bg-muted/70 hover:text-primary"
                    >
                        <Play className="h-3.5 w-3.5 shrink-0" />
                        <span>
                            {sceneDivider.kinds.includes('topic-shift')
                                ? t('sceneCue.topicShiftLabel')
                                : t('sceneCue.newScene')}
                            {' · '}
                            {formatSceneTime(item.start)}
                        </span>
                    </button>
                    <div className="h-px flex-1 bg-border/50" />
                </div>
            )}
            <SideSentence
                sentence={item}
                isTimeAdjusted={isTimeAdjusted}
                onResetTime={onResetTime}
                onClick={onClick}
                onReplay={onReplay}
                isCurrent={isCurrent}
                isRepeat={isRepeat}
                searchQuery={searchQuery}
                isActiveSearchMatch={isActiveSearchMatch}
                onToggleSingleRepeat={onToggleSingleRepeat}
                isEditing={isEditing}
                isSavingEdit={isSavingEdit}
                canMergeNext={canMergeNext}
                onStartEdit={onStartEdit}
                onCancelEdit={onCancelEdit}
                onCommitEdit={onCommitEdit}
                onSplitAtCursor={onSplitAtCursor}
                onMergeNext={onMergeNext}
                selectionState={selectionState}
                ref={handleRowRef}
            />
        </div>
    );
});

interface SubtitleArticleRowProps {
    block: SentenceBlock;
    searchQuery: string;
    activeMatchedSentenceIndex: number;
    showSideTranslation: boolean;
    fontSize?: string;
    onSentenceClick: (sentence: Sentence) => void;
    onToggleSingleRepeat: (sentence: Sentence) => void;
    isRepeat: boolean;
    editingSentenceKey: string | null;
    isSavingEdit: boolean;
    onStartEdit: (sentence: Sentence) => void;
    onCancelEdit: () => void;
    onCommitEdit: (sentence: Sentence, nextText: string) => void;
    onRegisterActiveBlock: (el: HTMLDivElement | null) => void;
}

/**
 * 连贯讲稿模式段落行包装器：仅在当前句落在本段落内时才向 ArticleBlock 传入该句，
 * 切句时非活跃段落 selector 恒返回 null，零重绘。
 */
const SubtitleArticleRow = memo(function SubtitleArticleRow({
    block,
    searchQuery,
    activeMatchedSentenceIndex,
    showSideTranslation,
    fontSize,
    onSentenceClick,
    onToggleSingleRepeat,
    isRepeat,
    editingSentenceKey,
    isSavingEdit,
    onStartEdit,
    onCancelEdit,
    onCommitEdit,
    onRegisterActiveBlock,
}: SubtitleArticleRowProps) {
    const activeSentenceInBlock = usePlayer((s) => {
        const curr = s.currentSentence;
        if (!curr) return null;
        return block.sentences.some(
            (item) => item.index === curr.index && item.fileHash === curr.fileHash,
        )
            ? curr
            : null;
    });
    const blockElRef = useRef<HTMLDivElement | null>(null);
    const hasActiveCurrent = activeSentenceInBlock !== null;

    useEffect(() => {
        if (hasActiveCurrent) {
            onRegisterActiveBlock(blockElRef.current);
        }
    }, [hasActiveCurrent, onRegisterActiveBlock]);

    const handleBlockRef = useCallback((el: HTMLDivElement | null) => {
        blockElRef.current = el;
        if (hasActiveCurrent) {
            onRegisterActiveBlock(el);
        }
    }, [hasActiveCurrent, onRegisterActiveBlock]);

    return (
        <ArticleBlock
            ref={handleBlockRef}
            block={block}
            currentSentence={activeSentenceInBlock}
            searchQuery={searchQuery}
            activeMatchedSentenceIndex={activeMatchedSentenceIndex}
            showSideTranslation={showSideTranslation}
            fontSize={fontSize}
            onSentenceClick={onSentenceClick}
            onToggleSingleRepeat={onToggleSingleRepeat}
            isRepeat={isRepeat}
            editingSentenceKey={editingSentenceKey}
            isSavingEdit={isSavingEdit}
            onStartEdit={onStartEdit}
            onCancelEdit={onCancelEdit}
            onCommitEdit={onCommitEdit}
        />
    );
});

export default function Subtitle() {
    const showSideBar = useLayout((state) => state.showSideBar);
    const showTranscript = useLayout((state) => state.showTranscript);
    const setTranscriptVisible = useLayout((state) => state.setTranscriptVisible);
    const podcastMode = useLayout((state) => state.podcastMode);
    const setPodcastTranscriptVisible = useLayout((state) => state.setPodcastTranscriptVisible);
    const transcriptViewMode = useLayout((state) => state.transcriptViewMode);
    const setTranscriptViewMode = useLayout((state) => state.setTranscriptViewMode);
    const { mutate: mutateSwr } = useSWRConfig();
    const transcriptPosition = (useSetting((state) => state.values.get('appearance.transcriptPosition')) || 'right') as 'left' | 'right';
    const fontSize = useSetting((state) => state.values.get('appearance.fontSize'));
    const showSideTranslation = usePlayerUi((state) => state.showSideTranslation);
    const changeShowSideTranslation = usePlayerUi((state) => state.changeShowSideTranslation);
    const { t } = useI18nTranslation('player');
    const transcriptEditing = useTranscriptEditing();
    const transcriptEditingRef = useRef(transcriptEditing);
    useEffect(() => {
        transcriptEditingRef.current = transcriptEditing;
    }, [transcriptEditing]);
    const { currentSentence, subtitle, singleRepeat, hoverRepeat, virtualGroup, srtTender } = usePlayer(
        useShallow((s) => ({
            currentSentence: s.currentSentence,
            subtitle: s.sentences,
            singleRepeat: s.singleRepeat,
            hoverRepeat: s.hoverRepeat,
            virtualGroup: s.virtualGroup,
            // 时间轴微调只写进 tender 索引，不回写句子对象；
            // 逐行徽章必须问 tender，否则调完永远不出现。
            srtTender: s.srtTender,
        })),
    );
    const { setBoundaryRef } = useBoundary();
    const activeVideoId = usePlaybackSession((s) => s.videoId);
    const trackActions = useSubtitleTrackActions();
    const hasQualityIssue = Boolean(
        trackActions.subtitleQualityIssue === 'auto_asr'
        || trackActions.subtitleQualityIssue === 'timing_anomaly'
        || trackActions.subtitleOrigin === 'auto_asr',
    );
    const showAutoAsrHint = Boolean(
        trackActions.subtitlePath
        && hasQualityIssue
        && !trackActions.originHintDismissed,
    );
    const sceneBoundaries = useSceneBoundaries(subtitle);
    const sceneDividersByIndex = useMemo(() => {
        const map = new Map<number, SceneBoundary>();
        for (const boundary of selectSceneDividers(sceneBoundaries)) {
            map.set(boundary.sentenceIndex, boundary);
        }
        return map;
    }, [sceneBoundaries]);

    useEffect(() => {
        if (activeVideoId) {
            void useSavedSentences.getState().loadForVideo(activeVideoId);
        }
    }, [activeVideoId]);

    /**
     * 上报一次整句重播：按句内实际词形记录，供后续「重听」学习信号使用。
     *
     * 只记录内容词，虚词重听通常不携带学习价值；失败只影响证据，不影响播放。
     */
    const recordReplay = useCallback((target: Sentence) => {
        const session = usePlaybackSession.getState();
        const sentenceHash = `${target.fileHash}:${target.index}`;
        const reported = new Set<string>();
        for (const token of splitWords(target.text)) {
            if (!isWordToken(token)) {
                continue;
            }
            const word = cleanWord(token);
            if (!word || reported.has(word) || !isContentLemma(word)) {
                continue;
            }
            reported.add(word);
            void videoLearningApi.recordWordEncounter({
                word,
                action: 'replay',
                videoId: session.videoId ?? undefined,
                fileHash: session.srtHash ?? undefined,
                sentenceIndex: target.index,
                sentenceHash,
                context: target.text,
            }).catch(() => {
                // 重播证据属于增强信号，写入失败不打断播放。
            });
        }
    }, []);

    const scrollerRef = useRef<HTMLElement | Window | null>(null);
    /** 卸载当前滚动容器上用户输入监听的函数；容器（重）挂载时先卸载旧监听 */
    const detachUserInputRef = useRef<(() => void) | null>(null);

    const {
        scrollState,
        onScrolling,
        updateCurrentRef,
        setVirtuoso,
        updateVisibleRange,
        delaySetNormal,
        syncIntoView,
        returnToCurrent,
        returnToListPosition,
    } = useSubtitleScrollState(
        useShallow((s) => ({
            scrollState: s.scrollState,
            onScrolling: s.onScrolling,
            updateCurrentRef: s.updateCurrentRef,
            setVirtuoso: s.setVirtuoso,
            updateVisibleRange: s.updateVisibleRange,
            delaySetNormal: s.delaySetNormal,
            syncIntoView: s.syncIntoView,
            returnToCurrent: s.returnToCurrent,
            returnToListPosition: s.returnToListPosition,
        })),
    );

    // 模式切换时重置同步记忆并恢复正常跟读状态
    useEffect(() => {
        useSubtitleScroll.getState().resetSyncDedupe();
        delaySetNormal();
    }, [transcriptViewMode, delaySetNormal]);

    // 「侧栏译文」切换后保持阅读位置：行高变化会让整个列表位移，这里把用户正在读的那一行钉回原处。
    // 具体策略（等布局稳定 → 逐轮逼近 → 收敛/放弃）在 useSideTranslationHold 里，
    // 不要在组件里另行写 scrollTop，否则又会和 Virtuoso 的分批重测抢位置。
    const getScroller = useCallback(() => {
        const scroller = scrollerRef.current;
        return scroller instanceof HTMLElement ? scroller : null;
    }, []);
    useSideTranslationHold(getScroller);

    const virtuosoHandleRef = useRef<VirtuosoHandle | null>(null);
    const activeBlockRef = useRef<HTMLDivElement | null>(null);
    /**
     * 文稿词汇筛选。默认 `all`：筛选是用户主动进入的阅读模式，
     * 不能因为词表为空就把整篇文稿藏起来。
     */
    const [vocabularyFilter, setVocabularyFilter] = useState<TranscriptVocabularyFilter>('all');

    // 切换视频时重置词汇筛选，避免上一个视频的过滤条件藏住新字幕
    const prevVideoIdRef = useRef<string | null>(activeVideoId);
    useEffect(() => {
        if (prevVideoIdRef.current !== activeVideoId) {
            prevVideoIdRef.current = activeVideoId;
            setVocabularyFilter('all');
        }
    }, [activeVideoId]);

    /** 整份文稿的词汇标记统计，一次算完供筛选使用。 */
    const vocabularyCounts = useTranscriptVocabularyCounts(subtitle);

    const countOf = useCallback(
        (sentence: Sentence) =>
            vocabularyCounts.get(sentenceVocabularyKey(sentence)) ?? EMPTY_SENTENCE_VOCABULARY_COUNT,
        [vocabularyCounts],
    );

    /**
     * 实际渲染的句子列表。
     *
     * 筛选时永远保留当前播放句：把正在播的那一句筛掉，用户会以为播放器坏了。
     * 其余所有「位置」概念（滚动定位、搜索匹配、拖拽选区）都必须基于这份列表，
     * 否则筛选后下标会错位到别的句子上。
     */
    const activeSentenceForFilter = vocabularyFilter === 'all' ? null : currentSentence;
    const displaySentences = useMemo(
        () =>
            filterTranscriptSentences(
                subtitle,
                vocabularyFilter,
                countOf,
                (sentence) =>
                    !!activeSentenceForFilter
                    && sentence.index === activeSentenceForFilter.index
                    && sentence.fileHash === activeSentenceForFilter.fileHash,
            ),
        [subtitle, vocabularyFilter, countOf, activeSentenceForFilter],
    );

    const filterCounts = useMemo(() => {
        let learning = 0;
        let familiar = 0;
        for (const sentence of subtitle) {
            const count = countOf(sentence);
            if (count.learning > 0) learning += 1;
            if (count.familiar > 0) familiar += 1;
        }
        return { all: subtitle.length, learning, familiar };
    }, [subtitle, countOf]);

    const displaySentenceIndexMap = useMemo(() => {
        const indexMap = new Map<string, number>();
        for (let i = 0; i < displaySentences.length; i++) {
            const item = displaySentences[i];
            indexMap.set(`${item.fileHash}:${item.index}`, i);
        }
        return indexMap;
    }, [displaySentences]);

    const currentListPosition = useMemo(() => {
        if (!currentSentence || displaySentences.length === 0) {
            return -1;
        }
        return displaySentenceIndexMap.get(`${currentSentence.fileHash}:${currentSentence.index}`) ?? -1;
    }, [currentSentence, displaySentences.length, displaySentenceIndexMap]);

    // 字幕列表整体换掉（换视频/重新加载）时清掉「上次同步下标」的去重记忆：
    // 新列表里同一下标代表的是另一句，必须允许重新同步一次。
    useEffect(() => {
        useSubtitleScroll.getState().resetSyncDedupe();
    }, [displaySentences]);

    useEffect(() => {
        if (transcriptViewMode !== 'sentence' || currentListPosition < 0) {
            return;
        }
        syncIntoView(currentListPosition);
    }, [transcriptViewMode, currentListPosition, syncIntoView]);

    const sceneDividerIndexSet = useMemo(
        () => new Set(sceneDividersByIndex.keys()),
        [sceneDividersByIndex],
    );

    const blocks = useMemo(
        () => groupSentencesIntoParagraphs(displaySentences, { sceneDividerIndices: sceneDividerIndexSet }),
        [displaySentences, sceneDividerIndexSet],
    );

    const blockIndexBySentenceKey = useMemo(() => {
        const indexMap = new Map<string, number>();
        for (let blockIdx = 0; blockIdx < blocks.length; blockIdx++) {
            for (const s of blocks[blockIdx].sentences) {
                indexMap.set(`${s.fileHash}:${s.index}`, blockIdx);
            }
        }
        return indexMap;
    }, [blocks]);

    const currentBlockIndex = useMemo(() => {
        if (!currentSentence || blocks.length === 0) return -1;
        return blockIndexBySentenceKey.get(`${currentSentence.fileHash}:${currentSentence.index}`) ?? -1;
    }, [currentSentence, blocks.length, blockIndexBySentenceKey]);

    /**
     * article 模式的程序化滚动：先进入 AUTO_SCROLLING 再平滑滚动，
     * 归位 NORMAL 交给 handleArticleScroll 的「滚动事件静止」判定，
     * 避免动画进行中被误判为用户浏览。
     */
    const scrollArticleTo = useCallback((blockIdx: number) => {
        useSubtitleScroll.setState({ scrollState: 'AUTO_SCROLLING' });
        virtuosoHandleRef.current?.scrollToIndex({
            index: blockIdx,
            align: 'center',
            behavior: 'smooth',
        });
        useSubtitleScroll.getState().delaySetNormal();
    }, []);

    const lastScrolledBlockRef = useRef(-1);

    useEffect(() => {
        if (transcriptViewMode !== 'article') {
            lastScrolledBlockRef.current = -1;
            return;
        }
        if (currentBlockIndex >= 0 && scrollState === 'NORMAL' && lastScrolledBlockRef.current !== currentBlockIndex) {
            lastScrolledBlockRef.current = currentBlockIndex;
            scrollArticleTo(currentBlockIndex);
        }
    }, [transcriptViewMode, currentBlockIndex, scrollState, scrollArticleTo]);

    const handleArticleScroll = useCallback(() => {
        const state = useSubtitleScroll.getState();
        if (state.scrollState === 'AUTO_SCROLLING') {
            // 程序滚动期间每个 scroll 事件都续期归位计时：滚动事件停止（平滑动画结束）才回 NORMAL。
            // 与 sentence 模式 onScrolling 的语义一致，避免动画中途被误判为用户浏览而闪现「回到当前句」。
            state.delaySetNormal();
            return;
        }
        const scroller = scrollerRef.current;
        if (!(scroller instanceof HTMLElement)) return;
        const currentRef = activeBlockRef.current;
        if (!currentRef) return;

        const scrollerRect = scroller.getBoundingClientRect();
        const eleRect = currentRef.getBoundingClientRect();

        // 舒适阅读区：上下至少保留 48px 安全余量
        const zoneTop = scrollerRect.top + 48;
        const zoneBottom = scrollerRect.bottom - 48;
        // 完全滑出视野
        const isOutOfView = eleRect.bottom <= scrollerRect.top + 16 || eleRect.top >= scrollerRect.bottom - 16;
        // 「成块」回到阅读区才恢复跟读：块主体（≥60% 高度）落在舒适区内且块中心也在区内。
        // 只要求边缘擦到区域的话，用户停在当前句块边缘露出 20px 也会被立即拉回原位，抢走阅读位置。
        const overlap = Math.min(eleRect.bottom, zoneBottom) - Math.max(eleRect.top, zoneTop);
        const visibleRatio = eleRect.height > 0 ? overlap / eleRect.height : 0;
        const blockCenter = eleRect.top + eleRect.height / 2;
        const isSettledInZone = visibleRatio >= 0.6 && blockCenter > zoneTop && blockCenter < zoneBottom;

        if (state.scrollState === 'NORMAL' && isOutOfView) {
            useSubtitleScroll.setState({ scrollState: 'USER_BROWSING' });
        } else if (state.scrollState === 'USER_BROWSING' && isSettledInZone) {
            state.delaySetNormal();
        }
    }, []);

    const scrollToMatch = useCallback((targetListIndex: number, shouldSeek = false) => {
        if (targetListIndex < 0 || targetListIndex >= displaySentences.length) return;
        const targetSentence = displaySentences[targetListIndex];
        if (!targetSentence) return;
        if (shouldSeek) {
            usePlayer.getState().gotoSentence(targetSentence);
        }
        if (transcriptViewMode === 'article') {
            const blockIdx = blockIndexBySentenceKey.get(`${targetSentence.fileHash}:${targetSentence.index}`) ?? -1;
            if (blockIdx >= 0) {
                scrollArticleTo(blockIdx);
            }
        } else {
            virtuosoHandleRef.current?.scrollToIndex({
                index: targetListIndex,
                align: 'center',
                behavior: 'smooth',
            });
        }
    }, [displaySentences, transcriptViewMode, blockIndexBySentenceKey, scrollArticleTo]);

    const {
        isSearchOpen,
        searchQuery,
        searchInputRef,
        matchCount,
        safeMatchIndex,
        activeMatchedSentenceIndex,
        handleSearchChange,
        handleNextMatch,
        handlePrevMatch,
        handleCloseSearch,
        toggleSearch,
    } = useTranscriptSearch({
        activeVideoId,
        showTranscript,
        displaySentences,
        currentListPosition,
        onScrollToMatch: scrollToMatch,
    });

    useEffect(() => {
        const handleKeyDown = (e: KeyboardEvent) => {
            if ((e.metaKey || e.ctrlKey) && !e.shiftKey && (e.key === 'z' || e.key === 'Z')) {
                if (!showTranscript || transcriptEditing.editingSentenceKey !== null || !transcriptEditing.canUndo) {
                    return;
                }
                const active = document.activeElement;
                if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || (active as HTMLElement).isContentEditable)) {
                    return;
                }
                e.preventDefault();
                void transcriptEditing.undoLastEdit();
            }
        };
        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [showTranscript, transcriptEditing]);

    useEffect(() => {
        return () => {
            detachUserInputRef.current?.();
            detachUserInputRef.current = null;
        };
    }, []);
    const dragStateRef = useRef<{
        active: boolean;
        startListPosition: number | null;
        lastListPosition: number | null;
        sentence: Sentence | null;
    }>({
        active: false,
        startListPosition: null,
        lastListPosition: null,
        sentence: null,
    });

    const selectionRangeRef = useRef<{ startPos: number; endPos: number } | null>(null);

    const virtualGroupMeta = useMemo(() => {
        if (!virtualGroup.active || virtualGroup.sentences.length < 2) {
            return {
                hasGroup: false,
                keyGroupSet: new Set<string>(),
                firstKey: null as string | null,
                lastKey: null as string | null,
            };
        }

        const keyGroupSet = new Set(virtualGroup.sentences.map((s) => `${s.fileHash}-${s.index}`));
        const first = virtualGroup.sentences[0];
        const last = virtualGroup.sentences[virtualGroup.sentences.length - 1];
        return {
            hasGroup: true,
            keyGroupSet,
            firstKey: first ? `${first.fileHash}-${first.index}` : null,
            lastKey: last ? `${last.fileHash}-${last.index}` : null,
        };
    }, [virtualGroup]);

    const applySelectionRange = useCallback((startPos: number, endPos: number) => {
        const normalizedStart = Math.min(startPos, endPos);
        const normalizedEnd = Math.max(startPos, endPos);

        if (selectionRangeRef.current &&
            selectionRangeRef.current.startPos === normalizedStart &&
            selectionRangeRef.current.endPos === normalizedEnd) {
            return;
        }

        if (normalizedEnd !== normalizedStart) {
            selectionRangeRef.current = { startPos: normalizedStart, endPos: normalizedEnd };
            const selectedSentences = displaySentences.slice(normalizedStart, normalizedEnd + 1);
            usePlayer.getState().setVirtualGroupBySentences(selectedSentences);
        } else {
            selectionRangeRef.current = null;
            usePlayer.getState().clearVirtualGroup();
        }
    }, [displaySentences]);

    const finalizeSelection = useCallback(() => {
        const state = dragStateRef.current;
        if (!state.active) {
            return;
        }

        state.active = false;
        const { startListPosition, lastListPosition, sentence } = state;

        if (
            startListPosition !== null &&
            lastListPosition !== null &&
            Math.abs(lastListPosition - startListPosition) >= 1
        ) {
            applySelectionRange(startListPosition, lastListPosition);
        } else if (sentence) {
            usePlayer.getState().clearVirtualGroup();
            // 学习页打开期间点击字幕视为正常跳转：先关闭学习页，再按常规跳转到该句
            if (useChatPanel.getState().learningVisible) {
                // 走统一退出入口：音频文件原来在播客模式，必须回到播客而不是空白舞台。
                exitOverlayView();
            }
            usePlayer.getState().gotoSentence(sentence);
            if (scrollState === 'USER_BROWSING') {
                delaySetNormal();
            }
        }

        selectionRangeRef.current = null;
        dragStateRef.current = {
            active: false,
            startListPosition: null,
            lastListPosition: null,
            sentence: null,
        };
    }, [applySelectionRange, delaySetNormal, scrollState]);

    useEffect(() => {
        window.addEventListener('mouseup', finalizeSelection);
        return () => {
            window.removeEventListener('mouseup', finalizeSelection);
        };
    }, [finalizeSelection]);

    const handleMouseDownItem = useCallback((sentence: Sentence, listPosition: number, event: React.MouseEvent) => {
        const target = event.target as HTMLElement | null;
        if (
            transcriptEditingRef.current.editingSentenceKey !== null
            || target?.closest('[data-word="true"]')
            || target?.closest('button')
            || target?.closest('[data-inline-editor="true"], textarea, input')
        ) {
            // 点击单词、按钮或正处于原地编辑框内时不触发多句拖蓝选区
            return;
        }
        event.preventDefault();
        dragStateRef.current = {
            active: true,
            startListPosition: listPosition,
            lastListPosition: listPosition,
            sentence,
        };
        selectionRangeRef.current = null;
    }, []);

    const handleMouseEnterItem = useCallback((_sentence: Sentence, listPosition: number) => {
        const state = dragStateRef.current;
        if (!state.active || state.startListPosition === null) {
            return;
        }

        state.lastListPosition = listPosition;
        applySelectionRange(state.startListPosition, listPosition);
    }, [applySelectionRange]);

    const handleMouseUp = useCallback(() => {
        finalizeSelection();
    }, [finalizeSelection]);

    const handleStartEdit = useCallback((targetSentence: Sentence) => {
        transcriptEditingRef.current.startEditing(targetSentence);
    }, []);

    const handleCancelEdit = useCallback(() => {
        transcriptEditingRef.current.cancelEditing();
    }, []);

    const handleCommitEdit = useCallback((targetSentence: Sentence, nextText: string) => {
        void transcriptEditingRef.current.commitEdit(targetSentence, nextText);
    }, []);

    const handleSplitAtCursor = useCallback((targetSentence: Sentence, draftText: string, cursorOffset: number) => {
        void transcriptEditingRef.current.splitAtCursor(targetSentence, draftText, cursorOffset);
    }, []);

    const handleMergeNext = useCallback((targetSentence: Sentence, draftText: string) => {
        void transcriptEditingRef.current.mergeWithNext(targetSentence, draftText);
    }, []);

    const handleRegisterActiveBlock = useCallback((el: HTMLDivElement | null) => {
        activeBlockRef.current = el;
    }, []);

    /**
     * Virtuoso 滚动容器（重）挂载时挂载/卸载用户输入监听。
     * 滚轮、滚动条拖拽、翻页键发生在自动滚动（AUTO_SCROLLING）期间时立即中断跟读，
     * 避免平滑动画与用户输入争夺滚动位置；其他状态下 onUserInterrupt 自身为空操作。
     */
    const handleScrollerRef = useCallback((ref: unknown) => {
        detachUserInputRef.current?.();
        detachUserInputRef.current = null;
        const scroller = ref as HTMLElement | null;
        scrollerRef.current = scroller;
        if (!scroller) {
            return;
        }
        // 稳定标识：滚动容器是自动化用例进入滚动世界的唯一入口
        scroller.setAttribute('data-testid', PLAYER_SIDEBAR_SCROLLER_TESTID);
        const interruptAutoScroll = () => {
            useSubtitleScroll.getState().onUserInterrupt();
        };
        const handlePointerDown = (e: PointerEvent) => {
            // 事件 target 为滚动容器本身说明按下的是滚动条区域，而非字幕行
            if (e.target === scroller) {
                interruptAutoScroll();
            }
        };
        const handleKeyDown = (e: KeyboardEvent) => {
            if (['PageUp', 'PageDown', 'Home', 'End', 'ArrowUp', 'ArrowDown'].includes(e.key)) {
                interruptAutoScroll();
            }
        };
        scroller.addEventListener('wheel', interruptAutoScroll, { passive: true });
        scroller.addEventListener('pointerdown', handlePointerDown);
        scroller.addEventListener('keydown', handleKeyDown);
        detachUserInputRef.current = () => {
            scroller.removeEventListener('wheel', interruptAutoScroll);
            scroller.removeEventListener('pointerdown', handlePointerDown);
            scroller.removeEventListener('keydown', handleKeyDown);
        };
    }, []);

    const handleRangeChanged = useCallback(({ startIndex, endIndex }: { startIndex: number; endIndex: number }) => {
        updateVisibleRange([startIndex, endIndex]);
    }, [updateVisibleRange]);

    const handleResetTime = useCallback((target: Sentence) => {
        void usePlayer.getState().clearAdjust(target);
    }, []);

    const handleSentenceClick = useCallback((targetSentence: Sentence) => {
        usePlayer.getState().clearVirtualGroup();
        if (useChatPanel.getState().learningVisible) {
            exitOverlayView();
        }
        usePlayer.getState().gotoSentence(targetSentence);
        if (useSubtitleScroll.getState().scrollState === 'USER_BROWSING') {
            delaySetNormal();
        }
    }, [delaySetNormal]);

    const handleSentenceReplay = useCallback((targetSentence: Sentence) => {
        recordReplay(targetSentence);
        usePlayer.getState().clearVirtualGroup();
        if (useChatPanel.getState().learningVisible) {
            exitOverlayView();
        }
        usePlayer.getState().gotoSentence(targetSentence);
        if (useSubtitleScroll.getState().scrollState === 'USER_BROWSING') {
            delaySetNormal();
        }
    }, [delaySetNormal, recordReplay]);

    const handleToggleSingleRepeat = useCallback((targetSentence: Sentence) => {
        const { currentSentence: curr, singleRepeat: isSingleRepeat } = usePlayer.getState();
        if (curr && targetSentence.index === curr.index && targetSentence.fileHash === curr.fileHash) {
            usePlayer.getState().setSingleRepeat(!isSingleRepeat);
        } else {
            usePlayer.getState().gotoSentence(targetSentence);
            usePlayer.getState().setSingleRepeat(true);
        }
    }, []);

    const isRepeat = singleRepeat || hoverRepeat;
    const editingSentenceKey = transcriptEditing.editingSentenceKey;
    const isSavingEdit = transcriptEditing.saving;
    const displaySentenceCount = displaySentences.length;

    const renderItem = useCallback((listPosition: number, item: Sentence) => {
        const itemKey = `${item.fileHash}-${item.index}`;
        const isSelected =
            virtualGroupMeta.hasGroup &&
            virtualGroupMeta.keyGroupSet.has(itemKey);
        const isGroupStart = isSelected && itemKey === virtualGroupMeta.firstKey;
        const isGroupEnd = isSelected && itemKey === virtualGroupMeta.lastKey;

        return (
            <SubtitleRow
                item={item}
                listPosition={listPosition}
                sceneDivider={sceneDividersByIndex.get(item.index)}
                isTimeAdjusted={srtTender?.adjusted(item) ?? false}
                isRepeat={isRepeat}
                searchQuery={searchQuery}
                isActiveSearchMatch={activeMatchedSentenceIndex === item.index}
                isEditing={editingSentenceKey === sentenceEditKey(item)}
                isSavingEdit={isSavingEdit}
                canMergeNext={vocabularyFilter === 'all' && listPosition + 1 < displaySentenceCount}
                isSelected={isSelected}
                isGroupStart={isGroupStart}
                isGroupEnd={isGroupEnd}
                onMouseDownItem={handleMouseDownItem}
                onMouseEnterItem={handleMouseEnterItem}
                onMouseUpItem={handleMouseUp}
                onResetTime={handleResetTime}
                onClick={handleSentenceClick}
                onReplay={handleSentenceReplay}
                onToggleSingleRepeat={handleToggleSingleRepeat}
                onStartEdit={handleStartEdit}
                onCancelEdit={handleCancelEdit}
                onCommitEdit={handleCommitEdit}
                onSplitAtCursor={handleSplitAtCursor}
                onMergeNext={handleMergeNext}
                updateCurrentRef={updateCurrentRef}
            />
        );
    }, [
        virtualGroupMeta,
        sceneDividersByIndex,
        srtTender,
        isRepeat,
        searchQuery,
        activeMatchedSentenceIndex,
        editingSentenceKey,
        isSavingEdit,
        vocabularyFilter,
        displaySentenceCount,
        handleMouseDownItem,
        handleMouseEnterItem,
        handleMouseUp,
        handleResetTime,
        handleSentenceClick,
        handleSentenceReplay,
        handleToggleSingleRepeat,
        handleStartEdit,
        handleCancelEdit,
        handleCommitEdit,
        handleSplitAtCursor,
        handleMergeNext,
        updateCurrentRef,
    ]);

    const renderArticleItem = useCallback((_index: number, block: SentenceBlock) => (
        <SubtitleArticleRow
            key={`block-${block.repr.fileHash}-${block.repr.index}`}
            block={block}
            searchQuery={searchQuery}
            activeMatchedSentenceIndex={activeMatchedSentenceIndex}
            showSideTranslation={showSideTranslation}
            fontSize={fontSize}
            onSentenceClick={handleSentenceClick}
            onToggleSingleRepeat={handleToggleSingleRepeat}
            isRepeat={isRepeat}
            editingSentenceKey={editingSentenceKey}
            isSavingEdit={isSavingEdit}
            onStartEdit={handleStartEdit}
            onCancelEdit={handleCancelEdit}
            onCommitEdit={handleCommitEdit}
            onRegisterActiveBlock={handleRegisterActiveBlock}
        />
    ), [
        searchQuery,
        activeMatchedSentenceIndex,
        showSideTranslation,
        fontSize,
        handleSentenceClick,
        handleToggleSingleRepeat,
        isRepeat,
        editingSentenceKey,
        isSavingEdit,
        handleStartEdit,
        handleCancelEdit,
        handleCommitEdit,
        handleRegisterActiveBlock,
    ]);

    return (
        <div className="w-full h-full flex flex-col relative select-none" ref={setBoundaryRef}>
            <TranscriptToolbar
                transcriptViewMode={transcriptViewMode}
                onChangeViewMode={setTranscriptViewMode}
                loopSentenceCount={virtualGroup.active ? virtualGroup.sentences.length : 0}
                onCancelLoop={() => usePlayer.getState().clearVirtualGroup()}
                isSearchOpen={isSearchOpen}
                onToggleSearch={toggleSearch}
                vocabularyFilter={vocabularyFilter}
                onChangeVocabularyFilter={setVocabularyFilter}
                filterCounts={filterCounts}
                showSideTranslation={showSideTranslation}
                onToggleSideTranslation={changeShowSideTranslation}
                transcriptPosition={transcriptPosition}
                onToggleTranscriptPosition={() => {
                    const next = transcriptPosition === 'right' ? 'left' : 'right';
                    void useSetting.getState().setSetting('appearance.transcriptPosition', next).then(() => {
                        void mutateSwr('settings/appearance/detail');
                    });
                }}
                onCloseTranscript={() => {
                    if (podcastMode) {
                        setPodcastTranscriptVisible(false);
                    } else {
                        setTranscriptVisible(false);
                    }
                }}
                canUndoEdit={transcriptEditing.canUndo}
                isUndoingEdit={transcriptEditing.saving}
                onUndoEdit={() => {
                    void transcriptEditing.undoLastEdit();
                }}
            />

            {isSearchOpen && (
                <TranscriptSearchBar
                    inputRef={searchInputRef}
                    query={searchQuery}
                    matchCount={matchCount}
                    activeMatchIndex={safeMatchIndex}
                    onQueryChange={handleSearchChange}
                    onPrevMatch={handlePrevMatch}
                    onNextMatch={handleNextMatch}
                    onClose={handleCloseSearch}
                />
            )}

            <TranscriptStatusBanners
                showAutoAsrHint={showAutoAsrHint}
                subtitleOrigin={trackActions.subtitleOrigin}
                isGenerating={trackActions.isGenerating}
                generationProgress={trackActions.generationProgress}
                cancelling={trackActions.cancelling}
                hasActiveTask={trackActions.taskId !== undefined}
                hasLocalAsrTrack={Boolean(trackActions.localAsrTrack)}
                switchingTrack={trackActions.switchingTrack}
                onCancelGeneration={() => { void trackActions.cancelGeneration(); }}
                onSwitchToLocalAsr={() => {
                    if (trackActions.localAsrTrack) {
                        void trackActions.switchTrack(trackActions.localAsrTrack.path);
                    }
                }}
                onRegenerateLocalSubtitle={() => { void trackActions.regenerateLocalSubtitle(); }}
                onDismissOriginHint={trackActions.dismissOriginHint}
                vocabularyFilter={vocabularyFilter}
                shownSentenceCount={displaySentences.length}
                totalSentenceCount={subtitle.length}
                onClearVocabularyFilter={() => setVocabularyFilter('all')}
            />

            <div className="flex-1 min-h-0 relative">
                {/*
                  「回到当前播放句」是**跟随类**操作，只在用户滚开时才有意义。
                  它以前挤在右上角工具栏里，和搜索/视图切换并列，既稀释了那组
                  「视图控制」的语义，又让工具栏涨到 7 个图标。
                  现在做成文稿区底部的浮动按钮：出现位置贴近阅读视线，出现时机
                  恰好是「用户已经离开当前句」，符合它作为临时提示的身份。
                */}
                {scrollState === 'USER_BROWSING' && (currentListPosition >= 0 || currentBlockIndex >= 0) && (
                    <div className="pointer-events-none absolute inset-x-0 bottom-4 z-20 flex justify-center">
                        <Tooltip content={t('controlButton.backToPlayhead')} placement="above">
                            <button
                                type="button"
                                data-testid="transcript-back-to-playhead"
                                onClick={() => {
                                    if (transcriptViewMode === 'article' && currentBlockIndex >= 0) {
                                        lastScrolledBlockRef.current = currentBlockIndex;
                                        returnToListPosition(currentBlockIndex);
                                        return;
                                    }
                                    returnToCurrent();
                                }}
                                aria-label={t('controlButton.backToPlayhead')}
                                className={cn(
                                    'pointer-events-auto inline-flex h-8 w-8 items-center justify-center rounded-full',
                                    'bg-accent-bg text-on-accent shadow-lg',
                                    'transition-transform hover:scale-105 active:scale-95',
                                    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring cursor-pointer',
                                )}
                            >
                                <ArrowUpToLine className="h-4 w-4" />
                            </button>
                        </Tooltip>
                    </div>
                )}
                {displaySentences.length === 0 && vocabularyFilter !== 'all' ? (
                    <div className="h-full w-full flex flex-col items-center justify-center gap-2 px-6 text-center">
                        <p className="text-sm text-secondary">
                            {t('transcriptVocabulary.emptyTitle', { defaultValue: '这段里没有符合筛选的句子' })}
                        </p>
                        <button
                            type="button"
                            onClick={() => setVocabularyFilter('all')}
                            className="text-sm text-accent hover:underline cursor-pointer"
                        >
                            {t('transcriptVocabulary.clearFilter', { defaultValue: '显示全部' })}
                        </button>
                    </div>
                ) : transcriptViewMode === 'article' ? (
                    <Virtuoso<SentenceBlock>
                        onScroll={handleArticleScroll}
                        scrollerRef={handleScrollerRef}
                        increaseViewportBy={200}
                        minOverscanItemCount={{ top: 2, bottom: 4 }}
                        defaultItemHeight={120}
                        ref={(handle) => {
                            virtuosoHandleRef.current = handle;
                            if (handle) {
                                setVirtuoso(handle);
                            }
                        }}
                        className={twJoin(
                            'h-full w-full overflow-y-auto text-primary py-2',
                            'scrollbar-thin scrollbar-thumb-rounded-full',
                            showSideBar && 'scrollbar-none',
                        )}
                        data={blocks}
                        itemContent={renderArticleItem}
                        components={VIRTUOSO_COMPONENTS}
                    />
                ) : (
                    <Virtuoso<Sentence>
                        onScroll={onScrolling}
                        scrollerRef={handleScrollerRef}
                        increaseViewportBy={200}
                        minOverscanItemCount={{ top: 3, bottom: 6 }}
                        defaultItemHeight={60}
                        ref={(handle) => {
                            virtuosoHandleRef.current = handle;
                            if (handle) {
                                setVirtuoso(handle);
                            }
                        }}
                        className={twJoin(
                            'h-full w-full overflow-y-auto text-primary py-2',
                            'scrollbar-thin scrollbar-thumb-rounded-full',
                            showSideBar && 'scrollbar-none',
                        )}
                        data={displaySentences}
                        rangeChanged={handleRangeChanged}
                        itemContent={renderItem}
                        components={VIRTUOSO_COMPONENTS}
                    />
                )}
            </div>
        </div>
    );
}
