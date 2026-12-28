/**
 * CuminLang Stone 主题：在 Astryx 官方 stone 之上补齐中文回退与浅色层级。
 *
 * 官方 stone 的浅色卡片/浮层是纯白，与主题的暖石底色缺少过渡；
 * 这里把浅色面调成带一点冷调的纸白，深色值沿用官方主题。
 * 标题保留 Montserrat（拉丁），中文回退到无衬线字族，避免中英混排跳字形。
 */
import { defineTheme } from '@astryxdesign/core/theme';
import { stoneTheme } from '@astryxdesign/theme-stone/built';

const CJK_SANS_FALLBACK =
    '"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif';

const APP_SCALE_TOKENS = {
    '--font-size-4xs': '0.375rem',
    '--font-size-3xs': '0.4375rem',
    '--font-size-2xs': '0.5rem',
    '--font-size-xs': '0.625rem',
    '--font-size-sm': '0.8125rem',
    '--font-size-base': '0.875rem',
    '--font-size-lg': '1.0625rem',
    '--font-size-xl': '1.25rem',
    '--font-size-2xl': '1.5rem',
    '--font-size-3xl': '1.875rem',
    '--font-size-4xl': '2.25rem',
    '--font-size-5xl': '2.75rem',
    '--text-supporting-size': 'var(--font-size-sm)',
    '--spacing-0': '0rem',
    '--spacing-0-5': '0.125rem',
    '--spacing-1': '0.25rem',
    '--spacing-1-5': '0.375rem',
    '--spacing-2': '0.5rem',
    '--spacing-3': '0.75rem',
    '--spacing-4': '1rem',
    '--spacing-5': '1.25rem',
    '--spacing-6': '1.5rem',
    '--spacing-7': '1.75rem',
    '--spacing-8': '2rem',
    '--spacing-9': '2.25rem',
    '--spacing-10': '2.5rem',
    '--spacing-11': '2.75rem',
    '--spacing-12': '3rem',
    '--size-element-sm': '28px',
    '--size-element-md': '32px',
    '--size-element-lg': '36px',
} as const;

export const dpStoneTheme = defineTheme({
    name: 'dp-stone',
    extends: stoneTheme,
    tokens: {
        ...APP_SCALE_TOKENS,
        '--font-family-body': `Figtree, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, ${CJK_SANS_FALLBACK}`,
        '--font-family-heading': `Montserrat, "Figtree", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, ${CJK_SANS_FALLBACK}`,
        '--color-background-card': ['#f5f6fa', '#25252a'],
        '--color-background-surface': ['#fafbfd', '#1b1b21'],
        '--color-background-popover': ['#fafbfd', '#302f36'],
    },
});
