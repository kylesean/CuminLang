import React from 'react';
import { useTranslation } from 'react-i18next';

import { playWord, getTtsUrl, playAudioUrl } from '@/frontend/infrastructure/audio/AudioPlayer';
import { cn } from '@/frontend/lib/utils';
import { VOCAB_ANNOTATION_TESTIDS } from '@/common/constants/qa-testids';
import { getRendererLogger } from '@/frontend/log/simple-logger';
import { useVocabularyState } from '@/frontend/features/player/vocabularyStore';
import { useTransLineTheme } from './translatable-theme';
import useSetting from '@/frontend/features/settings/settingsStore';
import { usePlayer } from '@/frontend/features/player/playerStore';
import {
    VOCABULARY_GUIDANCE_LEVELS,
    type VocabularyGuidance,
} from '@/common/types/vocabulary';
import {
    resolveVocabularyAnnotation,
    type VocabularyAnnotationSurface,
} from '@/frontend/features/player/vocabularyAnnotations';
import { useWordPopoverStore, type WordPopoverTarget } from './wordPopoverStore';
import {
    dismissContextualHint,
    PLAYER_LISTENING_SHORTCUTS_HINT_ID,
} from '@/frontend/components/shared/ContextualHintStrip';

const logger = getRendererLogger('Word');

/**
 * 单词交互组件的入参。
 */
export interface WordParam {
    word: string;
    original: string;
    lemma?: string;
    /** 单词所属句子原文，传给上下文语境解读。 */
    sentenceText?: string;
    /** 单词所属句子索引。 */
    sentenceIndex?: number;
    /** 单词所属字幕文件哈希，用于定位语境证据。 */
    sentenceHash?: string;
    /** 单词在当前句分词序列中的下标，用于 Shift+Click 组块捕获。 */
    partIndex?: number;
    /** 当前单词渲染在哪一层：主字幕只标 `learning`，文稿层按引导档位同时标 `familiar`。 */
    surface?: VocabularyAnnotationSurface;
    /** 可选外部高亮控制；未提供时由全局 WordPopoverStore 自动判定。 */
    pop?: boolean;
    /** 可选外部请求回调（兼容旧调用方）。 */
    requestPop?: () => void;
    /** 唯一浮层键；传入后仅该实例高亮。 */
    popKey?: string;
    show: boolean;
    alwaysDark?: boolean;
    /**
     * 细粒度样式覆盖（className 会与默认主题拼合，传空字符串可清空某项样式）
     */
    classNames?: {
        word?: string;
        hover?: string;
        vocab?: string;
        vocabFamiliar?: string;
        reference?: string;
        openaiContainer?: string;
        refreshButton?: string;
    };
    children?: React.ReactNode;
}

const buildCleanWord = (lemma: string | undefined, word: string): string => (
    (lemma || word)
        .toLowerCase()
        .replace(/^[^a-z0-9']+|[^a-z0-9']+$/gi, '')
);

const SHIFT_CHUNK_MIN_WORDS = 2;
const SHIFT_CHUNK_MAX_WORDS = 5;

const parseTrailingPartIndex = (popKey: string | undefined): number => {
    if (!popKey) return -1;
    const match = /:(\d+)$/.exec(popKey);
    return match ? Number.parseInt(match[1], 10) : -1;
};

const findCommonAncestorElement = (a: HTMLElement, b: HTMLElement): Element | null => {
    const ancestors = new Set<Node>();
    let cur: Node | null = a;
    while (cur) {
        ancestors.add(cur);
        cur = cur.parentNode;
    }
    cur = b;
    while (cur) {
        if (ancestors.has(cur) && cur instanceof Element) {
            return cur;
        }
        cur = cur.parentNode;
    }
    return null;
};

const hasMeaningfulSelection = (target: HTMLElement): boolean => {
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
        return false;
    }
    return selection.containsNode(target, true);
};

async function playSingleWordAudio(word: string): Promise<void> {
    try {
        const ttsUrl = await getTtsUrl(word);
        if (ttsUrl) {
            await playAudioUrl(ttsUrl);
        } else {
            await playWord(word);
        }
    } catch (error) {
        logger.error('failed to play pronunciation', { error: error instanceof Error ? error.message : error });
    }
}

/**
 * 轻量级可交互单词节点。
 *
 * 仅订阅词汇注解布尔状态与全局激活态，将 Floating UI / SWR / AI 流式逻辑全部委托给 `WordPopoverHost`。
 */
function WordBase({
    word,
    original,
    lemma,
    sentenceText,
    sentenceIndex,
    sentenceHash,
    partIndex,
    surface = 'transcript',
    pop,
    requestPop,
    popKey,
    show,
    alwaysDark = false,
    classNames,
    children,
}: WordParam) {
    const { t } = useTranslation('player');
    const theme = useTransLineTheme();
    const spanRef = React.useRef<HTMLSpanElement | null>(null);

    const cleanWord = buildCleanWord(lemma, word);
    const lookupKey = lemma || original || word;
    const normalizedLookupKey = lookupKey.toLowerCase().trim();
    const resolvedPopKey = popKey ?? `${sentenceHash ?? ''}:${sentenceIndex ?? ''}:${original}:${cleanWord}`;
    const resolvedSentenceKey = `${sentenceHash ?? ''}:${sentenceIndex ?? ''}`;
    const resolvedPartIndex = partIndex ?? parseTrailingPartIndex(popKey);

    const isActiveTarget = useWordPopoverStore((s) => (
        pop === false ? false : (s.open && s.target?.popKey === resolvedPopKey)
    ));
    const isOpen = pop !== undefined ? (pop && isActiveTarget) : isActiveTarget;
    // 精细布尔选择器：仅当前词恰好命中 Shift+Click 锚点时返回 true，其余 99.9% 单词零重绘
    const isChunkAnchor = useWordPopoverStore((s) => (
        resolvedSentenceKey !== ':'
        && resolvedPartIndex >= 0
        && s.lastClickedWordAnchor?.sentenceKey === resolvedSentenceKey
        && s.lastClickedWordAnchor?.partIndex === resolvedPartIndex
    ));

    const rawWordStatus = useVocabularyState(
        (s) => (cleanWord && normalizedLookupKey ? s.wordStatuses[normalizedLookupKey] : undefined),
    );
    const needsGuidance = rawWordStatus === 'learning'
        || (rawWordStatus === 'familiar' && surface === 'transcript');
    // 仅带标注候选的词（learning / 文稿层 familiar）响应引导档位变化，其余 ~95% 普通词零重绘
    const guidanceRaw = useSetting((state) => (
        needsGuidance ? state.values.get('player.vocabularyGuidance') : undefined
    ));

    const vocabularyGuidance: VocabularyGuidance = VOCABULARY_GUIDANCE_LEVELS.includes(guidanceRaw as VocabularyGuidance)
        ? (guidanceRaw as VocabularyGuidance)
        : 'coach';

    const annotationKind = resolveVocabularyAnnotation(
        rawWordStatus,
        vocabularyGuidance,
        surface,
    );

    const baseStyle = show ? undefined : { textShadow: '0 0 8px currentColor' };
    const hoverBg = classNames?.hover ?? (alwaysDark ? 'hover:bg-muted/70' : theme.word.hoverBgClass);
    const vocabStyle = classNames?.vocab ?? theme.word.vocabHighlightClass;
    const vocabFamiliarStyle = classNames?.vocabFamiliar ?? theme.word.vocabFamiliarClass;
    const referenceBg = classNames?.reference ?? theme.word.popReferenceBgClass;

    const buildTarget = (): WordPopoverTarget => {
        const el = spanRef.current;
        const rect = el?.isConnected ? el.getBoundingClientRect() : null;
        const anchorRect = rect && (rect.width > 0 || rect.height > 0)
            ? {
                left: rect.left,
                top: rect.top,
                right: rect.right,
                bottom: rect.bottom,
                width: rect.width,
                height: rect.height,
            }
            : null;
        return {
            kind: 'word',
            popKey: resolvedPopKey,
            word,
            original,
            cleanWord,
            lemma,
            sentenceText,
            sentenceIndex,
            sentenceHash,
            alwaysDark,
            wordClassNames: {
                openaiContainer: classNames?.openaiContainer,
                refreshButton: classNames?.refreshButton,
            },
            triggerEl: el,
            anchorRect,
        };
    };

    return (
        <span
            ref={spanRef}
            data-word="true"
            data-word-text={word}
            data-lemma={cleanWord}
            data-sentence-index={sentenceIndex !== undefined ? String(sentenceIndex) : undefined}
            data-sentence-hash={sentenceHash}
            data-sentence-key={resolvedSentenceKey}
            data-part-index={resolvedPartIndex >= 0 ? String(resolvedPartIndex) : undefined}
            data-sentence-text={sentenceText}
            data-vocab-annotation={annotationKind ?? undefined}
            data-chunk-anchor={isChunkAnchor ? 'true' : undefined}
            data-testid={annotationKind ? VOCAB_ANNOTATION_TESTIDS[annotationKind] : undefined}
            className={cn(
                'rounded cursor-pointer inline',
                hoverBg,
                classNames?.word,
                isOpen && referenceBg,
                isChunkAnchor && 'ring-1 ring-accent/40 rounded-xs',
                show && annotationKind === 'learning' && vocabStyle,
                show && annotationKind === 'familiar' && vocabFamiliarStyle,
            )}
            role="button"
            tabIndex={0}
            title={annotationKind === 'familiar' ? t('wordStatusFamiliar') : undefined}
            onMouseDown={(e) => {
                // Shift+Click 组块捕获时阻止浏览器默认扩展选区，避免 mouseup 抢先按原生选区处理。
                if (!e.shiftKey) return;
                const anchor = useWordPopoverStore.getState().lastClickedWordAnchor;
                if (
                    anchor
                    && resolvedSentenceKey !== ':'
                    && anchor.sentenceKey === resolvedSentenceKey
                    && anchor.el?.isConnected
                    && anchor.el !== spanRef.current
                ) {
                    e.preventDefault();
                }
            }}
            onMouseEnter={(e) => {
                // 仅在悬停事件触发时按需读取设置，避免每个 <Word> 节点在渲染期订阅该配置项
                const pauseOnWordHover = useSetting.getState().values.get('player.pauseOnWordHover') === 'true';
                if (pauseOnWordHover || e.altKey) {
                    usePlayer.getState().pause();
                }
                requestPop?.();
                useWordPopoverStore.getState().scheduleHoverOpen(buildTarget());
            }}
            onMouseLeave={() => {
                useWordPopoverStore.getState().cancelHoverOpen();
            }}
            onClick={(e) => {
                if (e.shiftKey) {
                    const anchor = useWordPopoverStore.getState().lastClickedWordAnchor;
                    const currentEl = spanRef.current;
                    if (
                        anchor
                        && resolvedSentenceKey !== ':'
                        && anchor.sentenceKey === resolvedSentenceKey
                        && anchor.el
                        && currentEl
                        && anchor.el.isConnected
                        && currentEl.isConnected
                        && anchor.el !== currentEl
                    ) {
                        const ancestor = findCommonAncestorElement(anchor.el, currentEl);
                        if (ancestor) {
                            const sentenceWords = Array.from(
                                ancestor.querySelectorAll<HTMLElement>('[data-word="true"]'),
                            ).filter((el) => el.dataset.sentenceKey === resolvedSentenceKey);
                            const startIdx = sentenceWords.indexOf(anchor.el);
                            const endIdx = sentenceWords.indexOf(currentEl);
                            if (startIdx !== -1 && endIdx !== -1) {
                                const rangeWords = sentenceWords.slice(
                                    Math.min(startIdx, endIdx),
                                    Math.max(startIdx, endIdx) + 1,
                                );
                                if (
                                    rangeWords.length >= SHIFT_CHUNK_MIN_WORDS
                                    && rangeWords.length <= SHIFT_CHUNK_MAX_WORDS
                                ) {
                                    const phraseText = rangeWords
                                        .map((el) => (el.dataset.wordText ?? el.textContent ?? '').trim())
                                        .filter(Boolean)
                                        .join(' ');
                                    const cleanPhrase = phraseText
                                        .toLowerCase()
                                        .replace(/\s+/g, ' ')
                                        .replace(/^[^a-z0-9']+|[^a-z0-9']+$/gi, '');
                                    if (cleanPhrase) {
                                        const firstRect = rangeWords[0].getBoundingClientRect();
                                        const lastRect = rangeWords[rangeWords.length - 1].getBoundingClientRect();
                                        const left = Math.min(firstRect.left, lastRect.left);
                                        const top = Math.min(firstRect.top, lastRect.top);
                                        const right = Math.max(firstRect.right, lastRect.right);
                                        const bottom = Math.max(firstRect.bottom, lastRect.bottom);
                                        e.preventDefault();
                                        e.stopPropagation();
                                        window.getSelection()?.removeAllRanges();
                                        dismissContextualHint(PLAYER_LISTENING_SHORTCUTS_HINT_ID);
                                        usePlayer.getState().pause();
                                        useWordPopoverStore.getState().openImmediately(
                                            {
                                                kind: 'phrase',
                                                popKey: `phrase:${resolvedSentenceKey}:${cleanPhrase}`,
                                                word: phraseText,
                                                original: phraseText,
                                                cleanWord: cleanPhrase,
                                                lemma: cleanPhrase,
                                                sentenceText,
                                                sentenceIndex,
                                                sentenceHash,
                                                alwaysDark,
                                                wordClassNames: {
                                                    openaiContainer: classNames?.openaiContainer,
                                                    refreshButton: classNames?.refreshButton,
                                                },
                                                triggerEl: null,
                                                virtualRect: {
                                                    left,
                                                    top,
                                                    right,
                                                    bottom,
                                                    width: Math.max(0, right - left),
                                                    height: Math.max(0, bottom - top),
                                                },
                                            },
                                            'selection',
                                        );
                                        return;
                                    }
                                }
                            }
                        }
                    }
                }
                if (hasMeaningfulSelection(e.currentTarget)) {
                    return;
                }
                e.stopPropagation();
                useWordPopoverStore.getState().setLastClickedWordAnchor({
                    sentenceKey: resolvedSentenceKey,
                    partIndex: resolvedPartIndex,
                    el: spanRef.current,
                });
                usePlayer.getState().pause();
                requestPop?.();
                useWordPopoverStore.getState().openImmediately(buildTarget(), 'click');
                void playSingleWordAudio(word);
            }}
            onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    e.stopPropagation();
                    usePlayer.getState().pause();
                    requestPop?.();
                    useWordPopoverStore.getState().openImmediately(buildTarget(), 'click');
                    void playSingleWordAudio(word);
                }
            }}
        >
            <span style={baseStyle} className={cn(!show && 'text-transparent')}>
                {children ?? word}
            </span>
        </span>
    );
}

const Word = React.memo(WordBase);
Word.displayName = 'Word';

export default Word;
