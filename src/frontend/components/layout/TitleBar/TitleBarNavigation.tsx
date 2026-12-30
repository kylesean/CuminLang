import React from 'react';
import { useInRouterContext, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, ArrowRight, PanelLeft } from 'lucide-react';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import useLayout, { resolveWorkspaceSidebarState } from '@/frontend/app/stores/layoutStore';
import useSystem from '@/frontend/app/stores/systemStore';
import { useAppHistoryNavigation } from '@/frontend/app/hooks/useAppHistoryNavigation';
import { swrApiMutate } from '@/frontend/lib/swr-util';
import { cn } from '@/frontend/lib/utils';
import { APP_SHELL_TESTIDS } from '@/common/constants/qa-testids';

// 标题栏属于固定 32px 系统级 chrome，尺寸必须锁死像素值，避免 Astryx 高间距主题（Matcha/Y2K）将其放大裁切
const CHROME_ICON_BUTTON_CLASS = cn(
    'inline-flex items-center justify-center w-[26px] h-[24px] rounded-md select-none transition-colors',
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring',
);

const InnerNavigation: React.FC = () => {
    const location = useLocation();
    const { t: tNav } = useTranslation('nav');
    const { t: tPlayer } = useTranslation('player');
    const isMac = useSystem((s) => s.isMac);
    const screenWidth = useLayout((s) => s.width);
    const showSideBar = useLayout((s) => s.showSideBar);
    const changeSideBar = useLayout((s) => s.changeSideBar);
    const sidebarCollapsed = useLayout((s) => s.sidebarCollapsed);
    const toggleSidebarCollapsed = useLayout((s) => s.toggleSidebarCollapsed);
    const settingsSidebarExpandedPath = useLayout((s) => s.settingsSidebarExpandedPath);
    const toggleSettingsSidebarExpanded = useLayout((s) => s.toggleSettingsSidebarExpanded);

    const {
        canGoBack,
        canGoForward,
        isPlayer,
        backTooltip,
        forwardTooltip,
        goBack,
        goForward,
    } = useAppHistoryNavigation();

    const workspaceSidebar = resolveWorkspaceSidebarState({
        pathname: location.pathname,
        width: screenWidth,
        sidebarCollapsed,
        settingsSidebarExpandedPath,
    });

    const sidebarDisabled = !isPlayer && workspaceSidebar.collapseDisabled;
    const sidebarExpanded = isPlayer ? showSideBar : !workspaceSidebar.compact;

    const sidebarLabel = isPlayer
        ? showSideBar
            ? tPlayer('controlButton.closePanel', { defaultValue: '收起侧栏' })
            : tPlayer('controlButton.openPanel', { defaultValue: '展开侧栏' })
        : workspaceSidebar.compact
            ? tNav('expandSidebar', { defaultValue: '展开导航栏' })
            : tNav('collapseSidebar', { defaultValue: '收起导航栏' });

    const sidebarTooltip = sidebarDisabled
        ? tNav('sidebarFixedCompact', { defaultValue: '窗口较窄时固定为图标导航' })
        : sidebarLabel;

    const handleToggleSidebar = async () => {
        if (sidebarDisabled) {
            return;
        }
        if (isPlayer) {
            const { default: useSubtitleScroll } = await import(
                '@/frontend/features/player/hooks/useSubtitleScroll'
            );
            useSubtitleScroll.getState().pauseMeasurement();
            await swrApiMutate('watch-history/list');
            changeSideBar(!showSideBar);
            return;
        }
        if (workspaceSidebar.isSettings) {
            toggleSettingsSidebarExpanded(location.pathname);
            return;
        }
        toggleSidebarCollapsed();
    };

    const backEnabled = canGoBack || isPlayer;
    const backShortcut = isMac ? '⌘[' : 'Alt+←';
    const forwardShortcut = isMac ? '⌘]' : 'Alt+→';

    return (
        <div className="no-drag flex items-center h-full shrink-0">
            {/* 布局控制：侧栏开关固定在最左，与下方侧栏物理位置垂直对齐，跨页面零跳变 */}
            <Tooltip content={sidebarTooltip} placement="below">
                <button
                    type="button"
                    data-testid={APP_SHELL_TESTIDS.titleBarSidebarToggle}
                    disabled={sidebarDisabled}
                    aria-pressed={sidebarExpanded}
                    aria-label={sidebarLabel}
                    onClick={() => { void handleToggleSidebar(); }}
                    className={cn(
                        CHROME_ICON_BUTTON_CLASS,
                        sidebarDisabled
                            ? 'text-secondary/35 cursor-default'
                            : isPlayer && showSideBar
                                ? 'text-accent bg-accent-bg/15 hover:bg-accent-bg/25 cursor-pointer'
                                : 'text-secondary/80 hover:text-primary hover:bg-muted/70 active:bg-muted cursor-pointer',
                    )}
                >
                    <PanelLeft className="w-[14px] h-[14px]" />
                </button>
            </Tooltip>

            <div className="w-px h-[12px] bg-border/60 mx-[6px] shrink-0" aria-hidden="true" />

            {/* 历史导航：后退/前进始终成对常驻（不可用时置灰占位），杜绝动态显隐引发的控件横向跳动 */}
            <div className="flex items-center gap-[2px] shrink-0">
                <Tooltip content={`${backTooltip} (${backShortcut})`} placement="below">
                    <button
                        type="button"
                        data-testid={APP_SHELL_TESTIDS.titleBarBack}
                        disabled={!backEnabled}
                        onClick={goBack}
                        className={cn(
                            CHROME_ICON_BUTTON_CLASS,
                            backEnabled
                                ? 'text-secondary/80 hover:text-primary hover:bg-muted/70 active:bg-muted cursor-pointer'
                                : 'text-secondary/35 cursor-default',
                        )}
                        aria-label={backTooltip}
                    >
                        <ArrowLeft className="w-[14px] h-[14px]" />
                    </button>
                </Tooltip>

                <Tooltip content={`${forwardTooltip} (${forwardShortcut})`} placement="below">
                    <button
                        type="button"
                        data-testid={APP_SHELL_TESTIDS.titleBarForward}
                        disabled={!canGoForward}
                        onClick={goForward}
                        className={cn(
                            CHROME_ICON_BUTTON_CLASS,
                            canGoForward
                                ? 'text-secondary/80 hover:text-primary hover:bg-muted/70 active:bg-muted cursor-pointer'
                                : 'text-secondary/35 cursor-default',
                        )}
                        aria-label={forwardTooltip}
                    >
                        <ArrowRight className="w-[14px] h-[14px]" />
                    </button>
                </Tooltip>
            </div>
        </div>
    );
};

/**
 * 桌面端统一标题栏导航控制组。
 *
 * 遵循现代桌面应用（Linear / Notion / Obsidian / WinUI 3）顶栏规范：
 * - 最左为全局统一的侧栏开关（播放页控制显隐，其余工作区控制展开/紧凑图标轨）；
 * - 经细竖分隔线隔开后，为成对常驻的后退/前进历史导航按钮（带平台快捷键提示）；
 * - 在非 Router 启动门槛环境下安全静默，不引发 context 异常。
 */
export const TitleBarNavigation: React.FC = () => {
    const inRouter = useInRouterContext();
    if (!inRouter) {
        return null;
    }
    return <InnerNavigation />;
};

export default TitleBarNavigation;
