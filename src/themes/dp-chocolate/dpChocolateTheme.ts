/**
 * CuminLang Chocolate 主题：在 Astryx 官方 chocolate 之上补齐中文回退。
 *
 * 官方 chocolate 的浅色卡片本身就是焦糖纸色（#EDE4D4），层级已经很明显，
 * 因此这里只处理字体：正文保留 Albert Sans，标题保留 Fraunces（衬线），
 * 中文分别回退到无衬线 / 宋体，避免中文掉进浏览器默认字体。
 */
import { defineTheme } from '@astryxdesign/core/theme';
import { chocolateTheme } from '@astryxdesign/theme-chocolate/built';

const CJK_SANS_FALLBACK =
    '"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif';
const CJK_SERIF_FALLBACK =
    '"SimSun", serif';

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

export const dpChocolateTheme = defineTheme({
    name: 'dp-chocolate',
    extends: chocolateTheme,
    tokens: {
        ...APP_SCALE_TOKENS,
        '--font-family-body': `"Albert Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, ${CJK_SANS_FALLBACK}`,
        '--font-family-heading': `Fraunces, Georgia, "Times New Roman", ${CJK_SERIF_FALLBACK}`,
    },
});
