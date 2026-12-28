/**
 * CuminLang Butter 主题：在 Astryx 官方 butter 之上补齐中文回退与浅色层级。
 *
 * 官方 butter 的浅色卡片是纯白，与奶油色页面底色之间缺少过渡；
 * 这里把卡片/浮层调成带暖调的纸白，深色值沿用官方主题，
 * 避免破坏暗色下的层级关系。
 */
import { defineTheme } from '@astryxdesign/core/theme';
import { butterTheme } from '@astryxdesign/theme-butter/built';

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

export const dpButterTheme = defineTheme({
    name: 'dp-butter',
    extends: butterTheme,
    tokens: {
        ...APP_SCALE_TOKENS,
        '--font-family-body': `Outfit, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, ${CJK_SANS_FALLBACK}`,
        '--font-family-heading': `Outfit, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, ${CJK_SANS_FALLBACK}`,
        '--color-background-card': ['#fff7d3', '#3a2a1f'],
        '--color-background-surface': ['#fff9e0', '#2e2117'],
        '--color-background-popover': ['#fff7d3', '#3a2a1f'],
    },
});
