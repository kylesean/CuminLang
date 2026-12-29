import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { RuntimeSettingKey } from '@/common/contracts/runtime-settings';
import GlobalShortCut from '@/frontend/components/shared/shortcuts/GlobalShortCut';
import ShortcutCheatSheetDialog from '@/frontend/components/shared/shortcuts/ShortcutCheatSheetDialog';
import useSetting from '@/frontend/features/settings/settingsStore';
import i18n from '@/frontend/i18n';

const LocationDisplay = () => {
    const location = useLocation();
    return <div data-testid="current-path">{location.pathname}</div>;
};

function seedSettings(entries: Array<[RuntimeSettingKey, string]>) {
    useSetting.setState({
        init: true,
        values: new Map<RuntimeSettingKey, string>(entries),
    });
}

describe('ShortcutCheatSheetDialog 与全局 ? 键呼出', () => {
    const originalHash = typeof window !== 'undefined' ? window.location.hash : '';

    beforeEach(async () => {
        await i18n.changeLanguage('zh-CN');
        seedSettings([
            ['shortcut.playPause', 'space'],
            ['shortcut.previousSentence', 'left,a'],
            ['shortcut.nextSentence', 'right,d'],
            ['shortcut.seekBackward', 'j'],
            ['shortcut.seekForward', 'k'],
            ['shortcut.repeatSentence', 's,down'],
            ['shortcut.peekSubtitle', '\\'],
            ['shortcut.slowReplaySentence', 'q'],
            ['shortcut.repeatSingleSentence', 'r'],
            ['shortcut.autoPause', 'u'],
            ['shortcut.toggleEnglishDisplay', 'e'],
            ['shortcut.toggleChineseDisplay', 'c'],
            ['shortcut.toggleBilingualDisplay', 'b'],
            ['shortcut.nextTheme', 't'],
            ['player.slowReplayRate', '0.8'],
        ]);
        window.location.hash = '#/';
    });

    afterEach(() => {
        cleanup();
        useSetting.setState({ init: false, values: new Map() });
        window.location.hash = originalHash;
    });

    it('按 ? 懒加载打开速查卡，再次按 ? 自动关闭', async () => {
        render(
            <MemoryRouter initialEntries={['/']}>
                <GlobalShortCut />
            </MemoryRouter>,
        );

        expect(screen.queryByTestId('shortcut-cheat-sheet-dialog')).toBeNull();

        fireEvent.keyDown(window, { key: '?', shiftKey: true });

        const dialogBody = await screen.findByTestId('shortcut-cheat-sheet-dialog');
        expect(within(dialogBody).getByText('快捷键速查')).toBeInTheDocument();
        expect(within(dialogBody).getByText('播放与导航')).toBeInTheDocument();
        expect(within(dialogBody).getByText('听觉训练')).toBeInTheDocument();
        expect(within(dialogBody).getByText('字幕与语块')).toBeInTheDocument();
        expect(within(dialogBody).getByText('复习与跟读')).toBeInTheDocument();

        fireEvent.keyDown(window, { key: '?', shiftKey: true });

        await waitFor(() => {
            expect(screen.queryByTestId('shortcut-cheat-sheet-dialog')).toBeNull();
        });
    });

    it.each([
        { label: 'INPUT 输入框', setup: () => <input aria-label="test-input" /> },
        { label: 'TEXTAREA 多行框', setup: () => <textarea aria-label="test-textarea" /> },
        { label: 'SELECT 下拉框', setup: () => <select aria-label="test-select"><option value="a">A</option></select> },
        {
            label: 'contentEditable 区域',
            setup: () => <div data-testid="editable" contentEditable suppressContentEditableWarning />,
        },
    ])('在 $label 内按 ? 不会误触发速查卡', ({ setup }) => {
        render(
            <MemoryRouter>
                {setup()}
                <GlobalShortCut />
            </MemoryRouter>,
        );

        const target =
            screen.queryByRole('textbox')
            ?? screen.queryByRole('combobox')
            ?? screen.getByTestId('editable');

        fireEvent.keyDown(target, { key: '?', shiftKey: true });

        expect(screen.queryByTestId('shortcut-cheat-sheet-dialog')).toBeNull();
    });

    it.each([
        { name: 'Ctrl+?', init: { key: '?', ctrlKey: true } },
        { name: 'Meta+?', init: { key: '?', metaKey: true } },
        { name: 'Alt+?', init: { key: '?', altKey: true } },
    ])('组合键 $name 不触发速查卡', ({ init }) => {
        render(
            <MemoryRouter>
                <GlobalShortCut />
            </MemoryRouter>,
        );

        fireEvent.keyDown(window, init);
        expect(screen.queryByTestId('shortcut-cheat-sheet-dialog')).toBeNull();
    });

    it('存在快捷键录制器 [data-shortcut-recorder="true"] 时按 ? 不触发速查卡', () => {
        render(
            <MemoryRouter>
                <div data-shortcut-recorder="true" />
                <GlobalShortCut />
            </MemoryRouter>,
        );

        fireEvent.keyDown(window, { key: '?', shiftKey: true });
        expect(screen.queryByTestId('shortcut-cheat-sheet-dialog')).toBeNull();
    });

    it('实时从 useSetting 动态回显自定义键位与慢速倍速', () => {
        seedSettings([
            ['shortcut.playPause', 'p'],
            ['shortcut.previousSentence', 'h'],
            ['shortcut.nextSentence', 'l'],
            ['shortcut.seekBackward', '['],
            ['shortcut.seekForward', ']'],
            ['shortcut.repeatSentence', 'x'],
            ['shortcut.peekSubtitle', 'v'],
            ['shortcut.slowReplaySentence', 'w'],
            ['shortcut.repeatSingleSentence', 'm'],
            ['shortcut.autoPause', 'n'],
            ['shortcut.toggleEnglishDisplay', '1'],
            ['shortcut.toggleChineseDisplay', '2'],
            ['shortcut.toggleBilingualDisplay', '3'],
            ['player.slowReplayRate', '0.75'],
        ]);

        render(
            <MemoryRouter>
                <ShortcutCheatSheetDialog open onOpenChange={() => undefined} />
            </MemoryRouter>,
        );

        expect(within(screen.getByTestId('shortcut-cheat-item-playPause')).getByText('P')).toBeInTheDocument();
        expect(within(screen.getByTestId('shortcut-cheat-item-peekSubtitle')).getByText('V')).toBeInTheDocument();
        const slowItem = screen.getByTestId('shortcut-cheat-item-slowReplaySentence');
        expect(within(slowItem).getByText('0.75× 慢速回弹')).toBeInTheDocument();
        expect(within(slowItem).getByText('W')).toBeInTheDocument();

        act(() => {
            useSetting.getState().setLocalSetting('shortcut.peekSubtitle', 'z');
            useSetting.getState().setLocalSetting('shortcut.playPause', 'enter');
        });

        expect(within(screen.getByTestId('shortcut-cheat-item-peekSubtitle')).getByText('Z')).toBeInTheDocument();
        expect(within(screen.getByTestId('shortcut-cheat-item-playPause')).getByRole('img', { name: /Enter/i })).toBeInTheDocument();
    });

    it('点击「自定义全部快捷键」自动关闭弹窗并跳转 /settings/shortcut', async () => {
        render(
            <MemoryRouter initialEntries={['/player/demo']}>
                <GlobalShortCut />
                <LocationDisplay />
            </MemoryRouter>,
        );

        fireEvent.keyDown(window, { key: '?', shiftKey: true });
        const dialogBody = await screen.findByTestId('shortcut-cheat-sheet-dialog');

        const customizeButton = within(dialogBody).getByRole('button', { name: '自定义全部快捷键' });
        fireEvent.click(customizeButton);

        await waitFor(() => {
            expect(screen.queryByTestId('shortcut-cheat-sheet-dialog')).toBeNull();
        });
        expect(screen.getByTestId('current-path')).toHaveTextContent('/settings/shortcut');
    });

    it('在 Router 外部渲染时点击「自定义全部快捷键」回退更新 hash 至 #/settings/shortcut', async () => {
        render(<GlobalShortCut />);

        fireEvent.keyDown(window, { key: '?', shiftKey: true });
        const dialogBody = await screen.findByTestId('shortcut-cheat-sheet-dialog');

        fireEvent.click(within(dialogBody).getByRole('button', { name: '自定义全部快捷键' }));

        await waitFor(() => {
            expect(screen.queryByTestId('shortcut-cheat-sheet-dialog')).toBeNull();
        });
        expect(window.location.hash).toBe('#/settings/shortcut');
    });
});
