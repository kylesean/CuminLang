import { cn } from '@/frontend/lib/utils';
import { SplitHandle, SplitLayout, SplitPane } from '@/frontend/components/layout/SplitLayout';
import PlaybackStage from './Stage';
import MainSubtitle from './MainSubtitle';
import Subtitle from './components/Subtitle';
import LearningToolbar from '@/frontend/features/player/components/learning-toolbar/LearningToolbar';
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import type { GroupImperativeHandle } from 'react-resizable-panels';
import { BookOpen, EyeOff, PanelBottomOpen } from 'lucide-react';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import { usePlaybackSession } from '@/frontend/features/player/playbackSessionStore';
import useLayout from '@/frontend/app/stores/layoutStore';
import { useLocalStorage } from '@uidotdev/usehooks';
import StrUtil from '@/common/utils/str-util';
import { getRendererLogger } from '@/frontend/log/simple-logger';
import { usePlayerBridge } from '@/frontend/features/player/hooks/usePlayerBridge';
import { useLearningRouteSync } from '@/frontend/features/player/hooks/useLearningRouteSync';
import { buildLearningSessionKey } from '@/frontend/features/player/learningSessionStore';
import { useRecapPromptStore } from '@/frontend/features/player/components/learning-toolbar/recapPromptStore';
import RecapEndedPrompt from '@/frontend/features/player/components/learning-toolbar/RecapEndedPrompt';
import { useNavigate } from 'react-router-dom';
import PlaybackEmptyState from './EmptyState';
import useChatPanel from '@/frontend/features/chat/chatStore';
import { subscribeMiniStageTarget } from '@/frontend/features/chat/miniStageTarget';
import usePracticePanel from '@/frontend/features/practice/practiceStore';
import SubtitleGenerationPanel from './SubtitleGenerationPanel';
import { usePlayer } from '@/frontend/features/player/playerStore';
import { useTranslation as useI18nTranslation } from 'react-i18next';
import useSetting from '@/frontend/features/settings/settingsStore';
import { PLAYER_UI_TESTIDS } from '@/common/constants/qa-testids';
import {
    DEFAULT_INNER_STAGE_SIZE,
    DEFAULT_INNER_SUBTITLE_SIZE,
    DEFAULT_OUTER_TRANSCRIPT_SIZE,
    DEFAULT_OUTER_VIDEO_SIZE,
    getDefaultInnerSplit,
} from './splitLayoutDefaults';

// 播客、AI 精读与练习工作台均属于按需进入的重量级子面板，常规视频播放时延迟拆包加载
const PodcastViewer = lazy(() => import('@/frontend/features/player/components/subtitles/PodcastViewer'));
const LearningPage = lazy(() => import('@/frontend/features/chat/LearningPage'));
const PracticePanel = lazy(() => import('@/frontend/features/practice/PracticePanel'));

const logger = getRendererLogger('PlaybackLayout');

/** 播放态指针静止后触发影院退隐的等待时长（毫秒）。 */
const CINEMA_DIM_IDLE_MS = 3000;

const PlaybackLayout = () => {
    const { t } = useI18nTranslation('player');
    const hasSubTitle = usePlaybackSession((s) => StrUtil.isNotBlank(s.subtitlePath));
    /** 底层媒体错误码；null 表示无错误。用于在旧播放修复链路删除后给出最小诊断提示。 */
    const mediaErrorCode = usePlayer((s) => s.mediaErrorCode);
    const fullScreen = useLayout((s) => s.fullScreen);
    const podcastMode = useLayout(s => s.podcastMode);
    const hasSource = usePlayer((s) => !!s.src);
    const playing = usePlayer((s) => s.playing);
    const hasLearningContext = useChatPanel((s) => s.hasLearningContext);
    const learningVisible = useChatPanel((s) => s.learningVisible);
    const miniVideoCollapsed = useChatPanel((s) => s.miniVideoCollapsed);
    const practiceVisible = usePracticePanel((s) => s.visible);
    const practiceMode = usePracticePanel((s) => s.mode);
    const practiceFocusMode = usePracticePanel((s) => s.focusMode);
    const dictationRevealed = usePracticePanel((s) => s.dictationRevealed);
    const peekingSpoiler = usePracticePanel((s) => s.peekingSpoiler);
    const showTranscript = useLayout((s) => s.showTranscript);
    const setTranscriptVisible = useLayout((s) => s.setTranscriptVisible);
    const podcastTranscriptVisible = useLayout((s) => s.podcastTranscriptVisible);
    // 播客模式默认收起右栏提供全宽沉浸视听，仅在用户显式展开时显示；整句学习或专注练习时同样收敛
    const effectiveShowTranscript = (podcastMode ? podcastTranscriptVisible : showTranscript)
        && !(practiceVisible && practiceFocusMode)
        && !learningVisible;
    const transcriptSpoilerVeil = practiceVisible
        && !practiceFocusMode
        && practiceMode === 'dictation'
        && !dictationRevealed
        && !peekingSpoiler;
    // 有会话时保持挂载，切回播放画面只做隐藏，避免回来时对话与滚动状态丢失
    const learningMounted = learningVisible || hasLearningContext;
    const [sizeOa, setSizeOa] = useLocalStorage<number>('split-size-oa', DEFAULT_OUTER_VIDEO_SIZE);
    const [sizeOb, setSizeOb] = useLocalStorage<number>('split-size-ob', DEFAULT_OUTER_TRANSCRIPT_SIZE);
    const [sizeIa, setSizeIa] = useLocalStorage<number>('split-size-ia', DEFAULT_INNER_STAGE_SIZE);
    const [sizeIb, setSizeIb] = useLocalStorage<number>('split-size-ib', DEFAULT_INNER_SUBTITLE_SIZE);
    // Keep defaultSize stable during active drags: react-resizable-panels re-registers a Panel
    // inside useLayoutEffect whenever its defaultSize prop changes, aborting the drag mid-move.
    const [initialOuterSizes, setInitialOuterSizes] = useState(() => ({
        video: sizeOa,
        transcript: sizeOb,
    }));
    const [initialInnerSizes, setInitialInnerSizes] = useState(() => ({
        stage: sizeIa,
        subtitle: sizeIb,
    }));
    const [toolbarPinned, setToolbarPinned] = useLocalStorage<boolean>('cuminlang.learning_toolbar_pinned', true);
    const outerGroupRef = useRef<GroupImperativeHandle>(null);
    const innerGroupRef = useRef<GroupImperativeHandle>(null);
    const prePracticeSplitRef = useRef<[number, number] | null>(null);
    const prevPracticeVisibleRef = useRef(practiceVisible);
    const transcriptPosition = (useSetting((s) => s.values.get('appearance.transcriptPosition')) || 'right') as 'left' | 'right';
    const fontSize = useSetting((s) => s.values.get('appearance.fontSize'));
    const isLeftTranscript = transcriptPosition === 'left';
    const navigate = useNavigate();
    const { handlePlayerReady, handleAutoPlayNext } = usePlayerBridge(navigate);
    const handleStageEnded = useCallback(() => {
        // 先提示复盘，再考虑自动连播：这是用户刚看完一段内容的时刻，
        // 提示不阻断任何操作，用户可以继续看下一集或直接关闭。
        const { videoId, srtHash } = usePlaybackSession.getState();
        useRecapPromptStore.getState().requestPrompt(
            buildLearningSessionKey(videoId ?? null, srtHash ?? null),
        );
        void handleAutoPlayNext();
    }, [handleAutoPlayNext]);
    // 学习页的地址同步：/player/:id/learn 是入口与退出依据，不再依赖工具条是否可见
    useLearningRouteSync();

    const rootContainerRef = useRef<HTMLDivElement>(null);
    const [miniTargetEl, setMiniTargetEl] = useState<HTMLDivElement | null>(null);
    const [pipRect, setPipRect] = useState<{ left: number; top: number; width: number; height: number } | null>(null);
    const [pointerIdle, setPointerIdle] = useState(false);
    const cinemaDimTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    const canCinemaDim = hasSource && playing && !fullScreen && !practiceVisible && !learningVisible && !podcastMode;
    const cinemaDimmed = canCinemaDim && pointerIdle;

    const clearCinemaDimTimer = useCallback(() => {
        if (cinemaDimTimerRef.current !== null) {
            clearTimeout(cinemaDimTimerRef.current);
            cinemaDimTimerRef.current = null;
        }
    }, []);

    const armCinemaDimTimer = useCallback(() => {
        clearCinemaDimTimer();
        cinemaDimTimerRef.current = setTimeout(() => {
            cinemaDimTimerRef.current = null;
            setPointerIdle(true);
        }, CINEMA_DIM_IDLE_MS);
    }, [clearCinemaDimTimer]);

    const resetCinemaDimActivity = useCallback(() => {
        setPointerIdle(false);
        armCinemaDimTimer();
    }, [armCinemaDimTimer]);

    useEffect(() => {
        if (!canCinemaDim) {
            clearCinemaDimTimer();
            return;
        }
        armCinemaDimTimer();
        window.addEventListener('keydown', resetCinemaDimActivity);
        return () => {
            window.removeEventListener('keydown', resetCinemaDimActivity);
            clearCinemaDimTimer();
            setPointerIdle(false);
        };
    }, [canCinemaDim, armCinemaDimTimer, clearCinemaDimTimer, resetCinemaDimActivity]);

    const handlePlaybackPointerActivity = useCallback(() => {
        if (!canCinemaDim) {
            return;
        }
        resetCinemaDimActivity();
    }, [canCinemaDim, resetCinemaDimActivity]);

    useEffect(() => subscribeMiniStageTarget(setMiniTargetEl), []);

    useEffect(() => {
        if (!learningVisible || miniVideoCollapsed || !miniTargetEl) {
            return;
        }
        const updateRect = () => {
            const rect = miniTargetEl.getBoundingClientRect();
            if (rect.width > 16 && rect.height > 16) {
                setPipRect({
                    left: Math.round(rect.left),
                    top: Math.round(rect.top),
                    width: Math.round(rect.width),
                    height: Math.round(rect.height),
                });
            }
        };
        updateRect();
        const resizeObserver = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(updateRect) : null;
        resizeObserver?.observe(miniTargetEl);
        window.addEventListener('resize', updateRect);
        window.addEventListener('scroll', updateRect, true);
        return () => {
            resizeObserver?.disconnect();
            window.removeEventListener('resize', updateRect);
            window.removeEventListener('scroll', updateRect, true);
        };
    }, [learningVisible, miniVideoCollapsed, miniTargetEl]);

    const stageFloatingStyle: React.CSSProperties | undefined = learningVisible
        ? (!miniVideoCollapsed && miniTargetEl && pipRect
            ? {
                position: 'fixed',
                left: pipRect.left,
                top: pipRect.top,
                width: pipRect.width,
                height: pipRect.height,
                zIndex: 35,
                visibility: 'visible',
                pointerEvents: 'auto',
                borderRadius: 12,
                overflow: 'hidden',
            }
            : {
                position: 'fixed',
                left: -9999,
                top: -9999,
                width: 240,
                height: 135,
                opacity: 0,
                pointerEvents: 'none',
                visibility: 'hidden',
            })
        : undefined;

    // 练习工作台打开/切换专注态时动态保底底栏高度，退出时复原用户原比例而不污染持久化设置
    useEffect(() => {
        const wasVisible = prevPracticeVisibleRef.current;
        prevPracticeVisibleRef.current = practiceVisible;
        const group = innerGroupRef.current;

        if (!wasVisible && practiceVisible) {
            prePracticeSplitRef.current = [sizeIa, sizeIb];
        }

        if (practiceVisible) {
            const layout = group?.getLayout();
            if (group && layout && 'inner-stage' in layout && 'inner-subtitle' in layout) {
                const [, baseSub] = prePracticeSplitRef.current ?? [sizeIa, sizeIb];
                const nextDock = practiceFocusMode ? 64 : Math.max(46, baseSub);
                const nextStage = Math.max(20, 100 - nextDock);
                group.setLayout({ 'inner-stage': nextStage, 'inner-subtitle': nextDock });
            }
            return;
        }

        if (wasVisible && prePracticeSplitRef.current) {
            const [restoreStage, restoreSub] = prePracticeSplitRef.current;
            prePracticeSplitRef.current = null;
            const layout = group?.getLayout();
            if (group && layout && 'inner-stage' in layout && 'inner-subtitle' in layout) {
                group.setLayout({ 'inner-stage': restoreStage, 'inner-subtitle': restoreSub });
            }
        }
    }, [practiceVisible, practiceFocusMode, sizeIa, sizeIb]);


    const containerClass = cn(
        'relative w-full h-full flex flex-col overflow-hidden bg-body'
    );

    if (!hasSource) {
        return (
            <div className={containerClass}>
                <PlaybackEmptyState className="w-full" />
            </div>
        );
    }

    /**
     * 把视频/剧本的分栏恢复成默认比例。
     *
     * 面板顺序会随笔剧停靠方向翻转，所以重置值必须按当前顺序给出；
     * 同时写回 localStorage，下一次打开还是这个比例。
     *
     * 字幕文稿收起时这一组只剩一个面板，setLayout 会因布局长度不匹配直接抛错，
     * 所以要先确认两个面板都还在。
     */
    const resetOuterLayout = () => {
        const group = outerGroupRef.current;
        const layout = group?.getLayout();
        if (!group || !layout || !('video-stage' in layout && 'subtitle-script' in layout)) {
            return;
        }
        group.setLayout({
            'video-stage': DEFAULT_OUTER_VIDEO_SIZE,
            'subtitle-script': DEFAULT_OUTER_TRANSCRIPT_SIZE,
        });
        setSizeOa(DEFAULT_OUTER_VIDEO_SIZE);
        setSizeOb(DEFAULT_OUTER_TRANSCRIPT_SIZE);
        setInitialOuterSizes({
            video: DEFAULT_OUTER_VIDEO_SIZE,
            transcript: DEFAULT_OUTER_TRANSCRIPT_SIZE,
        });
    };

    /**
     * 把舞台/主字幕的竖向分栏恢复成默认比例；大字号和整句模式各多给 3%。
     *
     * 播客模式与全屏会隐藏主字幕，这一组只剩舞台一个面板；同样不能强行 setLayout。
     */
    const resetInnerLayout = () => {
        const group = innerGroupRef.current;
        const layout = group?.getLayout();
        if (!group || !layout || !('inner-stage' in layout && 'inner-subtitle' in layout)) {
            return;
        }
        const { stage: stageSize, subtitle: subtitleSize } = getDefaultInnerSplit(fontSize);
        group.setLayout({ 'inner-stage': stageSize, 'inner-subtitle': subtitleSize });
        setSizeIa(stageSize);
        setSizeIb(subtitleSize);
        setInitialInnerSizes({ stage: stageSize, subtitle: subtitleSize });
    };

    /**
     * 同时恢复左右与上下两组分栏。
     *
     * 两个分隔条共用「双击恢复默认」的提示，但此前各自只重置自己那一组：
     * 用户拖过上下字幕分栏，却双击了左右分隔条时，看起来就像完全没反应。
     */
    const resetSplitLayout = () => {
        resetOuterLayout();
        resetInnerLayout();
    };

    const videoStagePanel = (
        <SplitPane
            id="video-stage"
            key="video-stage-panel"
            defaultSize={`${initialOuterSizes.video}%`}
        >
            <div className="relative w-full h-full overflow-hidden">
                {/* 视频与主字幕：学习页打开时隐藏底层界面但抬高层级让唯一微画中画舞台越过 LearningPage (z-20) 显现 */}
                <SplitLayout
                    groupRef={innerGroupRef}
                    orientation="vertical"
                    onLayoutChanged={(layout) => {
                        if (fullScreen || practiceVisible) {
                            return;
                        }
                        const stage = layout['inner-stage'];
                        const subtitle = layout['inner-subtitle'];
                        if (typeof stage === 'number' && typeof subtitle === 'number') {
                            setSizeIa(stage);
                            setSizeIb(subtitle);
                            setInitialInnerSizes({ stage, subtitle });
                        }
                    }}
                    className={cn(
                        'relative',
                        learningVisible ? 'z-30 invisible pointer-events-none' : 'z-10',
                    )}
                >
                    <SplitPane
                        id="inner-stage"
                        minSize="10%"
                        defaultSize={`${initialInnerSizes.stage}%`}
                    >
                        <div className="group/stage relative w-full h-full" style={stageFloatingStyle}>
                            <PlaybackStage
                                className="w-full h-full"
                                compact={learningVisible}
                                onReady={handlePlayerReady}
                                onEnded={handleStageEnded}
                            />
                            {/* 字幕文稿收起时默认隐藏，仅鼠标移入主视频区（或键盘聚焦）时显露恢复把手，与底部沉浸模式保持一致 */}
                            {!podcastMode && !showTranscript && !fullScreen && !learningVisible && !practiceVisible && (
                                <div className="absolute top-3 right-3 z-30 opacity-0 pointer-events-none group-hover/stage:opacity-100 group-hover/stage:pointer-events-auto focus-within:opacity-100 focus-within:pointer-events-auto transition-opacity duration-200">
                                    <Tooltip content={t('controlButton.openTranscript', { defaultValue: '展开字幕文稿' })} placement="below">
                                        <button
                                            type="button"
                                            onClick={() => setTranscriptVisible(true)}
                                            className={cn(
                                                'flex items-center gap-1.5 h-7 px-2.5 rounded-lg text-sm font-medium cursor-pointer select-none',
                                                'bg-surface/85 hover:bg-surface text-secondary hover:text-primary border border-border/70 shadow-xs backdrop-blur-md transition-all duration-150',
                                                'hover:scale-105 active:scale-95'
                                            )}
                                            aria-label={t('controlButton.openTranscript', { defaultValue: '展开字幕文稿' })}
                                        >
                                            <BookOpen className="w-3.5 h-3.5 text-accent" />
                                            <span>{t('subtitleScript', { defaultValue: '字幕文稿' })}</span>
                                        </button>
                                    </Tooltip>
                                </div>
                            )}
                        </div>
                    </SplitPane>
                    {(!fullScreen || practiceVisible) && !podcastMode && (
                        <>
                            <SplitHandle
                                data-testid={PLAYER_UI_TESTIDS.playbackSplitHandleInner}
                                onDoubleClick={resetSplitLayout}
                                title={t('layout.resetSplitHint')}
                                aria-label={t('layout.resetSplitHint')}
                                className={cn(
                                    'group relative h-1.5 w-full flex items-center justify-center',
                                    'bg-border/30 hover:bg-accent-bg/40',
                                    'after:hidden transition-colors duration-150 cursor-row-resize z-20'
                                )}
                            >
                                <div className="w-10 h-1 rounded-full bg-secondary/30 group-hover:bg-accent-bg group-hover:w-14 transition-all duration-200" />
                            </SplitHandle>
                            <SplitPane
                                id="inner-subtitle"
                                className="overflow-hidden bg-surface"
                                minSize="0%"
                                defaultSize={`${initialInnerSizes.subtitle}%`}
                            >
                                {practiceVisible ? (
                                    <Suspense fallback={null}>
                                        <PracticePanel />
                                    </Suspense>
                                ) : (
                                    <div className="group/subtitles relative flex h-full w-full flex-col">
                                        <div className="min-h-0 flex-1">
                                            {hasSubTitle ? <MainSubtitle /> : <SubtitleGenerationPanel />}
                                        </div>
                                        <RecapEndedPrompt />
                                        <div
                                            data-testid="learning-toolbar-chrome"
                                            data-cinema-dimmed={cinemaDimmed ? 'true' : 'false'}
                                            className={cn(
                                                'shrink-0 transition-opacity duration-300 motion-reduce:transition-none',
                                                cinemaDimmed
                                                    ? 'opacity-45 hover:opacity-100 focus-within:opacity-100'
                                                    : 'opacity-100',
                                            )}
                                        >
                                            <LearningToolbar
                                                pinned={toolbarPinned}
                                                onTogglePinned={() => setToolbarPinned(!toolbarPinned)}
                                            />
                                        </div>
                                        {!toolbarPinned && (
                                            <div className="absolute bottom-2 right-2 z-20 opacity-0 group-hover/subtitles:opacity-100 transition-opacity duration-200">
                                                <Tooltip content={t('controlBar.showLearningToolbar', { defaultValue: '展开操作栏' })} placement="above">
                                                    <button
                                                        type="button"
                                                        onClick={() => setToolbarPinned(true)}
                                                        className="flex h-7 w-7 items-center justify-center rounded-lg bg-surface/80 hover:bg-surface text-secondary hover:text-primary border border-border/60 shadow-xs backdrop-blur-md transition-all cursor-pointer"
                                                        aria-label={t('controlBar.showLearningToolbar', { defaultValue: '展开操作栏' })}
                                                    >
                                                        <PanelBottomOpen className="w-3.5 h-3.5" />
                                                    </button>
                                                </Tooltip>
                                            </div>
                                        )}
                                    </div>
                                )}
                            </SplitPane>
                        </>
                    )}
                </SplitLayout>

                {/* 播客模式：作为顶层全屏覆盖层呈现，保留底部的 PlaybackStage 与 Panel 结构完整稳定 */}
                {podcastMode && (
                    <Suspense fallback={null}>
                        <PodcastViewer className="absolute inset-0 z-30" />
                    </Suspense>
                )}

                {/* 整句学习页：全窗级双栏精读工作台 */}
                {learningMounted && (
                    <div className={cn('absolute inset-0 z-20', !learningVisible && 'invisible pointer-events-none')}>
                        <Suspense fallback={null}>
                            <LearningPage />
                        </Suspense>
                    </div>
                )}
            </div>
        </SplitPane>
    );

    const subtitlePanel = (
        <SplitPane
            id="subtitle-script"
            key="subtitle-script-panel"
            className={cn(
                'relative overflow-hidden transition-colors duration-300',
                isLeftTranscript ? 'border-r border-border/40' : 'border-l border-border/40',
                learningVisible ? 'bg-surface' : 'bg-body'
            )}
            defaultSize={`${initialOuterSizes.transcript}%`}
        >
            <div className="group/subtitlepanel relative h-full w-full">
                <Subtitle />
                {transcriptSpoilerVeil && (
                    <div className="pointer-events-auto absolute inset-0 z-30 flex flex-col items-center justify-center gap-2 bg-surface/85 backdrop-blur-md transition-opacity duration-150 group-hover/subtitlepanel:opacity-0 group-hover/subtitlepanel:pointer-events-none">
                        <EyeOff className="h-5 w-5 text-secondary" />
                        <p className="px-6 text-center text-sm text-secondary">
                            {t('practice:dictation.spoilerVeilHint', { defaultValue: '听写防剧透保护中 · 鼠标移入或按住 \\ 临时查看原文' })}
                        </p>
                    </div>
                )}
            </div>
        </SplitPane>
    );

    const splitHandle = (
        <SplitHandle
            key="outer-split-handle"
            data-testid={PLAYER_UI_TESTIDS.playbackSplitHandleOuter}
            onDoubleClick={resetSplitLayout}
            title={t('layout.resetSplitHint')}
            aria-label={t('layout.resetSplitHint')}
            className={cn(
                'group relative w-1.5 h-full flex items-center justify-center',
                'bg-border/30 hover:bg-accent-bg/40',
                'after:hidden transition-colors duration-150 cursor-col-resize z-20'
            )}
        >
            <div className="w-1 h-12 rounded-full bg-secondary/30 group-hover:bg-accent-bg group-hover:h-16 transition-all duration-200" />
        </SplitHandle>
    );

    return (
        <div
            ref={rootContainerRef}
            className={containerClass}
            onMouseMove={handlePlaybackPointerActivity}
            onPointerMove={handlePlaybackPointerActivity}
        >
            {/* 媒体错误最小诊断：播放修复链路已删除，本地视频兼容性问题在这里给出明确出口 */}
            {mediaErrorCode !== null && (
                <div className="absolute inset-x-0 top-3 z-30 mx-auto w-fit max-w-[90%] rounded-lg bg-warning/95 px-4 py-2 text-sm font-medium text-media-bg shadow-lg">
                    {t('mediaError.hint', { code: mediaErrorCode })}
                </div>
            )}
            <SplitLayout
                groupRef={outerGroupRef}
                key={`layout-group-${transcriptPosition}`}
                onLayoutChanged={(layout) => {
                    // 全屏不记忆；文稿收起时视频面板会被拉到 100%，不能覆盖用户拖出来的比例。
                    if (fullScreen || !effectiveShowTranscript) {
                        return;
                    }
                    const video = layout['video-stage'];
                    const transcript = layout['subtitle-script'];
                    if (typeof video === 'number' && typeof transcript === 'number') {
                        logger.debug('Outer panel resized', { video, transcript });
                        setSizeOa(video);
                        setSizeOb(transcript);
                        setInitialOuterSizes({ video, transcript });
                    }
                }}
                className={cn(
                    'relative z-10 bg-transparent'
                )}
                orientation="horizontal"
            >
                {isLeftTranscript ? (
                    <>
                        {!fullScreen && effectiveShowTranscript && subtitlePanel}
                        {!fullScreen && effectiveShowTranscript && splitHandle}
                        {videoStagePanel}
                    </>
                ) : (
                    <>
                        {videoStagePanel}
                        {!fullScreen && effectiveShowTranscript && splitHandle}
                        {!fullScreen && effectiveShowTranscript && subtitlePanel}
                    </>
                )}
            </SplitLayout>
        </div>
    );
}

export default PlaybackLayout;
