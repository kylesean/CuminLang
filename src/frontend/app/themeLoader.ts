import { useEffect, useState } from 'react';
import type { DefinedTheme } from '@astryxdesign/core/theme';
import type { AppearanceThemeFamily } from '@/common/contracts/appearance-setting-vo';
import type { ThemeSlug } from '../../astryx-themes';
import { dpNeutralTheme } from '../../themes/dp-neutral/dp-neutral.js';
import '../../themes/dp-neutral/dp-neutral.css';

export type { ThemeSlug };

/**
 * 持久化的主题家族值 → 本地主题 slug。
 *
 * 与 themeFamilies.ts 保持一致，但避免在启动路径引入 themeFamilies.ts
 * （后者为生成预览取色点静态导入了全部 7 套主题）。
 */
export const THEME_SLUG_BY_FAMILY = {
    neutral: 'dp-neutral',
    stone: 'dp-stone',
    gothic: 'dp-gothic',
    matcha: 'dp-matcha',
    y2k: 'dp-y2k',
    butter: 'dp-butter',
    chocolate: 'dp-chocolate',
} as const satisfies Record<AppearanceThemeFamily, ThemeSlug>;

/** 深色专用主题集合：选中时强制使用 dark 模式。 */
export const DARK_ONLY_THEME_SLUGS: ReadonlySet<ThemeSlug> = new Set<ThemeSlug>(['dp-gothic']);

const themeCache = new Map<ThemeSlug, DefinedTheme>([
    ['dp-neutral', dpNeutralTheme],
]);

const inFlightLoads = new Map<ThemeSlug, Promise<DefinedTheme>>();

const THEME_LOADERS: Record<Exclude<ThemeSlug, 'dp-neutral'>, () => Promise<DefinedTheme>> = {
    'dp-stone': async () => {
        const [mod] = await Promise.all([
            import('../../themes/dp-stone/dp-stone.js'),
            import('../../themes/dp-stone/dp-stone.css'),
            import('../styles/fonts/dp-stone.css'),
            import('../styles/fonts/jetbrains-mono.css'),
        ]);
        return mod.dpStoneTheme;
    },
    'dp-matcha': async () => {
        const [mod] = await Promise.all([
            import('../../themes/dp-matcha/dp-matcha.js'),
            import('../../themes/dp-matcha/dp-matcha.css'),
            import('../styles/fonts/dp-matcha.css'),
            import('../styles/fonts/jetbrains-mono.css'),
        ]);
        return mod.dpMatchaTheme;
    },
    'dp-butter': async () => {
        const [mod] = await Promise.all([
            import('../../themes/dp-butter/dp-butter.js'),
            import('../../themes/dp-butter/dp-butter.css'),
            import('../styles/fonts/dp-butter.css'),
            import('../styles/fonts/jetbrains-mono.css'),
        ]);
        return mod.dpButterTheme;
    },
    'dp-chocolate': async () => {
        const [mod] = await Promise.all([
            import('../../themes/dp-chocolate/dp-chocolate.js'),
            import('../../themes/dp-chocolate/dp-chocolate.css'),
            import('../styles/fonts/dp-chocolate.css'),
            import('../styles/fonts/jetbrains-mono.css'),
        ]);
        return mod.dpChocolateTheme;
    },
    'dp-gothic': async () => {
        const [mod] = await Promise.all([
            import('../../themes/dp-gothic/dp-gothic.js'),
            import('../../themes/dp-gothic/dp-gothic.css'),
            import('../styles/fonts/dp-gothic.css'),
            import('../styles/fonts/jetbrains-mono.css'),
        ]);
        return mod.dpGothicTheme;
    },
    'dp-y2k': async () => {
        const [mod] = await Promise.all([
            import('../../themes/dp-y2k/dp-y2k.js'),
            import('../../themes/dp-y2k/dp-y2k.css'),
            import('../styles/fonts/dp-y2k.css'),
            import('../styles/fonts/jetbrains-mono.css'),
        ]);
        return mod.dpY2kTheme;
    },
};

/**
 * 按需动态加载指定 Astryx 主题并缓存（含对应的 CSS 样式表）。
 * 默认主题 dp-neutral 已静态内置，直接返回缓存实例。
 */
export async function loadAstryxTheme(slug: ThemeSlug): Promise<DefinedTheme> {
    const cached = themeCache.get(slug);
    if (cached) {
        return cached;
    }

    const pending = inFlightLoads.get(slug);
    if (pending) {
        return pending;
    }

    if (slug === 'dp-neutral') {
        return dpNeutralTheme;
    }

    const loader = THEME_LOADERS[slug];
    if (!loader) {
        return dpNeutralTheme;
    }

    const promise = loader()
        .then((theme) => {
            themeCache.set(slug, theme);
            return theme;
        })
        .finally(() => {
            inFlightLoads.delete(slug);
        });

    inFlightLoads.set(slug, promise);
    return promise;
}

/**
 * 订阅并返回目标 Astryx 主题。
 * 已缓存时同步返回；尚未加载完成前平滑回退默认主题，加载完成后立即切入目标主题。
 */
export function useAstryxTheme(slug: ThemeSlug): DefinedTheme {
    const cached = themeCache.get(slug);
    const [loaded, setLoaded] = useState<{ slug: ThemeSlug; theme: DefinedTheme }>(() => ({
        slug: cached ? slug : 'dp-neutral',
        theme: cached ?? dpNeutralTheme,
    }));

    useEffect(() => {
        if (themeCache.has(slug)) {
            return;
        }
        let cancelled = false;
        void loadAstryxTheme(slug)
            .then((theme) => {
                if (!cancelled) {
                    setLoaded({ slug, theme });
                }
            })
            .catch(() => {
                // 加载失败时保持回退默认主题，防止首屏白屏或切换异常崩溃
            });

        return () => {
            cancelled = true;
        };
    }, [slug]);

    if (cached) {
        return cached;
    }
    if (loaded.slug === slug) {
        return loaded.theme;
    }
    return dpNeutralTheme;
}
