import React, { type ReactElement, useEffect, useLayoutEffect, useState } from 'react';
import { AudioLines, Eye, Gauge } from 'lucide-react';
import { useTranslation as useI18nTranslation } from 'react-i18next';
import { Button } from '@astryxdesign/core/Button';
import {
    ContextualHintStrip,
    dismissContextualHint,
    PLAYER_LISTENING_SHORTCUTS_HINT_ID,
} from '@/frontend/components/shared/ContextualHintStrip';
import TranslatableLine from '@/frontend/features/player/components/subtitles/TranslatableLineWrapper';
import useTranslation from '@/frontend/features/player/translationStore';
import { usePlayerUi } from '@/frontend/features/player/playerUiStore';
import useSetting from '@/frontend/features/settings/settingsStore';
import StrUtil from '@/common/utils/str-util';
import { getRendererLogger } from '@/frontend/log/simple-logger';
import { usePlayer } from '@/frontend/features/player/playerStore';
import { useVocabularyState } from '@/frontend/features/player/vocabularyStore';
import { useSourceChineseAvailability } from '@/frontend/features/player/hooks/useSourceChineseAvailability';
import { PLAYER_UI_TESTIDS } from '@/common/constants/qa-testids';
import { cn } from '@/frontend/lib/utils';
import type { Sentence } from '@/common/types/SentenceC';
import { selectVisibleSentences } from '@/frontend/features/player/lib/sentence-grouping';
import SubtitleLearningHints from './SubtitleLearningHints';
import AdaptiveChineseLine from './AdaptiveChineseLine';
import SceneCue from './SceneCue';

/** 全屏覆盖层的原文字幕气泡：半透明深色底 + 背景模糊，与面板内纯文本样式区分。 */
const OVERLAY_LINE_CLASS = 'my-0 mx-10 py-1.5 px-4 bg-media-bg/60 backdrop-blur-xs text-media-fg rounded-lg shadow-lg';
const OVERLAY_CORE_CLASS = 'text-media-fg media-text-shadow';

function formatShortcutDisplayKey(rawShortcut: string, fallback: string): string {
    const first = rawShortcut.split(',')[0]?.trim();
    if (!first) return fallback;
    return first.toLowerCase() === 'backslash' ? '\\' : first;
}

function formatPlaybackRateLabel(rate: number): string {
    return Number(rate.toFixed(2)).toString();
}

function ShadowingGapBar({
    shadowingPause,
    isOverlay,
}: {
    shadowingPause: { durationMs: number; untilTs: number };
    isOverlay: boolean;
}) {
    const { t } = useI18nTranslation('player');
    const [remainingMs, setRemainingMs] = useState(() =>
        Math.max(0, Math.min(shadowingPause.durationMs, shadowingPause.untilTs - Date.now())),
    );

    useEffect(() => {
        const update = () => {
            setRemainingMs(
                Math.max(0, Math.min(shadowingPause.durationMs, shadowingPause.untilTs - Date.now())),
            );
        };
        update();
        const timer = setInterval(update, 50);
        return () => clearInterval(timer);
    }, [shadowingPause.durationMs, shadowingPause.untilTs]);

    const progressPct = shadowingPause.durationMs > 0
        ? Math.max(0, Math.min(100, Math.round((remainingMs / shadowingPause.durationMs) * 100)))
        : 0;

    const handleSkip = () => {
        const player = usePlayer.getState();
        if (player.isAtLastLogical()) {
            player.play();
        } else {
            player.nextSentence();
        }
    };

    return (
        <div
            data-testid="shadowing-gap-bar"
            className={cn(
                'flex w-full max-w-md items-center gap-2.5 rounded-lg border px-3 py-1.5 shadow-xs',
                isOverlay
                    ? 'border-media-fg/20 bg-media-bg/75 text-media-fg backdrop-blur-xs'
                    : 'border-border/70 bg-surface/95 text-primary',
            )}
        >
            <div className="flex shrink-0 items-center gap-1.5">
                <AudioLines className="h-3.5 w-3.5 shrink-0 text-success-text" />
                <span className="whitespace-nowrap text-sm font-medium">
                    {t('subtitle.shadowingGapLabel')}
                </span>
            </div>
            <div
                role="progressbar"
                aria-label={t('subtitle.shadowingGapLabel')}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={progressPct}
                className={cn(
                    'h-1.5 flex-1 overflow-hidden rounded-full',
                    isOverlay ? 'bg-media-fg/20' : 'bg-muted',
                )}
            >
                <div
                    className="h-full rounded-full bg-success transition-[width] duration-75 motion-reduce:transition-none"
                    style={{ width: `${progressPct}%` }}
                />
            </div>
            <span
                className={cn(
                    'shrink-0 font-mono text-metadata tabular-nums',
                    isOverlay ? 'text-media-fg/80' : 'text-secondary',
                )}
            >
                {(remainingMs / 1000).toFixed(1)}s
            </span>
            <div className="shrink-0">
                <Button
                    variant={isOverlay ? 'ghost' : 'secondary'}
                    size="sm"
                    label={t('subtitle.skipShadowingGap')}
                    onClick={handleSkip}
                />
            </div>
        </div>
    );
}

interface BlockTranslationLinesProps {
    item: Sentence;
    showCn: boolean;
    showSourceZh: boolean;
    isOverlay: boolean;
}

function BlockTranslationLinesBase({
    item,
    showCn,
    showSourceZh,
    isOverlay,
}: BlockTranslationLinesProps) {
    const translation = useTranslation((state) => state.translations.get(item.translationKey)) || '';
    const renderLine = (key: string, text: string, order: 'second' | 'third', source?: 'ai' | 'source') => (
        <AdaptiveChineseLine
            key={key}
            sentence={item}
            text={text}
            order={order}
            source={source}
            variant={isOverlay ? 'overlay' : 'panel'}
        />
    );

    const lines: ReactElement[] = [];
    if (showCn && StrUtil.isNotBlank(translation)) {
        lines.push(renderLine(
            `block-translation-${item.key}`,
            translation,
            'second',
            showSourceZh && StrUtil.isNotBlank(item.textZH) ? 'ai' : undefined,
        ));
    }
    if (showSourceZh && StrUtil.isNotBlank(item.textZH)) {
        lines.push(renderLine(
            `block-sourceZh-${item.key}`,
            item.textZH!,
            lines.length === 0 ? 'second' : 'third',
            showCn && StrUtil.isNotBlank(translation) ? 'source' : undefined,
        ));
    }
    if (lines.length === 0) return null;
    return <>{lines}</>;
}

const BlockTranslationLines = React.memo(BlockTranslationLinesBase);

export default function MainSubtitle({ variant = 'panel' }: { variant?: 'panel' | 'overlay' }) {
    const isOverlay = variant === 'overlay';
    const { t } = useI18nTranslation('player');
    const logger = getRendererLogger('MainSubtitle');
    const sentence = usePlayer((s) => s.currentSentence);
    const sentences = usePlayer((s) => s.sentences);
    const shadowingPause = usePlayer((s) => s.shadowingPause);
    const slowReplayActive = usePlayer((s) => s.slowReplayActive);
    const playbackRate = usePlayer((s) => s.playbackRate);

    const requestTranslation = useTranslation(state => state.requestTranslation);
    const engine = useTranslation(state => state.engine);
    const activeFileHash = useTranslation(state => state.activeFileHash);
    const matchedFileHash = useVocabularyState(state => state.matchedFileHash);
    const vocabReady = Boolean(activeFileHash) && matchedFileHash === activeFileHash;

    // 顶层订阅组件所需状态
    const translationKey = sentence?.translationKey || '';
    const newTranslation = useTranslation(state => state.translations.get(translationKey)) || '';
    /** 当前句所在的意群块；整句模式关闭时为 null，回退单行渲染。 */
    const block = usePlayer(state => state.getCurrentBlock());
    /** 显示范围：sentence 仅当前句，context 额外显示前后各一句。 */
    const subtitleContext = usePlayerUi(state => state.subtitleContext);
    const showEn = usePlayerUi((state) => state.showEn);
    const showCn = usePlayerUi((state) => state.showCn);
    const showSourceZh = usePlayerUi((state) => state.showSourceZh);
    const peekLevel = usePlayerUi((state) => state.peekLevel);
    const sourceZhAvailable = useSourceChineseAvailability();
    const fontSize = useSetting((state) => state.values.get('appearance.fontSize'));
    const peekShortcut = useSetting((state) =>
        state.values.has('shortcut.peekSubtitle')
            ? (state.values.get('shortcut.peekSubtitle') ?? '')
            : '\\',
    );
    const slowReplayShortcut = useSetting((state) =>
        state.values.has('shortcut.slowReplaySentence')
            ? (state.values.get('shortcut.slowReplaySentence') ?? '')
            : 'q',
    );

    const effectiveShowCn = showCn || peekLevel >= 2;
    const effectiveShowSourceZh = showSourceZh || peekLevel >= 2;
    const isBlindMode = !showEn && !showCn && !(showSourceZh && sourceZhAvailable);
    const showBlindPeekHint = isBlindMode && peekLevel === 0;
    const peekDisplayKey = formatShortcutDisplayKey(peekShortcut, '\\');
    const slowReplayDisplayKey = formatShortcutDisplayKey(slowReplayShortcut, 'q');

    // 长意群溢出适配:通过 CSS 变量 --sub-scale 进行自适应字号缩放，保证原文+译文永远完整可见，
    // 杜绝非标准 CSS zoom 造成的文本模糊、布局变形及 Floating UI 浮层坐标偏移。
    // 正常长度时 scale 为 1，用户设置的固定字号不受影响；超出容器时动态缩小（下限 0.75，防止字体过小不可读）。
    const subtitleContainerRef = React.useRef<HTMLDivElement>(null);
    const subtitleContentRef = React.useRef<HTMLDivElement>(null);
    const [fitTick, bumpSubtitleFitTick] = React.useReducer((tick: number) => tick + 1, 0);

    // 绘制前测量:先复位 --sub-scale 量自然高度,超出容器则按比例调整字号缩放(上限 1,不放大)。
    // 全部用布局口径(offsetHeight / clientHeight):播放器浮动层带 transform: scale(),
    // getBoundingClientRect 会把测量值乘上缩放系数,而滚动/裁切按布局盒计算,
    // 两种口径混用会算错缩放比。可用高度要扣除内层容器的上下内边距(pt-3 / pb-3)。
    // 传入精确依赖项，杜绝每帧时间推进无谓触发强制同步重排（layout thrashing）。
    useLayoutEffect(() => {
        const scroller = subtitleContainerRef.current;
        const content = subtitleContentRef.current;
        if (!scroller || !content) return;
        content.style.removeProperty('--sub-scale');
        const natural = content.offsetHeight;
        const padHost = content.parentElement;
        const padStyle = padHost ? getComputedStyle(padHost) : null;
        const available = scroller.clientHeight
            - (padStyle ? parseFloat(padStyle.paddingTop) || 0 : 0)
            - (padStyle ? parseFloat(padStyle.paddingBottom) || 0 : 0);
        if (natural > available && available > 0) {
            const scale = Math.max(0.75, available / natural);
            content.style.setProperty('--sub-scale', scale.toFixed(3));
        }
    }, [sentence?.key, sentence?.text, newTranslation, effectiveShowCn, effectiveShowSourceZh, peekLevel, block?.repr?.key, fontSize, fitTick]);

    // 字号缩到下限仍放不下时（超长意群 + 多行译文），面板改为滚动而不是把最后一行裁掉；
    // 内容超出可视区时再把当前句滚回视野中央，保证正在读的那一句永远看得见。
    // 只在当前句超出视野时才动 scrollTop，用户手动滚动不会被每帧抢回来。
    useLayoutEffect(() => {
        const scroller = subtitleContainerRef.current;
        if (!scroller) return;
        const active = scroller.querySelector<HTMLElement>('[data-subtitle-active="true"]');
        if (!active) return;
        const maxScroll = scroller.scrollHeight - scroller.clientHeight;
        if (maxScroll <= 0) {
            if (scroller.scrollTop !== 0) scroller.scrollTop = 0;
            return;
        }
        const viewTop = scroller.scrollTop;
        const viewBottom = viewTop + scroller.clientHeight;
        const elementTop = active.offsetTop;
        const elementBottom = elementTop + active.offsetHeight;
        if (elementTop >= viewTop && elementBottom <= viewBottom) return;
        const target = elementTop - (scroller.clientHeight - active.offsetHeight) / 2;
        scroller.scrollTop = Math.min(Math.max(target, 0), maxScroll);
    }, [sentence?.key, sentence?.text, newTranslation, effectiveShowCn, effectiveShowSourceZh, peekLevel, block?.repr?.key, fontSize, fitTick]);

    // 容器尺寸变化(拖窗口/切换窗口模式)不经过 React 渲染,监听后触发一次重渲染走上面的测量
    useEffect(() => {
        const container = subtitleContainerRef.current;
        if (!container) return;
        const observer = new ResizeObserver(() => bumpSubtitleFitTick());
        observer.observe(container);
        return () => observer.disconnect();
    }, []);

    useEffect(() => {
        if (sentence && engine !== 'none' && activeFileHash === sentence.fileHash) {
            requestTranslation(sentence.fileHash, sentence.index);
        }
    }, [logger, sentence, engine, activeFileHash, requestTranslation]);

    useEffect(() => {
        if (peekLevel > 0) {
            dismissContextualHint(PLAYER_LISTENING_SHORTCUTS_HINT_ID);
        }
    }, [peekLevel]);

    // 两种不会触发胶囊区 mouseleave 的情况兜底关闭悬停临时循环：当前句清空（切视频，胶囊区随早退分支卸载）、组件卸载（离开播放页）
    useEffect(() => {
        if (!sentence) {
            usePlayer.getState().setHoverRepeat(false);
        }
    }, [sentence]);
    useEffect(() => () => { usePlayer.getState().setHoverRepeat(false); }, []);

    // 字幕轨道显隐：只在这里订阅展示值，切换入口在视频底部控制条

    /** 中文行渲染器：统一走 AdaptiveChineseLine，确保全屏与主面板均可即时响应自适应中文权重。 */
    const renderZhLine = (
        key: string,
        item: Sentence,
        text: string,
        order: 'second' | 'third',
        source?: 'ai' | 'source',
    ): ReactElement => (
        <AdaptiveChineseLine
            key={key}
            sentence={item}
            text={text}
            order={order}
            source={source}
            variant={isOverlay ? 'overlay' : 'panel'}
        />
    );

    /** 渲染当前句（及可选的上下文句子）。 */
    const renderBlockLines = (): ReactElement[] => {
        if (!block) {
            return [];
        }
        const items = selectVisibleSentences(sentences, sentence, subtitleContext);
        const lines: ReactElement[] = [];
        for (const item of items) {
            const active = item.key === sentence?.key;
            // 每句（原文 + 它的译文）包成一组：块超出面板时，滚动定位只需要认当前句这一组
            lines.push(
                <div
                    key={`block-group-${item.key}`}
                    data-subtitle-active={active ? 'true' : 'false'}
                    className="flex w-full flex-col items-center gap-1.5"
                >
                    {StrUtil.isNotBlank(item.text) && (
                        <div
                            key={`block-first-${item.key}`}
                            className={cn(
                                'w-full shrink-0 transition-opacity duration-150 motion-reduce:transition-none',
                                isOverlay && 'flex justify-center',
                                !active && 'opacity-50',
                            )}
                        >
                            <TranslatableLine
                                className={isOverlay ? OVERLAY_LINE_CLASS : undefined}
                                coreClassName={isOverlay ? OVERLAY_CORE_CLASS : undefined}
                                sentence={item}
                            />
                        </div>
                    )}
                    <BlockTranslationLines
                        item={item}
                        showCn={effectiveShowCn}
                        showSourceZh={effectiveShowSourceZh}
                        isOverlay={isOverlay}
                    />
                </div>
            );
        }
        return lines;
    };

    const ele = (): ReactElement[] => {
        if (!sentence) {
            return [];
        }

        // 整句模式：按意群块渲染（块内全部行 + 逐行译文）
        if (block) {
            return renderBlockLines();
        }

        const lines: ReactElement[] = [];

        // 1. 原文字幕 (最高优先级，不被压缩，保持顶部与呼吸空间)
        if (StrUtil.isNotBlank(sentence.text)) {
            lines.push(
                <div
                    key={`first-${sentence.key}`}
                    className={cn(
                        'w-full shrink-0 transition-opacity duration-150 motion-reduce:transition-none',
                        isOverlay && 'flex justify-center',
                    )}
                >
                    <TranslatableLine
                        className={isOverlay ? OVERLAY_LINE_CLASS : undefined}
                        coreClassName={isOverlay ? OVERLAY_CORE_CLASS : undefined}
                        sentence={sentence}
                    />
                </div>
            );
        }

        const hasMultipleZh = (effectiveShowCn && StrUtil.isNotBlank(newTranslation)) && (effectiveShowSourceZh && StrUtil.isNotBlank(sentence.textZH));

        // 2. 机器翻译 (次级，空间不足时优先被挤出/裁切)
        if (effectiveShowCn && StrUtil.isNotBlank(newTranslation)) {
            lines.push(renderZhLine(
                `translation-${sentence.key}`,
                sentence,
                newTranslation,
                'second',
                hasMultipleZh ? 'ai' : undefined,
            ));
        }

        // 3. 字幕自带中文 (次级)
        if (effectiveShowSourceZh && StrUtil.isNotBlank(sentence.textZH)) {
            lines.push(renderZhLine(
                `sourceZh-${sentence.key}`,
                sentence,
                sentence.textZH!,
                lines.length === 1 ? 'second' : 'third',
                hasMultipleZh ? 'source' : undefined,
            ));
        }

        return lines;
    };

    const render = () => {
        if (!sentence) {
            return <div className={isOverlay ? 'w-full' : 'w-full h-full'} />;
        }
        return (
            /* 场景提示固定在外层，不随字幕滚动；面板高度不够时改为滚动，绝不把最后一行裁掉。
               滚动条隐去，避免字幕区出现一条常驻灰条；内层 min-h-full 保证内容不满一屏时
               仍沿用原来的「中上黄金位置」留白。 */
            <div className={cn('relative w-full', isOverlay ? 'max-h-[46vh] shrink-0' : 'h-full')}>
                {!isOverlay && <SceneCue sentences={sentences} currentSentence={sentence} />}
                <div
                    ref={subtitleContainerRef}
                    data-testid={PLAYER_UI_TESTIDS.mainSubtitleScroller}
                    className={cn(
                        'w-full overflow-y-auto overscroll-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden',
                        isOverlay ? 'max-h-[46vh]' : 'h-full',
                    )}
                >
                    <div className="flex min-h-full w-full flex-col items-center justify-center px-8 py-3 text-center select-none">
                        {/* 字幕内容区：受 py-3 保护，自然居中 */}
                        <div
                            ref={subtitleContentRef}
                            data-testid={PLAYER_UI_TESTIDS.mainSubtitleContent}
                            data-subtitle-active={block ? undefined : 'true'}
                            data-vocab-ready={vocabReady ? 'true' : undefined}
                            className={cn(
                                'group/subtitle flex flex-col justify-center items-center gap-2 w-full min-w-0 shrink-0 my-auto',
                                isOverlay && 'pointer-events-auto',
                            )}
                        >
                            {slowReplayActive && (
                                <div
                                    data-testid="slow-replay-pill"
                                    role="status"
                                    // twMerge 未注册 text-metadata，拆出 cn() 避免被 text-accent/text-media-fg 覆盖
                                    className={`text-metadata ${cn(
                                        'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-medium shadow-xs',
                                        'animate-in fade-in-0 transition-opacity duration-150 motion-reduce:animate-none motion-reduce:transition-none',
                                        isOverlay
                                            ? 'border-media-fg/25 bg-media-bg/75 text-media-fg backdrop-blur-xs'
                                            : 'border-border/60 bg-surface/95 text-accent',
                                    )}`}
                                >
                                    <Gauge className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                                    <span className="whitespace-nowrap tabular-nums">
                                        {t('subtitle.slowReplayActive', { rate: formatPlaybackRateLabel(playbackRate) })}
                                    </span>
                                </div>
                            )}
                            <div
                                data-testid="main-subtitle-lines"
                                data-peeking={peekLevel > 0 ? 'true' : 'false'}
                                className={cn(
                                    'flex w-full flex-col items-center gap-2 transition-opacity duration-150 motion-reduce:transition-none',
                                    peekLevel > 0 && 'animate-in fade-in-0 duration-150 motion-reduce:animate-none',
                                )}
                            >
                                {ele()}
                            </div>
                            {showBlindPeekHint && (
                                <div
                                    data-testid="blind-peek-hint"
                                    className={cn(
                                        'inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-metadata transition-opacity duration-150 motion-reduce:transition-none',
                                        isOverlay
                                            ? 'border-media-fg/20 bg-media-bg/65 text-media-fg/85 backdrop-blur-xs'
                                            : 'border-border/60 bg-muted/60 text-secondary',
                                    )}
                                >
                                    <Eye className="h-3.5 w-3.5 shrink-0" />
                                    <span className="whitespace-nowrap">
                                        {t('subtitle.holdToPeekHint', { key: peekDisplayKey })}
                                    </span>
                                </div>
                            )}
                            {shadowingPause && (
                                <ShadowingGapBar
                                    shadowingPause={shadowingPause}
                                    isOverlay={isOverlay}
                                />
                            )}
                            {!isOverlay && <SubtitleLearningHints sentence={sentence} />}
                        </div>
                    </div>
                </div>
                {/* 一次性快捷键轻提示悬浮在面板底缘（与顶部 SceneCue 对称），不参与字幕内容高度测量，避免挤压 --sub-scale 或在关闭时造成字幕跳动。 */}
                {!isOverlay && (
                    <div className="pointer-events-none absolute inset-x-4 bottom-1.5 z-10 flex justify-center">
                        <ContextualHintStrip
                            hintId={PLAYER_LISTENING_SHORTCUTS_HINT_ID}
                            data-testid="player-listening-shortcuts-hint"
                            dismissLabel={t('subtitle.dismissListeningShortcutsHint')}
                            className="pointer-events-auto bg-surface/90 shadow-xs backdrop-blur-xs"
                            items={[
                                {
                                    keys: slowReplayDisplayKey,
                                    label: t('subtitle.listeningHintSlowReplay'),
                                },
                                {
                                    prefix: t('subtitle.listeningHintHoldPrefix'),
                                    keys: peekDisplayKey,
                                    label: t('subtitle.listeningHintPeekSubtitle'),
                                },
                                {
                                    keys: 'shift',
                                    label: t('subtitle.listeningHintShiftChunk'),
                                },
                            ]}
                        />
                    </div>
                )}
            </div>
        );
    };

    return render();
}
