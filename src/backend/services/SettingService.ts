import type { SettingKey } from '@/common/types/store_schema';
import { inject, injectable } from 'inversify';
import TYPES from '@/backend/ioc/types';
import { generateText } from 'ai';
import type AiProviderService from '@/backend/services/AiProviderService';
import StrUtil from '@/common/utils/str-util';
import { maskSecret } from '@/common/utils/secret-mask';
import {
    isAllowedProviderEndpoint,
    isLocalLlmEndpoint,
    resolveProviderEndpointHost,
} from '@/common/constants/cloud-ai-provider-presets';
import { getMainLogger } from '@/backend/infrastructure/logger';
import { runCloudLlmRequest } from '@/backend/infrastructure/ai/runCloudLlmRequest';
import type RendererEvents from '@/backend/services/gateways/renderer/RendererEvents';
import type { SettingsStore } from '@/backend/services/gateways/SettingsStore';
import type {
    CloudAiProviderProfileDetailVO,
    ServiceCredentialSettingDetailVO,
    ServiceCredentialSettingSaveVO,
} from '@/common/types/vo/service-credentials-setting-vo';
import {
    createDefaultProviderProfile,
    findProviderForModel,
    flattenEnabledProviderModels,
    parseStoredProviderKeys,
    parseStoredProviderProfiles,
    type PersistedCloudAiProvider,
} from '@/common/utils/cloud-ai-providers';
import type { StorageSettingVO } from '@/common/contracts/storage-setting-vo';
import type { EngineSelectionSettingVO } from '@/common/types/vo/engine-selection-setting-vo';
import type { ShortcutSettingDetailVO, ShortcutSettingSaveVO } from '@/common/types/vo/shortcut-setting-vo';
import type { LearningSettingDetailVO, LearningSettingSaveVO } from '@/common/types/vo/learning-setting-vo';
import type { ProxySettingDetailVO, ProxySettingSaveVO } from '@/common/contracts/proxy-setting-vo';
import { validateCustomProxyUrl } from '@/common/utils/proxy-url';
import {
    APPEARANCE_THEME_FAMILIES,
    type AppearanceSettingVO,
} from '@/common/contracts/appearance-setting-vo';
import { VOCABULARY_GUIDANCE_LEVELS } from '@/common/types/vocabulary';
import { readSystemProxy } from '@/backend/infrastructure/system/proxy/readSystemProxy';
import { AI_API_FORMATS } from '@/common/utils/cloud-ai-api-format';
import type StorageDirectoryProvider from '@/backend/services/gateways/storage/StorageDirectoryProvider';
import {
    CHUNK_HIGHLIGHT_MODES,
    DAILY_GOAL_MINUTES_OPTIONS,
    END_RECAP_MODES,
    PRONUNCIATION_COACH_LEVELS,
    SLOW_REPLAY_RATES,
    isRuntimeSettingKey,
    runtimeSettingKeys,
    type RuntimeSettingSaveRequest,
    type RuntimeSettingsSnapshot,
} from '@/common/contracts/runtime-settings';
import { TRANSCRIPTION_ENGINES, type TranscriptionEngine } from '@/common/contracts/transcription-engine';
import { SHERPA_TTS_VOICES, resolveSherpaTtsVoice } from '@/backend/services/models/sherpaTtsModel';

/** 字幕翻译引擎的合法取值；设置校验与运行时查询共用，避免各处字面量漂移。 */
const SUBTITLE_TRANSLATION_ENGINES = ['openai', 'none'] as const;
/** 词典引擎的合法取值。 */
const DICTIONARY_ENGINES = ['openai', 'none'] as const;
/** 主题语义向量引擎的合法取值。 */
const EMBEDDING_ENGINES = ['auto', 'local', 'openai', 'none'] as const;

/** 功能引擎取值（含 'invalid' 占位）。 */
type FeatureEngine =
    | EngineSelectionSettingVO['providers']['subtitleTranslationEngine']
    | EngineSelectionSettingVO['providers']['dictionaryEngine'];

/**
 * 判断某个功能的引擎是否由云端承担。
 *
 * 说明：'invalid' 是存储值非法的占位，此时无从判断，返回 null 让调用方保留用户原值；
 * 只有 openai 会落到云端模型槽位，关闭则不需要槽位。
 */
const engineUsesCloud = (engine: FeatureEngine): boolean | null => (
    engine === 'invalid' ? null : engine === 'openai'
);

/**
 * 管理设置页数据和渲染进程需要的非敏感运行时设置。
 */
export default interface SettingService {
    getRuntimeSettings(): Promise<RuntimeSettingsSnapshot>;
    saveRuntimeSetting(request: RuntimeSettingSaveRequest): Promise<void>;
    getServiceCredentialsDetail(): Promise<ServiceCredentialSettingDetailVO>;
    saveServiceCredentials(settings: ServiceCredentialSettingSaveVO): Promise<void>;
    getEngineSelectionDetail(): Promise<EngineSelectionSettingVO>;
    saveEngineSelection(settings: EngineSelectionSettingVO): Promise<void>;
    saveTranscriptionEngine(engine: TranscriptionEngine): Promise<void>;
    getShortcutSettingsDetail(): Promise<ShortcutSettingDetailVO>;
    saveShortcutSettings(settings: ShortcutSettingSaveVO): Promise<void>;
    getAppearanceSettingDetail(): Promise<AppearanceSettingVO>;
    saveAppearanceSettings(settings: AppearanceSettingVO): Promise<void>;
    getLearningDetail(): Promise<LearningSettingDetailVO>;
    saveLearning(settings: LearningSettingSaveVO): Promise<void>;
    getStorageSettingDetail(): Promise<StorageSettingVO>;
    saveStorageSettings(settings: StorageSettingVO): Promise<void>;
    getProxySettingDetail(): Promise<ProxySettingDetailVO>;
    saveProxySettings(settings: ProxySettingSaveVO): Promise<void>;
    getCurrentSentenceLearningProvider(): Promise<'openai' | null>;
    getCurrentTranslationProvider(): Promise<'openai' | null>;
    getCurrentDictionaryProvider(): Promise<'openai' | null>;
    /**
     * 读取离线朗读音色标识（见 SHERPA_TTS_VOICES）。
     *
     * 同步读取：模型服务在构造期与每次状态查询时都要立即拿到当前音色，
     * 走异步会引入不必要的 await 链。
     *
     * @returns 音色 id；未设置或非法时回退默认音色。
     */
    getSherpaTtsVoice(): string;
    /**
     * 保存离线朗读音色。
     *
     * @param voiceId 音色 id；未知值会被拒绝。
     */
    saveSherpaTtsVoice(voiceId: string): Promise<void>;
    testOpenAi(modelId: string, providerId?: string): Promise<{ success: boolean, message: string }>;
}


/**
 * 管理设置页数据、运行时设置快照和服务配置查询。
 */
@injectable()
export class SettingServiceImpl implements SettingService {
    private logger = getMainLogger('SettingServiceImpl');

    /**
     * 构造设置业务服务。
     *
     * @param rendererEvents 渲染进程事件推送端口。
     * @param aiProviderService 云端模型提供服务。
     * @param settingsStore 设置持久化存储端口。
     * @param storageDirectoryProvider 外部存储目录提供器。
     */
    constructor(
        @inject(TYPES.RendererEvents) private readonly rendererEvents: RendererEvents,
        @inject(TYPES.AiProviderService) private readonly aiProviderService: AiProviderService,
        @inject(TYPES.SettingsStore) private readonly settingsStore: SettingsStore,
        @inject(TYPES.StorageDirectoryProvider) private readonly storageDirectoryProvider: StorageDirectoryProvider,
    ) {}

    /**
     * 写入设置，并仅向渲染进程推送非敏感运行时设置。
     *
     * @param key 设置键。
     * @param value 设置值。
     */
    private async setValue(key: SettingKey, value: string): Promise<void> {
        if (this.settingsStore.set(key, value)) {
            if (isRuntimeSettingKey(key)) {
                this.rendererEvents.storeUpdate(key, value);
            }
        }
    }

    /**
     * 读取设置仓库中的原始字符串值。
     *
     * @param key 设置键。
     * @returns 当前设置值。
     */
    private getValue(key: SettingKey): string {
        return this.settingsStore.get(key);
    }

    /**
     * 对枚举字符串做严格校验，不合法时立即抛错暴露数据问题。
     */
    private requireEnumValue<TValue extends string>(
        value: string,
        allowedValues: readonly TValue[],
        fieldName: string,
    ): TValue {
        if (allowedValues.includes(value as TValue)) {
            return value as TValue;
        }
        throw new Error(`设置项 ${fieldName} 非法: ${value}`);
    }

    /**
     * 对布尔字符串做严格校验，不接受隐式回退。
     */
    private requireBooleanString(value: string, fieldName: string): boolean {
        if (value === 'true') {
            return true;
        }
        if (value === 'false') {
            return false;
        }
        throw new Error(`设置项 ${fieldName} 非法: ${value}`);
    }

    /**
     * 读取持久化存储的多服务商列表。
     * 新安装尚未持久化过 `models.openai.providers` 时按需返回默认 DeepSeek 预设。
     */
    private getStoredProviderProfiles(fallbackToDefault = false): PersistedCloudAiProvider[] {
        const stored = parseStoredProviderProfiles(this.getValue('models.openai.providers'));
        if (stored !== null) {
            return stored;
        }
        return fallbackToDefault ? [createDefaultProviderProfile()] : [];
    }

    /**
     * 解析功能槽位最终要写入的云端模型。
     *
     * 说明：槽位是「上次选的模型」备忘，只在功能由云端承担时才有意义——
     * 引擎切走或功能关闭时写入空字符串，保持备忘与现状一致；占用判定由
     * getOpenAiFeatureModelUsage 现算，不依赖这里是否清理。真正走云端的
     * 功能则必须指向一个可用模型，缺失或已失效直接报错，
     * 不静默换成列表里的第一个模型。
     *
     * @param candidate 槽位里记着的模型标识。
     * @param availableModels 当前可用模型列表。
     * @param usesCloud 该功能当前是否由云端承担；`null` 表示引擎存储值非法（'invalid' 占位）无从判断。
     * @param featureLabel 功能中文名，用于报错文案。
     * @returns 要写入槽位的模型标识；功能不落云端时为空字符串。
     * @throws 功能走云端、但槽位为空或已不在可用列表时抛出。
     */
    private resolveFeatureModelSlot(
        candidate: string,
        availableModels: string[],
        usesCloud: boolean | null,
        featureLabel: string,
    ): string {
        // 引擎存储值非法时无从判断是否走云端：原样保留，不把用户记着的模型清掉
        if (usesCloud === null) {
            return candidate;
        }
        if (!usesCloud) {
            return '';
        }
        if (!candidate || !availableModels.includes(candidate)) {
            throw new Error(`${featureLabel}还没选好云端模型，请先在「可用模型」里选一个`);
        }
        return candidate;
    }

    /**
     * 查询渲染进程启动所需的非敏感设置。
     *
     * 枚举字段的存储值非法时不抛错：记录告警并原样透传，避免单个坏值
     * 导致渲染进程拿不到整份快照；用户提示与修复入口在渲染进程和设置页。
     *
     * @returns 完整运行时设置快照。
     */
    public async getRuntimeSettings(): Promise<RuntimeSettingsSnapshot> {
        const values = Object.fromEntries(
            runtimeSettingKeys.map((key) => [key, this.getValue(key)]),
        ) as RuntimeSettingsSnapshot;

        // 运行时快照承载渲染进程整体初始化（主题、语言、快捷键等），单个坏值
        // （常见于多分支开发后枚举残留）不允许阻断整份快照下发。
        // 非法值原样透传，由渲染进程窄化检查后显式提示用户去设置页修复。
        this.warnInvalidEnum(values['appearance.theme'], ['dark', 'light', 'system'] as const, 'appearance.theme');
        this.warnInvalidEnum(values['appearance.themeFamily'], APPEARANCE_THEME_FAMILIES, 'appearance.themeFamily');
        this.warnInvalidEnum(
            values['appearance.transcriptPosition'],
            ['right', 'left'] as const,
            'appearance.transcriptPosition',
        );
        this.warnInvalidEnum(
            values['appearance.fontSize'],
            ['fontSizeSmall', 'fontSizeMedium', 'fontSizeLarge'] as const,
            'appearance.fontSize',
        );
        this.warnInvalidEnum(values['i18n.language'], ['system', 'zh-CN', 'en-US'] as const, 'i18n.language');
        this.warnInvalidEnum(values['player.autoPlayNext'], ['true', 'false'] as const, 'player.autoPlayNext');
        this.warnInvalidEnum(values['player.pauseOnWordHover'], ['true', 'false'] as const, 'player.pauseOnWordHover');
        this.warnInvalidEnum(
            values['player.vocabularyGuidance'],
            VOCABULARY_GUIDANCE_LEVELS,
            'player.vocabularyGuidance',
        );
        this.warnInvalidEnum(values['player.adaptiveChinese'], ['true', 'false'] as const, 'player.adaptiveChinese');
        this.warnInvalidEnum(values['player.sceneCues'], ['true', 'false'] as const, 'player.sceneCues');
        this.warnInvalidEnum(values['player.chunkHighlight'], CHUNK_HIGHLIGHT_MODES, 'player.chunkHighlight');
        this.warnInvalidEnum(values['player.slowReplayRate'], SLOW_REPLAY_RATES, 'player.slowReplayRate');
        this.warnInvalidEnum(
            values['pronunciation.coachLevel'],
            PRONUNCIATION_COACH_LEVELS,
            'pronunciation.coachLevel',
        );
        this.warnInvalidEnum(
            values['pronunciation.connectedSpeechHints'],
            ['true', 'false'] as const,
            'pronunciation.connectedSpeechHints',
        );
        this.warnInvalidEnum(values['learning.endRecapMode'], END_RECAP_MODES, 'learning.endRecapMode');
        this.warnInvalidEnum(
            values['learning.dailyGoalMinutes'],
            DAILY_GOAL_MINUTES_OPTIONS,
            'learning.dailyGoalMinutes',
        );
        this.warnInvalidEnum(
            values['subtitle.autoRefineWithLocalAsr'],
            ['true', 'false'] as const,
            'subtitle.autoRefineWithLocalAsr',
        );
        this.warnInvalidEnum(
            values['providers.subtitleTranslation'],
            SUBTITLE_TRANSLATION_ENGINES,
            'providers.subtitleTranslation',
        );
        this.warnInvalidEnum(values['providers.dictionary'], DICTIONARY_ENGINES, 'providers.dictionary');
        this.warnInvalidEnum(values['providers.embedding'], EMBEDDING_ENGINES, 'providers.embedding');
        if (!this.isValidPlaybackRateStack(values['userSelect.playbackRateStack'])) {
            this.logger.warn(
                `设置项 userSelect.playbackRateStack 存储值非法: ${values['userSelect.playbackRateStack']}`,
            );
        }
        return values;
    }

    /**
     * 保存播放器运行期间允许直接修改的设置。
     *
     * @param request 设置键和值。
     */
    public async saveRuntimeSetting(request: RuntimeSettingSaveRequest): Promise<void> {
        let value = request.value;
        switch (request.key) {
            case 'appearance.theme':
                value = this.requireEnumValue(value, ['dark', 'light', 'system'] as const, request.key);
                break;
            case 'appearance.themeFamily':
                value = this.requireEnumValue(value, APPEARANCE_THEME_FAMILIES, request.key);
                break;
            case 'appearance.transcriptPosition':
                value = this.requireEnumValue(value, ['right', 'left'] as const, request.key);
                break;
            case 'player.autoPlayNext':
            case 'player.pauseOnWordHover':
            case 'player.adaptiveChinese':
            case 'player.sceneCues':
            case 'pronunciation.connectedSpeechHints':
            case 'subtitle.autoRefineWithLocalAsr':
                value = this.requireBooleanString(value, request.key) ? 'true' : 'false';
                break;
            case 'player.vocabularyGuidance':
                value = this.requireEnumValue(value, VOCABULARY_GUIDANCE_LEVELS, request.key);
                break;
            case 'player.chunkHighlight':
                value = this.requireEnumValue(value, CHUNK_HIGHLIGHT_MODES, request.key);
                break;
            case 'player.slowReplayRate':
                value = this.requireEnumValue(value, SLOW_REPLAY_RATES, request.key);
                break;
            case 'pronunciation.coachLevel':
                value = this.requireEnumValue(value, PRONUNCIATION_COACH_LEVELS, request.key);
                break;
            case 'learning.endRecapMode':
                value = this.requireEnumValue(value, END_RECAP_MODES, request.key);
                break;
            case 'learning.dailyGoalMinutes':
                value = this.requireEnumValue(value, DAILY_GOAL_MINUTES_OPTIONS, request.key);
                break;
            case 'providers.embedding':
                value = this.requireEnumValue(value, EMBEDDING_ENGINES, request.key);
                break;
            case 'learning.activePromptPresetId':
                if (!value || value.trim().length === 0) {
                    throw new Error('设置项 learning.activePromptPresetId 不能为空');
                }
                value = value.trim();
                break;
            case 'userSelect.playbackRateStack':
                if (!this.isValidPlaybackRateStack(value)) {
                    throw new Error(`设置项 userSelect.playbackRateStack 非法: ${value}`);
                }
                break;
            default:
                throw new Error(`不允许直接修改运行时设置: ${String(request.key)}`);
        }
        await this.setValue(request.key, value);
    }

    /**
     * 枚举设置存储值非法时记录告警。
     *
     * 与 {@link requireEnumValue} 的区别：不阻断调用方，用于允许带病透传、
     * 由上层显式提示用户修复的场景。
     */
    private warnInvalidEnum(value: string, allowedValues: readonly string[], fieldName: string): void {
        if (!allowedValues.includes(value)) {
            this.logger.warn(`设置项 ${fieldName} 存储值非法: ${value}`);
        }
    }

    /**
     * 读取枚举设置；存储值非法时返回 `'invalid'` 占位并记入 `invalidValues`。
     *
     * 用于设置页详情读取：页面必须能打开让用户重新选择，同时通过
     * `invalidValues` 显式暴露原始坏值，不做静默纠偏。
     *
     * @param value 存储的原始值。
     * @param allowedValues 当前版本的合法枚举。
     * @param fieldName 设置仓库键，用于日志与 `invalidValues`。
     * @param invalidValues 收集非法项的容器。
     * @returns 合法值或 `'invalid'` 占位。
     */
    private readEnumOrInvalid<TValue extends string>(
        value: string,
        allowedValues: readonly TValue[],
        fieldName: string,
        invalidValues: Record<string, string>,
    ): TValue | 'invalid' {
        if (allowedValues.includes(value as TValue)) {
            return value as TValue;
        }
        this.logger.warn(`设置项 ${fieldName} 存储值非法: ${value}，等待用户在设置页重新选择`);
        invalidValues[fieldName] = value;
        return 'invalid';
    }

    /**
     * 判断常用播放速度列表的序列化值是否合法。
     *
     * @param value 逗号分隔的播放速度；空字符串表示未配置，视为合法。
     */
    private isValidPlaybackRateStack(value: string): boolean {
        if (value.length === 0) {
            return true;
        }
        const allowedRates = new Set(['0.25', '0.5', '0.75', '1', '1.25', '1.5', '1.75', '2']);
        const rates = value.split(',');
        return !rates.some((rate) => !allowedRates.has(rate)) && new Set(rates).size === rates.length;
    }

    /**
     * 保存本地语音识别引擎设置，非法值立即抛错。
     */
    public async saveTranscriptionEngine(engine: TranscriptionEngine): Promise<void> {
        const validated = this.requireEnumValue(engine, TRANSCRIPTION_ENGINES, 'transcription.engine');
        this.logger.info('update transcription engine', { engine: validated });
        await this.setValue('transcription.engine', validated);
    }

    /**
     * 查询服务凭据设置（OpenAI 兼容服务商配置与脱敏提示）。
     *
     * 注意这里只返回布尔标记和末四位脱敏提示，明文密钥由主进程独占、
     * 不随详情快照下发。
     */
    public async getServiceCredentialsDetail(): Promise<ServiceCredentialSettingDetailVO> {
        const profiles = this.getStoredProviderProfiles(true);
        const keyMap = parseStoredProviderKeys(this.getValue('apiKeys.openAi.providerKeys'));
        const rawActiveId = this.getValue('models.openai.activeProviderId').trim();
        const activeProvider = profiles.find((item) => item.id === rawActiveId) ?? profiles[0];
        const providers: CloudAiProviderProfileDetailVO[] = profiles.map((profile) => {
            const rawKey = keyMap[profile.id] ?? '';
            return {
                id: profile.id,
                name: profile.name,
                apiFormat: profile.apiFormat,
                endpoint: profile.endpoint,
                hasKey: !StrUtil.isBlank(rawKey),
                keyHint: maskSecret(rawKey),
                models: profile.models,
                disabledModels: profile.disabledModels,
            };
        });
        return {
            openai: {
                embeddingModel: this.getValue('models.openai.embedding'),
                activeProviderId: activeProvider?.id ?? '',
                providers,
            },
        };
    }

    /**
     * 更新服务凭据设置（统一持久化为 `models.openai.providers` 与 `apiKeys.openAi.providerKeys`）。
     */
    public async saveServiceCredentials(settings: ServiceCredentialSettingSaveVO): Promise<void> {
        const existingKeys = parseStoredProviderKeys(this.getValue('apiKeys.openAi.providerKeys'));
        const previousHostById = new Map(
            this.getStoredProviderProfiles().map((profile) => [
                profile.id,
                resolveProviderEndpointHost(profile.endpoint),
            ]),
        );
        const nextKeys: Record<string, string> = {};
        const nextProfiles: PersistedCloudAiProvider[] = [];

        for (const item of settings.openai.providers) {
            const id = item.id.trim();
            if (!id) {
                throw new Error('服务商标识不能为空');
            }
            const endpoint = item.endpoint.trim();
            if (!isAllowedProviderEndpoint(endpoint)) {
                throw new Error(`openai.providers.${id}.endpoint 仅支持 https:// 或本机/局域网推理 http:// 地址`);
            }
            const itemFormat = this.requireEnumValue(item.apiFormat, AI_API_FORMATS, `openai.providers.${id}.apiFormat`);
            const parsedModels = item.models.map((m) => m.trim());
            if (parsedModels.some((m) => m.length === 0)) {
                throw new Error(`openai.providers.${id}.models 包含空模型标识`);
            }
            const itemModels = Array.from(new Set(parsedModels));
            if (itemModels.length !== parsedModels.length) {
                throw new Error(`openai.providers.${id}.models 包含重复模型标识`);
            }
            const modelSet = new Set(itemModels);
            const itemDisabled = Array.from(new Set(
                (item.disabledModels ?? []).map((m) => m.trim()).filter((m) => modelSet.has(m)),
            ));

            const existingKey = existingKeys[id] ?? '';
            if (item.clearKey) {
                nextKeys[id] = '';
            } else if (!StrUtil.isBlank(item.key)) {
                nextKeys[id] = item.key as string;
            } else if (existingKey) {
                nextKeys[id] = existingKey;
            }

            /*
              服务商地址变化只记录 host，供事后回溯「这个密钥什么时候被指向了哪个域名」。
              保存本身仍是用户动作、密钥按服务商条目归属，因此这里不阻断也不清空密钥；
              日志只留 host，不落完整 URL 与任何密钥材料。
            */
            const previousHost = previousHostById.get(id) ?? '';
            const nextHost = resolveProviderEndpointHost(endpoint);
            if (previousHost && nextHost && previousHost !== nextHost) {
                this.logger.info('provider endpoint host changed', {
                    providerId: id,
                    from: previousHost,
                    to: nextHost,
                    keyReused: Boolean(existingKey) && !item.clearKey && StrUtil.isBlank(item.key),
                });
            }

            nextProfiles.push({
                id,
                name: item.name.trim() || id,
                apiFormat: itemFormat,
                endpoint,
                models: itemModels,
                disabledModels: itemDisabled,
            });
        }

        const activeId = settings.openai.activeProviderId?.trim();
        const activeProfile = nextProfiles.find((p) => p.id === activeId) ?? nextProfiles[0];

        await this.setValue('models.openai.providers', JSON.stringify(nextProfiles));
        await this.setValue('apiKeys.openAi.providerKeys', Object.keys(nextKeys).length > 0 ? JSON.stringify(nextKeys) : '');
        await this.setValue('models.openai.activeProviderId', activeProfile?.id ?? '');

        if (settings.openai.embeddingModel !== undefined) {
            await this.setValue('models.openai.embedding', settings.openai.embeddingModel.trim());
        }
    }

    /**
     * 获取功能设置页面详情。
     *
     * 枚举字段的存储值非法时不抛错：返回 `'invalid'` 占位并把原始值记入
     * `invalidValues`，保证设置页能打开且坏值被显式暴露，等待用户重新选择。
     */
    public async getEngineSelectionDetail(): Promise<EngineSelectionSettingVO> {
        const invalidValues: EngineSelectionSettingVO['invalidValues'] = {};
        const subtitleTranslationEngine = this.readEnumOrInvalid(
            this.getValue('providers.subtitleTranslation'),
            SUBTITLE_TRANSLATION_ENGINES,
            'providers.subtitleTranslation',
            invalidValues,
        );
        const dictionaryEngine = this.readEnumOrInvalid(
            this.getValue('providers.dictionary'),
            DICTIONARY_ENGINES,
            'providers.dictionary',
            invalidValues,
        );
        const embeddingEngine = this.readEnumOrInvalid(
            this.getValue('providers.embedding'),
            EMBEDDING_ENGINES,
            'providers.embedding',
            invalidValues,
        );

        return {
            openai: {
                enableSentenceLearning: this.requireBooleanString(
                    this.getValue('features.openai.enableSentenceLearning'),
                    'features.openai.enableSentenceLearning',
                ),
                featureModels: {
                    sentenceLearning: this.getValue('models.openai.sentenceLearning'),
                    subtitleTranslation: this.getValue('models.openai.subtitleTranslation'),
                    dictionary: this.getValue('models.openai.dictionary'),
                },
            },
            providers: {
                subtitleTranslationEngine,
                dictionaryEngine,
                embeddingEngine,
            },
            invalidValues,
        };
    }

    /**
     * 保存功能设置页面数据，不进行静默回退。
     *
     * 先校验、后写盘：这一单涉及多个键，任何一项校验失败都必须整单不落盘，否则会留下
     * 「引擎已经切了、开关没切」这种半份写入，而页面只弹一句失败提示、用户无从判断
     * 到底哪半生效了。
     *
     * 云端模型清单为空是合法状态（用户可以只用本地引擎，也可以在解绑占用后把云端配置
     * 清空）：只有本次真要指向云端的功能才要求它记着的模型还在清单里，校验由
     * resolveFeatureModelSlot 逐项完成，错误信息也指名道姓到具体功能。
     *
     * 枚举字段为 `'invalid'` 占位时跳过对应键，保留原存储值（仍非法），其余字段正常保存；
     * 用户重新选择合法值后才会写回。
     *
     * 功能模型槽位只是「上次选的模型」备忘：引擎切走或功能关闭时写入空值
     * 保持备忘与现状一致（见 resolveFeatureModelSlot）；占用判定另有现算
     * （getOpenAiFeatureModelUsage），不依赖槽位是否被清理。
     */
    public async saveEngineSelection(settings: EngineSelectionSettingVO): Promise<void> {
        const subtitleEngine = settings.providers.subtitleTranslationEngine === 'invalid'
            ? null
            : this.requireEnumValue(
                settings.providers.subtitleTranslationEngine,
                SUBTITLE_TRANSLATION_ENGINES,
                'providers.subtitleTranslationEngine',
            );
        const dictionaryEngine = settings.providers.dictionaryEngine === 'invalid'
            ? null
            : this.requireEnumValue(
                settings.providers.dictionaryEngine,
                DICTIONARY_ENGINES,
                'providers.dictionaryEngine',
            );
        const embeddingEngine = settings.providers.embeddingEngine === undefined
            ? undefined
            : (settings.providers.embeddingEngine === 'invalid'
                ? null
                : this.requireEnumValue(
                    settings.providers.embeddingEngine,
                    EMBEDDING_ENGINES,
                    'providers.embeddingEngine',
                ));
        const availableModels = flattenEnabledProviderModels(this.getStoredProviderProfiles());
        const sentenceLearningSlot = this.resolveFeatureModelSlot(
            settings.openai.featureModels.sentenceLearning,
            availableModels,
            settings.openai.enableSentenceLearning,
            '整句讲解',
        );
        const subtitleTranslationSlot = this.resolveFeatureModelSlot(
            settings.openai.featureModels.subtitleTranslation,
            availableModels,
            engineUsesCloud(settings.providers.subtitleTranslationEngine),
            '字幕翻译',
        );
        const dictionarySlot = this.resolveFeatureModelSlot(
            settings.openai.featureModels.dictionary,
            availableModels,
            engineUsesCloud(settings.providers.dictionaryEngine),
            '词典查词',
        );

        if (subtitleEngine === null) {
            this.logger.warn('providers.subtitleTranslationEngine 为非法占位值，跳过保存并保留原存储值');
        } else {
            await this.setValue('providers.subtitleTranslation', subtitleEngine);
        }
        if (dictionaryEngine === null) {
            this.logger.warn('providers.dictionaryEngine 为非法占位值，跳过保存并保留原存储值');
        } else {
            await this.setValue('providers.dictionary', dictionaryEngine);
        }
        if (embeddingEngine === null) {
            this.logger.warn('providers.embeddingEngine 为非法占位值，跳过保存并保留原存储值');
        } else if (embeddingEngine !== undefined) {
            await this.setValue('providers.embedding', embeddingEngine);
        }

        await this.setValue('features.openai.enableSentenceLearning', settings.openai.enableSentenceLearning ? 'true' : 'false');

        await this.setValue('models.openai.sentenceLearning', sentenceLearningSlot);
        await this.setValue('models.openai.subtitleTranslation', subtitleTranslationSlot);
        await this.setValue('models.openai.dictionary', dictionarySlot);
    }

    /**
     * 提取代理地址的主机部分用于日志；含凭据或解析失败时整体掩码。
     *
     * @param url 代理地址。
     * @returns 掩码后的日志摘要。
     */
    private extractProxyHost(url: string): string {
        try {
            const parsed = new URL(url);
            if (parsed.username || parsed.password) {
                return '***';
            }
            return `${parsed.protocol}//${parsed.host}`;
        } catch {
            return url ? '***' : '';
        }
    }

    /**
     * 查询快捷键设置详情。
     */
    public async getShortcutSettingsDetail(): Promise<ShortcutSettingDetailVO> {
        return {
            previousSentence: this.getValue('shortcut.previousSentence'),
            nextSentence: this.getValue('shortcut.nextSentence'),
            repeatSentence: this.getValue('shortcut.repeatSentence'),
            playPause: this.getValue('shortcut.playPause'),
            repeatSingleSentence: this.getValue('shortcut.repeatSingleSentence'),
            autoPause: this.getValue('shortcut.autoPause'),
            toggleEnglishDisplay: this.getValue('shortcut.toggleEnglishDisplay'),
            toggleChineseDisplay: this.getValue('shortcut.toggleChineseDisplay'),
            toggleBilingualDisplay: this.getValue('shortcut.toggleBilingualDisplay'),
            toggleWordLevelDisplay: this.getValue('shortcut.toggleWordLevelDisplay'),
            nextTheme: this.getValue('shortcut.nextTheme'),
            adjustBeginMinus: this.getValue('shortcut.adjustBeginMinus'),
            adjustBeginPlus: this.getValue('shortcut.adjustBeginPlus'),
            adjustEndMinus: this.getValue('shortcut.adjustEndMinus'),
            adjustEndPlus: this.getValue('shortcut.adjustEndPlus'),
            clearAdjust: this.getValue('shortcut.clearAdjust'),
            nextPlaybackRate: this.getValue('shortcut.nextPlaybackRate'),
            aiChat: this.getValue('shortcut.aiChat'),
            openControlPanel: this.getValue('shortcut.openControlPanel'),
            volumeUp: this.getValue('shortcut.volumeUp'),
            volumeDown: this.getValue('shortcut.volumeDown'),
            seekBackward: this.getValue('shortcut.seekBackward'),
            seekForward: this.getValue('shortcut.seekForward'),
            peekSubtitle: this.getValue('shortcut.peekSubtitle'),
            slowReplaySentence: this.getValue('shortcut.slowReplaySentence'),
        };
    }

    /**
     * 保存快捷键设置。
     *
     * 说明：
     * - 快捷键允许空字符串，表示显式取消绑定；
     * - 字段结构固定，逐项写入以保持键名映射集中在一处。
     */
    public async saveShortcutSettings(settings: ShortcutSettingSaveVO): Promise<void> {
        this.logger.info('update shortcut settings', {
            configured: Object.values(settings).filter((value) => value).length,
            total: Object.keys(settings).length,
        });
        await this.setValue('shortcut.previousSentence', settings.previousSentence);
        await this.setValue('shortcut.nextSentence', settings.nextSentence);
        await this.setValue('shortcut.repeatSentence', settings.repeatSentence);
        await this.setValue('shortcut.playPause', settings.playPause);
        await this.setValue('shortcut.repeatSingleSentence', settings.repeatSingleSentence);
        await this.setValue('shortcut.autoPause', settings.autoPause);
        await this.setValue('shortcut.toggleEnglishDisplay', settings.toggleEnglishDisplay);
        await this.setValue('shortcut.toggleChineseDisplay', settings.toggleChineseDisplay);
        await this.setValue('shortcut.toggleBilingualDisplay', settings.toggleBilingualDisplay);
        await this.setValue('shortcut.toggleWordLevelDisplay', settings.toggleWordLevelDisplay);
        await this.setValue('shortcut.nextTheme', settings.nextTheme);
        await this.setValue('shortcut.adjustBeginMinus', settings.adjustBeginMinus);
        await this.setValue('shortcut.adjustBeginPlus', settings.adjustBeginPlus);
        await this.setValue('shortcut.adjustEndMinus', settings.adjustEndMinus);
        await this.setValue('shortcut.adjustEndPlus', settings.adjustEndPlus);
        await this.setValue('shortcut.clearAdjust', settings.clearAdjust);
        await this.setValue('shortcut.nextPlaybackRate', settings.nextPlaybackRate);
        await this.setValue('shortcut.aiChat', settings.aiChat);
        await this.setValue('shortcut.openControlPanel', settings.openControlPanel);
        await this.setValue('shortcut.volumeUp', settings.volumeUp);
        await this.setValue('shortcut.volumeDown', settings.volumeDown);
        await this.setValue('shortcut.seekBackward', settings.seekBackward);
        await this.setValue('shortcut.seekForward', settings.seekForward);
        await this.setValue('shortcut.peekSubtitle', settings.peekSubtitle);
        await this.setValue('shortcut.slowReplaySentence', settings.slowReplaySentence);
    }

    /**
     * 查询学习与播放设置详情，严格校验存储值。
     */
    public async getLearningDetail(): Promise<LearningSettingDetailVO> {
        return {
            autoPlayNext: this.requireBooleanString(this.getValue('player.autoPlayNext'), 'player.autoPlayNext'),
            pauseOnWordHover: this.requireBooleanString(
                this.getValue('player.pauseOnWordHover'),
                'player.pauseOnWordHover',
            ),
            vocabularyGuidance: this.requireEnumValue(
                this.getValue('player.vocabularyGuidance'),
                VOCABULARY_GUIDANCE_LEVELS,
                'player.vocabularyGuidance',
            ),
            adaptiveChinese: this.requireBooleanString(
                this.getValue('player.adaptiveChinese'),
                'player.adaptiveChinese',
            ),
            sceneCues: this.requireBooleanString(this.getValue('player.sceneCues'), 'player.sceneCues'),
            autoRefineWithLocalAsr: this.requireBooleanString(
                this.getValue('subtitle.autoRefineWithLocalAsr'),
                'subtitle.autoRefineWithLocalAsr',
            ),
            chunkHighlight: this.requireEnumValue(
                this.getValue('player.chunkHighlight'),
                CHUNK_HIGHLIGHT_MODES,
                'player.chunkHighlight',
            ),
            slowReplayRate: this.requireEnumValue(
                this.getValue('player.slowReplayRate'),
                SLOW_REPLAY_RATES,
                'player.slowReplayRate',
            ),
            coachLevel: this.requireEnumValue(
                this.getValue('pronunciation.coachLevel'),
                PRONUNCIATION_COACH_LEVELS,
                'pronunciation.coachLevel',
            ),
            connectedSpeechHints: this.requireBooleanString(
                this.getValue('pronunciation.connectedSpeechHints'),
                'pronunciation.connectedSpeechHints',
            ),
            endRecapMode: this.requireEnumValue(
                this.getValue('learning.endRecapMode'),
                END_RECAP_MODES,
                'learning.endRecapMode',
            ),
            dailyGoalMinutes: this.requireEnumValue(
                this.getValue('learning.dailyGoalMinutes'),
                DAILY_GOAL_MINUTES_OPTIONS,
                'learning.dailyGoalMinutes',
            ),
        };
    }

    /**
     * 保存学习与播放设置；先整体校验枚举再落盘，避免部分写入。
     */
    public async saveLearning(settings: LearningSettingSaveVO): Promise<void> {
        const vocabularyGuidance = this.requireEnumValue(
            settings.vocabularyGuidance,
            VOCABULARY_GUIDANCE_LEVELS,
            'player.vocabularyGuidance',
        );
        const chunkHighlight = this.requireEnumValue(
            settings.chunkHighlight,
            CHUNK_HIGHLIGHT_MODES,
            'player.chunkHighlight',
        );
        const slowReplayRate = this.requireEnumValue(
            settings.slowReplayRate,
            SLOW_REPLAY_RATES,
            'player.slowReplayRate',
        );
        const coachLevel = this.requireEnumValue(
            settings.coachLevel,
            PRONUNCIATION_COACH_LEVELS,
            'pronunciation.coachLevel',
        );
        const endRecapMode = this.requireEnumValue(
            settings.endRecapMode,
            END_RECAP_MODES,
            'learning.endRecapMode',
        );
        const dailyGoalMinutes = this.requireEnumValue(
            settings.dailyGoalMinutes,
            DAILY_GOAL_MINUTES_OPTIONS,
            'learning.dailyGoalMinutes',
        );
        this.logger.info('update learning settings', {
            vocabularyGuidance,
            chunkHighlight,
            slowReplayRate,
            coachLevel,
            endRecapMode,
            dailyGoalMinutes,
        });
        await this.setValue('player.autoPlayNext', settings.autoPlayNext ? 'true' : 'false');
        await this.setValue('player.pauseOnWordHover', settings.pauseOnWordHover ? 'true' : 'false');
        await this.setValue('player.vocabularyGuidance', vocabularyGuidance);
        await this.setValue('player.adaptiveChinese', settings.adaptiveChinese ? 'true' : 'false');
        await this.setValue('player.sceneCues', settings.sceneCues ? 'true' : 'false');
        await this.setValue('subtitle.autoRefineWithLocalAsr', settings.autoRefineWithLocalAsr ? 'true' : 'false');
        await this.setValue('player.chunkHighlight', chunkHighlight);
        await this.setValue('player.slowReplayRate', slowReplayRate);
        await this.setValue('pronunciation.coachLevel', coachLevel);
        await this.setValue('pronunciation.connectedSpeechHints', settings.connectedSpeechHints ? 'true' : 'false');
        await this.setValue('learning.endRecapMode', endRecapMode);
        await this.setValue('learning.dailyGoalMinutes', dailyGoalMinutes);
    }

    /**
     * 查询外观设置详情，严格校验存储值。
     */
    public async getAppearanceSettingDetail(): Promise<AppearanceSettingVO> {
        return {
            theme: this.requireEnumValue(
                this.getValue('appearance.theme'),
                ['dark', 'light', 'system'] as const,
                'appearance.theme',
            ),
            themeFamily: this.requireEnumValue(
                this.getValue('appearance.themeFamily') || 'neutral',
                APPEARANCE_THEME_FAMILIES,
                'appearance.themeFamily',
            ),
            fontSize: this.requireEnumValue(
                this.getValue('appearance.fontSize'),
                ['fontSizeSmall', 'fontSizeMedium', 'fontSizeLarge'] as const,
                'appearance.fontSize',
            ),
            language: this.requireEnumValue(
                this.getValue('i18n.language'),
                ['system', 'zh-CN', 'en-US'] as const,
                'i18n.language',
            ),
            transcriptPosition: this.requireEnumValue(
                this.getValue('appearance.transcriptPosition') || 'right',
                ['right', 'left'] as const,
                'appearance.transcriptPosition',
            ),
        };
    }

    /**
     * 保存外观设置，枚举值非法时立即抛错。
     */
    public async saveAppearanceSettings(settings: AppearanceSettingVO): Promise<void> {
        const theme = this.requireEnumValue(settings.theme, ['dark', 'light', 'system'] as const, 'appearance.theme');
        const themeFamily = this.requireEnumValue(
            settings.themeFamily || 'neutral',
            APPEARANCE_THEME_FAMILIES,
            'appearance.themeFamily',
        );
        const fontSize = this.requireEnumValue(
            settings.fontSize,
            ['fontSizeSmall', 'fontSizeMedium', 'fontSizeLarge'] as const,
            'appearance.fontSize',
        );
        const language = this.requireEnumValue(
            settings.language,
            ['system', 'zh-CN', 'en-US'] as const,
            'i18n.language',
        );
        const transcriptPosition = this.requireEnumValue(
            settings.transcriptPosition || 'right',
            ['right', 'left'] as const,
            'appearance.transcriptPosition',
        );
        this.logger.info('update appearance settings', { theme, themeFamily, fontSize, language, transcriptPosition });
        await this.setValue('appearance.theme', theme);
        await this.setValue('appearance.themeFamily', themeFamily);
        await this.setValue('appearance.fontSize', fontSize);
        await this.setValue('i18n.language', language);
        await this.setValue('appearance.transcriptPosition', transcriptPosition);
    }

    /**
     * 查询存储设置详情。
     */
    public async getStorageSettingDetail(): Promise<StorageSettingVO> {
        return {
            path: this.getValue('storage.path'),
        };
    }

    /**
     * 保存存储设置。
     *
     * 行为说明：
     * - 非空路径会先做根目录可用性校验，不可用时抛出显式错误；
     * - 空路径表示回落到默认媒体库目录，直接写入。
     */
    public async saveStorageSettings(settings: StorageSettingVO): Promise<void> {
        const nextPath = settings.path.trim();
        this.logger.info('update storage settings', { path: nextPath });
        if (nextPath.length > 0) {
            const status = await this.storageDirectoryProvider.getRootStatus(nextPath);
            if (!status.available) {
                throw new Error(status.message);
            }
        }
        await this.setValue('storage.path', settings.path);
    }

    /**
     * 查询代理设置详情，严格校验代理模式。
     */
    public async getProxySettingDetail(): Promise<ProxySettingDetailVO> {
        // system 模式依赖系统级代理发现（Linux 环境变量 / macOS scutil / Windows 注册表）；
        // 探测失败与探测不到同样按未探测处理，由设置页显式警告直连风险。
        const systemProxy = await readSystemProxy().catch(() => null);
        return {
            mode: this.requireEnumValue(
                this.getValue('proxy.mode'),
                ['system', 'custom', 'none'] as const,
                'proxy.mode',
            ),
            url: this.getValue('proxy.url'),
            bypassRules: this.getValue('proxy.bypass_rules'),
            systemProxy: systemProxy
                ? { detected: true, url: systemProxy.proxyUrl }
                : { detected: false, url: null },
        };
    }

    /**
     * 保存代理设置，写入后由代理订阅自动重应用。
     */
    public async saveProxySettings(settings: ProxySettingSaveVO): Promise<void> {
        const mode = this.requireEnumValue(settings.mode, ['system', 'custom', 'none'] as const, 'proxy.mode');
        const trimmedUrl = settings.url.trim();
        if (mode === 'custom' && trimmedUrl.length > 0) {
            const check = validateCustomProxyUrl(trimmedUrl);
            if (!check.valid) {
                throw new Error(check.message);
            }
        }
        this.logger.info('update proxy settings', { mode, host: this.extractProxyHost(settings.url) });
        await this.setValue('proxy.mode', mode);
        await this.setValue('proxy.url', mode === 'custom' ? trimmedUrl : settings.url);
        await this.setValue('proxy.bypass_rules', settings.bypassRules);
    }

    public async getCurrentSentenceLearningProvider(): Promise<'openai' | null> {
        const openaiEnabled = this.getValue('features.openai.enableSentenceLearning') === 'true';
        return openaiEnabled ? 'openai' : null;
    }

    public async getCurrentTranslationProvider(): Promise<'openai' | null> {
        const engine = this.requireEnumValue(
            this.getValue('providers.subtitleTranslation'),
            SUBTITLE_TRANSLATION_ENGINES,
            'providers.subtitleTranslation',
        );
        return engine === 'openai' ? 'openai' : null;
    }

    public async getCurrentDictionaryProvider(): Promise<'openai' | null> {
        const engine = this.requireEnumValue(
            this.getValue('providers.dictionary'),
            DICTIONARY_ENGINES,
            'providers.dictionary',
        );
        if (engine === 'openai') {
            return engine;
        }
        return null;
    }

    /** @inheritdoc */
    public getSherpaTtsVoice(): string {
        // 音色清单可能随版本增删，存量配置里存了已下线的 id 时静默回退默认值，
        // 而不是抛错——朗读是辅助功能，不该因为一个过时设置让设置页打不开。
        return resolveSherpaTtsVoice(this.getValue('tts.voice')).id;
    }

    /** @inheritdoc */
    public async saveSherpaTtsVoice(voiceId: string): Promise<void> {
        const allowed = SHERPA_TTS_VOICES.map((voice) => voice.id);
        if (!allowed.includes(voiceId)) {
            throw new Error(`未知的朗读音色：${voiceId}`);
        }
        await this.setValue('tts.voice', voiceId);
    }

    /**
     * 测试指定 OpenAI 模型的连通性。
     *
     * 只测试用户选中的单个模型，不涉及功能路由：模型必须仍在可用模型列表中，
     * 否则直接失败，避免“密钥没问题但选了个已删除的模型”这类误判。
     *
     * @param modelId 待测试的模型标识。
     * @returns 测试结果；密钥/地址缺失或调用失败时 success 为 false。
     */
    public async testOpenAi(modelId: string, providerId?: string): Promise<{ success: boolean, message: string }> {
        try {
            this.logger.info('testing openai connection', { model: modelId, providerId });
            const profiles = this.getStoredProviderProfiles();
            const matched = findProviderForModel(profiles, modelId, providerId);
            const keyMap = parseStoredProviderKeys(this.getValue('apiKeys.openAi.providerKeys'));
            const endpoint = matched?.endpoint ?? '';
            const apiKey = matched ? (keyMap[matched.id] ?? '') : '';

            if (!matched || !matched.models.includes(modelId)) {
                return { success: false, message: '模型未在服务配置中添加' };
            }
            if (StrUtil.isBlank(endpoint) || (StrUtil.isBlank(apiKey) && !isLocalLlmEndpoint(endpoint))) {
                return { success: false, message: 'API Key 或 API URL 未配置' };
            }
            const model = this.aiProviderService.createModelById(modelId, providerId);
            // 思考型模型的 reasoning 计入 max_tokens（本地 llama.cpp/TabbyAPI、OpenAI o 系均如此；
            // 实测 qwen35-9b 一句 "Hello" 思考就 300+ tok，50 的预算必在思考中截断，
            // text 为空但 finish_reason=length —— 连通其实是好的。
            // 判定用 finishReason 而非正文：连通性测试只验证网关可达，不验证模型是否开口。
            const result = await runCloudLlmRequest(
                () => generateText({
                    model,
                    prompt: 'Hello',
                    maxOutputTokens: 512,
                    maxRetries: 0,
                }),
                { retryOnRateLimit: false },
            );

            if (result.finishReason === 'stop' || result.finishReason === 'length') {
                this.logger.info('openai test successful', { model: modelId, finishReason: result.finishReason });
                return { success: true, message: '测试成功' };
            }
            this.logger.warn('openai returned empty response', { model: modelId, finishReason: result.finishReason });
            return { success: false, message: '返回了空响应' };
        } catch (error: unknown) {
            const message = error instanceof Error ? error.message : String(error);
            this.logger.error('openai test failed', { model: modelId, error: message });
            return { success: false, message: `测试失败: ${message}` };
        }
    }
}
