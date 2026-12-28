import type { SettingKey } from '@/common/types/store_schema';

/** 字幕语块高亮强度枚举。 */
export const CHUNK_HIGHLIGHT_MODES = ['off', 'subtle', 'active'] as const;
export type ChunkHighlightMode = (typeof CHUNK_HIGHLIGHT_MODES)[number];

/** 慢速回弹当前句的目标倍速枚举。 */
export const SLOW_REPLAY_RATES = ['0.7', '0.75', '0.8', '0.85'] as const;
export type SlowReplayRate = (typeof SLOW_REPLAY_RATES)[number];

/** 跟读发音私教反馈级别枚举。 */
export const PRONUNCIATION_COACH_LEVELS = ['basic', 'phoneme'] as const;
export type PronunciationCoachLevel = (typeof PRONUNCIATION_COACH_LEVELS)[number];

/** 片尾学习战报触发方式枚举。 */
export const END_RECAP_MODES = ['banner', 'auto', 'off'] as const;
export type EndRecapMode = (typeof END_RECAP_MODES)[number];

/** 每日学习目标时长（分钟）枚举。 */
export const DAILY_GOAL_MINUTES_OPTIONS = ['5', '10', '15', '20'] as const;
export type DailyGoalMinutes = (typeof DAILY_GOAL_MINUTES_OPTIONS)[number];

/**
 * 渲染进程运行时确实需要读取的非敏感设置键。
 */
export const runtimeSettingKeys = [
    'shortcut.previousSentence',
    'shortcut.nextSentence',
    'shortcut.repeatSentence',
    'shortcut.playPause',
    'shortcut.repeatSingleSentence',
    'shortcut.autoPause',
    'shortcut.toggleEnglishDisplay',
    'shortcut.toggleChineseDisplay',
    'shortcut.toggleWordLevelDisplay',
    'shortcut.toggleBilingualDisplay',
    'shortcut.nextTheme',
    'shortcut.adjustBeginMinus',
    'shortcut.adjustBeginPlus',
    'shortcut.adjustEndMinus',
    'shortcut.adjustEndPlus',
    'shortcut.clearAdjust',
    'shortcut.nextPlaybackRate',
    'shortcut.aiChat',
    'shortcut.openControlPanel',
    'shortcut.volumeUp',
    'shortcut.volumeDown',
    'shortcut.seekBackward',
    'shortcut.seekForward',
    'shortcut.peekSubtitle',
    'shortcut.slowReplaySentence',
    'userSelect.playbackRateStack',
    'providers.subtitleTranslation',
    'providers.dictionary',
    'providers.embedding',
    'learning.activePromptPresetId',
    'learning.endRecapMode',
    'learning.dailyGoalMinutes',
    'appearance.theme',
    'appearance.themeFamily',
    'appearance.fontSize',
    'appearance.transcriptPosition',
    'i18n.language',
    'player.autoPlayNext',
    'player.pauseOnWordHover',
    'player.vocabularyGuidance',
    'player.adaptiveChinese',
    'player.sceneCues',
    'player.chunkHighlight',
    'player.slowReplayRate',
    'pronunciation.coachLevel',
    'pronunciation.connectedSpeechHints',
    'subtitle.autoRefineWithLocalAsr',
] as const satisfies readonly SettingKey[];

/**
 * 渲染进程运行时可见的设置键。
 */
export type RuntimeSettingKey = typeof runtimeSettingKeys[number];

/**
 * 播放器运行期间允许直接修改的设置键。
 */
export type RuntimeWritableSettingKey =
    | 'appearance.theme'
    | 'appearance.themeFamily'
    | 'appearance.transcriptPosition'
    | 'player.autoPlayNext'
    | 'player.pauseOnWordHover'
    | 'player.vocabularyGuidance'
    | 'player.adaptiveChinese'
    | 'player.sceneCues'
    | 'player.chunkHighlight'
    | 'player.slowReplayRate'
    | 'pronunciation.coachLevel'
    | 'pronunciation.connectedSpeechHints'
    | 'learning.endRecapMode'
    | 'learning.dailyGoalMinutes'
    | 'subtitle.autoRefineWithLocalAsr'
    | 'userSelect.playbackRateStack'
    | 'providers.embedding'
    | 'learning.activePromptPresetId';

/**
 * 渲染进程启动时使用的完整非敏感设置快照。
 */
export type RuntimeSettingsSnapshot = Record<RuntimeSettingKey, string>;

/**
 * 保存单个运行时设置的请求。
 */
export interface RuntimeSettingSaveRequest {
    /** 允许在播放器运行期间直接修改的设置键。 */
    key: RuntimeWritableSettingKey;
    /** 已序列化的设置值。 */
    value: string;
}

/**
 * 判断设置键是否允许同步到渲染进程。
 *
 * @param key 待检查的配置仓库键。
 * @returns 属于运行时非敏感设置集合时返回 `true`。
 */
export function isRuntimeSettingKey(key: SettingKey): key is RuntimeSettingKey {
    return (runtimeSettingKeys as readonly SettingKey[]).includes(key);
}
