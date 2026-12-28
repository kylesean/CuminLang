/**
 * 首页「今日学习主线（Daily Session Plan）」跨进程契约。
 */

export type DailySessionStuckReason = 'low_score' | 'pronunciation_tag' | 'frequent_replay';

/**
 * 一条待攻克的卡壳句。
 */
export interface DailySessionStuckSentenceVO {
    /** 所属视频观看记录 ID。 */
    videoId: string;
    /** 展示用视频标题。 */
    videoTitle: string;
    /** 字幕句序号（0-based）。 */
    sentenceIndex: number;
    /** 英文原句文本。 */
    text: string;
    /** 入选原因：近期跟读低分 > 发音收藏标签 > 高频回放/查词。 */
    reason: DailySessionStuckReason;
    /** 近期跟读得分（0-100，仅 low_score 携带）。 */
    score?: number;
}

/**
 * 最近可续读的精读文稿入口。
 */
export interface DailySessionLatestReaderVO {
    videoId: string;
    title: string;
}

/**
 * 首页每日学习主线聚合视图（纯 SQLite 查询，零磁盘扫描）。
 */
export interface DailySessionPlanVO {
    /** 每日学习目标分钟数（来自 `learning.dailyGoalMinutes`，默认 10）。 */
    goalMinutes: number;
    /** 到期闪卡词汇数量。 */
    dueWordCount: number;
    /** 到期收藏金句数量。 */
    dueSentenceCount: number;
    /** 1–3 条待攻克卡壳句（按低分 → 发音标记 → 高频回放回退）。 */
    stuckSentences: DailySessionStuckSentenceVO[];
    /** 最近可续读的带字幕文稿（若存在）。 */
    latestReader: DailySessionLatestReaderVO | null;
}
