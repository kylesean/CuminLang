import { describe, expect, it } from 'vitest';
import { TITLE_BAR_HEIGHT } from '@/common/constants/titleBar';
import {
    buildTitleBarOverlayOption,
    resolveInitialTitleBarOverlay,
} from '@/backend/infrastructure/window/windowsTitleBarOverlay';

describe('windowsTitleBarOverlay', () => {
    it('buildTitleBarOverlayOption 固定输出 32px 高度并透传不透明背景与图标色', () => {
        expect(buildTitleBarOverlayOption({ color: '#101014', symbolColor: '#f4f4f5' })).toEqual({
            color: '#101014',
            symbolColor: '#f4f4f5',
            height: TITLE_BAR_HEIGHT,
        });
    });

    it.each([
        ['浅色主题', { theme: 'light', themeFamily: 'neutral', systemPrefersDark: true }, '#ffffff', '#18181b'],
        ['深色主题', { theme: 'dark', themeFamily: 'neutral', systemPrefersDark: false }, '#18181b', '#f4f4f5'],
        ['跟随系统-暗色', { theme: 'system', themeFamily: 'neutral', systemPrefersDark: true }, '#18181b', '#f4f4f5'],
        ['跟随系统-亮色', { theme: 'system', themeFamily: 'neutral', systemPrefersDark: false }, '#ffffff', '#18181b'],
        ['深色专用 Gothic 主题无视浅色配置', { theme: 'light', themeFamily: 'gothic', systemPrefersDark: false }, '#18181b', '#f4f4f5'],
    ])('resolveInitialTitleBarOverlay：%s', (_label, input, expectedColor, expectedSymbolColor) => {
        expect(resolveInitialTitleBarOverlay(input)).toEqual({
            color: expectedColor,
            symbolColor: expectedSymbolColor,
            height: TITLE_BAR_HEIGHT,
        });
    });
});
