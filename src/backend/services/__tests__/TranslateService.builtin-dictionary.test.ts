import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// 服务模块会经 simple-logger 依赖 electron（读取 userData 路径），
// 与 AiSdkUpgradeIntegration.test.ts 相同的 mock 约定，避免 require 真实 electron 可执行文件。
vi.mock('electron', () => ({
    app: {
        isPackaged: false,
        getPath: () => '/tmp/dashplayer-builtin-dict-test-userdata',
        getVersion: () => '6.1.0',
    },
    ipcMain: undefined,
    ipcRenderer: undefined,
}));

import type AiProviderService from '@/backend/services/AiProviderService';
import { buildDictionaryPrompt, TranslateServiceImpl } from '@/backend/services/TranslateService';
import type SettingService from '@/backend/services/SettingService';
import type WordTranslatesRepository from '@/backend/services/repositories/WordTranslatesRepository';
import type RendererGateway from '@/backend/services/gateways/renderer/RendererGateway';
import type ImportedDictionaryService from '@/backend/services/ImportedDictionaryService';
import type EnglishDictionaryService from '@/backend/services/EnglishDictionaryService';
import { BuiltinDictionaryStoreImpl } from '@/backend/infrastructure/translate/BuiltinDictionaryStoreImpl';
import { createBuiltinDictionaryFixture } from '@/test/builtinDictionaryFixture';

describe('单词查询的预置词典优先链路', () => {
    let activeStore: BuiltinDictionaryStoreImpl | null = null;
    let closeFixture: (() => void) | null = null;

    beforeEach(() => {
        vi.clearAllMocks();
    });

    afterEach(() => {
        activeStore?.close();
        activeStore = null;
        closeFixture?.();
        closeFixture = null;
    });

    /**
     * 用真实的预置词典夹具装配 TranslateServiceImpl，其余依赖以边界桩注入。
     *
     * @param options getCurrentDictionaryProvider 的返回值、预置词表及可选本地模型/回退桩。
     */
    const buildService = (options: {
        dictionaryProvider: Promise<'openai' | null>;
        words: Parameters<typeof createBuiltinDictionaryFixture>[0];
    }) => {
        const fixture = createBuiltinDictionaryFixture(options.words);
        closeFixture = fixture.close;

        const settingService = {
            getCurrentDictionaryProvider: vi.fn().mockResolvedValue(options.dictionaryProvider),
        } as unknown as SettingService;
        const rendererGateway = {
            call: vi.fn().mockResolvedValue(undefined),
            fireAndForget: vi.fn(),
        } as unknown as RendererGateway;
        const aiProviderService = {
            getModel: vi.fn().mockReturnValue(null),
        } as unknown as AiProviderService;
        const wordTranslatesRepository = {
            findOne: vi.fn().mockResolvedValue(null),
            upsert: vi.fn().mockResolvedValue(undefined),
        } as unknown as WordTranslatesRepository;
        const builtinDictionaryStore = new BuiltinDictionaryStoreImpl(fixture.dbPath);
        activeStore = builtinDictionaryStore;
        const importedDictionaryService = {
            lookup: vi.fn().mockReturnValue(null),
        } as unknown as ImportedDictionaryService;
        const englishDictionaryService = {
            lookup: vi.fn().mockReturnValue(null),
        } as unknown as EnglishDictionaryService;

        const service = new TranslateServiceImpl(
            rendererGateway,
            aiProviderService,
            settingService,
            wordTranslatesRepository,
            builtinDictionaryStore,
            importedDictionaryService,
            englishDictionaryService,
        );
        return { service, aiProviderService, wordTranslatesRepository };
    };

    it('未配置任何词典服务时，命中预置词典仍能返回释义', async () => {
        const { service } = buildService({
            dictionaryProvider: Promise.resolve(null),
            words: [{ word: 'cancel', phonetic: "'kænsәl", translation: 'n. 取消', collins: 3 }],
        });

        const result = await service.transWord('cancel');
        expect(result).toMatchObject({
            word: 'cancel',
            collins: 3,
            definitions: [{ partOfSpeech: 'n.', meaning: '取消', examples: [] }],
        });
    });

    it('未配置词典服务且预置词典未命中时返回 null', async () => {
        const { service } = buildService({
            dictionaryProvider: Promise.resolve(null),
            words: [],
        });

        expect(await service.transWord('unknownword')).toBeNull();
    });

    it('强制刷新绕过预置词典：未配置词典服务时返回 null', async () => {
        const { service } = buildService({
            dictionaryProvider: Promise.resolve(null),
            words: [{ word: 'cancel', phonetic: '', translation: 'n. 取消' }],
        });

        expect(await service.transWord('cancel', true)).toBeNull();
    });

    it('已配置词典引擎时预置词典仍然优先，且不触发在线查询', async () => {
        const { service, aiProviderService, wordTranslatesRepository } = buildService({
            dictionaryProvider: Promise.resolve('openai'),
            words: [{ word: 'cancel', phonetic: '', translation: 'n. 取消', bnc: 3183 }],
        });

        const result = await service.transWord('cancel');

        expect(result).toMatchObject({ word: 'cancel', bnc: 3183 });
        // 预置命中即返回，在线链路不应被触发，也不应写入查询缓存
        expect(aiProviderService.getModel).not.toHaveBeenCalled();
        expect(wordTranslatesRepository.upsert).not.toHaveBeenCalled();
    });

    it('带语境时预置词典仍然优先，不触发引擎', async () => {
        const { service, aiProviderService } = buildService({
            dictionaryProvider: Promise.resolve('openai'),
            words: [{ word: 'cancel', phonetic: '', translation: 'n. 取消' }],
        });

        const result = await service.transWord('cancel', false, undefined, 'Please cancel the meeting.');
        expect(result).toMatchObject({ word: 'cancel' });
        // 词典是毫秒级、离线、零成本的首屏来源；语境解读走词卡第二层单独请求。
        expect(aiProviderService.getModel).not.toHaveBeenCalled();
    });

    it('未配置任何 AI 模型且预置词典未命中时返回 null', async () => {
        const { service, aiProviderService } = buildService({
            dictionaryProvider: Promise.resolve('openai'),
            words: [],
        });

        const result = await service.transWord('ephemeral', true);
        expect(result).toBeNull();
        expect(aiProviderService.getModel).toHaveBeenCalledWith('dictionary');
    });

    it('词典提示词带语境时包含句子与消歧指令，无语境时不含', () => {
        const withContext = buildDictionaryPrompt('cues', 'All of the cues that the person is giving to you.');
        expect(withContext).toContain('AS USED IN THIS SENTENCE');
        expect(withContext).toContain('All of the cues that the person is giving to you.');
        const withoutContext = buildDictionaryPrompt('cues');
        expect(withoutContext).not.toContain('AS USED IN THIS SENTENCE');
    });

    it('命中预置多词性词条时，根据上下文句子词性优先展示匹配义项', async () => {
        const { service } = buildService({
            dictionaryProvider: Promise.resolve(null),
            words: [
                {
                    word: 'record',
                    phonetic: '/ˈrekərd/',
                    translation: 'n. 记录，唱片\nvt. 记录，录制',
                },
            ],
        });

        const asVerb = await service.transWord('recorded', false, undefined, 'She recorded the entire conversation yesterday.');
        expect(asVerb?.definitions[0]?.partOfSpeech).toBe('vt.');

        const asNoun = await service.transWord('record', false, undefined, 'The runner broke the world record.');
        expect(asNoun?.definitions[0]?.partOfSpeech).toBe('n.');
    });

    it('多词短语在本地词典未命中时回退内置高频语块词库（离线 source: builtin），强制刷新时跳过', async () => {
        const { service } = buildService({
            dictionaryProvider: Promise.resolve(null),
            words: [],
        });

        const result = await service.transWord('  Sit   On The Fence ');
        expect(result).toMatchObject({
            word: 'sit on the fence',
            source: 'builtin',
            definitions: [
                {
                    partOfSpeech: 'phrase',
                    meaning: expect.any(String),
                },
            ],
        });
        expect(result?.definitions[0]?.meaning.length).toBeGreaterThan(0);

        // forceRefresh 语义保持一致：绕过本地词库与语块兜底
        expect(await service.transWord('sit on the fence', true)).toBeNull();
    });

    it('多词短语的词典提示词明确要求按英语固定搭配/短语动词/习语释义而非逐词直译', () => {
        const phrasePrompt = buildDictionaryPrompt('pull off');
        expect(phrasePrompt).toContain('英语固定搭配/短语动词/习语');
        expect(phrasePrompt).toContain('word-by-word');

        const singleWordPrompt = buildDictionaryPrompt('serendipity');
        expect(singleWordPrompt).not.toContain('英语固定搭配/短语动词/习语');
    });
});
