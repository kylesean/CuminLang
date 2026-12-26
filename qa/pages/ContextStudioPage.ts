import type { Locator, Page } from '@playwright/test';
import { NAV_TESTIDS } from '../../src/common/constants/qa-testids';

/** 语境工坊顶部视图模式。 */
export type ContextStudioView = 'workspace' | 'review' | 'memory';

/** 语境工坊左栏资产分类。 */
export type ContextStudioCategory = 'all' | 'words' | 'sentences';

/** 金句主动回忆评分档位。 */
export type SentenceReviewRating = 'again' | 'hard' | 'good';

const VIEW_LABEL_PATTERNS: Record<ContextStudioView, RegExp> = {
    workspace: /^(语境资产|Context Assets)$/,
    review: /^(今日训练|Today's Training)(\s*\(\d+\))?$/,
    memory: /^(记忆全景|Memory Map|Memory Overview)$/,
};

const CATEGORY_LABEL_PATTERNS: Record<ContextStudioCategory, RegExp> = {
    all: /^(全部资产|All)(\s+\d+|\d+)?$/,
    words: /^(生词库|Words)(\s+\d+|\d+)?$/,
    sentences: /^(收藏金句|Sentences)(\s+\d+|\d+)?$/,
};

const SENTENCE_RATING_PATTERNS: Record<SentenceReviewRating, RegExp> = {
    again: /^(没想起|Missed)$/,
    hard: /^(有点卡壳|Hesitated)$/,
    good: /^(脱口而出|Fluent)$/,
};

/**
 * 语境工坊 Page Object：只封装导航、视图切换、资产定位与金句复习语义动作，不包含断言。
 */
export class ContextStudioPage {
    public constructor(public readonly page: Page) {}

    /** 通过左侧主导航栏进入语境工坊（`/context-studio`）。 */
    public async openFromNav(): Promise<void> {
        await this.page.getByTestId(NAV_TESTIDS.vocabulary).click();
    }

    /** 通过 HashRouter 直达 `/context-studio`（可选指定视图参数）。 */
    public async openByHash(view?: 'review' | 'memory'): Promise<void> {
        const target = view ? `#/context-studio?view=${view}` : '#/context-studio';
        await this.page.evaluate((hash) => {
            window.location.hash = hash;
        }, target);
    }

    /** 切换顶部工坊视图（语境资产 / 今日训练 / 记忆全景）。 */
    public async switchView(view: ContextStudioView): Promise<void> {
        await this.page.getByRole('radio', { name: VIEW_LABEL_PATTERNS[view] }).click();
    }

    /** 切换左栏资产分类（全部资产 / 生词库 / 收藏金句）。 */
    public async selectCategory(category: ContextStudioCategory): Promise<void> {
        await this.page.getByRole('button', { name: CATEGORY_LABEL_PATTERNS[category] }).click();
    }

    /** 按文案定位工作台列表中的生词或金句资产卡片。 */
    public assetCard(text: string | RegExp): Locator {
        return this.page.getByRole('button').filter({ hasText: text });
    }

    /**
     * 在「今日训练」中切入收藏金句模式。
     *
     * 存在待复习生词时顶部显示「金句 (N)」分段单选；无待复习生词时清零页提供
     * 「练练收藏金句 (N)」按钮，用 `.or()` 统一两种合法入口。
     */
    public async switchToSentenceReviewMode(): Promise<void> {
        const segmentedRadio = this.page.getByRole('radio', {
            name: /^(金句|Sentences)\s*\(\d+\)$/,
        });
        const emptyQueueCta = this.page.getByRole('button', {
            name: /^(练练收藏金句|Practice saved sentences)\s*\(\d+\)$/,
        });
        await segmentedRadio.or(emptyQueueCta).click();
    }

    /** 在金句回忆卡中点击「显示英文表达」揭示原文。 */
    public async revealSentenceExpression(): Promise<void> {
        await this.page.getByRole('button', { name: /^(显示英文表达|Show Expression)/ }).click();
    }

    /** 在已揭示的金句回忆卡上提交评分（没想起 / 有点卡壳 / 脱口而出）。 */
    public async rateSentence(rating: SentenceReviewRating): Promise<void> {
        await this.page.getByRole('button', { name: SENTENCE_RATING_PATTERNS[rating] }).click();
    }

    /** 本轮金句回忆完成态标题定位器。 */
    public sentenceReviewCompletionHeading(): Locator {
        return this.page.getByRole('heading', {
            name: /^(本轮金句表达回忆完成|Sentence recall complete)$/,
        });
    }
}
