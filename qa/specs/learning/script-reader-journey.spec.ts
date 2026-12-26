import { expect } from '@playwright/test';
import { test } from '../../support/fixtures';
import { isFatalProcessGone } from '../../support/observation';
import { NAV_TESTIDS } from '../../../src/common/constants/qa-testids';

const TARGET_WORD = 'steady';

/**
 * 精读文稿端到端学习旅程：
 * 双语夹具入库 → 进入「精读文稿」（`/reader`）→ 验证文档列表抽屉与双语正文渲染
 * → 点击文稿内单词弹出本地内置词典查词浮层 → 跳回播放页与首页，全程无页面错误或进程异常。
 */
test.describe('精读文稿阅读与查词链路', () => {
    test('双语夹具入库后可在精读文稿浏览文档列表、点击单词命中内置词典并无异常返回播放页与首页', async ({
        session,
        playerPage,
    }) => {
        const { page } = session;

        // 1. 通过双语夹具真实入库，确保本地数据库存在带双语 SRT 的篇目
        await playerPage.openFixture();
        await expect(
            playerPage.sentenceCards().filter({ hasText: 'The player keeps' }).first(),
        ).toBeVisible({ timeout: 30_000 });

        // 2. 返回首页并从主导航进入「精读文稿」
        await playerPage.goBack();
        await page.getByTestId(NAV_TESTIDS.reader).click();
        await expect(page).toHaveURL(/#\/reader/);

        // 3. 验证顶部切篇器与文稿列表抽屉展示已入库篇目
        const docSwitcher = page.getByTestId('script-doc-switcher');
        await expect(docSwitcher).toBeVisible({ timeout: 15_000 });
        await expect(docSwitcher).toContainText(/qa-bilingual/i);

        await docSwitcher.click();
        const docDrawer = page.getByRole('dialog', {
            name: /^(切换精读文稿|Switch reading script)$/,
        });
        await expect(docDrawer).toBeVisible();
        const fixtureDocItem = docDrawer.getByRole('button', { name: /qa-bilingual/i }).first();
        await expect(fixtureDocItem).toBeVisible();
        await fixtureDocItem.click();
        await expect(docDrawer).toHaveCount(0);

        // 4. 验证文稿阅读画布成功渲染双语字幕正文
        const canvas = page.getByRole('region', {
            name: /^(文稿阅读画布|Script reader canvas)$/,
        });
        await expect(canvas).toBeVisible();
        await expect(canvas).toContainText('The player keeps your reading position steady', {
            timeout: 15_000,
        });
        await expect(canvas).toContainText('界面重新排版时');

        // 5. 在精读文稿正文中点击单词，确认查词浮层弹出并命中本地内置词典
        const wordButton = canvas.getByRole('button', { name: TARGET_WORD, exact: true }).first();
        await expect(wordButton).toBeVisible();
        await wordButton.click();

        const popover = page.getByRole('dialog', { name: TARGET_WORD });
        await expect(popover).toBeVisible({ timeout: 10_000 });
        await expect(popover).toContainText(/[\u4e00-\u9fa5]/, { timeout: 10_000 });
        await expect(
            popover.getByRole('button', { name: /^(收藏到语境工坊|Save to Context Studio)$/ }),
        ).toBeVisible();

        await page.keyboard.press('Escape');
        await expect(popover).toHaveCount(0);

        // 6. 从精读文稿跳回播放页，再后退回精读文稿并返回首页，验证全程无页面错误与进程异常
        await page.getByRole('button', { name: /^(观看视频|Watch)$/ }).click();
        await expect(page).toHaveURL(/#\/player\/.+/);
        await expect(playerPage.sentenceCards().first()).toBeVisible({ timeout: 30_000 });

        await playerPage.goBack();
        await expect(page).toHaveURL(/#\/reader/);
        await page.getByTestId(NAV_TESTIDS.home).click();
        await expect(playerPage.historyCards().first()).toBeVisible({ timeout: 15_000 });
        expect(session.pageObservation.takePageErrors()).toEqual([]);
        expect((await session.takeProcessGone()).filter(isFatalProcessGone)).toEqual([]);
    });
});
