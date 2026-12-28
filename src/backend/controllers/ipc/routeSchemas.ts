import { z } from 'zod';

import { isAllowedProviderEndpoint } from '@/common/constants/cloud-ai-provider-presets';
import type { SimpleClipQuery } from '@/common/api/dto';import {
    APPEARANCE_THEME_FAMILIES,
    type AppearanceSettingVO,
} from '@/common/contracts/appearance-setting-vo';
import type { MobileAccessSettingSaveVO } from '@/common/contracts/mobile-access-setting-vo';
import type { ProxySettingSaveVO } from '@/common/contracts/proxy-setting-vo';
import {
    CHUNK_HIGHLIGHT_MODES,
    DAILY_GOAL_MINUTES_OPTIONS,
    END_RECAP_MODES,
    PRONUNCIATION_COACH_LEVELS,
    SLOW_REPLAY_RATES,
    type RuntimeSettingSaveRequest,
} from '@/common/contracts/runtime-settings';
import type {
    SentencePracticeDictationParams,
    SentencePracticeShadowingParams,
} from '@/common/contracts/sentence-practice';
import type { StorageSettingVO } from '@/common/contracts/storage-setting-vo';
import type { SubtitleTimestampAdjustmentInput } from '@/common/contracts/subtitle-timestamp-adjustment';
import { TRANSCRIPTION_ENGINES, type TranscriptionEngine } from '@/common/contracts/transcription-engine';
import type { YoutubeImportSettingSaveVO } from '@/common/contracts/youtube-import';
import type {
    ChatSendMessageParams,
    ChatSessionCloseParams,
    ChatSessionCreateParams,
    ChatSessionStopParams,
    ChatSessionUpdatePresetParams,
    ChatTranscribeAudioParams,
    CompleteSentenceParams,
    LearningMessageBlock,
    LearningPromptPresetResetParams,
    LearningPromptPresetSaveParams,
    SentenceStudyNoteGetParams,
    SentenceStudyNoteSaveParams,
} from '@/common/types/chat';
import { SentenceStudyCardSchema } from '@/common/types/aiRes/AiUnifiedAnalysisRes';
import { ClipSrtLineSchema } from '@/common/types/clipMeta/ClipMetaDataV1';
import type { WindowState } from '@/common/types/Types';
import type { EngineSelectionSettingVO } from '@/common/types/vo/engine-selection-setting-vo';
import type { LearningSettingSaveVO } from '@/common/types/vo/learning-setting-vo';
import type { ServiceCredentialSettingSaveVO } from '@/common/types/vo/service-credentials-setting-vo';
import type { ShortcutSettingSaveVO } from '@/common/types/vo/shortcut-setting-vo';
import { VOCABULARY_GUIDANCE_LEVELS } from '@/common/types/vocabulary';
import { AI_API_FORMATS, type AiApiFormat } from '@/common/utils/cloud-ai-api-format';
import { validateCustomProxyUrl } from '@/common/utils/proxy-url';

/** 非空字符串基础校验。 */
export const nonEmptyStringSchema = z.string().min(1);

/** 正整数 ID 基础校验。 */
export const positiveIntSchema = z.number().int().positive();

/** 有限非负浮点数（秒/毫秒位置）基础校验。 */
export const finiteNonNegativeNumberSchema = z.number().finite().min(0);

/** 云端 API 格式枚举校验。 */
const aiApiFormatSchema: z.ZodType<AiApiFormat> = z.enum(
    AI_API_FORMATS as unknown as [AiApiFormat, ...AiApiFormat[]],
);

/** 主窗口目标状态校验。 */
export const windowStateSchema: z.ZodType<WindowState> = z.enum([
    'normal',
    'maximized',
    'minimized',
    'fullscreen',
    'closed',
    'home',
    'player',
]);

/** 运行时单键设置保存请求校验架构。 */
export const runtimeSettingSaveSchema: z.ZodType<RuntimeSettingSaveRequest> = z.object({
    key: z.enum([
        'appearance.theme',
        'appearance.themeFamily',
        'appearance.transcriptPosition',
        'player.autoPlayNext',
        'player.pauseOnWordHover',
        'player.vocabularyGuidance',
        'player.adaptiveChinese',
        'player.sceneCues',
        'player.chunkHighlight',
        'player.slowReplayRate',
        'pronunciation.coachLevel',
        'pronunciation.connectedSpeechHints',
        'learning.endRecapMode',
        'learning.dailyGoalMinutes',
        'subtitle.autoRefineWithLocalAsr',
        'userSelect.playbackRateStack',
        'providers.embedding',
        'learning.activePromptPresetId',
    ]),
    value: z.string(),
});

const providerProfileSaveSchema = z.object({
    id: z.string(),
    name: z.string(),
    apiFormat: aiApiFormatSchema,
    endpoint: z.string().refine(isAllowedProviderEndpoint, {
        message: '接口地址必须使用 https://，或使用本机/局域网推理服务的 http:// 地址',
    }),
    key: z.string().optional(),
    clearKey: z.boolean().optional(),
    models: z.array(z.string()),
    disabledModels: z.array(z.string()).optional(),
});

/** 云端服务凭据保存请求校验架构。 */
export const serviceCredentialSaveSchema: z.ZodType<ServiceCredentialSettingSaveVO> = z.object({
    openai: z.object({
        embeddingModel: z.string().optional(),
        activeProviderId: z.string().optional(),
        providers: z.array(providerProfileSaveSchema),
    }),
});

/** 功能与引擎选择保存请求校验架构。 */
export const engineSelectionSaveSchema: z.ZodType<EngineSelectionSettingVO> = z.object({
    openai: z.object({
        enableSentenceLearning: z.boolean(),
        featureModels: z.object({
            sentenceLearning: z.string(),
            subtitleTranslation: z.string(),
            dictionary: z.string(),
        }),
    }),
    providers: z.object({
        subtitleTranslationEngine: z.enum(['openai', 'none', 'invalid']),
        dictionaryEngine: z.enum(['openai', 'none', 'invalid']),
        embeddingEngine: z.enum(['auto', 'local', 'openai', 'none', 'invalid']).optional(),
    }),
    invalidValues: z.object({
        'providers.subtitleTranslation': z.string().optional(),
        'providers.dictionary': z.string().optional(),
        'providers.embedding': z.string().optional(),
    }),
});

/** 转录引擎枚举校验架构。 */
export const transcriptionEngineSchema: z.ZodType<TranscriptionEngine> = z.enum(
    TRANSCRIPTION_ENGINES as unknown as [TranscriptionEngine, ...TranscriptionEngine[]],
);

/** 快捷键设置保存请求校验架构。 */
export const shortcutSettingSaveSchema: z.ZodType<ShortcutSettingSaveVO> = z.object({
    previousSentence: z.string(),
    nextSentence: z.string(),
    repeatSentence: z.string(),
    playPause: z.string(),
    repeatSingleSentence: z.string(),
    autoPause: z.string(),
    toggleEnglishDisplay: z.string(),
    toggleChineseDisplay: z.string(),
    toggleBilingualDisplay: z.string(),
    toggleWordLevelDisplay: z.string(),
    nextTheme: z.string(),
    adjustBeginMinus: z.string(),
    adjustBeginPlus: z.string(),
    adjustEndMinus: z.string(),
    adjustEndPlus: z.string(),
    clearAdjust: z.string(),
    nextPlaybackRate: z.string(),
    aiChat: z.string(),
    openControlPanel: z.string(),
    volumeUp: z.string(),
    volumeDown: z.string(),
    seekBackward: z.string(),
    seekForward: z.string(),
    peekSubtitle: z.string(),
    slowReplaySentence: z.string(),
});

/** 学习与播放设置保存请求校验架构。 */
export const learningSettingSaveSchema: z.ZodType<LearningSettingSaveVO> = z.object({
    autoPlayNext: z.boolean(),
    pauseOnWordHover: z.boolean(),
    vocabularyGuidance: z.enum(VOCABULARY_GUIDANCE_LEVELS),
    adaptiveChinese: z.boolean(),
    sceneCues: z.boolean(),
    autoRefineWithLocalAsr: z.boolean(),
    chunkHighlight: z.enum(CHUNK_HIGHLIGHT_MODES),
    slowReplayRate: z.enum(SLOW_REPLAY_RATES),
    coachLevel: z.enum(PRONUNCIATION_COACH_LEVELS),
    connectedSpeechHints: z.boolean(),
    endRecapMode: z.enum(END_RECAP_MODES),
    dailyGoalMinutes: z.enum(DAILY_GOAL_MINUTES_OPTIONS),
});

/** 外观设置保存请求校验架构。 */
export const appearanceSettingSchema: z.ZodType<AppearanceSettingVO> = z.object({
    theme: z.enum(['dark', 'light', 'system']),
    themeFamily: z.enum(APPEARANCE_THEME_FAMILIES).optional(),
    fontSize: z.enum(['fontSizeSmall', 'fontSizeMedium', 'fontSizeLarge']),
    language: z.enum(['system', 'zh-CN', 'en-US']),
    transcriptPosition: z.enum(['right', 'left']).optional(),
});

/** 存储路径设置保存请求校验架构。 */
export const storageSettingSchema: z.ZodType<StorageSettingVO> = z.object({
    path: z.string(),
});

/** 代理设置保存请求校验架构。 */
export const proxySettingSaveSchema: z.ZodType<ProxySettingSaveVO> = z.object({
    mode: z.enum(['system', 'custom', 'none']),
    url: z.string(),
    bypassRules: z.string(),
}).superRefine((value, ctx) => {
    if (value.mode === 'custom' && value.url.trim().length > 0) {
        const check = validateCustomProxyUrl(value.url);
        if (!check.valid) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ['url'],
                message: check.message,
            });
        }
    }
});

/** 手机端访问设置保存请求校验架构。 */
export const mobileAccessSettingSaveSchema: z.ZodType<MobileAccessSettingSaveVO> = z.object({
    enabled: z.boolean(),
    port: z.number().int().min(1).max(65535),
    bindScope: z.enum(['loopback', 'lan']).optional(),
});

/** YouTube 导入设置保存请求校验架构。 */
export const youtubeImportSettingSaveSchema: z.ZodType<YoutubeImportSettingSaveVO> = z.object({
    enabled: z.boolean(),
    cookiesFilePath: z.string(),
});

const learningMessageBlockSchema: z.ZodType<LearningMessageBlock> = z.discriminatedUnion('kind', [
    z.object({
        kind: z.literal('text'),
        text: z.string(),
    }),
    z.object({
        kind: z.literal('search'),
        queries: z.array(z.string()),
        hits: z.array(z.object({
            index: z.number().int().min(0),
            text: z.string(),
        })),
        total: z.number().int().min(0),
        running: z.boolean(),
    }),
    z.object({
        kind: z.literal('context'),
        range: z.object({
            start: z.number().int().min(0),
            end: z.number().int().min(0),
        }).nullable(),
        running: z.boolean(),
    }),
    z.object({
        kind: z.literal('error'),
        text: z.string(),
    }),
]);

const persistedChatMessageSchema = z.object({
    id: nonEmptyStringSchema,
    role: z.enum(['user', 'assistant']),
    blocks: z.array(learningMessageBlockSchema),
    plainText: z.string(),
});

/** 整句学习会话创建请求校验架构。 */
export const chatSessionCreateSchema: z.ZodType<ChatSessionCreateParams> = z.object({
    videoId: nonEmptyStringSchema,
    originalTopic: z.string(),
    paragraphLines: z.array(z.string()),
    subtitleFileHash: nonEmptyStringSchema,
    anchorSentenceIndex: z.number().int().min(0),
    sentenceKey: z.string().optional(),
    presetId: z.string().optional(),
    customPromptOverride: z.string().optional(),
    memoryHints: z.object({
        focusWords: z.array(z.string()),
        masteredWords: z.array(z.string()),
    }).optional(),
    restoredMessages: z.array(persistedChatMessageSchema).optional(),
}) as z.ZodType<ChatSessionCreateParams>;

export const chatSessionUpdatePresetSchema: z.ZodType<ChatSessionUpdatePresetParams> = z.object({
    sessionId: nonEmptyStringSchema,
    presetId: z.string().optional(),
    customPromptOverride: z.string().optional(),
});

export const sentenceStudyNoteGetSchema: z.ZodType<SentenceStudyNoteGetParams> = z.object({
    fileHash: nonEmptyStringSchema,
    sentenceIndex: z.number().int().min(0),
});

export const sentenceStudyNoteSaveSchema: z.ZodType<SentenceStudyNoteSaveParams> = z.object({
    sentenceKey: nonEmptyStringSchema,
    videoId: nonEmptyStringSchema,
    fileHash: nonEmptyStringSchema,
    sentenceIndex: z.number().int().min(0),
    originalText: z.string(),
    studyCard: SentenceStudyCardSchema.nullable().optional(),
    noteSummary: z.string().optional(),
    messages: z.array(persistedChatMessageSchema).optional(),
    presetId: z.string().nullable().optional(),
}) as z.ZodType<SentenceStudyNoteSaveParams>;

export const learningPromptPresetSaveSchema: z.ZodType<LearningPromptPresetSaveParams> = z.object({
    id: nonEmptyStringSchema,
    name: nonEmptyStringSchema,
    description: z.string().optional(),
    roleMode: z.enum(['study', 'tutor', 'listening', 'custom']).optional(),
    systemPrompt: nonEmptyStringSchema,
    setAsActive: z.boolean().optional(),
});

export const learningPromptPresetResetSchema: z.ZodType<LearningPromptPresetResetParams> = z.object({
    id: nonEmptyStringSchema,
});

export const chatTranscribeAudioSchema: z.ZodType<ChatTranscribeAudioParams> = z.object({
    audio: z.instanceof(Uint8Array),
    language: z.string().optional(),
});

/** 整句学习发送消息请求校验架构。 */
export const chatSendMessageSchema: z.ZodType<ChatSendMessageParams> = z.object({
    sessionId: nonEmptyStringSchema,
    content: nonEmptyStringSchema,
});

/** 整句学习关闭会话请求校验架构。 */
export const chatSessionCloseSchema: z.ZodType<ChatSessionCloseParams> = z.object({
    sessionId: nonEmptyStringSchema,
});

/** 整句学习停止生成请求校验架构。 */
export const chatSessionStopSchema: z.ZodType<ChatSessionStopParams> = z.object({
    sessionId: nonEmptyStringSchema,
});

/** 完整句补全请求校验架构。 */
export const completeSentenceSchema: z.ZodType<CompleteSentenceParams> = z.object({
    text: z.string(),
    precedingLines: z.array(z.string()),
    followingLines: z.array(z.string()),
});

/** 视频学习片段分页检索条件校验架构。 */
export const simpleClipQuerySchema: z.ZodType<SimpleClipQuery> = z.object({
    word: z.string(),
    page: positiveIntSchema.optional(),
    pageSize: positiveIntSchema.optional(),
});

/** 收藏/视频学习片段字幕行集合校验架构。 */
export const clipContentLinesSchema = z.array(ClipSrtLineSchema);

/** 字幕时间戳调整写入请求校验架构。 */
export const subtitleTimestampAdjustmentInputSchema: z.ZodType<SubtitleTimestampAdjustmentInput> = z.object({
    id: z.number().int().optional(),
    key: nonEmptyStringSchema,
    subtitle_path: z.string().nullable().optional(),
    subtitle_hash: z.string().nullable().optional(),
    start_at: z.number().finite().nullable().optional(),
    end_at: z.number().finite().nullable().optional(),
    created_at: z.string().optional(),
    updated_at: z.string().optional(),
});

/** 跟读录音评分请求校验架构。 */
export const shadowingParamsSchema: z.ZodType<SentencePracticeShadowingParams> = z.object({
    fileHash: nonEmptyStringSchema,
    sentenceIndex: z.number().int().min(0),
    audio: z.instanceof(Uint8Array),
    expectedText: z.string(),
    referenceDurationSec: z.number().positive().max(600).optional(),
    mediaPath: z.string().nullable().optional(),
    clipRange: z.object({
        start: z.number().nonnegative(),
        end: z.number().nonnegative(),
    }).optional(),
});

/** 听写文本评分请求校验架构。 */
export const dictationParamsSchema: z.ZodType<SentencePracticeDictationParams> = z.object({
    fileHash: nonEmptyStringSchema,
    sentenceIndex: z.number().int().min(0),
    typedText: z.string(),
    expectedText: nonEmptyStringSchema,
});
