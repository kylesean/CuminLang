import { create } from 'zustand';
import { subscribeWithSelector } from 'zustand/middleware';
import { backendClient } from '@/frontend/infrastructure/electron/backendClient';

const api = backendClient;

/** 窗口分级断点标识。 */
export type ScreenSize = 'sm' | 'md' | 'lg' | 'xl' | '2xl';

const SCREEN_SIZES: ScreenSize[] = ['sm', 'md', 'lg', 'xl', '2xl'];

/** 全局布局状态。 */
export type UseLayoutState = {
    /** 播放页右侧字幕面板与导航栏是否展开。 */
    showSideBar: boolean;
    /** 顶部标题栏预留高度（像素）。 */
    /** 当前视口宽度分级。 */
    width: ScreenSize;
    /** 当前视口高度分级。 */
    height: ScreenSize;
    /** 是否处于全屏模式。 */
    fullScreen: boolean;
    /** 是否处于纯播客无画面模式。 */
    podcastMode: boolean;
    /** 是否正在整句对话学习面板中交互。 */
    chatting: boolean;
    /** 主侧边栏是否处于收起为紧凑图标轨的状态。 */
    sidebarCollapsed: boolean;
    /** 记录用户在当前设置子路由主动展开主侧栏的路径；离开该设置页后自然回落紧凑图标轨。 */
    settingsSidebarExpandedPath: string | null;
    /** 播放页字幕文稿流面板是否显示。 */
    showTranscript: boolean;
    /** 播放页字幕文稿流显示模式：'sentence'（单句精析）或 'article'（连贯讲稿）。 */
    transcriptViewMode: 'sentence' | 'article';
    /** 播客模式下是否显式展开字幕文稿侧栏（默认收起，保持纯音频全宽沉浸视图）。 */
    podcastTranscriptVisible: boolean;
};

/** 全局布局状态修改动作。 */
export type UseLayoutActions = {
    /** 切换侧边栏显示状态。 */
    changeSideBar: (show: boolean) => void;
    /** 切换字幕文稿流显示状态。 */
    setTranscriptVisible: (visible: boolean) => void;
    /** 反转字幕文稿流显示状态。 */
    toggleTranscript: () => void;
    /** 设置播客模式下字幕文稿侧栏的显示状态。 */
    setPodcastTranscriptVisible: (visible: boolean) => void;
    /** 切换播客模式下字幕文稿侧栏的显示状态。 */
    togglePodcastTranscript: () => void;
    /** 设置字幕文稿流显示模式。 */
    setTranscriptViewMode: (mode: 'sentence' | 'article') => void;
    /** 切换字幕文稿流显示模式。 */
    toggleTranscriptViewMode: () => void;
    /** 切换全屏状态。 */
    changeFullScreen: (full: boolean) => void;
    /** 只同步窗口真实全屏状态，不再反向请求窗口（供 main 进程推送使用）。 */
    syncFullScreenFromWindow: (full: boolean) => void;
    /** 设置纯播客模式开关。 */
    setPodcastMode: (mode: boolean) => void;
    /** 更新对话学习输入激活态。 */
    changeChatting: (chatting: boolean) => void;
    /** 设置主侧边栏紧凑状态。 */
    setSidebarCollapsed: (collapsed: boolean) => void;
    /** 切换主侧边栏紧凑状态。 */
    toggleSidebarCollapsed: () => void;
    /** 切换指定设置路由下的主侧栏临时展开态。 */
    toggleSettingsSidebarExpanded: (pathname: string) => void;
};

const SIDEBAR_COLLAPSED_STORAGE_KEY = 'cuminlang.sidebar_collapsed';
const TRANSCRIPT_VISIBLE_STORAGE_KEY = 'cuminlang.transcript_visible';
const PODCAST_TRANSCRIPT_VISIBLE_STORAGE_KEY = 'cuminlang.podcast_transcript_visible';
const TRANSCRIPT_VIEW_MODE_STORAGE_KEY = 'cuminlang.transcript_view_mode';

const readStorageBoolean = (key: string, fallback: boolean): boolean => {
    if (typeof window === 'undefined') return fallback;
    try {
        const stored = localStorage.getItem(key);
        if (stored !== null) {
            return stored === 'true';
        }
    } catch {
        // 忽略存储访问异常
    }
    return fallback;
};

const writeStorageValue = (key: string, value: string): void => {
    try {
        localStorage.setItem(key, value);
    } catch {
        // 忽略存储访问异常
    }
};

const readInitialTranscriptViewMode = (): 'sentence' | 'article' => {
    if (typeof window === 'undefined') return 'sentence';
    try {
        const stored = localStorage.getItem(TRANSCRIPT_VIEW_MODE_STORAGE_KEY);
        if (stored === 'sentence' || stored === 'article') {
            return stored;
        }
    } catch {
        // 忽略存储访问异常
    }
    return 'sentence';
};

/**
 * 管理全局布局状态，包括侧边栏、窗口分级尺寸、全屏和播客模式。
 */
const useLayout = create<UseLayoutState & UseLayoutActions>()(
    subscribeWithSelector((set) => ({
        showSideBar: true,
        sidebarCollapsed: readStorageBoolean(SIDEBAR_COLLAPSED_STORAGE_KEY, false),
        settingsSidebarExpandedPath: null,
        showTranscript: readStorageBoolean(TRANSCRIPT_VISIBLE_STORAGE_KEY, true),
        podcastTranscriptVisible: readStorageBoolean(PODCAST_TRANSCRIPT_VISIBLE_STORAGE_KEY, false),
        transcriptViewMode: readInitialTranscriptViewMode(),
        chatting: false,
        width: '2xl',
        height: '2xl',
        fullScreen: false,
        changeSideBar: (show: boolean) => {
            set({ showSideBar: show });
        },
        setTranscriptVisible: (visible: boolean) => {
            writeStorageValue(TRANSCRIPT_VISIBLE_STORAGE_KEY, String(visible));
            set({ showTranscript: visible });
        },
        toggleTranscript: () => {
            set((state) => {
                const next = !state.showTranscript;
                writeStorageValue(TRANSCRIPT_VISIBLE_STORAGE_KEY, String(next));
                return { showTranscript: next };
            });
        },
        setPodcastTranscriptVisible: (visible: boolean) => {
            writeStorageValue(PODCAST_TRANSCRIPT_VISIBLE_STORAGE_KEY, String(visible));
            set({ podcastTranscriptVisible: visible });
        },
        togglePodcastTranscript: () => {
            set((state) => {
                const next = !state.podcastTranscriptVisible;
                writeStorageValue(PODCAST_TRANSCRIPT_VISIBLE_STORAGE_KEY, String(next));
                return { podcastTranscriptVisible: next };
            });
        },
        setTranscriptViewMode: (mode: 'sentence' | 'article') => {
            writeStorageValue(TRANSCRIPT_VIEW_MODE_STORAGE_KEY, mode);
            set({ transcriptViewMode: mode });
        },
        toggleTranscriptViewMode: () => {
            set((state) => {
                const next = state.transcriptViewMode === 'sentence' ? 'article' : 'sentence';
                writeStorageValue(TRANSCRIPT_VIEW_MODE_STORAGE_KEY, next);
                return { transcriptViewMode: next };
            });
        },
        setSidebarCollapsed: (collapsed: boolean) => {
            writeStorageValue(SIDEBAR_COLLAPSED_STORAGE_KEY, String(collapsed));
            set({ sidebarCollapsed: collapsed });
        },
        toggleSidebarCollapsed: () => {
            set((state) => {
                const next = !state.sidebarCollapsed;
                writeStorageValue(SIDEBAR_COLLAPSED_STORAGE_KEY, String(next));
                return { sidebarCollapsed: next };
            });
        },
        toggleSettingsSidebarExpanded: (pathname: string) => {
            set((state) => ({
                settingsSidebarExpandedPath: state.settingsSidebarExpandedPath === pathname ? null : pathname,
            }));
        },
        changeFullScreen: (full: boolean) => {
            // 重复设置同一个值不碰窗口：播客模式等流程会顺手调用 changeFullScreen(false)
            if (useLayout.getState().fullScreen === full) {
                return;
            }
            set({ fullScreen: full });
            // 应用内全屏必须同时把系统窗口切成全屏：只隐藏两侧面板的话，
            // 窗口仍带着任务栏/标题栏的高度，16:9 视频左右会留出灰边
            void api.call('system/window-size/change', full ? 'fullscreen' : 'player');
        },
        syncFullScreenFromWindow: (full: boolean) => {
            set({ fullScreen: full });
        },
        podcastMode: false,
        setPodcastMode: (mode: boolean) => {
            set({ podcastMode: mode });
        },
        changeChatting: (chatting: boolean) => {
            set({ chatting });
        },
    })),
);

/**
 * 根据当前视口尺寸刷新响应式断点分级。
 */
const updateSize = () => {
    const width = window.innerWidth;
    const height = window.innerHeight;
    let w: ScreenSize = '2xl';
    let h: ScreenSize = '2xl';
    if (width < 640) {
        w = 'sm';
    } else if (width < 768) {
        w = 'md';
    } else if (width < 1024) {
        w = 'lg';
    } else if (width < 1280) {
        w = 'xl';
    }
    if (height < 500) {
        h = 'sm';
    } else if (height < 600) {
        h = 'md';
    } else if (height < 700) {
        h = 'lg';
    } else if (height < 800) {
        h = 'xl';
    }

    useLayout.setState({ width: w, height: h });
};

/**
 * 判断当前宽度分级是否达到目标断点。
 *
 * @param screen 当前屏幕宽度分级。
 * @param condition 目标最小分级。
 * @returns 当前分级大于等于目标分级时返回 true。
 */
export const cpW = (screen: ScreenSize, condition: ScreenSize): boolean => {
    return SCREEN_SIZES.indexOf(condition) <= SCREEN_SIZES.indexOf(screen);
};

/**
 * 判断当前高度分级是否达到目标断点。
 *
 * @param screen 当前屏幕高度分级。
 * @param condition 目标最小分级。
 * @returns 当前分级大于等于目标分级时返回 true。
 */
export const cpH = (screen: ScreenSize, condition: ScreenSize): boolean => {
    return SCREEN_SIZES.indexOf(condition) <= SCREEN_SIZES.indexOf(screen);
};

/**
 * 统一计算非播放页（首页/文件夹/工作区/设置中心）主侧栏的紧凑态与禁用态，
 * 供标题栏统一侧栏开关与 AppShellLayout 共享同一份判定逻辑。
 */
export const resolveWorkspaceSidebarState = (params: {
    pathname: string;
    width: ScreenSize;
    sidebarCollapsed: boolean;
    settingsSidebarExpandedPath: string | null;
}): { compact: boolean; collapseDisabled: boolean; isSettings: boolean } => {
    const { pathname, width, sidebarCollapsed, settingsSidebarExpandedPath } = params;
    const isHomeOrFolder = pathname === '/' || pathname === '/home' || pathname.startsWith('/folder/');
    const isSettings = pathname.startsWith('/settings');
    if (isHomeOrFolder) {
        return {
            compact: sidebarCollapsed,
            collapseDisabled: false,
            isSettings: false,
        };
    }
    const isWide = cpW(width, 'xl');
    const settingsRailExpanded = isSettings && settingsSidebarExpandedPath === pathname;
    return {
        compact: !isWide || (isSettings ? !settingsRailExpanded : sidebarCollapsed),
        collapseDisabled: !isWide,
        isSettings,
    };
};

updateSize();
window.addEventListener('resize', updateSize);

export default useLayout;
