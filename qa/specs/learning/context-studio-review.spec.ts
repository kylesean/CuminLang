import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect } from '@playwright/test';
import { ContextStudioPage } from '../../pages/ContextStudioPage';
import { PlayerPage } from '../../pages/PlayerPage';
import { test } from '../../support/fixtures';

interface SavedSentenceDbRow {
    sentence_key: string;
    text: string;
    review_reps: number;
    last_rating: string | null;
    due_at: string | null;
}

const TARGET_SENTENCE_EN = 'The player keeps your reading position steady while the layout changes.';
const TARGET_SENTENCE_ZH = '界面重新排版时，播放器会让你的阅读位置保持不动。';

/** 直接以只读方式读取本用例隔离 SQLite 中的收藏金句调度字段，验证真实落盘结果。 */
function readSavedSentencesFromDb(userDataDir: string): SavedSentenceDbRow[] {
    const dbPath = path.join(userDataDir, 'data-dev', 'dp_db.sqlite3');
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
        return db
            .prepare(
                'SELECT sentence_key, text, review_reps, last_rating, due_at FROM dp_saved_sentence ORDER BY id ASC',
            )
            .all() as unknown as SavedSentenceDbRow[];
    } finally {
        db.close();
    }
}

/**
 * 语境工坊金句收藏与主动回忆持久化闭环：
 * 播放页收藏双语金句 → 语境工坊工作台可见 → 进入「今日训练」切至金句模式
 * → 揭示英文表达并点击「脱口而出」完成 FSRS 评分 → 关停重启 Electron
 * → 直接核验隔离 SQLite 与重启回显确认 `review_reps=1`、`last_rating='good'`、`due_at` 已落盘。
 */
test.describe('语境工坊金句收藏与主动回忆持久化', () => {
    test('播放页收藏金句并在今日训练评分后，重启应用仍保留 FSRS 调度落盘 @smoke', async ({
        openSession,
        userDataDir,
    }) => {
        const first = await openSession();
        const { page } = first;
        const playerPage = new PlayerPage(page);
        const studioPage = new ContextStudioPage(page);

        // 选用双语夹具：ReviewSessionCanvas 只把带中文译文或笔记线索的金句纳入主动输出训练队列
        await playerPage.openFixture();
        const targetCard = playerPage.sentenceCards().filter({ hasText: 'The player keeps' }).first();
        await expect(targetCard).toBeVisible({ timeout: 30_000 });
        await playerPage.waitUntilVideoReady();
        if (!(await playerPage.readPlaybackState()).paused) {
            await playerPage.clickTransportButton('pause');
        }

        // SideSentence 浮层操作条默认 opacity-0，先 hover 显露再点击真实收藏按钮
        await targetCard.hover();
        const saveButton = targetCard.getByRole('button', {
            name: /^(收藏为金句到语境工坊|Save sentence to Context Studio)$/,
        });
        await expect(saveButton).toBeVisible();
        await saveButton.click();

        await expect(
            targetCard.getByRole('button', {
                name: /^(从语境工坊移除金句|Remove from Context Studio)$/,
            }),
        ).toBeVisible({ timeout: 10_000 });

        // 返回首页后通过主导航进入语境工坊
        await playerPage.goBack();
        await studioPage.openFromNav();
        await expect(page).toHaveURL(/#\/context-studio/);

        await studioPage.selectCategory('sentences');
        await expect(studioPage.assetCard(TARGET_SENTENCE_EN).first()).toBeVisible({ timeout: 15_000 });

        // 进入「今日训练」并切入收藏金句主动回忆模式
        await studioPage.switchView('review');
        await studioPage.switchToSentenceReviewMode();

        await expect(page.getByText(TARGET_SENTENCE_ZH)).toBeVisible({ timeout: 10_000 });
        await expect(page.getByText(TARGET_SENTENCE_EN)).toHaveCount(0);

        await studioPage.revealSentenceExpression();
        await expect(page.getByText(TARGET_SENTENCE_EN)).toBeVisible();

        await studioPage.rateSentence('good');
        await expect(studioPage.sentenceReviewCompletionHeading()).toBeVisible({ timeout: 10_000 });

        // 关闭首轮会话，确保 SQLite 事务与 WAL 落盘后再直接查库并冷启动第二会话
        await first.close();

        const dbRows = readSavedSentencesFromDb(userDataDir);
        expect(dbRows).toHaveLength(1);
        const persisted = dbRows[0];
        expect(persisted.text).toContain(TARGET_SENTENCE_EN);
        expect(persisted.review_reps).toBe(1);
        expect(persisted.last_rating).toBe('good');
        expect(persisted.due_at).toBeTruthy();
        expect(Number.isFinite(Date.parse(persisted.due_at ?? ''))).toBe(true);

        const restarted = await openSession();
        const restartedStudio = new ContextStudioPage(restarted.page);
        await restartedStudio.openFromNav();
        await expect(restarted.page).toHaveURL(/#\/context-studio/);
        await restartedStudio.selectCategory('sentences');
        await expect(restartedStudio.assetCard(TARGET_SENTENCE_EN).first()).toBeVisible({ timeout: 15_000 });

        const ipcSentences = await restarted.page.evaluate(async () => {
            const bridge = (window as unknown as {
                electron: {
                    call: (channel: string, payload?: unknown) => Promise<Array<{
                        sentenceKey: string;
                        reviewReps?: number;
                        lastRating?: string | null;
                        dueAt?: string | null;
                    }>>;
                };
            }).electron;
            return bridge.call('context-studio/list-saved-sentences', undefined);
        });
        const matched = ipcSentences.find((item) => item.sentenceKey === persisted.sentence_key);
        expect(matched).toBeDefined();
        expect(matched?.reviewReps).toBe(1);
        expect(matched?.lastRating).toBe('good');
        expect(matched?.dueAt).toBe(persisted.due_at);
    });
});
