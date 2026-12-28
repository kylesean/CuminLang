import type { VocabularyGuidance } from '@/common/types/vocabulary';
import type {
    ChunkHighlightMode,
    DailyGoalMinutes,
    EndRecapMode,
    PronunciationCoachLevel,
    SlowReplayRate,
} from '@/common/contracts/runtime-settings';

/**
 * 学习与播放偏好设置详情 VO。
 */
export interface LearningSettingDetailVO {
    /** 文件夹播放模式下自动连播下一集。 */
    autoPlayNext: boolean;
    /** 悬停字幕单词时自动暂停。 */
    pauseOnWordHover: boolean;
    /** 字幕词汇引导强度。 */
    vocabularyGuidance: VocabularyGuidance;
    /** 理解度高时自适应弱化中文译文。 */
    adaptiveChinese: boolean;
    /** 显示换人说话与场景分割路标。 */
    sceneCues: boolean;
    /** 本地 ASR 就绪时后台自动精修外部字幕。 */
    autoRefineWithLocalAsr: boolean;
    /** 字幕语块高亮强度。 */
    chunkHighlight: ChunkHighlightMode;
    /** 慢速回弹当前句的目标倍速。 */
    slowReplayRate: SlowReplayRate;
    /** 跟读发音私教级别。 */
    coachLevel: PronunciationCoachLevel;
    /** 显示连读与弱读提示。 */
    connectedSpeechHints: boolean;
    /** 片尾学习战报展示策略。 */
    endRecapMode: EndRecapMode;
    /** 每日主线目标时长（分钟）。 */
    dailyGoalMinutes: DailyGoalMinutes;
}

/**
 * 学习与播放偏好设置保存 VO。
 */
export type LearningSettingSaveVO = LearningSettingDetailVO;
