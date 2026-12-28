import { inject, injectable } from 'inversify';

import TYPES from '@/backend/ioc/types';
import type { Word } from '@/backend/infrastructure/db/tables/words';
import { resolveDictionaryDifficulty } from '@/backend/services/dictionaryDifficulty';
import type BuiltinDictionaryStore from '@/backend/services/gateways/translate/BuiltinDictionaryStore';
import type WordsRepository from '@/backend/services/repositories/WordsRepository';
import { analyzeWords } from '@/backend/utils/language/VocabularyMatcher';
import { estimateComprehension } from '@/common/learning/comprehension';
import { isContentLemma } from '@/common/learning/contentWords';
import type { OpenAIDictionaryResult } from '@/common/types/DictionaryResult';
import type {
    ComprehensionWordInput,
    DocumentDifficultWordsParams,
    DocumentDifficultWordsResult,
    SubtitleComprehensionParams,
    SubtitleComprehensionVO,
} from '@/common/types/subtitleComprehension';

const CLAUSE_PATTERN = /[,;:—–]|\b(?:because|although|though|while|whereas|unless|if|which|whose)\b/gi;
/** 用户词表短 TTL 缓存时长：避免播放时每切换一句字幕就全表扫描 dp_words，同时数秒内自然收敛更新。 */
const USER_WORD_CACHE_TTL_MS = 5_000;
/** 长文稿难词扫描的事件循环让渡步长，避免上千句连续同步分析卡住主进程。 */
const DIFFICULT_WORDS_YIELD_INTERVAL = 200;

interface ContentTokenEntry {
    surface: string;
    lemma: string;
}

const scanSentenceTokens = (text: string): {
    wordCount: number;
    longWordCount: number;
    tokens: ContentTokenEntry[];
} => {
    const analyzed = analyzeWords(text);
    const tokens: ContentTokenEntry[] = [];
    let wordCount = 0;
    let longWordCount = 0;

    analyzed.forEach((token, order) => {
        if (token.type !== 'word') {
            return;
        }
        wordCount += 1;
        const surface = token.text.toLowerCase();
        const lemma = token.lemma.toLowerCase();
        if (!isContentLemma(lemma) || surface.includes('\'') || surface.includes('’')) {
            return;
        }
        // 句首之外的大写词按专名处理，不把作品名、人名误判为学习者不认识的生词。
        if (order > 0 && /^[A-Z]/.test(token.text)) {
            return;
        }
        if (lemma.length >= 9) {
            longWordCount += 1;
        }
        tokens.push({ surface, lemma });
    });

    return { wordCount, longWordCount, tokens };
};

/**
 * 句子理解度服务契约。
 */
export default interface SubtitleComprehensionService {
    /**
     * 使用本地词典与用户词状态估算句子理解度。
     *
     * @param params 句子文本与可选播放定位。
     * @returns 可解释的理解度快照。
     */
    build(params: SubtitleComprehensionParams): Promise<SubtitleComprehensionVO>;

    /**
     * 扫描整篇文稿中达到进阶/考纲难度（cet6/考研/toefl/ielts/gre）且未被标熟/忽略的候选词。
     * 用于个人生词本尚未收录词条时的冷启动诊断与「生词」筛选。
     */
    extractDocumentDifficultWords(params: DocumentDifficultWordsParams): Promise<DocumentDifficultWordsResult>;
}

/**
 * 按本地词典难度与用户记忆估算句子理解度。
 *
 * 该服务只用于调节中文字幕的视觉权重，不会隐藏内容，也不进入翻译生成链路。
 */
@injectable()
export class SubtitleComprehensionServiceImpl implements SubtitleComprehensionService {
    private userWordMapCache: { map: Map<string, Word>; expiresAt: number } | null = null;
    private inflightUserWordMap: Promise<Map<string, Word>> | null = null;

    constructor(
        @inject(TYPES.WordsRepository) private readonly wordsRepository: WordsRepository,
        @inject(TYPES.BuiltinDictionaryStore) private readonly dictionaryStore: BuiltinDictionaryStore,
    ) {}

    /** 主动失效用户词表缓存（词表发生增删改时调用）。 */
    public invalidateUserWordCache(): void {
        this.userWordMapCache = null;
        this.inflightUserWordMap = null;
    }

    public async build(params: SubtitleComprehensionParams): Promise<SubtitleComprehensionVO> {
        const text = params.text?.trim() ?? '';
        if (!text) {
            throw new Error('句子不能为空');
        }

        const userWordMap = await this.loadUserWordMap();
        const { wordCount, longWordCount, tokens } = scanSentenceTokens(text);
        const contentWords: ComprehensionWordInput[] = tokens.map(({ surface, lemma }) => {
            const entry = this.lookup(lemma, surface);
            const userWord = userWordMap.get(lemma) ?? userWordMap.get(surface);
            return {
                lemma,
                difficulty: resolveDictionaryDifficulty(entry),
                userStatus: userWord?.status,
                mastery: userWord?.mastery,
            };
        });

        const clauseCount = (text.match(CLAUSE_PATTERN) ?? []).length;
        const estimate = estimateComprehension({
            words: contentWords,
            wordCount,
            clauseCount,
            longWordCount,
        });
        return {
            ...estimate,
            fileHash: params.fileHash,
            sentenceIndex: params.sentenceIndex,
        };
    }

    public async extractDocumentDifficultWords(
        params: DocumentDifficultWordsParams,
    ): Promise<DocumentDifficultWordsResult> {
        const texts = Array.isArray(params.texts) ? params.texts : [];
        if (texts.length === 0) {
            return { words: [] };
        }

        const userWordMap = await this.loadUserWordMap();
        const seenDifficult = new Set<string>();
        const checkedDiff = new Map<string, boolean>();

        let processed = 0;
        for (const rawText of texts) {
            processed += 1;
            if (processed % DIFFICULT_WORDS_YIELD_INTERVAL === 0) {
                await new Promise<void>((resolve) => setImmediate(resolve));
            }
            const text = rawText?.trim();
            if (!text) continue;
            const { tokens } = scanSentenceTokens(text);
            for (const { surface, lemma } of tokens) {
                if (seenDifficult.has(lemma)) continue;
                const userWord = userWordMap.get(lemma) ?? userWordMap.get(surface);
                if (
                    userWord?.status === 'known'
                    || userWord?.status === 'ignored'
                    || userWord?.status === 'familiar'
                ) {
                    continue;
                }
                if (userWord?.status === 'learning') {
                    seenDifficult.add(lemma);
                    continue;
                }
                let isDifficult = checkedDiff.get(lemma);
                if (isDifficult === undefined) {
                    const difficulty = resolveDictionaryDifficulty(this.lookup(lemma, surface));
                    isDifficult = difficulty === 'exam' || difficulty === 'advanced';
                    checkedDiff.set(lemma, isDifficult);
                }
                if (isDifficult) {
                    seenDifficult.add(lemma);
                }
            }
        }

        return { words: [...seenDifficult] };
    }

    /**
     * 读取用户个人词表；默认 starter pack 不参与“已掌握”判断。
     *
     * 带短 TTL 与在途请求合并，避免播放期间每句字幕触发一次全表查询。
     *
     * @returns 小写词形到词条的索引。
     */
    private async loadUserWordMap(): Promise<Map<string, Word>> {
        const now = Date.now();
        if (this.userWordMapCache && now < this.userWordMapCache.expiresAt) {
            return this.userWordMapCache.map;
        }
        if (this.inflightUserWordMap) {
            return this.inflightUserWordMap;
        }
        const loadPromise = this.wordsRepository.getAll().then((words) => {
            const map = new Map(words.map((word) => [word.word.toLowerCase(), word]));
            // 若加载期间缓存被主动失效，不再回填旧快照。
            if (this.inflightUserWordMap === loadPromise) {
                this.userWordMapCache = {
                    map,
                    expiresAt: Date.now() + USER_WORD_CACHE_TTL_MS,
                };
            }
            return map;
        }).finally(() => {
            if (this.inflightUserWordMap === loadPromise) {
                this.inflightUserWordMap = null;
            }
        });
        this.inflightUserWordMap = loadPromise;
        return loadPromise;
    }

    /**
     * 查询本地词典；lemma 未命中时退回句中原形。
     *
     * @param lemma 归一化词形。
     * @param surface 句中实际词形。
     * @returns 本地词典词条；未命中时为 null。
     */
    private lookup(lemma: string, surface: string): OpenAIDictionaryResult | null {
        return this.dictionaryStore.lookup(lemma) ?? this.dictionaryStore.lookup(surface);
    }

}
