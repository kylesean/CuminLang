import { expect } from '@playwright/test';
import { test } from '../../support/fixtures';
import { DEMO_CLIP_CUES } from '../../../src/common/constants/demoClip';
import { PLAYER_UI_TESTIDS } from '../../../src/common/constants/qa-testids';

/**
 * 零等待示范片段核心学习旅程：
 * 空首页点击示范片段入口 → 自动入库并跳转播放页 → 音频媒体就绪且 5 条示范字幕卡片渲染可见
 * → 返回首页确认已沉淀至「最近观看」。
 */
test.describe('内置示范片段体验链路', () => {
    test('空首页一键启动示范片段，音频与 5 条示范字幕就绪且返回首页已入库最近观看 @smoke', async ({
        session,
        playerPage,
    }) => {
        const { page } = session;
        await page.setViewportSize({ width: 1440, height: 900 });

        const demoButton = page.getByTestId('home-demo-clip-btn');
        await expect(demoButton).toBeVisible({ timeout: 15_000 });
        await demoButton.click();

        await expect(page).toHaveURL(/#\/player\/.+/, { timeout: 20_000 });

        // 示范片段为纯本地 20s PCM WAV，自动切入播客模式并在底层挂载 <audio> 元素
        await playerPage.waitUntilVideoReady(20_000);
        const mediaState = await playerPage.readPlaybackState();
        expect(mediaState.hasError).toBe(false);
        expect(mediaState.duration).toBeGreaterThanOrEqual(15);

        await expect(page.getByTestId(PLAYER_UI_TESTIDS.podcastSentenceCounter)).toBeVisible({
            timeout: 20_000,
        });

        // 播客模式默认收起侧栏文稿，展开后验证全部 5 条示范字幕卡片渲染可见
        const transcriptToggle = page.getByTestId(PLAYER_UI_TESTIDS.podcastTranscriptToggle);
        await expect(transcriptToggle).toBeVisible();
        if ((await transcriptToggle.getAttribute('aria-pressed')) !== 'true') {
            await transcriptToggle.click();
        }
        await expect(transcriptToggle).toHaveAttribute('aria-pressed', 'true');

        const cards = playerPage.sentenceCards();
        await expect(cards).toHaveCount(DEMO_CLIP_CUES.length, { timeout: 20_000 });
        await expect(cards.first()).toBeVisible();
        await expect(cards.first()).toContainText('Welcome to CuminLang');
        await expect(cards.last()).toBeVisible();
        await expect(cards.last()).toContainText('Context Studio');

        // 返回首页：示范片段已写入 watch_history，不再停留在空首页引导态
        await playerPage.goBack();
        const historyCard = playerPage.historyCards().first();
        await expect(historyCard).toBeVisible({ timeout: 15_000 });
        await expect(historyCard).toHaveAttribute('data-video-id', /.+/);
    });
});
