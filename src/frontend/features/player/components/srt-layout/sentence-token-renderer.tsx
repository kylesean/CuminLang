import React from 'react';
import type { Sentence } from '@/common/types/SentenceC';
import {
    CHUNK_HIGHLIGHT_MODES,
    type ChunkHighlightMode,
} from '@/common/contracts/runtime-settings';
import {
    detectPhraseSpans,
    type PhraseSpan,
    type PhraseTokenPart,
} from '@/common/learning/lexicalChunks';
import { splitWords, isWordToken, cleanWord } from '@/common/utils/subtitle';
import Word, { type WordParam } from '@/frontend/features/player/components/translatable-line/word';
import { useWordPopoverStore } from '@/frontend/features/player/components/translatable-line/wordPopoverStore';
import { usePlayer } from '@/frontend/features/player/playerStore';
import { useVocabularyState } from '@/frontend/features/player/vocabularyStore';
import useSetting from '@/frontend/features/settings/settingsStore';
import { cn } from '@/frontend/lib/utils';
import { highlightSlice } from './transcript-highlight';

export interface RenderSentenceTokensOptions {
    sentence: Sentence;
    text: string;
    searchQuery?: string;
    isActiveMatch?: boolean;
    popEle?: string | null;
    onRequestPop?: (key: string) => void;
    /** 是否显示原文；false 时原文透明（悬停显形），用于主字幕的"隐藏英文"模式。 */
    show?: boolean;
    /** 是否强制深色主题词样式；讲稿流为 true，主字幕跟随主题。 */
    alwaysDark?: boolean;
    /** Word 样式覆盖；不传时使用主题默认样式（主字幕），讲稿流传入下划线高亮样式。 */
    wordClassNames?: WordParam['classNames'];
    /** 遭遇事件使用的句子标识；主字幕沿用 sentence.key，讲稿流使用 fileHash:index。 */
    sentenceHash?: string;
    /**
     * 所在界面层：主字幕还是右侧文稿。
     *
     * `familiar` 在两处的呈现不同（§6.1）：主字幕默认不标记，右侧文稿给弱提示。
     * 渲染逻辑共用，差异只由这一个开关表达，避免两侧各写一份判定。
     */
    surface?: 'subtitle' | 'transcript';
    /** 语块高亮模式；未显式传入时从设置 `player.chunkHighlight` 自动读取。 */
    chunkHighlightMode?: ChunkHighlightMode;
    /** 用户已收藏的多词语块集合；未显式传入时从生词表状态自动读取。 */
    savedPhraseKeys?: ReadonlySet<string>;
    /** 触发打开语块词卡时的自定义回调；未传入时默认通过 WordPopoverHost 以 phrase 形式弹出。 */
    onOpenPhrase?: (span: PhraseSpan, anchorEl: HTMLElement | null) => void;
}

/**
 * 讲稿流的词样式（下划线高亮）。主字幕传入空对象以复用主题默认样式。
 */
export const TRANSCRIPT_WORD_CLASS_NAMES: NonNullable<WordParam['classNames']> = {
    word: 'px-0.5 rounded text-inherit transition-colors cursor-pointer select-text',
    hover: 'hover:bg-accent-bg/15 hover:text-accent',
    vocab: 'underline decoration-accent/70 underline-offset-4 decoration-1 font-medium',
    vocabFamiliar: 'underline decoration-dotted decoration-accent/45 underline-offset-4 decoration-1',
};

const EMPTY_SAVED_PHRASES: ReadonlySet<string> = new Set();

const resolvePhraseSpanClassName = (
    span: PhraseSpan,
    mode: ChunkHighlightMode,
    show: boolean,
): string => {
    if (!show) {
        return 'inline';
    }
    if (span.source === 'vocab') {
        return 'inline rounded-xs pb-px border-b border-dashed border-accent/75 transition-colors hover:bg-accent-bg/10';
    }
    if (mode === 'active') {
        return 'inline rounded-xs pb-px border-b border-dashed border-secondary/55 transition-colors hover:border-accent/75 hover:bg-accent-bg/10';
    }
    return 'inline rounded-xs pb-px border-b border-dashed border-transparent transition-colors hover:border-accent/55 hover:bg-accent-bg/8';
};

interface BuiltTokenEntry {
    part: PhraseTokenPart;
    gapElement: React.ReactNode;
    tokenElement: React.ReactNode;
}

/**
 * 内部语块与分词渲染组件：在组件体内按需订阅 `player.chunkHighlight` 与生词表多词语块，
 * 避免在外部循环调用 `renderSentenceTokens()` 时违反 Hooks 规则。
 */
function SentenceTokensRenderer({
    sentence,
    text,
    searchQuery = '',
    isActiveMatch = false,
    popEle,
    onRequestPop,
    show = true,
    alwaysDark = true,
    wordClassNames = TRANSCRIPT_WORD_CLASS_NAMES,
    sentenceHash,
    surface = 'transcript',
    chunkHighlightMode,
    savedPhraseKeys,
    onOpenPhrase,
}: RenderSentenceTokensOptions) {
    const settingChunkMode = useSetting((state) => (
        chunkHighlightMode === undefined ? state.values.get('player.chunkHighlight') : undefined
    ));
    const storeVocabWords = useVocabularyState((state) => (
        savedPhraseKeys === undefined ? state.vocabularyWords : EMPTY_SAVED_PHRASES
    ));

    const resolvedMode: ChunkHighlightMode = chunkHighlightMode
        ?? (CHUNK_HIGHLIGHT_MODES.includes(settingChunkMode as ChunkHighlightMode)
            ? (settingChunkMode as ChunkHighlightMode)
            : 'subtle');
    const resolvedSavedPhrases = savedPhraseKeys ?? storeVocabWords;

    const textHash = sentenceHash ?? `${sentence.fileHash}:${sentence.index}`;
    const gapClass = cn('whitespace-pre-wrap select-text', !show && 'text-transparent');

    const openPhraseCard = (span: PhraseSpan, anchorEl: HTMLElement | null) => {
        if (onOpenPhrase) {
            onOpenPhrase(span, anchorEl);
            return;
        }
        usePlayer.getState().pause();
        const rect = anchorEl?.isConnected ? anchorEl.getBoundingClientRect() : null;
        const virtualRect = rect && (rect.width > 0 || rect.height > 0)
            ? {
                left: rect.left,
                top: rect.top,
                right: rect.right,
                bottom: rect.bottom,
                width: rect.width,
                height: rect.height,
            }
            : null;
        useWordPopoverStore.getState().openImmediately(
            {
                kind: 'phrase',
                popKey: `phrase:${textHash}:${span.canonical}`,
                word: span.canonical,
                original: span.canonical,
                cleanWord: span.canonical,
                lemma: span.canonical,
                sentenceText: text,
                sentenceIndex: sentence.index,
                sentenceHash: textHash,
                alwaysDark,
                wordClassNames: {
                    openaiContainer: wordClassNames?.openaiContainer,
                    refreshButton: wordClassNames?.refreshButton,
                },
                triggerEl: null,
                virtualRect,
            },
            'selection',
        );
    };

    const wrapEntriesWithPhraseSpans = (entries: BuiltTokenEntry[], tailNode?: React.ReactNode): React.ReactNode => {
        const spans = resolvedMode === 'off'
            ? []
            : detectPhraseSpans(entries.map((entry) => entry.part), resolvedSavedPhrases);
        const spanByStart = new Map<number, PhraseSpan>(
            spans.map((span) => [span.startPartIndex, span]),
        );

        const nodes: React.ReactNode[] = [];
        for (let idx = 0; idx < entries.length; idx += 1) {
            const span = spanByStart.get(idx);
            if (span) {
                const startEntry = entries[idx];
                if (startEntry.gapElement) {
                    nodes.push(startEntry.gapElement);
                }
                const innerNodes: React.ReactNode[] = [];
                for (let k = span.startPartIndex; k <= span.endPartIndex; k += 1) {
                    if (k > span.startPartIndex && entries[k].gapElement) {
                        innerNodes.push(entries[k].gapElement);
                    }
                    innerNodes.push(entries[k].tokenElement);
                }
                nodes.push(
                    // 语块包裹多个可聚焦 <Word role="button"> 子节点，不能嵌套 role="button"；仅接管双击与词间空隙点击。
                    // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions
                    <span
                        key={`${textHash}:phrase:${span.startPartIndex}:${span.canonical}`}
                        data-phrase-span={span.canonical}
                        data-phrase-source={span.source}
                        className={resolvePhraseSpanClassName(span, resolvedMode, show)}
                        onDoubleClick={(e) => {
                            e.stopPropagation();
                            openPhraseCard(span, e.currentTarget);
                        }}
                        onClick={(e) => {
                            const clickedWord = e.target instanceof Element
                                ? e.target.closest('[data-word="true"]')
                                : null;
                            if (!clickedWord) {
                                e.stopPropagation();
                                openPhraseCard(span, e.currentTarget);
                            }
                        }}
                    >
                        {innerNodes}
                    </span>,
                );
                idx = span.endPartIndex;
                continue;
            }
            if (entries[idx].gapElement) {
                nodes.push(entries[idx].gapElement);
            }
            nodes.push(entries[idx].tokenElement);
        }

        if (tailNode) {
            nodes.push(tailNode);
        }
        return <>{nodes}</>;
    };

    // 优先利用后端经过 NLP 分词与词形还原的 blocks 数据
    if (sentence.struct?.blocks && sentence.struct.blocks.length > 0) {
        let sourceCursor = 0;
        const parts = sentence.struct.blocks.flatMap((block) => block.blockParts);
        const entries: BuiltTokenEntry[] = [];
        for (let partIndex = 0; partIndex < parts.length; partIndex += 1) {
            const part = parts[partIndex];
            const rawStart = text.indexOf(part.content, sourceCursor);
            const start = rawStart >= sourceCursor ? rawStart : sourceCursor;
            const gap = start > sourceCursor ? text.slice(sourceCursor, start) : '';
            const gapStart = sourceCursor;
            sourceCursor = start + part.content.length;
            const partId = `${textHash}:${partIndex}`;
            const gapElement = gap ? (
                <span className={gapClass} key={`${partId}:gap`}>
                    {highlightSlice(text, gap, gapStart, searchQuery, isActiveMatch)}
                </span>
            ) : null;

            const tokenElement = part.isWord ? (
                <Word
                    key={partId}
                    word={part.content}
                    original={part.content}
                    lemma={part.lemma}
                    sentenceText={text}
                    sentenceIndex={sentence.index}
                    sentenceHash={textHash}
                    partIndex={partIndex}
                    pop={popEle !== undefined ? popEle === partId : undefined}
                    requestPop={onRequestPop ? () => onRequestPop(partId) : undefined}
                    popKey={partId}
                    show={show}
                    alwaysDark={alwaysDark}
                    classNames={wordClassNames}
                    surface={surface}
                >
                    {highlightSlice(text, part.content, start, searchQuery, isActiveMatch)}
                </Word>
            ) : (
                <span className={gapClass} key={partId}>
                    {highlightSlice(text, part.content, start, searchQuery, isActiveMatch)}
                </span>
            );

            entries.push({
                part: {
                    content: part.content,
                    isWord: part.isWord,
                    lemma: part.lemma,
                    leadingGap: partIndex > 0 ? gap : undefined,
                },
                gapElement,
                tokenElement,
            });
        }

        const tailNode = sourceCursor < text.length ? (
            <span className={gapClass} key={`${textHash}:tail`}>
                {highlightSlice(text, text.slice(sourceCursor), sourceCursor, searchQuery, isActiveMatch)}
            </span>
        ) : null;

        return wrapEntriesWithPhraseSpans(entries, tailNode);
    }

    // 回退方案：通过标点/空格切词
    const parts = splitWords(text);
    let fallbackCursor = 0;
    const entries: BuiltTokenEntry[] = [];
    for (let index = 0; index < parts.length; index += 1) {
        const w = parts[index];
        const partId = `${textHash}:${index}`;
        const wordStart = text.indexOf(w, fallbackCursor);
        const actualStart = wordStart >= fallbackCursor ? wordStart : fallbackCursor;
        fallbackCursor = actualStart + w.length;
        const wordFlag = isWordToken(w);
        const cleaned = wordFlag ? cleanWord(w) : undefined;
        const tokenElement = wordFlag ? (
            <Word
                key={partId}
                word={w}
                original={w}
                lemma={cleaned}
                sentenceText={text}
                sentenceIndex={sentence.index}
                sentenceHash={textHash}
                partIndex={index}
                pop={popEle !== undefined ? popEle === partId : undefined}
                requestPop={onRequestPop ? () => onRequestPop(partId) : undefined}
                popKey={partId}
                show={show}
                alwaysDark={alwaysDark}
                classNames={wordClassNames}
                surface={surface}
            >
                {highlightSlice(text, w, actualStart, searchQuery, isActiveMatch)}
            </Word>
        ) : (
            <span className={gapClass} key={partId}>
                {highlightSlice(text, w, actualStart, searchQuery, isActiveMatch)}
            </span>
        );

        entries.push({
            part: {
                content: w,
                isWord: wordFlag,
                lemma: cleaned,
            },
            gapElement: null,
            tokenElement,
        });
    }

    return wrapEntriesWithPhraseSpans(entries);
}

/**
 * 伴读文稿通用分词与单词交互渲染器。
 *
 * 统一用于单句精析列表（SideSentence）、连贯讲稿流（ArticleBlock）与主/全屏字幕行，
 * 杜绝近百行分词、词形还原、搜索高亮与词典弹窗绑定逻辑的重复实现。
 * 后端 blocks 缺失时回退标点/空格切词，主路径不再因缺字段崩溃。
 */
export function renderSentenceTokens(options: RenderSentenceTokensOptions): React.ReactNode {
    return <SentenceTokensRenderer {...options} />;
}
