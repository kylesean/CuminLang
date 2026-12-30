import { useLocation, useNavigate } from 'react-router-dom';
import React from 'react';
import { BookOpenText, Layers, LayoutGrid, Settings, Video } from 'lucide-react';
import { useTranslation as useI18nTranslation } from 'react-i18next';
import { Center } from '@astryxdesign/core/Center';
import { Icon, type IconType } from '@astryxdesign/core/Icon';
import { SideNav, SideNavItem } from '@astryxdesign/core/SideNav';
import { VStack } from '@astryxdesign/core/VStack';
import { usePlaybackSession } from '@/frontend/features/player/playbackSessionStore';
import YoutubeImportSidebarItem from '@/frontend/features/youtube-import/YoutubeImportSidebarItem';
import useLayout from '@/frontend/app/stores/layoutStore';
import { NAV_TESTIDS } from '@/common/constants/qa-testids';
import { fileBrowserApi } from '@/frontend/features/file-browser/fileBrowserApi';
import { BrandLogo } from '@/frontend/components/shared/BrandLogo';

/**
 * 左侧主导航栏属性定义。
 */
export interface SideBarProps {
    /** 是否以紧凑图标模式展示；若未传入则根据全局 sidebarCollapsed 判定。 */
    compact?: boolean;
}

/**
 * 桌面端主导航侧栏：专为沉浸式语言训练定制的场景化 Studio 导航栏。
 *
 * 折叠/展开与播放页显隐切换已全局统一收口至左上角标题栏（TitleBarNavigation），
 * 侧栏自身专注品牌标识与一级模块导航。
 *
 * @param props 组件属性。
 * @returns 侧栏 JSX 元素。
 */
const SideBar: React.FC<SideBarProps> = ({ compact }) => {
    const { t } = useI18nTranslation('nav');
    const navigate = useNavigate();
    const location = useLocation();
    const videoId = usePlaybackSession((s) => s.videoId);
    const sidebarCollapsed = useLayout((s) => s.sidebarCollapsed);

    const isCompact = compact ?? sidebarCollapsed;

    const isHome = location.pathname === '/' || location.pathname === '/home';
    const isPlayer = location.pathname.startsWith('/player');
    const isReader = location.pathname.startsWith('/reader');
    const isVocabulary = location.pathname.startsWith('/vocabulary') || location.pathname.startsWith('/context-studio');
    const isSettings = location.pathname.startsWith('/settings');

    const navigateHome = () => {
        void fileBrowserApi.changeWindowSize('home');
        navigate('/');
    };

    return (
        <SideNav
            style={{ width: isCompact ? 56 : 208, minWidth: 0 }}
            // 侧栏开关已全局统一收口到左上角标题栏，这里禁用 SideNav 自带折叠按钮避免重复控件
            collapsible={{
                isCollapsed: isCompact,
                hasButton: false,
            }}
            header={
                isCompact ? (
                    <Center width="100%" paddingBlock={2}>
                        <button
                            type="button"
                            onClick={navigateHome}
                            className="flex items-center justify-center w-[var(--size-element-md)] h-[var(--size-element-md)] focus:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring rounded-lg cursor-pointer text-primary transition-transform duration-200 hover:scale-105"
                            aria-label={t('appTitle', { defaultValue: 'CuminLang' })}
                        >
                            <BrandLogo variant="mark" size="md" decorative />
                        </button>
                    </Center>
                ) : (
                    <button
                        type="button"
                        onClick={navigateHome}
                        aria-label={t('home', { defaultValue: '首页' })}
                        className="flex flex-col items-center justify-center text-center gap-1.5 px-3 py-2.5 w-full select-none cursor-pointer rounded-xl hover:bg-muted/40 transition-colors duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                    >
                        <BrandLogo variant="lockup" size="md" decorative />
                        <span className="text-metadata text-secondary font-medium tracking-wide truncate max-w-full">
                            {t('appTagline', { defaultValue: '精选英语，反复聆听' })}
                        </span>
                    </button>
                )
            }
        >
            {/* 折叠态 SideNavItem 外层 wrapper 为 w-full 的 flex-col，显式 items-center 让 32px 菜单项与顶部/底部图标共线居中 */}
            <VStack gap={1} width="100%" className={isCompact ? '[&>div]:items-center' : undefined}>
                <SideNavItem
                    data-testid={NAV_TESTIDS.home}
                    label={t('mediaLibrary', { defaultValue: '媒体库' })}
                    href="/"
                    icon={
                        <Icon
                            icon={LayoutGrid as unknown as IconType}
                            size="sm"
                            color={isHome ? 'primary' : 'secondary'}
                        />
                    }
                    isSelected={isHome}
                    // href 由 Astryx 渲染为 Router Link，导航交给链接本身；
                    // 这里只补媒体库窗口尺寸切换，避免与链接各导航一次。
                    onClick={() => {
                        void fileBrowserApi.changeWindowSize('home');
                    }}
                />

                <YoutubeImportSidebarItem compact={isCompact} />

                <SideNavItem
                    data-testid={NAV_TESTIDS.player}
                    label={t('playbackLab')}
                    href={
                        videoId && videoId !== 'undefined'
                            ? `/player/${videoId}`
                            : '/player'
                    }
                    icon={
                        <Icon
                            icon={Video as unknown as IconType}
                            size="sm"
                            color={isPlayer ? 'primary' : 'secondary'}
                        />
                    }
                    isSelected={isPlayer}
                />

                <SideNavItem
                    data-testid={NAV_TESTIDS.reader}
                    label={t('scriptReader', { defaultValue: '精读文稿' })}
                    href={videoId && videoId !== 'undefined' ? `/reader/${videoId}` : '/reader'}
                    icon={
                        <Icon
                            icon={BookOpenText as unknown as IconType}
                            size="sm"
                            color={isReader ? 'primary' : 'secondary'}
                        />
                    }
                    isSelected={isReader}
                />

                <SideNavItem
                    data-testid={NAV_TESTIDS.vocabulary}
                    label={t('vocabularyStudio')}
                    href="/context-studio"
                    icon={
                        <Icon
                            icon={Layers as unknown as IconType}
                            size="sm"
                            color={isVocabulary ? 'primary' : 'secondary'}
                        />
                    }
                    isSelected={isVocabulary}
                />

                <SideNavItem
                    data-testid={NAV_TESTIDS.settings}
                    label={t('settingsCenter')}
                    href="/settings"
                    icon={
                        <Icon
                            icon={Settings as unknown as IconType}
                            size="sm"
                            color={isSettings ? 'primary' : 'secondary'}
                        />
                    }
                    isSelected={isSettings}
                />
            </VStack>
        </SideNav>
    );
};

export default SideBar;
