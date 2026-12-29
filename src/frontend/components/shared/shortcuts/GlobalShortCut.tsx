import { Suspense, lazy, useEffect, useState } from 'react';
import useSetting from '@/frontend/features/settings/settingsStore';
import { DARK_ONLY_THEME_SLUGS, THEME_SLUG_BY_FAMILY } from '@/frontend/app/themeLoader';
import { useHotkeys } from 'react-hotkeys-hook';

const ShortcutCheatSheetDialog = lazy(() => import('./ShortcutCheatSheetDialog'));

const EDITABLE_TAG_NAMES = new Set(['INPUT', 'TEXTAREA', 'SELECT']);

/**
 * 规范化快捷键字符串，去除空白与空项。
 */
const process = (values: string) => values
    .split(',')
    .map((k) => k.replaceAll(' ', ''))
    .filter((k) => k !== '');

/**
 * 判断事件源是否位于文本输入或可编辑区域内，避免输入 `?` 时误唤起速查卡。
 */
function isEditableEventTarget(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) {
        return false;
    }
    if (EDITABLE_TAG_NAMES.has(target.tagName) || target.isContentEditable) {
        return true;
    }
    const editableAncestor = target.closest('[contenteditable]');
    if (!editableAncestor) {
        return false;
    }
    const attr = editableAncestor.getAttribute('contenteditable');
    return attr === '' || attr === 'true' || attr === 'plaintext-only';
}

/**
 * 注册全局快捷键（主题切换与 `?` 快捷键速查卡）。
 */
export default function GlobalShortCut() {
    const nextThemeShortcut = useSetting((s) => s.values.get('shortcut.nextTheme') ?? '');
    const theme = useSetting((s) => s.values.get('appearance.theme') ?? '');
    const themeFamily = useSetting((s) => s.values.get('appearance.themeFamily')) || 'neutral';
    const setSetting = useSetting((s) => s.setSetting);
    const [cheatSheetOpen, setCheatSheetOpen] = useState(false);
    // 首次按下 `?` 前不挂载懒加载边界，保证首屏零额外 JS 体积与请求。
    const [cheatSheetMounted, setCheatSheetMounted] = useState(false);

    useHotkeys(process(nextThemeShortcut), () => {
        const slug = THEME_SLUG_BY_FAMILY[themeFamily as keyof typeof THEME_SLUG_BY_FAMILY] ?? 'dp-neutral';
        if (DARK_ONLY_THEME_SLUGS.has(slug)) {
            // 深色专属主题无法切浅色；顺滑切换回中性浅色并设为 light
            void setSetting('appearance.themeFamily', 'neutral');
            void setSetting('appearance.theme', 'light');
            return;
        }
        const effectiveDark = theme === 'dark'
            || (theme === 'system' && typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches);
        void setSetting('appearance.theme', effectiveDark ? 'light' : 'dark');
    }, {
        ignoreEventWhen: () => typeof document !== 'undefined' && Boolean(document.querySelector('[data-shortcut-recorder="true"]')),
    }, [theme, themeFamily, setSetting]);

    useEffect(() => {
        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key !== '?') {
                return;
            }
            if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing || event.repeat) {
                return;
            }
            if (isEditableEventTarget(event.target)) {
                return;
            }
            if (typeof document !== 'undefined' && document.querySelector('[data-shortcut-recorder="true"]')) {
                return;
            }
            event.preventDefault();
            setCheatSheetMounted(true);
            setCheatSheetOpen((prev) => !prev);
        };

        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, []);

    if (!cheatSheetMounted) {
        return null;
    }

    return (
        <Suspense fallback={null}>
            <ShortcutCheatSheetDialog
                open={cheatSheetOpen}
                onOpenChange={setCheatSheetOpen}
            />
        </Suspense>
    );
}
