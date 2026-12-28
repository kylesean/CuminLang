import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { Banner } from '@astryxdesign/core/Banner';
import i18n, { I18N_FALLBACK_LOCALE } from '@/frontend/i18n';
import { AstryxI18nProvider, mapLanguageToAstryxLocale } from '../AstryxI18nProvider';

describe('AstryxI18nProvider', () => {
    beforeEach(async () => {
        await i18n.changeLanguage(I18N_FALLBACK_LOCALE);
    });

    afterEach(async () => {
        cleanup();
        await i18n.changeLanguage(I18N_FALLBACK_LOCALE);
    });

    it.each([
        ['zh-CN', 'zh-CN'],
        ['zh', 'zh-CN'],
        ['en-US', 'en'],
        ['en', 'en'],
        [undefined, 'en'],
        [null, 'en'],
    ] as const)('将应用语言 %s 映射为 Astryx locale %s', (input, expected) => {
        expect(mapLanguageToAstryxLocale(input)).toBe(expected);
    });

    it('在 zh-CN 下将 Astryx 内置关闭文案切换为中文，且动态切到 en-US 后实时切回英文', async () => {
        await i18n.changeLanguage('zh-CN');

        render(
            <AstryxI18nProvider>
                <Banner status="info" title="测试" isDismissable />
            </AstryxI18nProvider>,
        );

        expect(await screen.findByRole('button', { name: '关闭 测试' })).toBeDefined();

        await act(async () => {
            await i18n.changeLanguage('en-US');
        });

        expect(await screen.findByRole('button', { name: 'Dismiss 测试' })).toBeDefined();
    });

    it('初始为 en-US 时展示英文内置文案，运行时切到 zh-CN 后按需加载中文词表并切换', async () => {
        render(
            <AstryxI18nProvider>
                <Banner status="info" title="同步提示" isDismissable />
            </AstryxI18nProvider>,
        );

        expect(screen.getByRole('button', { name: 'Dismiss 同步提示' })).toBeDefined();

        await act(async () => {
            await i18n.changeLanguage('zh-CN');
        });

        expect(await screen.findByRole('button', { name: '关闭 同步提示' })).toBeDefined();
    });
});
