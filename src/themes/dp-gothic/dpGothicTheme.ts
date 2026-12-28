/**
 * CuminLang Gothic 主题：在 Astryx 官方 gothic 之上补齐中文回退。
 *
 * gothic 是深色专用主题：token 是绝对值而不是 light-dark 对，
 * 因此这里的配色全部沿用官方，不做浅色适配；
 * 应用层会强制使用 dark 模式，避免原生控件与主题打架。
 */
import { defineTheme } from '@astryxdesign/core/theme';
import { gothicTheme } from '@astryxdesign/theme-gothic/built';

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

export const dpGothicTheme = defineTheme({
    name: 'dp-gothic',
    extends: gothicTheme,
    tokens: {
        ...APP_SCALE_TOKENS,
        '--font-family-body': `Fustat, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, ${CJK_SANS_FALLBACK}`,
        '--font-family-heading': `Fustat, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, ${CJK_SANS_FALLBACK}`,
    },
});
