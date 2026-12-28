import React, { useSyncExternalStore } from 'react';
import { Lightbulb, X } from 'lucide-react';
import { IconButton } from '@astryxdesign/core/IconButton';
import { Kbd } from '@astryxdesign/core/Kbd';

import { cn } from '@/frontend/lib/utils';

/** 统一持久化键：单一 JSON 字符串数组存所有已关闭/已用过的一次性场景提示 ID。 */
export const DISMISSED_HINTS_STORAGE_KEY = 'cuminlang:dismissed-hints:v1';

/** 播放页主字幕听觉快捷能力提示 ID。 */
export const PLAYER_LISTENING_SHORTCUTS_HINT_ID = 'player-listening-shortcuts';

const hintListeners = new Set<() => void>();

function notifyHintListeners(): void {
    hintListeners.forEach((listener) => listener());
}

function readDismissedHints(): string[] {
    if (typeof window === 'undefined') {
        return [];
    }
    try {
        const raw = window.localStorage.getItem(DISMISSED_HINTS_STORAGE_KEY);
        if (!raw) {
            return [];
        }
        const parsed: unknown = JSON.parse(raw);
        if (!Array.isArray(parsed)) {
            return [];
        }
        const seen = new Set<string>();
        const result: string[] = [];
        for (const item of parsed) {
            if (typeof item === 'string' && item.trim() !== '' && !seen.has(item)) {
                seen.add(item);
                result.push(item);
            }
        }
        return result;
    } catch {
        return [];
    }
}

function writeDismissedHints(ids: string[]): void {
    if (typeof window === 'undefined') {
        return;
    }
    try {
        window.localStorage.setItem(DISMISSED_HINTS_STORAGE_KEY, JSON.stringify(ids));
    } catch {
        // 隐私模式或配额不足时静默降级，不中断交互
    }
}

function subscribeDismissedHints(listener: () => void): () => void {
    hintListeners.add(listener);
    if (typeof window === 'undefined') {
        return () => {
            hintListeners.delete(listener);
        };
    }
    const handleStorage = (event: StorageEvent) => {
        if (event.key === DISMISSED_HINTS_STORAGE_KEY || event.key === null) {
            listener();
        }
    };
    window.addEventListener('storage', handleStorage);
    return () => {
        hintListeners.delete(listener);
        window.removeEventListener('storage', handleStorage);
    };
}

/**
 * 查询指定场景轻提示是否已被关闭或自动静音。
 */
export function isContextualHintDismissed(hintId: string): boolean {
    const normalized = hintId.trim();
    if (!normalized) {
        return true;
    }
    return readDismissedHints().includes(normalized);
}

/**
 * 永久关闭指定场景轻提示（支持用户手动关闭，或在真正触发该能力一次后由外部调用静音）。
 */
export function dismissContextualHint(hintId: string): void {
    const normalized = hintId.trim();
    if (!normalized) {
        return;
    }
    const current = readDismissedHints();
    if (current.includes(normalized)) {
        return;
    }
    writeDismissedHints([...current, normalized]);
    notifyHintListeners();
}

export interface ContextualHintItem {
    /** 快捷键前的简短前缀（如「按住」/「Hold」）。 */
    prefix?: string;
    /** 交给 Astryx Kbd 渲染的键帽字符串（如 "q"、"\\"、"shift"）。 */
    keys?: string;
    /** 快捷键对应的简短行为说明。 */
    label: string;
}

export interface ContextualHintStripProps {
    /** 唯一提示 ID，写入单一 JSON 数组键 cuminlang:dismissed-hints:v1。 */
    hintId: string;
    /** 结构化快捷键提示项；与 children 二选一，优先渲染 items。 */
    items?: ContextualHintItem[];
    /** 自定义内联提示内容。 */
    children?: React.ReactNode;
    /** 右侧关闭按钮的无障碍标签。 */
    dismissLabel: string;
    /** 左侧引导图标，默认使用 Lightbulb。 */
    icon?: React.ReactNode;
    /** 用户手动点击关闭后的可选回调。 */
    onDismiss?: () => void;
    className?: string;
    'data-testid'?: string;
}

/**
 * 一次性场景可发现性轻提示原语。
 *
 * 仅在用户尚未关闭且从未触发过对应能力时以极简单行呈现；
 * 一经关闭或由外部触发 `dismissContextualHint(hintId)` 即永久隐退。
 */
export function ContextualHintStrip({
    hintId,
    items,
    children,
    dismissLabel,
    icon,
    onDismiss,
    className,
    'data-testid': testId,
}: ContextualHintStripProps) {
    const dismissed = useSyncExternalStore(
        subscribeDismissedHints,
        () => isContextualHintDismissed(hintId),
        () => true,
    );

    if (dismissed) {
        return null;
    }

    const handleDismiss = () => {
        dismissContextualHint(hintId);
        onDismiss?.();
    };

    return (
        <div
            role="note"
            data-testid={testId}
            data-hint-id={hintId}
            // twMerge 未注册自定义字号 text-metadata，与 text-secondary 同传 cn() 会被误判为同类颜色而裁掉
            className={`text-metadata ${cn(
                'inline-flex max-w-full items-center gap-1.5 rounded-lg border border-border/50 bg-muted/45 px-2.5 py-0.5 text-secondary',
                'transition-opacity duration-150 motion-reduce:transition-none',
                className,
            )}`}
        >
            <span className="shrink-0 text-secondary" aria-hidden="true">
                {icon ?? <Lightbulb className="h-3.5 w-3.5" />}
            </span>
            <div className="flex min-w-0 flex-wrap items-center justify-center gap-x-2 gap-y-0.5">
                {items && items.length > 0
                    ? items.map((item, idx) => (
                        <span
                            key={`${item.keys ?? 'item'}-${idx}`}
                            className="inline-flex items-center gap-1 whitespace-nowrap"
                        >
                            {idx > 0 && (
                                <span aria-hidden="true" className="text-secondary/50">·</span>
                            )}
                            {item.prefix && <span>{item.prefix}</span>}
                            {item.keys && <Kbd keys={item.keys} />}
                            <span>{item.label}</span>
                        </span>
                    ))
                    : children}
            </div>
            <div className="shrink-0">
                <IconButton
                    variant="ghost"
                    size="sm"
                    icon={<X className="h-3.5 w-3.5" />}
                    label={dismissLabel}
                    onClick={handleDismiss}
                />
            </div>
        </div>
    );
}

export default ContextualHintStrip;
