import { createRoot } from 'react-dom/client';
import React, { lazy, Suspense, useEffect, useRef } from 'react';
import useSetting from '@/frontend/features/settings/settingsStore';
import { HashRouter, Link as RouterLink, type LinkProps as RouterLinkProps, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { LinkProvider } from '@astryxdesign/core/Link';
import TitleBarLayout from '@/frontend/components/layout/TitleBarLayout';
import AppShellLayout from '@/frontend/components/layout/AppShellLayout';
import { Toaster as HotToaster } from 'react-hot-toast';
import { showNotification } from '@/frontend/components/shared/toasts/notification';

import GlobalShortCut from '@/frontend/components/shared/shortcuts/GlobalShortCut';
import { NavigationHistoryTracker } from '@/frontend/app/hooks/useAppHistoryNavigation';
import { useWordPopoverStore } from '@/frontend/features/player/components/translatable-line/wordPopoverStore';
import Eb from '@/frontend/components/shared/common/Eb';
import { getOnboardingCompletedVersion } from '@/frontend/features/onboarding/onboardingApi';
import { backendClient } from '@/frontend/infrastructure/electron/backendClient';
import { getMigrationFailureDetail } from '@/frontend/features/migration-failure/migrationFailureApi';
import { useTranslation as useI18nTranslation } from 'react-i18next';
import { applyLanguageSetting } from '@/frontend/i18n';
import { PlayerLoadingSkeleton, StartupLoading } from '@/frontend/components/shared/LoadingStates';
import { Theme } from '@astryxdesign/core/theme';
import { AstryxI18nProvider } from '@/frontend/app/components/AstryxI18nProvider';
import type { AppearanceThemeFamily } from '@/common/contracts/appearance-setting-vo';
import {
    DARK_ONLY_THEME_SLUGS,
    THEME_SLUG_BY_FAMILY,
    useAstryxTheme,
    type ThemeSlug,
} from '@/frontend/app/themeLoader';
import { resolveStartupGate, type StartupGate } from '@/frontend/app/lib/startup-gate';
import {
    normalizeMirroredTheme,
    resolveEffectiveThemeMode,
    type MirroredTheme,
} from '@/frontend/app/lib/startup-theme';
import type { MigrationFailureDetail } from '@/common/contracts/migration-failure';
import HomePage from '@/frontend/features/file-browser/HomePage';
import { useDesktopLyricsBridge } from '@/frontend/features/desktop-lyrics/useDesktopLyricsBridge';
import { APP_SHELL_TESTIDS } from '@/common/constants/qa-testids';
import useSystem from '@/frontend/app/stores/systemStore';

const DesktopLyricsPage = lazy(() => import('@/frontend/features/desktop-lyrics/DesktopLyricsPage'));

const FolderPage = lazy(() => import('@/frontend/features/file-browser/FolderPage'));
const WordPopoverHost = lazy(() => import('@/frontend/features/player/components/translatable-line/WordPopoverHost'));
const YoutubeImportDialogHost = lazy(() => import('@/frontend/features/youtube-import/YoutubeImportDialogHost'));
const PlayerPage = lazy(() => import('@/frontend/features/player/PlayerPage'));
const ContextStudioPage = lazy(() => import('@/frontend/features/context-studio/ContextStudioPage'));
const ScriptReaderPage = lazy(() => import('@/frontend/features/script-reader/ScriptReaderPage'));
const SettingLayout = lazy(() => import('@/frontend/features/settings/SettingLayout'));
const ShortcutSetting = lazy(() => import('@/frontend/features/settings/ShortcutSetting'));
const StorageSetting = lazy(() => import('@/frontend/features/settings/StorageSetting'));
const AboutSetting = lazy(() => import('@/frontend/features/settings/AboutSetting'));
const AppearanceSetting = lazy(() => import('@/frontend/features/settings/AppearanceSetting'));
const LearningPlaybackSetting = lazy(() => import('@/frontend/features/settings/LearningPlaybackSetting'));
const ProxySetting = lazy(() => import('@/frontend/features/settings/ProxySetting'));
const MobileAccessSetting = lazy(() => import('@/frontend/features/settings/MobileAccessSetting'));
const YoutubeImportSetting = lazy(() => import('@/frontend/features/settings/YoutubeImportSetting'));
const ServiceResourceSetting = lazy(() => import('@/frontend/features/settings/ServiceResourceSetting'));
const OnboardingView = lazy(() => import('@/frontend/features/onboarding/OnboardingView'));
const MigrationFailureGate = lazy(() => import('@/frontend/features/migration-failure/MigrationFailureGate'));

const UPDATE_CHECK_DELAY_MS = 6000;
const UPDATE_TOAST_ID = 'update-available';
const WORD_LOOKUP_ROUTE_PATTERN = /^\/(player|reader|script-reader)(?:\/|$)/;

/**
 * 仅在进入查词相关路由或显式打开查词浮层后才挂载 WordPopoverHost，
 * 避免把 Floating UI、词典流与播放器 store 拉进首页首屏包；
 * 首次激活后保持挂载，确保后续查词与划词交互无懒加载闪断。
 */
const LazyWordPopoverHost = () => {
    const { pathname } = useLocation();
    const open = useWordPopoverStore((s) => s.open);
    const shouldActivate = open || WORD_LOOKUP_ROUTE_PATTERN.test(pathname);
    const [activated, setActivated] = React.useState(shouldActivate);

    if (shouldActivate && !activated) {
        setActivated(true);
    }

    if (!activated) {
        return null;
    }

    return (
        <Suspense fallback={null}>
            <WordPopoverHost />
        </Suspense>
    );
};

/**
 * 将 Astryx LinkProvider 期望的 href/className/children 等属性桥接到 React Router 的 Link。
 * 针对外部链接（http/https/mailto 等）自动回退为原生 a 标签。
 */
const RouterLinkAdapter = React.forwardRef<HTMLAnchorElement, { href?: string; to?: string } & Omit<RouterLinkProps, 'to'>>(
    ({ href, to, children, ...props }, ref) => {
        const dest = to ?? href;
        if (dest && (/^https?:\/\/|^mailto:|^tel:/.test(dest) || props.target === '_blank')) {
            return (
                <a ref={ref} href={dest} {...props}>
                    {children}
                </a>
            );
        }
        return (
            <RouterLink ref={ref} to={dest ?? '#'} {...props}>
                {children}
            </RouterLink>
        );
    }
);
RouterLinkAdapter.displayName = 'RouterLinkAdapter';

const resolveCssColorToHex = (raw: string, options?: { requireOpaque?: boolean }): string | null => {
    const trimmed = raw.trim();
    if (!trimmed || trimmed === 'transparent') {
        return null;
    }
    if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) {
        return trimmed.toLowerCase();
    }
    const rgb = /^rgba?\(\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)(?:\s*,\s*(\d+(?:\.\d+)?))?\s*\)$/.exec(trimmed);
    if (rgb) {
        const alpha = rgb[4] !== undefined ? Number(rgb[4]) : 1;
        if (alpha === 0 || (options?.requireOpaque && alpha < 0.99)) {
            return null;
        }
        const toHex = (value: string) => Math.max(0, Math.min(255, Math.round(Number(value)))).toString(16).padStart(2, '0');
        return `#${toHex(rgb[1])}${toHex(rgb[2])}${toHex(rgb[3])}`;
    }
    if (typeof document === 'undefined') {
        return null;
    }
    const canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
        return null;
    }
    ctx.fillStyle = trimmed;
    ctx.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
    if (a === 0 || (options?.requireOpaque && a < 255)) {
        return null;
    }
    const toHex = (value: number) => value.toString(16).padStart(2, '0');
    return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
};

/**
 * CuminLang 桌面端根组件，负责启动门槛判定、主题语言同步及全局路由。
 */
export const App = () => {
    const isWindows = useSystem((s) => s.isWindows);
    const { t } = useI18nTranslation('toast');
    const tRef = useRef(t);
    useEffect(() => {
        tRef.current = t;
    }, [t]);
    const settingsInit = useSetting((s) => s.init);
    const theme = useSetting((s) => s.values.get('appearance.theme'));
    const themeFamily = useSetting((s) => s.values.get('appearance.themeFamily')) || 'neutral';
    // 保留 index.html 首帧内联镜像应用的明暗，防止运行时设置尚未水合前被覆盖回浅色或被 Theme 剥离
    const [preInitMirrorTheme] = React.useState<MirroredTheme | null>(() => (
        typeof document === 'undefined' ? null : normalizeMirroredTheme(document.documentElement.dataset.theme)
    ));
    // 主题家族由后端枚举校验过；未识别时优雅回退 dp-neutral，杜绝渲染期抛错导致白屏死锁
    const themeSlug: ThemeSlug = THEME_SLUG_BY_FAMILY[themeFamily as AppearanceThemeFamily] ?? 'dp-neutral';
    // 深色专用主题（如 Gothic）无视保存的浅色/跟随系统设置，强制 dark
    const isDarkOnlyTheme = themeSlug !== undefined && DARK_ONLY_THEME_SLUGS.has(themeSlug);
    const languageSetting = useSetting((s) => s.values.get('i18n.language'));
    const isDesktopLyricsRoute = typeof window !== 'undefined'
        && window.location.hash.startsWith('#/desktop-lyrics');
    /** 当前生效的启动门槛；null 表示两个门槛都还没读出结果。 */
    const [gate, setGate] = React.useState<StartupGate<MigrationFailureDetail> | null>(null);

    useDesktopLyricsBridge(!isDesktopLyricsRoute);

    // 两个门槛并行读取、统一裁决，避免各自为政时互相覆盖；
    // 单次读取失败按「该门槛不拦截」处理，否则一次 IPC 异常就会把用户永久锁在启动页。
    useEffect(() => {
        if (isDesktopLyricsRoute) {
            return;
        }
        let cancelled = false;
        (async () => {
            const [failure, completedVersion] = await Promise.all([
                getMigrationFailureDetail().catch(() => null),
                getOnboardingCompletedVersion().catch(() => null),
            ]);
            if (cancelled) {
                return;
            }
            setGate(resolveStartupGate(failure, completedVersion));
        })();
        return () => {
            cancelled = true;
        };
    }, [isDesktopLyricsRoute]);

    // 同步外观主题到 html 根节点：支持 light、dark 及跟随系统（system）
    useEffect(() => {
        if (isDesktopLyricsRoute) {
            return;
        }
        document.documentElement.dataset.testid = APP_SHELL_TESTIDS.root;
        // 运行时设置尚在 IPC 水合中：保留 index.html 首屏镜像已套用的明暗，
        // 避免尚未拿到配置时先把 dark 覆写成 light 并在 localStorage 中污染镜像。
        if (!settingsInit) {
            return;
        }
        const rawTheme = isDarkOnlyTheme ? 'dark' : theme || 'light';
        const resolveEffectiveTheme = (): 'dark' | 'light' => {
            if (rawTheme === 'dark') return 'dark';
            if (rawTheme === 'light') return 'light';
            return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
        };

        const applyTheme = () => {
            const effective = resolveEffectiveTheme();
            document.documentElement.classList.remove('dark', 'light');
            document.documentElement.classList.add(effective);
            document.documentElement.dataset.theme = effective;
            // 写入首帧镜像：index.html 的内联脚本在 React 挂载前读它防主题闪白。
            // 键名与 index.html 一致，改动必须两处同步。
            try {
                localStorage.setItem('cuminlang.theme', effective);
            } catch {
                // 隐私模式写入失败可忽略：下次启动退回无镜像的默认浅色。
            }
        };

        applyTheme();

        if (rawTheme === 'system') {
            const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
            const listener = () => applyTheme();
            mediaQuery.addEventListener('change', listener);
            return () => {
                mediaQuery.removeEventListener('change', listener);
            };
        }
    }, [theme, isDarkOnlyTheme, settingsInit, isDesktopLyricsRoute]);

    useEffect(() => {
        applyLanguageSetting(languageSetting).catch(() => undefined);
    }, [languageSetting]);

    useEffect(() => {
        if (isDesktopLyricsRoute) {
            return;
        }
        const timer = window.setTimeout(() => {
            (async () => {
                const result = await backendClient.call('system/check-update', { mode: 'toast' });
                if (result.status !== 'ok' || result.releases.length === 0 || !result.shouldNotify) {
                    return;
                }
                const latest = result.releases[0];
                const translate = tRef.current;
                const versionTitle = translate('updateAvailableTitle', { version: latest.version });
                showNotification({
                    id: UPDATE_TOAST_ID,
                    duration: 8000,
                    message: versionTitle,
                    action: {
                        label: translate('updateAvailableAction'),
                        onClick: () => {
                            void backendClient.call('system/open-url', latest.url).catch((error) => {
                                showNotification({
                                    variant: 'error',
                                    message: error instanceof Error ? error.message : String(error),
                                });
                            });
                        },
                    },
                });
            })().catch(() => {
                // 启动自动检查更新失败时静默跳过
            });
        }, UPDATE_CHECK_DELAY_MS);

        return () => window.clearTimeout(timer);
    }, [isDesktopLyricsRoute]);

    const effectiveThemeMode = resolveEffectiveThemeMode({
        settingsInit,
        mirroredTheme: preInitMirrorTheme,
        theme,
        isDarkOnlyTheme,
    });
    const activeTheme = useAstryxTheme(themeSlug);

    // 同步当前 Astryx 主题真实渲染的标题栏底色与文字色到 Windows 原生 titleBarOverlay，
    // 既保证 7 套主题明暗切换及系统深浅色变更后右上角控制按钮配色一致，又避免透明色在 DWM 悬停时出现渲染伪影。
    useEffect(() => {
        if (!isWindows || isDesktopLyricsRoute) {
            return;
        }
        let frameId = 0;
        const scheduleSync = () => {
            window.cancelAnimationFrame(frameId);
            frameId = window.requestAnimationFrame(() => {
                const isDark = document.documentElement.classList.contains('dark');
                const headerEl = document.querySelector<HTMLElement>(
                    `[data-testid="${APP_SHELL_TESTIDS.titleBarHeader}"], header`,
                );
                const color = (headerEl && resolveCssColorToHex(getComputedStyle(headerEl).backgroundColor, { requireOpaque: true }))
                    ?? resolveCssColorToHex(getComputedStyle(document.body).backgroundColor, { requireOpaque: true })
                    ?? resolveCssColorToHex(getComputedStyle(document.documentElement).backgroundColor, { requireOpaque: true })
                    ?? (isDark ? '#18181b' : '#ffffff');
                const symbolColor = (headerEl && resolveCssColorToHex(getComputedStyle(headerEl).color))
                    ?? resolveCssColorToHex(getComputedStyle(document.body).color)
                    ?? (isDark ? '#f4f4f5' : '#18181b');
                void backendClient.call('system/title-bar-overlay', { color, symbolColor }).catch(() => undefined);
            });
        };

        scheduleSync();

        if (!isDarkOnlyTheme && theme === 'system') {
            const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
            mediaQuery.addEventListener('change', scheduleSync);
            return () => {
                mediaQuery.removeEventListener('change', scheduleSync);
                window.cancelAnimationFrame(frameId);
            };
        }

        return () => window.cancelAnimationFrame(frameId);
    }, [isWindows, isDesktopLyricsRoute, effectiveThemeMode, theme, isDarkOnlyTheme, themeSlug, activeTheme, gate?.kind]);

    if (isDesktopLyricsRoute) {
        return (
            <Theme theme={activeTheme} mode={effectiveThemeMode}>
                <AstryxI18nProvider>
                    <Suspense fallback={null}>
                        <DesktopLyricsPage />
                    </Suspense>
                </AstryxI18nProvider>
            </Theme>
        );
    }

    return (
        <Theme theme={activeTheme} mode={effectiveThemeMode}>
            <AstryxI18nProvider>
                <div className="w-full h-screen text-primary overflow-hidden select-none font-sans">
                {gate?.kind === 'migration-failure' && (
                    <Suspense fallback={<StartupLoading />}>
                        <MigrationFailureGate failure={gate.failure} />
                    </Suspense>
                )}
                {gate?.kind === 'onboarding' && (
                    <Suspense fallback={<StartupLoading />}>
                        <OnboardingView onCompleted={() => setGate({ kind: 'main' })} />
                    </Suspense>
                )}
                {gate?.kind === 'main' && (
                    <HashRouter>
                        <NavigationHistoryTracker />
                        <LinkProvider component={RouterLinkAdapter}>
                            <Suspense fallback={<StartupLoading />}>
                                <Routes>
                            <Route path="/" element={<Eb key="home-root"><HomePage /></Eb>} />
                            <Route path="home" element={<Eb key="home"><HomePage /></Eb>} />
                            {/* 文件夹路径作为单个编码段传入，避免 Windows 反斜杠与空格被路由拆段 */}
                            <Route
                                path="folder/:folderPath"
                                element={<Eb key="folder"><FolderPage /></Eb>}
                            />
                            <Route element={<TitleBarLayout />}>
                                {/* 用 splat 承接 /learn 子路径：同一 Route 命中，切到学习视图时页面组件不重挂载 */}
                                <Route
                                    path="player/:videoId/*"
                                    element={(
                                        <Suspense fallback={<PlayerLoadingSkeleton />}>
                                            <Eb key="player-video"><PlayerPage /></Eb>
                                        </Suspense>
                                    )}
                                />
                                <Route
                                    path="player/*"
                                    element={(
                                        <Suspense fallback={<PlayerLoadingSkeleton />}>
                                            <Eb key="player"><PlayerPage /></Eb>
                                        </Suspense>
                                    )}
                                />
                                <Route path="*" element={<AppShellLayout />}>
                                    <Route
                                        path="reader"
                                        element={<Eb key="reader"><ScriptReaderPage /></Eb>}
                                    />
                                    <Route
                                        path="reader/:videoId"
                                        element={<Eb key="reader-video"><ScriptReaderPage /></Eb>}
                                    />
                                    <Route
                                        path="vocabulary"
                                        element={<Navigate to="/context-studio" replace />}
                                    />
                                    <Route
                                        path="context-studio"
                                        element={<Eb key="context-studio"><ContextStudioPage /></Eb>}
                                    />
                                    <Route path="about" element={<Navigate to="/settings/about" replace />} />
                                    <Route
                                        path="settings"
                                        element={<SettingLayout />}
                                    >
                                        <Route
                                            index
                                            element={<Navigate to="appearance" replace />}
                                        />
                                        <Route
                                            path="*"
                                            element={<Navigate to="/settings/appearance" replace />}
                                        />
                                        <Route
                                            path="shortcut"
                                            element={<Eb key="shortcut"><ShortcutSetting /></Eb>}
                                        />
                                        <Route
                                            path="resources"
                                            element={<Eb key="resources"><ServiceResourceSetting /></Eb>}
                                        />
                                        <Route
                                            path="storage"
                                            element={<Eb key="storage"><StorageSetting /></Eb>}
                                        />
                                        <Route
                                            path="update"
                                            element={<Navigate to="/settings/about" replace />}
                                        />
                                        <Route
                                            path="about"
                                            element={<Eb key="about"><AboutSetting /></Eb>}
                                        />
                                        <Route
                                            path="appearance"
                                            element={<Eb key="appearance"><AppearanceSetting /></Eb>}
                                        />
                                        <Route
                                            path="learning"
                                            element={<Eb key="learning"><LearningPlaybackSetting /></Eb>}
                                        />
                                        <Route
                                            path="proxy"
                                            element={<Eb key="proxy"><ProxySetting /></Eb>}
                                        />
                                        <Route
                                            path="mobile"
                                            element={<Eb key="mobile"><MobileAccessSetting /></Eb>}
                                        />
                                        <Route
                                            path="import"
                                            element={<Eb key="import"><YoutubeImportSetting /></Eb>}
                                        />
                                    </Route>
                                    <Route path="*" element={<Navigate to="/" replace />} />
                                </Route>
                            </Route>
                                </Routes>
                            </Suspense>
                        <Suspense fallback={null}>
                            <YoutubeImportDialogHost />
                        </Suspense>
                        <LazyWordPopoverHost />
                    </LinkProvider>
                </HashRouter>
                )}
                {gate === null && <StartupLoading />}
            </div>
            <HotToaster
                position="top-center"
                toastOptions={{
                    // 只用 token 类：react-hot-toast 会挂到 body 下，内联主题变量值会绕过 Astryx 主题切换
                    className: 'border border-border/80 bg-body/95 text-primary shadow-lg backdrop-blur-md text-sm font-medium rounded-lg',
                }}
            />
            {gate?.kind === 'main' && <GlobalShortCut />}
            </AstryxI18nProvider>
        </Theme>
    );
};

/**
 * 将 React 应用挂载到 renderer 页面根节点。
 *
 * @throws 页面缺少 root 节点时抛出错误，避免应用在不完整的 HTML 中静默启动。
 */
export function mountApp(): void {
    const rootElement = document.getElementById('root');
    if (!rootElement) {
        throw new Error('Root element not found');
    }
    const root = createRoot(rootElement);
    root.render(<Eb key="app-root"><App /></Eb>);
}
