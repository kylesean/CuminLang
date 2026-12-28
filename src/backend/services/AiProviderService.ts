import { storeGet } from '@/backend/infrastructure/settings/store';
import { isLocalLlmEndpoint } from '@/common/constants/cloud-ai-provider-presets';
import type { AiApiFormat } from '@/common/utils/cloud-ai-api-format';
import {
    findProviderForModel,
    parseStoredProviderKeys,
    parseStoredProviderProfiles,
} from '@/common/utils/cloud-ai-providers';
import StrUtil from '@/common/utils/str-util';
import { inject, injectable } from 'inversify';
import type { LanguageModel } from 'ai';
import type ModelRoutingService from '@/backend/services/ModelRoutingService';
import TYPES from '@/backend/ioc/types';

type LanguageModelV4 = Extract<LanguageModel, { specificationVersion: 'v4' }>;

const PROVIDER_NAME_BY_FORMAT: Record<AiApiFormat, string> = {
    'openai-responses': 'openai.responses',
    anthropic: 'anthropic.messages',
    gemini: 'google.generative-ai',
    openai: 'openai.chat',
};

/**
 * 包装按需动态加载的 LanguageModelV4，保持 `getModel` / `createModelById` 同步签名不变，
 * 同时避免主进程启动阶段急加载全部四个 `@ai-sdk/*` provider 包。
 */
function createLazyLanguageModel(
    apiFormat: AiApiFormat,
    modelId: string,
    loader: () => Promise<LanguageModelV4>,
): LanguageModelV4 {
    let modelPromise: Promise<LanguageModelV4> | null = null;
    const resolveModel = (): Promise<LanguageModelV4> => {
        if (!modelPromise) {
            modelPromise = loader().catch((error) => {
                modelPromise = null;
                throw error;
            });
        }
        return modelPromise;
    };

    return {
        specificationVersion: 'v4',
        provider: PROVIDER_NAME_BY_FORMAT[apiFormat],
        modelId,
        get supportedUrls() {
            return resolveModel().then((model) => model.supportedUrls);
        },
        doGenerate: (options) => resolveModel().then((model) => model.doGenerate(options)),
        doStream: (options) => resolveModel().then((model) => model.doStream(options)),
    };
}

export type AiModelScene = 'sentenceLearning' | 'subtitleTranslation' | 'dictionary';

export default interface AiProviderService {
    getModel(scene: AiModelScene): LanguageModel | null;
    /**
     * 按模型 ID 创建语言模型实例（不校验功能开关，供连接测试等跨场景用途）。
     *
     * 按用户配置的 API 格式（openai / openai-responses / anthropic / gemini）
     * 创建对应 provider，结构化输出统一由 AI SDK 在客户端按 schema 校验。
     */
    createModelById(modelId: string, providerId?: string): LanguageModel;
}


/**
 * AI 语言模型提供服务实现。
 */
@injectable()
export class AiProviderServiceImpl implements AiProviderService {
    /**
     * 构造 AI 语言模型提供服务。
     *
     * @param modelRoutingService 模型路由配置服务。
     */
    constructor(
        @inject(TYPES.ModelRoutingService) private readonly modelRoutingService: ModelRoutingService,
    ) {}

    private resolveEffectiveApiKey(apiKey: string, endpoint: string): string {
        if (!StrUtil.isBlank(apiKey)) {
            return apiKey;
        }
        return isLocalLlmEndpoint(endpoint) ? 'local' : '';
    }

    private findConfiguredProviderConfig(modelId: string, providerId?: string): {
        endpoint: string;
        apiKey: string;
        apiFormat: AiApiFormat;
    } | null {
        const profiles = parseStoredProviderProfiles(storeGet('models.openai.providers')) ?? [];
        const matched = findProviderForModel(profiles, modelId, providerId);
        if (!matched) {
            return null;
        }
        const keyMap = parseStoredProviderKeys(storeGet('apiKeys.openAi.providerKeys'));
        const rawKey = keyMap[matched.id] ?? '';
        return {
            endpoint: matched.endpoint,
            apiKey: this.resolveEffectiveApiKey(rawKey, matched.endpoint),
            apiFormat: matched.apiFormat,
        };
    }

    private resolveProviderConfig(modelId: string, providerId?: string): {
        endpoint: string;
        apiKey: string;
        apiFormat: AiApiFormat;
    } {
        const config = this.findConfiguredProviderConfig(modelId, providerId);
        if (!config) {
            throw new Error(`未找到模型 ${modelId} 所属的 AI 服务商配置`);
        }
        return config;
    }

    /**
     * 获取指定场景当前配置的模型，并校验整句学习功能是否启用。
     * @param scene AI 使用场景。
     * @returns 可调用的语言模型；仅凭据不完整时返回 null，配置异常直接抛错。
     */
    public getModel(scene: AiModelScene): LanguageModel | null {
        if (scene === 'sentenceLearning') {
            if (storeGet('features.openai.enableSentenceLearning') !== 'true') {
                throw new Error('整句学习功能未启用，请先在功能设置中启用');
            }
        }
        const routedModel = this.modelRoutingService.resolveOpenAiModel(scene);
        const config = this.findConfiguredProviderConfig(routedModel.modelId);
        if (!config || StrUtil.hasBlank(config.apiKey, config.endpoint)) {
            return null;
        }
        return this.createModelById(routedModel.modelId);
    }

    /**
     * 按模型 ID 与 API 格式创建语言模型实例。
     *
     * 三种格式说明：
     * - openai：使用 OpenAI 兼容 provider（@ai-sdk/openai-compatible）而非官方
     *   OpenAI provider：兼容 provider 只走 /chat/completions 协议，没有 Responses
     *   API 路径。uniapi 等三方兼容端点的 /responses 流式实现不完整
     *   （deepseek-v4-flash 的 text-delta 缺少 text-start，SDK 会丢弃全部文本
     *   导致结构化输出为空），官方 provider 的默认模型方法恰恰走 Responses；
     *   三方模型场景下兼容 provider 更稳妥。不开启 supportsStructuredOutputs：
     *   让 Output.object 走通用的 response_format json_object，兼容面最广
     *   （几乎所有 OpenAI 兼容端点都支持）；SDK 仍在客户端按 schema 校验解析
     *   结果。若开启会发送 json_schema（strict），部分只支持 json_object 的
     *   兼容端点会 400。
     * - anthropic：@ai-sdk/anthropic 的 messages 路径，智谱/Moonshot/DeepSeek
     *   等厂商的 Anthropic 兼容端点同样适用。
     * - gemini：@ai-sdk/google 的 generateContent 路径。
     *
     * endpoint 存完整 base URL（含 /v1 等版本路径），三种格式的 SDK 会各自在它
     * 之后追加固定动作路径（/chat/completions、/messages、models/{model}:generateContent），
     * 这些后缀在 SDK 内部硬编码，应用无法改写，因此自定义端点必须能对应到这三种形态之一。
     *
     * @param modelId 模型 ID（来自模型路由配置）。
     * @returns 可直接传给 generateText/streamText 的语言模型。
     */
    public createModelById(modelId: string, providerId?: string): LanguageModel {
        const { endpoint, apiKey, apiFormat } = this.resolveProviderConfig(modelId, providerId);
        if (apiFormat === 'openai-responses') {
            return createLazyLanguageModel(apiFormat, modelId, async () => {
                const { createOpenAI } = await import('@ai-sdk/openai');
                return createOpenAI({ baseURL: endpoint, apiKey }).responses(modelId);
            });
        }
        if (apiFormat === 'anthropic') {
            return createLazyLanguageModel(apiFormat, modelId, async () => {
                const { createAnthropic } = await import('@ai-sdk/anthropic');
                return createAnthropic({ baseURL: endpoint, apiKey })(modelId);
            });
        }
        if (apiFormat === 'gemini') {
            return createLazyLanguageModel(apiFormat, modelId, async () => {
                const { createGoogleGenerativeAI } = await import('@ai-sdk/google');
                return createGoogleGenerativeAI({ baseURL: endpoint, apiKey })(modelId);
            });
        }
        return createLazyLanguageModel(apiFormat, modelId, async () => {
            const { createOpenAICompatible } = await import('@ai-sdk/openai-compatible');
            return createOpenAICompatible({
                name: 'openai',
                baseURL: endpoint,
                apiKey,
            }).chatModel(modelId);
        });
    }
}
