/**
 * CuminLang Matcha 主题：在 Astryx 官方 matcha 之上补齐中文回退与浅色层级。
 *
 * 官方 matcha 的标题用 Playwrite US Trad（拉丁手写体）。它没有中文字形，
 * 中文会沿 Georgia → Times → 系统衬线一路回落，导致同一行里英文手写、
 * 中文衬线。这里保留英文手写体，但把中文回退显式放到无衬线字族，
 * 与正文的中文字形保持一致。
 */
import { defineTheme } from '@astryxdesign/core/theme';
import { matchaTheme } from '@astryxdesign/theme-matcha/built';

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

export const dpMatchaTheme = defineTheme({
    name: 'dp-matcha',
    extends: matchaTheme,
    tokens: {
        ...APP_SCALE_TOKENS,
        '--font-family-body': `"DM Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, ${CJK_SANS_FALLBACK}`,
        '--font-family-heading': `"Playwrite US Trad", Georgia, "Times New Roman", ${CJK_SANS_FALLBACK}`,
        '--color-background-card': ['#f7f8e8', '#1e2016'],
        '--color-background-surface': ['#f4f5e4', '#1a1c14'],
        '--color-background-popover': ['#f7f8e8', '#3e481d'],
    },
});
