import { z } from 'zod';
import registerRoute from '@/backend/controllers/ipc/registerRoute';
import {
    appearanceSettingSchema,
    engineSelectionSaveSchema,
    learningSettingSaveSchema,
    mobileAccessSettingSaveSchema,
    proxySettingSaveSchema,
    runtimeSettingSaveSchema,
    serviceCredentialSaveSchema,
    shortcutSettingSaveSchema,
    storageSettingSchema,
    transcriptionEngineSchema,
} from '@/backend/controllers/ipc/routeSchemas';
import type { ResourceStatusSnapshot } from '@/common/contracts/resource-status';
import type LocalModelService from '@/backend/services/models/LocalModelService';
import type SpeakerDiarizationModelService from '@/backend/services/SpeakerDiarizationModelService';
import type TranscriptionEngineSelector from '@/backend/services/TranscriptionEngineSelector';
import type MobileAccessService from '@/backend/services/MobileAccessService';
import { readSystemInfo } from '@/backend/utils/systemInfo';
import type Controller from '@/backend/controllers/Controller';
import { inject, injectable } from 'inversify';
import TYPES from '@/backend/ioc/types';
import type SettingService from '@/backend/services/SettingService';
import { getMainLogger } from '@/backend/infrastructure/logger';
import type {
    ServiceCredentialSettingDetailVO,
    ServiceCredentialSettingSaveVO,
} from '@/common/types/vo/service-credentials-setting-vo';
import type { EngineSelectionSettingVO } from '@/common/types/vo/engine-selection-setting-vo';
import type { ShortcutSettingDetailVO, ShortcutSettingSaveVO } from '@/common/types/vo/shortcut-setting-vo';
import type { LearningSettingDetailVO, LearningSettingSaveVO } from '@/common/types/vo/learning-setting-vo';
import type {
    ProxyConnectivityTestResult,
    ProxySettingDetailVO,
    ProxySettingSaveVO,
} from '@/common/contracts/proxy-setting-vo';
import { testProxyConnectivity } from '@/backend/infrastructure/system/proxy/ProxyService';
import type { TranscriptionEngine } from '@/common/contracts/transcription-engine';
import type { AppearanceSettingVO } from '@/common/contracts/appearance-setting-vo';
import type { StorageSettingVO } from '@/common/contracts/storage-setting-vo';
import type {
    RuntimeSettingSaveRequest,
    RuntimeSettingsSnapshot,
} from '@/common/contracts/runtime-settings';
import type {
    MobileAccessSettingDetailVO,
    MobileAccessSettingSaveVO,
} from '@/common/contracts/mobile-access-setting-vo';

/**
 * 设置页 IPC 控制器：只负责接收参数并委托给对应设置及资源服务。
 */
@injectable()
export default class SettingsController implements Controller {
    private logger = getMainLogger('SettingsController');

    /**
     * 构造设置控制器。
     *
     * @param settingService 设置管理服务。
     * @param resourceFallback 资源回退状态服务。
     * @param sherpaTtsModelService Sherpa 语音合成模型服务。
     * @param whisperCppModelService WhisperCpp 识别模型服务。
     * @param parakeetModelService Parakeet 识别模型服务。
     * @param localAiService 本地大模型推理服务。
     * @param transcriptionEngineSelector 转录引擎选择器。
     * @param mobileAccessService 手机端局域网访问服务。
     */
    constructor(
        @inject(TYPES.SettingService) private readonly settingService: SettingService,
        @inject(TYPES.SherpaTtsModelService) private readonly sherpaTtsModelService: LocalModelService,
        @inject(TYPES.WhisperCppModelService) private readonly whisperCppModelService: LocalModelService,
        @inject(TYPES.ParakeetModelService) private readonly parakeetModelService: LocalModelService,
        @inject(TYPES.SpeakerDiarizationModelService)
        private readonly speakerDiarizationModelService: SpeakerDiarizationModelService,
        @inject(TYPES.TranscriptionEngineSelector) private readonly transcriptionEngineSelector: TranscriptionEngineSelector,
        @inject(TYPES.MobileAccessService) private readonly mobileAccessService: MobileAccessService,
    ) {}

    /**
     * 获取渲染进程启动所需的非敏感设置。
     *
     * @returns 完整运行时设置快照。
     */
    public async getRuntimeSettings(): Promise<RuntimeSettingsSnapshot> {
        return this.settingService.getRuntimeSettings();
    }

    /**
     * 保存播放器运行期间允许直接修改的设置。
     *
     * @param request 设置键和值。
     */
    public async saveRuntimeSetting(request: RuntimeSettingSaveRequest): Promise<void> {
        await this.settingService.saveRuntimeSetting(request);
    }

    /**
     * 获取服务凭据页面详情。
     */
    public async getServiceCredentialsDetail(): Promise<ServiceCredentialSettingDetailVO> {
        return this.settingService.getServiceCredentialsDetail();
    }

    /**
     * 保存服务凭据页面数据。
     */
    public async saveServiceCredentials(settings: ServiceCredentialSettingSaveVO): Promise<void> {
        // settings.openai.providers 包含明文密钥，且路由在 QUIET_PATH_POLICIES 中声明了 logParam: false，
        // 这里只记脱敏元信息，避免密钥落盘。
        this.logger.info('update service credentials', {
            providerCount: settings.openai.providers.length,
            activeProviderId: settings.openai.activeProviderId,
        });
        await this.settingService.saveServiceCredentials(settings);
    }

    /**
     * 获取功能设置页面详情。
     */
    public async getEngineSelectionDetail(): Promise<EngineSelectionSettingVO> {
        return this.settingService.getEngineSelectionDetail();
    }

    /**
     * 获取资源状态聚合快照：三项资源包与本机硬件概要一次拿齐。
     */
    public async getResourceStatusDetail(): Promise<ResourceStatusSnapshot> {
        const transcriptionEngine = this.transcriptionEngineSelector.currentEngine();
        const [tts, transcription, diarization, hardware] = await Promise.all([
            this.sherpaTtsModelService.getStatus(),
            transcriptionEngine === 'whisper-cpp'
                ? this.whisperCppModelService.getStatus()
                : this.parakeetModelService.getStatus(),
            this.speakerDiarizationModelService.getStatus(),
            readSystemInfo(),
        ]);
        return {
            transcriptionEngine,
            tts,
            transcription,
            diarization,
            hardware,
        };
    }

    /**
     * 保存功能设置页面数据。
     */
    public async saveEngineSelection(settings: EngineSelectionSettingVO): Promise<void> {
        this.logger.info('update engine selection', { settings });
        await this.settingService.saveEngineSelection(settings);
    }

    /**
     * 保存本地语音识别引擎设置。
     */
    public async saveTranscriptionEngineDetail(engine: TranscriptionEngine): Promise<void> {
        await this.settingService.saveTranscriptionEngine(engine);
    }

    /**
     * 获取快捷键设置详情。
     */
    public async getShortcutSettingsDetail(): Promise<ShortcutSettingDetailVO> {
        return this.settingService.getShortcutSettingsDetail();
    }

    /**
     * 保存快捷键设置。
     */
    public async saveShortcutSettings(settings: ShortcutSettingSaveVO): Promise<void> {
        await this.settingService.saveShortcutSettings(settings);
    }

    /**
     * 获取外观设置详情。
     */
    public async getAppearanceSettingDetail(): Promise<AppearanceSettingVO> {
        return this.settingService.getAppearanceSettingDetail();
    }

    /**
     * 保存外观设置。
     */
    public async saveAppearanceSettings(settings: AppearanceSettingVO): Promise<void> {
        await this.settingService.saveAppearanceSettings(settings);
    }

    /**
     * 获取学习与播放设置详情。
     */
    public async getLearningDetail(): Promise<LearningSettingDetailVO> {
        return this.settingService.getLearningDetail();
    }

    /**
     * 保存学习与播放设置。
     */
    public async saveLearning(settings: LearningSettingSaveVO): Promise<void> {
        await this.settingService.saveLearning(settings);
    }

    /**
     * 获取存储设置详情。
     */
    public async getStorageSettingDetail(): Promise<StorageSettingVO> {
        return this.settingService.getStorageSettingDetail();
    }

    /**
     * 保存存储设置。
     */
    public async saveStorageSettings(settings: StorageSettingVO): Promise<void> {
        await this.settingService.saveStorageSettings(settings);
    }

    /**
     * 获取代理设置详情。
     */
    public async getProxySettingDetail(): Promise<ProxySettingDetailVO> {
        return this.settingService.getProxySettingDetail();
    }

    /**
     * 保存代理设置。
     */
    public async saveProxySettings(settings: ProxySettingSaveVO): Promise<void> {
        await this.settingService.saveProxySettings(settings);
    }

    /**
     * 测试当前代理配置对 YouTube 的连通性与延迟。
     */
    public async testProxyConnectivity(): Promise<ProxyConnectivityTestResult> {
        return testProxyConnectivity();
    }

    /**
     * 获取手机访问设置、运行状态与可用地址。
     */
    public async getMobileAccessDetail(): Promise<MobileAccessSettingDetailVO> {
        return this.mobileAccessService.getDetail();
    }

    /**
     * 保存手机访问设置，并按需启动、重启或停止 HTTP 服务。
     */
    public async saveMobileAccessSettings(settings: MobileAccessSettingSaveVO): Promise<void> {
        await this.mobileAccessService.saveSettings(settings);
    }

    /**
     * 重新生成手机访问令牌，让此前复制出去的访问地址立即失效。
     *
     * @returns 新令牌。
     */
    public async regenerateMobileAccessToken(): Promise<string> {
        return this.mobileAccessService.regenerateToken();
    }

    /**
     * 测试指定 OpenAI 模型的连通性。
     *
     * @param request 待测试的模型标识。
     */
    public async testOpenAi(request: { model: string; providerId?: string }): Promise<{ success: boolean, message: string }> {
        this.logger.info('testing openai connection', { model: request.model, providerId: request.providerId });
        return this.settingService.testOpenAi(request.model, request.providerId);
    }

    registerRoutes(): void {
        registerRoute('settings/runtime/detail', () => this.getRuntimeSettings());
        registerRoute('settings/runtime/save', (p) => this.saveRuntimeSetting(p), {
            schema: runtimeSettingSaveSchema,
            broadcastError: false,
        });
        registerRoute('settings/service-credentials/detail', () => this.getServiceCredentialsDetail());
        registerRoute('settings/service-credentials/save', (p) => this.saveServiceCredentials(p), {
            schema: serviceCredentialSaveSchema,
            broadcastError: false,
        });
        registerRoute('settings/service-credentials/test-openai', (p) => this.testOpenAi(p), {
            schema: z.object({ model: z.string(), providerId: z.string().optional() }),
            broadcastError: false,
        });
        registerRoute('settings/engine-selection/detail', () => this.getEngineSelectionDetail());
        registerRoute('settings/resource-status/detail', () => this.getResourceStatusDetail());
        registerRoute('settings/engine-selection/save', (p) => this.saveEngineSelection(p), {
            schema: engineSelectionSaveSchema,
            broadcastError: false,
        });
        registerRoute('settings/transcription-engine/save', (p) => this.saveTranscriptionEngineDetail(p), {
            schema: transcriptionEngineSchema,
            broadcastError: false,
        });
        registerRoute('settings/shortcuts/detail', () => this.getShortcutSettingsDetail());
        registerRoute('settings/shortcuts/save', (p) => this.saveShortcutSettings(p), {
            schema: shortcutSettingSaveSchema,
            broadcastError: false,
        });
        registerRoute('settings/appearance/detail', () => this.getAppearanceSettingDetail());
        registerRoute('settings/appearance/save', (p) => this.saveAppearanceSettings(p), {
            schema: appearanceSettingSchema,
            broadcastError: false,
        });
        registerRoute('settings/learning/detail', () => this.getLearningDetail());
        registerRoute('settings/learning/save', (p) => this.saveLearning(p), {
            schema: learningSettingSaveSchema,
            broadcastError: false,
        });
        registerRoute('settings/storage/detail', () => this.getStorageSettingDetail());
        registerRoute('settings/storage/save', (p) => this.saveStorageSettings(p), {
            schema: storageSettingSchema,
            broadcastError: false,
        });
        registerRoute('settings/proxy/detail', () => this.getProxySettingDetail());
        registerRoute('settings/proxy/save', (p) => this.saveProxySettings(p), {
            schema: proxySettingSaveSchema,
            broadcastError: false,
        });
        registerRoute('settings/proxy/test', () => this.testProxyConnectivity(), {
            broadcastError: false,
        });
        registerRoute('settings/mobile-access/detail', () => this.getMobileAccessDetail());
        registerRoute('settings/mobile-access/save', (p) => this.saveMobileAccessSettings(p), {
            schema: mobileAccessSettingSaveSchema,
            broadcastError: false,
        });
        registerRoute('settings/mobile-access/regenerate-token', () => this.regenerateMobileAccessToken(), {
            broadcastError: false,
        });
    }
}
