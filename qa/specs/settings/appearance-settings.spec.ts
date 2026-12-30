import { expect, type Page, type Locator } from '@playwright/test';
import { SettingsPage } from '../../pages/SettingsPage';
import { readConfigValue, test } from '../../support/fixtures';
import { APP_SHELL_TESTIDS } from '../../../src/common/constants/qa-testids';

/** 主题按钮文案到根节点 `data-theme` 值的映射。 */
const THEME_VALUE = { 深色: 'dark', 浅色: 'light' } as const;
type ThemeLabel = keyof typeof THEME_VALUE;

/** 进入外观设置页：首页「设置中心」→ 设置页侧边栏「外观」。 */
async function openAppearanceSetting(page: Page): Promise<void> {
    await new SettingsPage(page).openSection('appearance', colorModeRadio(page, '深色'));
}

/** 色彩模式分段控件（SegmentedControl 渲染为 radiogroup）。 */
function colorModeGroup(page: Page): Locator {
    return page.getByRole('radiogroup', { name: '色彩模式' });
}

/** 色彩模式里的某个档位。 */
function colorModeRadio(page: Page, label: ThemeLabel): Locator {
    return colorModeGroup(page).getByRole('radio', { name: label });
}

/** 界面字号分段控件。 */
function fontSizeGroup(page: Page): Locator {
    return page.getByRole('radiogroup', { name: '界面字号' });
}

/**
 * 点击主题按钮，并等待主题真正生效（根节点语义属性变化）。
 *
 * @param page 应用主窗口页面。
 * @param theme 按钮文案：「深色」或「浅色」。
 */
async function switchTheme(page: Page, theme: ThemeLabel): Promise<void> {
    await colorModeRadio(page, theme).click();
    await expect(page.getByTestId(APP_SHELL_TESTIDS.root)).toHaveAttribute('data-theme', THEME_VALUE[theme]);
}

/**
 * 取字号分段控件里的某个档位。
 *
 * @param page 应用主窗口页面。
 * @param label 档位文案：「小」「中」或「大」。
 */
function fontSizeButton(page: Page, label: string): Locator {
    return fontSizeGroup(page).getByRole('radio', { name: label });
}

test.describe('外观设置', () => {
    test('切换主题后界面立即生效并写入配置 @smoke', async ({ session, userDataDir }) => {
        await openAppearanceSetting(session.page);

        // 全新配置的默认主题是浅色
        await expect(session.page.getByTestId(APP_SHELL_TESTIDS.root)).toHaveAttribute('data-theme', 'light');

        await switchTheme(session.page, '深色');

        // 主题不只是停留在界面状态，还要落到配置文件里
        await expect.poll(() => readConfigValue(userDataDir, 'appearance.theme')).toBe('dark');
    });

    test('重启应用后沿用上次选择的主题', async ({ openSession, userDataDir }) => {
        const first = await openSession();
        await openAppearanceSetting(first.page);
        await switchTheme(first.page, '深色');
        await expect.poll(() => readConfigValue(userDataDir, 'appearance.theme')).toBe('dark');
        await first.close();

        const restarted = await openSession();
        // 重启后不做任何操作，界面主题直接来自持久化配置
        await expect(restarted.page.getByTestId(APP_SHELL_TESTIDS.root)).toHaveAttribute('data-theme', 'dark');

        // 再进外观页确认选中项回显为深色
        await openAppearanceSetting(restarted.page);
        await expect(colorModeRadio(restarted.page, '深色')).toBeChecked();
    });

    test('切换界面字号后写入配置，重进页面仍回显所选档位', async ({ session, settingsPage, userDataDir }) => {
        const page = session.page;
        await openAppearanceSetting(page);

        // 全新配置的默认字号是「大」
        await expect(fontSizeButton(page, '大')).toBeChecked();

        await fontSizeButton(page, '小').click();

        await expect.poll(() => readConfigValue(userDataDir, 'appearance.fontSize')).toBe('fontSizeSmall');

        // 重进页面：选中档位来自后端回读，而不是页面里的临时 state
        await settingsPage.reload(colorModeRadio(page, '深色'));
        await expect(fontSizeButton(page, '小')).toBeChecked();
        await expect(fontSizeButton(page, '大')).not.toBeChecked();
    });

    test('切换界面语言后写入配置，重进页面按所选语言渲染', async ({ session, settingsPage, userDataDir }) => {
        const page = session.page;
        await openAppearanceSetting(page);

        await settingsPage.chooseInRow('language', 'English');

        await expect.poll(() => readConfigValue(userDataDir, 'i18n.language')).toBe('en-US');

        // 重进页面：整个界面按持久化的语言设置渲染成英文，语言下拉也停在 English
        await settingsPage.reload(page.getByRole('heading', { name: 'Appearance' }));
        await expect(settingsPage.selectInRow('language')).toHaveText('English');
    });

    test('主题从深色切回浅色同样落盘，重启后不回弹到深色', async ({ openSession, userDataDir }) => {
        const first = await openSession();
        await openAppearanceSetting(first.page);

        // 先切到深色，让配置里存在一个非默认值
        await switchTheme(first.page, '深色');
        await expect.poll(() => readConfigValue(userDataDir, 'appearance.theme')).toBe('dark');

        // 再切回浅色，验证「写回默认值」同样真实覆盖配置文件
        await switchTheme(first.page, '浅色');
        await expect.poll(() => readConfigValue(userDataDir, 'appearance.theme')).toBe('light');
        await first.close();

        const restarted = await openSession();
        await expect(restarted.page.getByTestId(APP_SHELL_TESTIDS.root)).toHaveAttribute('data-theme', 'light');
        await openAppearanceSetting(restarted.page);
        await expect(colorModeRadio(restarted.page, '浅色')).toBeChecked();
    });

    test('选完主题立刻切到别的设置栏目，主题仍会落盘并在重进后回显选中', async ({
        session,
        settingsPage,
        userDataDir,
    }) => {
        const page = session.page;
        await openAppearanceSetting(page);

        await colorModeRadio(page, '深色').click();
        await expect(page.getByTestId(APP_SHELL_TESTIDS.root)).toHaveAttribute('data-theme', 'dark');

        // 关键：点完立刻离开，不给 600ms 防抖留时间。
        await settingsPage.switchSection('proxy', page.getByRole('heading', { name: '网络代理' }));

        await expect.poll(() => readConfigValue(userDataDir, 'appearance.theme')).toBe('dark');

        // 回到该页：选中态来自后端回读
        await settingsPage.switchSection('appearance', colorModeRadio(page, '深色'));
        await expect(colorModeRadio(page, '深色')).toBeChecked();
    });

    test('切换高间距主题后标题栏保持 32px，窗口控件不被裁切', async ({ session }) => {
        const page = session.page;
        await openAppearanceSetting(page);

        const header = page.getByTestId(APP_SHELL_TESTIDS.titleBarHeader);
        // Linux 使用自绘最小化/最大化/关闭按钮；Windows 使用原生 titleBarOverlay（支持 Win11 Snap Layouts），不渲染重复 HTML 按钮。
        const hasCustomWindowControls = process.platform === 'linux';
        const minimize = page.getByRole('button', { name: '最小化' });
        const minimizeIcon = page.getByTestId(APP_SHELL_TESTIDS.titleBarMinimizeIcon);
        if (hasCustomWindowControls) {
            await expect(minimize).toBeVisible();
        } else if (process.platform === 'win32') {
            await expect(minimize).toHaveCount(0);
        }

        // Matcha / Y2K 的 Astryx spacing 基数是 6px 而非 4px。标题栏若继续用
        // h-8/w-11 这类 spacing 工具类，会膨胀到 48px 并被固定 32px 的 header 裁掉。
        // 断言用区间而不是精确像素：跨 DPI/字体回退允许 1px 取整误差，
        // 但「32px 设计值」与「被 spacing 放大到 48px」之间仍有足够宽的区分带。
        for (const [label, slug] of [['Y2K', 'dp-y2k'], ['Matcha', 'dp-matcha']] as const) {
            await page.getByText(label, { exact: true }).click();
            await expect(page.getByTestId(APP_SHELL_TESTIDS.root)).toHaveAttribute('data-astryx-theme', slug);

            const headerBox = await header.boundingBox();
            expect(headerBox?.height).toBeGreaterThanOrEqual(31);
            expect(headerBox?.height).toBeLessThanOrEqual(33);

            // 左上角统一侧栏开关与历史导航按钮同样锁定像素尺寸，高间距主题下不得被放大裁切
            const sidebarToggleBox = await page.getByTestId(APP_SHELL_TESTIDS.titleBarSidebarToggle).boundingBox();
            const backBtnBox = await page.getByTestId(APP_SHELL_TESTIDS.titleBarBack).boundingBox();
            expect(sidebarToggleBox?.height).toBeGreaterThanOrEqual(23);
            expect(sidebarToggleBox?.height).toBeLessThanOrEqual(25);
            expect(backBtnBox?.height).toBeGreaterThanOrEqual(23);
            expect(backBtnBox?.height).toBeLessThanOrEqual(25);
            expect((sidebarToggleBox?.x ?? 0)).toBeLessThan(backBtnBox?.x ?? 0);

            if (hasCustomWindowControls) {
                const controlBox = await minimize.boundingBox();
                const iconBox = await minimizeIcon.boundingBox();
                expect(controlBox?.width).toBeGreaterThanOrEqual(43);
                expect(controlBox?.width).toBeLessThanOrEqual(45);
                expect(controlBox?.height).toBeGreaterThanOrEqual(31);
                expect(controlBox?.height).toBeLessThanOrEqual(33);
                expect(controlBox?.y).toBeLessThanOrEqual(1);
                expect(iconBox?.height).toBeGreaterThanOrEqual(13);
                expect(iconBox?.height).toBeLessThanOrEqual(15);
                expect((iconBox?.y ?? 0) + (iconBox?.height ?? 0)).toBeLessThanOrEqual(32);
            }
        }
    });
});
