/**
 * CuminLang Neutral 主题：在 Astryx 官方 neutral 之上补齐两件事。
 *
 * 1. 中文回退：官方主题字体只覆盖拉丁字形，中文会落到浏览器默认的
 *    generic family（标题甚至可能变成系统衬线），与拉丁字形混排很违和。
 *    这里保留主题原有拉丁字体，只把中文回退显式写成无衬线字族。
 * 2. 浅色卡片：官方主题在 light 模式下把 card/surface/popover 都定为纯白，
 *    界面大面积是 Card，切换主题时几乎看不出变化。这里给浅色面加一层
 *    很淡的主题色，深色值沿用官方主题，避免改坏暗色层级。
 */
import { defineTheme } from '@astryxdesign/core/theme';
import { neutralTheme } from '@astryxdesign/theme-neutral/built';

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

export const dpNeutralTheme = defineTheme({
    name: 'dp-neutral',
    extends: neutralTheme,
    tokens: {
        ...APP_SCALE_TOKENS,
        '--font-family-body': `Figtree, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, ${CJK_SANS_FALLBACK}`,
        '--font-family-heading': `Figtree, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, ${CJK_SANS_FALLBACK}`,
        '--color-background-card': ['#ffffff', '#1b1b1b'],
        '--color-background-surface': ['#ffffff', '#262626'],
        '--color-background-popover': ['#ffffff', '#1b1b1b'],
    },
});
