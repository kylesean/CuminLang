import { TITLE_BAR_HEIGHT, type TitleBarOverlayColors } from '@/common/constants/titleBar';

const DARK_ONLY_THEME_FAMILIES = new Set(['gothic']);

const FALLBACK_OVERLAY_COLORS: Record<'dark' | 'light', TitleBarOverlayColors> = {
    dark: { color: '#18181b', symbolColor: '#f4f4f5' },
    light: { color: '#ffffff', symbolColor: '#18181b' },
};

export interface WindowsTitleBarOverlayOption extends TitleBarOverlayColors {
    height: number;
}

/**
 * 构造传给 Electron `BrowserWindow({ titleBarOverlay })` 或 `win.setTitleBarOverlay(...)` 的配置对象。
 */
export function buildTitleBarOverlayOption(colors: TitleBarOverlayColors): WindowsTitleBarOverlayOption {
    return {
        color: colors.color,
        symbolColor: colors.symbolColor,
        height: TITLE_BAR_HEIGHT,
    };
}

/**
 * 在渲染进程尚未水合前，根据已持久化外观配置与系统深浅色计算 Windows 标题栏覆盖层首帧配色，
 * 避免暗色用户启动瞬间出现亮色按钮闪烁。
 */
export function resolveInitialTitleBarOverlay(params: {
    theme?: string | null;
    themeFamily?: string | null;
    systemPrefersDark: boolean;
}): WindowsTitleBarOverlayOption {
    const family = (params.themeFamily ?? 'neutral').toLowerCase();
    const isDark = DARK_ONLY_THEME_FAMILIES.has(family)
        || params.theme === 'dark'
        || (params.theme === 'system' && params.systemPrefersDark);
    return buildTitleBarOverlayOption(isDark ? FALLBACK_OVERLAY_COLORS.dark : FALLBACK_OVERLAY_COLORS.light);
}
