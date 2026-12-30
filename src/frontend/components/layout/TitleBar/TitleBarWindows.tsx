import { useCallback } from 'react';
import { cn } from '@/frontend/lib/utils';
import { SWR_KEY, swrMutate } from '@/frontend/lib/swr-util';
import { backendClient } from '@/frontend/infrastructure/electron/backendClient';
import { useTranslation } from 'react-i18next';
import useSWR from 'swr';
import type { WindowState } from '@/common/types/Types';
import { Minus, X } from 'lucide-react';
import { TitleBarNavigation } from './TitleBarNavigation';
import { TitleBarTitle } from './TitleBarTitle';
import { APP_SHELL_TESTIDS } from '@/common/constants/qa-testids';

/**
 * Windows / Linux 标题栏控制属性。
 */
export interface TitleBarWindowsProps {
    /** 是否允许最大化与全屏。 */
    maximizable?: boolean;
    /** Windows 原生 `titleBarOverlay` 已接管右侧窗口控制按钮（支持 Windows 11 Snap Layouts）时隐藏自绘按钮并预留热区。 */
    useNativeOverlay?: boolean;
    /** 自定义容器类名。 */
    className?: string;
}

const api = backendClient;

/**
 * Windows / Linux 桌面端极简现代窗口控制栏。
 *
 * 遵循现代桌面端统一规范（如 VS Code、Chrome、Linear、Spotify）：
 * 采用实体结构顶栏布局，左侧/中间为拖拽区（双击最大化/还原），
 * 右侧为像素级对齐的极简几何控制组：最小化（—）、最大化/还原（□）与关闭（✕），
 * 提供规范的原生平台级交互与 hover 反馈（关闭按钮红底高亮，最小化/最大化轻微背景提亮）。
 *
 * @param props 标题栏配置入参。
 * @returns 窗口控制栏 JSX 元素。
 */
const TitleBarWindows = ({ maximizable = true, useNativeOverlay = false, className = '' }: TitleBarWindowsProps) => {
    const { t } = useTranslation('common');

    const { data: windowState } = useSWR<WindowState>(
        useNativeOverlay ? null : SWR_KEY.WINDOW_SIZE,
        async () => api.call('system/window-size'),
    );

    const isMaximized = windowState === 'maximized';

    const handleMinimize = useCallback(async () => {
        await api.call('system/window-size/change', 'minimized');
        await swrMutate(SWR_KEY.WINDOW_SIZE);
    }, []);

    const handleToggleMaximize = useCallback(async () => {
        if (!maximizable) {
            return;
        }
        if (isMaximized) {
            await api.call('system/window-size/change', 'normal');
        } else {
            await api.call('system/window-size/change', 'maximized');
        }
        await swrMutate(SWR_KEY.WINDOW_SIZE);
    }, [isMaximized, maximizable]);

    const handleClose = useCallback(async () => {
        await api.call('system/window-size/change', 'closed');
        await swrMutate(SWR_KEY.WINDOW_SIZE);
    }, []);

    return (
        <div className={cn('w-full h-full flex items-center justify-between select-none', className)}>
            {/* 左侧导航控制（统一侧栏开关 + 历史前后导航） */}
            <div className="flex items-center h-full pl-[12px] shrink-0">
                <TitleBarNavigation />
            </div>

            {/* 可拖拽标题栏主体；Windows 原生 overlay 模式由系统接管双击最大化，Linux 由前端触发 */}
            <div
                className="drag flex-1 h-full min-w-0 flex items-center justify-center px-[16px]"
                onDoubleClick={useNativeOverlay ? undefined : handleToggleMaximize}
            >
                <TitleBarTitle />
            </div>

            {useNativeOverlay ? (
                // 为 Windows 原生 Window Controls Overlay（— / □ / ✕）预留安全宽度，避免与标题栏内容重叠
                <div
                    className="no-drag h-full shrink-0"
                    style={{ width: 'calc(100vw - env(titlebar-area-width, calc(100vw - 138px)))', minWidth: 138 }}
                />
            ) : (
                /* Linux 右侧自定义窗口控制按钮组 */
                <div className="no-drag flex items-center h-full shrink-0">
                    <button
                        onClick={handleMinimize}
                        className="inline-flex items-center justify-center w-[44px] h-full text-secondary/80 hover:text-primary hover:bg-muted/80 active:bg-muted transition-colors cursor-pointer"
                        id="minimize"
                        type="button"
                        aria-label={t('minimize')}
                        title={t('minimize')}
                    >
                        <Minus className="w-[14px] h-[14px]" data-testid={APP_SHELL_TESTIDS.titleBarMinimizeIcon} />
                    </button>
                    <button
                        onClick={handleToggleMaximize}
                        className={cn(
                            'inline-flex items-center justify-center w-[44px] h-full text-secondary/80 hover:text-primary hover:bg-muted/80 active:bg-muted transition-colors cursor-pointer',
                            !maximizable && 'opacity-40 cursor-not-allowed',
                        )}
                        id="maximize"
                        type="button"
                        disabled={!maximizable}
                        aria-label={isMaximized ? t('restore') : t('maximize')}
                        title={isMaximized ? t('restore') : t('maximize')}
                    >
                        {isMaximized ? (
                            <svg className="w-[12px] h-[12px]" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.2">
                                <rect x="1.5" y="3.5" width="7" height="7" rx="0.5" />
                                <path d="M3.5 3.5V1.5C3.5 1.22 3.72 1 4 1H10.5C10.78 1 11 1.22 11 1.5V8C11 8.28 10.78 8.5 10.5 8.5H8.5" />
                            </svg>
                        ) : (
                            <svg className="w-[12px] h-[12px]" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.2">
                                <rect x="1.5" y="1.5" width="9" height="9" rx="0.5" />
                            </svg>
                        )}
                    </button>
                    <button
                        onClick={handleClose}
                        className="inline-flex items-center justify-center w-[44px] h-full text-secondary/80 hover:text-on-error hover:bg-error active:bg-error/90 transition-colors cursor-pointer"
                        id="close"
                        type="button"
                        aria-label={t('close')}
                        title={t('close')}
                    >
                        <X className="w-[16px] h-[16px]" />
                    </button>
                </div>
            )}
        </div>
    );
};

export default TitleBarWindows;
