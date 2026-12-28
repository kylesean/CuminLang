import React, { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import TitleBar from '@/frontend/components/layout/TitleBar/TitleBar';
import useLayout from '@/frontend/app/stores/layoutStore';
import { usePlaybackSession } from '@/frontend/features/player/playbackSessionStore';
import ProjectListCard from '@/frontend/features/file-browser/components/project-list-card';
import ProjectListItem from '@/frontend/features/file-browser/components/project-list-item';
import { Button } from '@astryxdesign/core/Button';
import { Layout, LayoutContent, LayoutHeader, LayoutPanel } from '@astryxdesign/core/Layout';
import { TITLE_BAR_HEIGHT } from '@/frontend/components/layout/TitleBar/titleBarMetrics';
import { HStack } from '@astryxdesign/core/HStack';
import { VStack } from '@astryxdesign/core/VStack';
import { Grid } from '@astryxdesign/core/Grid';
import { Heading } from '@astryxdesign/core/Heading';
import { Text } from '@astryxdesign/core/Text';
import { Center } from '@astryxdesign/core/Center';
import SideBar from '@/frontend/components/layout/SideBar';
import useSWR from 'swr';
import { apiPath } from '@/frontend/lib/swr-util';
import {
    ChevronsDown,
    Clock,
    Headphones,
    Play,
    RotateCcw,
} from 'lucide-react';
import { HomeLoadingSkeleton } from '@/frontend/components/shared/LoadingStates';
import { toast } from 'react-hot-toast';
import FolderSelector, { FolderSelectAction } from '@/frontend/features/file-browser/components/FolderSelector';
import FileSelector, { FileAction } from '@/frontend/features/file-browser/components/FileSelector';
import { getRendererLogger } from '@/frontend/log/simple-logger';
import { fileBrowserApi } from '@/frontend/features/file-browser/fileBrowserApi';
import YoutubeImportButton from '@/frontend/features/youtube-import/YoutubeImportButton';
import { DailyStudySessionCard } from '@/frontend/features/file-browser/components/DailyStudySessionCard';
import YoutubeImportHero from '@/frontend/features/youtube-import/YoutubeImportHero';
import { useTranslation as useI18nTranslation } from 'react-i18next';
import ContentCompassSection from '@/frontend/features/content-compass/ContentCompassSection';
import { contentCompassApi } from '@/frontend/features/content-compass/contentCompassApi';
import type { VideoComprehensionBadgeVO } from '@/common/types/contentCompass';
import { useReviewDockStore } from '@/frontend/features/player/components/learning-toolbar/reviewDockStore';

const logger = getRendererLogger('HomePage');

/**
 * 应用主页：展示最近观看记录、快速文件导入入口与功能导航。
 */
const HomePage = () => {
    const { t: tc } = useI18nTranslation('common');
    const navigate = useNavigate();
    const changeSideBar = useLayout((s) => s.changeSideBar);
    const sidebarCollapsed = useLayout((s) => s.sidebarCollapsed);
    const navigatingRef = React.useRef(false);
    const [openingDemo, setOpeningDemo] = React.useState(false);

    async function handleOpenDemoClip(): Promise<void> {
        if (openingDemo || navigatingRef.current) return;
        setOpeningDemo(true);
        try {
            const result = await fileBrowserApi.openDemoClip();
            await handleClickById(result.videoId);
        } catch (error) {
            logger.warn('failed to open demo clip', {
                error: error instanceof Error ? error.message : String(error),
            });
            toast.error(error instanceof Error ? error.message : tc('openMediaFailed'));
        } finally {
            setOpeningDemo(false);
        }
    }

    async function handleClickById(vId: string) {
        if (navigatingRef.current) return;
        navigatingRef.current = true;
        try {
            await fileBrowserApi.changeWindowSize('player');
            changeSideBar(false);
            navigate(`/player/${vId}`);
        } catch (error) {
            const dockState = useReviewDockStore.getState();
            if (dockState.requestId > dockState.consumedId && dockState.scope?.videoId === vId) {
                dockState.consume(dockState.requestId);
                dockState.clearScope();
            }
            logger.warn('failed to open player', {
                videoId: vId,
                error: error instanceof Error ? error.message : String(error),
            });
            toast.error(error instanceof Error ? error.message : tc('openMediaFailed'));
        } finally {
            navigatingRef.current = false;
        }
    }

    /**
     * 打开聚合目录的列表页。
     *
     * 根列表把同目录视频合成一张「文件夹」卡片；点它必须进入列表页，
     * 否则用户只能播放代表视频，其余视频无从访问。
     *
     * @param folderPath 目录绝对路径。
     */
    function handleOpenFolder(folderPath: string): void {
        if (navigatingRef.current) return;
        navigate(`/folder/${encodeURIComponent(folderPath)}`);
    }

    const {
        data: vpsBasic,
        error: vpsBasicError,
        isLoading: vpsBasicLoading,
        mutate: mutateBasic,
    } = useSWR(
        apiPath('watch-history/list/basic'),
        fileBrowserApi.listBasicWatchHistory,
        { revalidateOnMount: true, dedupingInterval: 0 }
    );
    const [fullHistoryReady, setFullHistoryReady] = React.useState(false);
    const {
        data: vpsFull,
        error: vpsFullError,
        isValidating: vpsFullValidating,
        mutate: mutateFull,
    } = useSWR(
        fullHistoryReady ? apiPath('watch-history/list') : null,
        fileBrowserApi.listWatchHistory,
        {
            revalidateOnMount: true,
            dedupingInterval: 0,
            onError: (error) => {
                logger.warn('failed to load full watch history list', {
                    error: error instanceof Error ? error.message : String(error),
                });
            },
        }
    );
    // 完整列表曾缓存过空数组且本次拉取失败/尚未返回时，保留已就绪的基础列表，避免页面闪回空态
    const useFullHistory = Array.isArray(vpsFull)
        && !vpsFullError
        && !(vpsFull.length === 0 && Array.isArray(vpsBasic) && vpsBasic.length > 0 && vpsFullValidating);
    const vps = useFullHistory
        ? vpsFull
        : Array.isArray(vpsBasic)
            ? vpsBasic
            : Array.isArray(vpsFull)
                ? vpsFull
                : undefined;
    const clear = usePlaybackSession((s) => s.clear);
    const [num, setNum] = React.useState(4);
    // 从第四个开始截取num个
    const rest = vps?.slice(3, num + 3);
    const visibleRecentVideoIds = React.useMemo(
        () => (vps ?? []).slice(0, 3).filter((video) => !video.isFolder).map((video) => video.id),
        [vps],
    );
    const visibleRecentKey = visibleRecentVideoIds.join(',');
    const { data: comprehensionBadges } = useSWR<Record<string, VideoComprehensionBadgeVO>>(
        visibleRecentKey ? ['content-compass/video-comprehension', visibleRecentKey] : null,
        () => (typeof contentCompassApi?.getVideoComprehension === 'function'
            ? contentCompassApi.getVideoComprehension(visibleRecentVideoIds)
            : Promise.resolve<Record<string, VideoComprehensionBadgeVO>>({})),
        {
            revalidateOnFocus: false,
            shouldRetryOnError: false,
        },
    );

    useEffect(() => {
        void fileBrowserApi.changeWindowSize('home').catch((error) => {
            logger.warn('failed to resize home window', {
                error: error instanceof Error ? error.message : String(error),
            });
        });
        clear();
    }, [clear]);

    useEffect(() => {
        let timerId: ReturnType<typeof setTimeout> | null = null;
        let idleId: number | null = null;

        if ('requestIdleCallback' in window) {
            idleId = window.requestIdleCallback(() => {
                setFullHistoryReady(true);
            }, { timeout: 1500 });
        } else {
            timerId = globalThis.setTimeout(() => {
                setFullHistoryReady(true);
            }, 0);
        }

        return () => {
            if (idleId !== null && 'cancelIdleCallback' in window) {
                window.cancelIdleCallback(idleId);
            }
            if (timerId !== null) {
                globalThis.clearTimeout(timerId);
            }
        };
    }, []);

    const isInitialLoading = vps === undefined && !vpsBasicError && vpsBasicLoading;
    const isInitialError = vps === undefined && Boolean(vpsBasicError);
    const hasHistory = Boolean(vps && vps.length > 0);

    return (
        <Layout
            height="fill"
            header={
                <LayoutHeader height={TITLE_BAR_HEIGHT} padding={0} hasDivider={false}>
                    <TitleBar maximizable={false} className="w-full" />
                </LayoutHeader>
            }
            start={
                <LayoutPanel
                    width={sidebarCollapsed ? 56 : 208}
                    padding={0}
                    hasDivider={false}
                    className="h-full overflow-hidden transition-[width] duration-200"
                >
                    <SideBar compact={sidebarCollapsed} />
                </LayoutPanel>
            }
            content={
                <LayoutContent isScrollable padding={6}>
                    {isInitialLoading ? (
                        <HomeLoadingSkeleton />
                    ) : isInitialError ? (
                        <Center height="100%" minHeight={420}>
                            <VStack gap={3} hAlign="center">
                                <Text type="body" color="secondary">
                                    {tc('watchHistoryLoadFailed')}
                                </Text>
                                <Button
                                    variant="secondary"
                                    size="sm"
                                    icon={<RotateCcw className="h-3.5 w-3.5" />}
                                    label={tc('retry')}
                                    onClick={() => {
                                        void mutateBasic();
                                        void mutateFull();
                                    }}
                                />
                            </VStack>
                        </Center>
                    ) : hasHistory ? (
                        <VStack gap={6} width="100%">
                            {/* 顶部操作保持轻量克制，让下方今日学习主线卡片成为首页唯一视觉焦点 */}
                            <VStack gap={4} width="100%">
                                <div className="flex w-full flex-wrap items-center justify-between gap-3 border-b border-border/50 pb-3">
                                    <Text type="supporting" weight="medium" color="secondary">
                                        {tc('quickStartTitle')}
                                    </Text>
                                    <div className="flex flex-wrap items-center gap-2">
                                        <div className="w-36">
                                            <FileSelector
                                                onSelected={FileAction.playerAction2(navigate)}
                                                withMkv
                                            />
                                        </div>
                                        <div className="w-36">
                                            <FolderSelector
                                                onSelected={(files) => FolderSelectAction.defaultAction2((id) => {
                                                    void handleClickById(id);
                                                })(files)}
                                            />
                                        </div>
                                        <YoutubeImportButton />
                                    </div>
                                </div>

                                <DailyStudySessionCard
                                    latestVideo={vps?.[0]}
                                    onOpenVideo={(videoId) => { void handleClickById(videoId); }}
                                    onOpenFolder={handleOpenFolder}
                                />
                            </VStack>

                            {/* 最近观看区 */}
                            <VStack gap={3} width="100%">
                                <HStack vAlign="center" hAlign="between" width="100%">
                                    <HStack vAlign="center" gap={2}>
                                        <Clock className="h-4 w-4 text-secondary" />
                                        <Heading level={3}>
                                            {tc('recentWatch')}
                                        </Heading>
                                    </HStack>
                                    {vps && vps.length > 0 && (
                                        <Button
                                            variant="ghost"
                                            size="sm"
                                            icon={<Play className="h-3.5 w-3.5 fill-current" />}
                                            onClick={() => handleClickById(vps[0].id)}
                                            label={tc('pickUpWhereLeftOff')}
                                        />
                                    )}
                                </HStack>

                                <Grid columns={{ minWidth: 240, max: 4 }} gap={5}>
                                    {vps?.slice(0, 3).map((v) => (
                                        <ProjectListCard
                                            key={v.id}
                                            onSelected={() => (
                                                v.isFolder ? handleOpenFolder(v.basePath) : handleClickById(v.id)
                                            )}
                                            video={v}
                                            comprehensionBadge={comprehensionBadges?.[v.id]}
                                        />
                                    ))}
                                </Grid>
                            </VStack>

                            <ContentCompassSection
                                excludeVideoIds={vps?.slice(0, 3).map((video) => video.id)}
                                onSelected={handleClickById}
                            />

                            {/* 历史记录列表区 */}
                            {rest && rest.length > 0 && (
                                <VStack gap={2} width="100%">
                                    <Heading level={4} color="secondary">
                                        {tc('earlierRecords')}
                                    </Heading>
                                    <VStack gap={1} width="100%">
                                        {rest.map((v) => (
                                            <ProjectListItem
                                                key={v.id}
                                                onSelected={() => (
                                                    v.isFolder ? handleOpenFolder(v.basePath) : handleClickById(v.id)
                                                )}
                                                video={v}
                                            />
                                        ))}
                                    </VStack>
                                </VStack>
                            )}

                            {vps && (num + 3 < vps.length) && (
                                <HStack hAlign="center" width="100%">
                                    <Button
                                        label={tc('loadMore')}
                                        variant="ghost"
                                        size="sm"
                                        icon={<ChevronsDown className="h-3.5 w-3.5" />}
                                        onClick={() => setNum(num + 10)}
                                    />
                                </HStack>
                            )}
                        </VStack>
                    ) : (
                        /* 无播放历史时的专属初始场景：保留学习主线与 YouTube 优先动线，并提供零等待示范片段体验 */
                        <VStack gap={4} width="100%" className="h-full">
                            <DailyStudySessionCard
                                latestVideo={null}
                                onOpenVideo={(videoId) => { void handleClickById(videoId); }}
                                onOpenFolder={handleOpenFolder}
                            />
                            <Center height="100%" minHeight={420}>
                                <VStack gap={4} hAlign="center" width="100%" maxWidth={560}>
                                    <YoutubeImportHero />
                                    <div className="flex w-full flex-wrap items-center justify-between gap-3 rounded-lg border border-border/60 bg-card/75 px-4 py-3">
                                        <div className="flex min-w-0 flex-1 items-start gap-2.5">
                                            <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-accent-muted text-accent">
                                                <Headphones className="h-4 w-4" />
                                            </span>
                                            <div className="min-w-0 space-y-0.5">
                                                <div className="text-sm font-medium text-primary">
                                                    {tc('demoClip.title', { defaultValue: '手头暂无素材？试试内置示范片段' })}
                                                </div>
                                                <p className="text-metadata text-secondary">
                                                    {tc('demoClip.desc', { defaultValue: '纯本地 20 秒双轨示例，直接体验点词查词、原声循环与跟读' })}
                                                </p>
                                            </div>
                                        </div>
                                        <Button
                                            data-testid="home-demo-clip-btn"
                                            variant="secondary"
                                            size="sm"
                                            icon={<Play className="h-3.5 w-3.5" />}
                                            isLoading={openingDemo}
                                            isDisabled={openingDemo}
                                            label={tc('demoClip.tryNow', { defaultValue: '先用示范片段体验（10 秒上手）' })}
                                            onClick={() => { void handleOpenDemoClip(); }}
                                        />
                                    </div>
                                </VStack>
                            </Center>
                        </VStack>
                    )}
                </LayoutContent>
            }
        />
    );
};

export default HomePage;
