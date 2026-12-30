/**
 * 桌面窗口标题栏的固定像素高度。
 *
 * 窗口 chrome 属于系统级尺寸，不能交给 Tailwind 的 spacing 工具类表达：
 * Astryx 的 Tailwind bridge 把 `--spacing` 指向当前主题的 `--spacing-1`，
 * Matcha / Y2K 的 `--spacing-1` 是 6px 而不是 4px。若标题栏继续写 `h-8`，
 * 切到这两套主题后内部会从 32px 膨胀到 48px，再被固定 32px 的 LayoutHeader 裁掉。
 * 同时用于 Windows 原生 `titleBarOverlay.height`，确保原生按钮与顶栏严格等高。
 */
export const TITLE_BAR_HEIGHT = 32;

/**
 * Windows 原生标题栏控制按钮覆盖层（Window Controls Overlay）配色参数。
 */
export interface TitleBarOverlayColors {
    /** 覆盖层背景色（不透明 `#RRGGBB`，避免透明色在 Windows DWM 悬停时出现渲染伪影）。 */
    color: string;
    /** 最小化 / 最大化 / 关闭图标前景色（`#RRGGBB`）。 */
    symbolColor: string;
}
