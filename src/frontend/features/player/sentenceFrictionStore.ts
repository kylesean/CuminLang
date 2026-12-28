import { create } from 'zustand';
import type { Sentence } from '@/common/types/SentenceC';

/** 判定为「卡壳句」的最低摩擦分数阈值。 */
export const STRUGGLE_SCORE_THRESHOLD = 3;

const WEIGHT_REPLAY = 2;
const WEIGHT_LOOKUP = 2;
const WEIGHT_SLOW_PLAY = 1;
const WEIGHT_PEEK = 1;

/** 单句在当前会话内的隐式卡壳信号聚合记录。 */
export interface SentenceFrictionEntry {
    sentenceKey: string;
    sentence: Sentence;
    score: number;
    replayCount: number;
    lookupCount: number;
    slowPlayCount: number;
    peekCount: number;
    /** 本句内去重后的查词列表。 */
    lookedUpWords: string[];
    /** 最近一次降速播放倍率。 */
    lastRate?: number;
    lastUpdatedAt: number;
}

interface SentenceFrictionState {
    /** 当前生效的会话键（videoId::srtHash）；切换视频/字幕时重置。 */
    sessionKey: string | null;
    /** 按 sentenceKey 索引的隐式卡壳聚合表。 */
    entries: Record<string, SentenceFrictionEntry>;
    /** 当前会话去重后的查词总表（用于 10 秒轻战报统计查词数）。 */
    lookedUpWords: string[];
    /** 同步当前会话键；切视频或清空媒体时自动清空旧记录。 */
    syncSession: (sessionKey: string | null) => void;
    /** 立即清空所有记录。 */
    clear: () => void;
    /** 记录一次重播/单句循环回跳信号（+2）。 */
    recordReplay: (sessionKey: string | null, sentence: Sentence | null | undefined) => void;
    /** 记录一次句内查词信号（+2，并去重记录查词列表）。 */
    recordLookup: (sessionKey: string | null, sentence: Sentence | null | undefined, word: string) => void;
    /** 记录一次慢速回放或降速播放信号（rate < 1 时 +1）。 */
    recordSlowPlay: (sessionKey: string | null, sentence: Sentence | null | undefined, rate: number) => void;
    /** 记录一次按住偷看字幕信号（+1）。 */
    recordPeek: (sessionKey: string | null, sentence: Sentence | null | undefined) => void;
    /** 获取本会话分数 >= 3 的 Top N 卡壳句（按分数降序）。 */
    getTopStruggleSentences: (sessionKey: string | null, limit?: number) => SentenceFrictionEntry[];
    /** 获取本会话隐式捕获的去重查词数。 */
    getLookedUpWordCount: (sessionKey: string | null) => number;
}

function resolveSentenceKey(sentence: Sentence): string {
    return sentence.key || `${sentence.fileHash}-${sentence.index}`;
}

function normalizeWord(word: string): string {
    return word.trim().toLowerCase();
}

function appendUniqueWord(list: string[], word: string): string[] {
    if (!word) return list;
    if (list.includes(word)) return list;
    return [...list, word];
}

/**
 * 从摩擦表筛选出分数达标的 Top N 卡壳句（纯函数，供 store 与 React useMemo 共用）。
 */
export function selectTopStruggleSentences(
    entries: Record<string, SentenceFrictionEntry>,
    limit = 3,
): SentenceFrictionEntry[] {
    if (limit <= 0) return [];
    return Object.values(entries)
        .filter((entry) => entry.score >= STRUGGLE_SCORE_THRESHOLD)
        .sort((a, b) => {
            if (b.score !== a.score) return b.score - a.score;
            if (b.lastUpdatedAt !== a.lastUpdatedAt) return b.lastUpdatedAt - a.lastUpdatedAt;
            return a.sentence.index - b.sentence.index;
        })
        .slice(0, limit);
}

function createEmptyEntry(sentenceKey: string, sentence: Sentence, now: number): SentenceFrictionEntry {
    return {
        sentenceKey,
        sentence,
        score: 0,
        replayCount: 0,
        lookupCount: 0,
        slowPlayCount: 0,
        peekCount: 0,
        lookedUpWords: [],
        lastUpdatedAt: now,
    };
}

/**
 * 隐式卡壳句零操作捕获 store。
 *
 * 按会话键（`buildLearningSessionKey(videoId, srtHash)`）隔离；只要切换会话或显式同步新会话，
 * 旧视频的信号立即清空，避免跨视频污染片尾 10 秒轻战报。
 */
export const useSentenceFrictionStore = create<SentenceFrictionState>((set, get) => {
    const updateEntry = (
        sessionKey: string | null,
        sentence: Sentence | null | undefined,
        updater: (entry: SentenceFrictionEntry, now: number) => SentenceFrictionEntry,
        extraWord?: string,
    ) => {
        if (!sessionKey || !sentence) return;
        const key = resolveSentenceKey(sentence);
        const now = Date.now();
        set((state) => {
            const isSameSession = state.sessionKey === sessionKey;
            const baseEntries = isSameSession ? state.entries : {};
            const baseWords = isSameSession ? state.lookedUpWords : [];
            const prev = baseEntries[key] ?? createEmptyEntry(key, sentence, now);
            const nextEntry = updater({ ...prev, sentence, lastUpdatedAt: now }, now);
            return {
                sessionKey,
                entries: {
                    ...baseEntries,
                    [key]: nextEntry,
                },
                lookedUpWords: extraWord ? appendUniqueWord(baseWords, extraWord) : baseWords,
            };
        });
    };

    return {
        sessionKey: null,
        entries: {},
        lookedUpWords: [],

        syncSession: (sessionKey) => {
            if (get().sessionKey === sessionKey) return;
            set({ sessionKey, entries: {}, lookedUpWords: [] });
        },

        clear: () => set({ sessionKey: null, entries: {}, lookedUpWords: [] }),

        recordReplay: (sessionKey, sentence) => {
            updateEntry(sessionKey, sentence, (entry) => ({
                ...entry,
                score: entry.score + WEIGHT_REPLAY,
                replayCount: entry.replayCount + 1,
            }));
        },

        recordLookup: (sessionKey, sentence, word) => {
            const clean = normalizeWord(word);
            if (!clean) return;
            updateEntry(
                sessionKey,
                sentence,
                (entry) => ({
                    ...entry,
                    score: entry.score + WEIGHT_LOOKUP,
                    lookupCount: entry.lookupCount + 1,
                    lookedUpWords: appendUniqueWord(entry.lookedUpWords, clean),
                }),
                clean,
            );
        },

        recordSlowPlay: (sessionKey, sentence, rate) => {
            if (!Number.isFinite(rate) || rate <= 0 || rate >= 1) return;
            updateEntry(sessionKey, sentence, (entry) => ({
                ...entry,
                score: entry.score + WEIGHT_SLOW_PLAY,
                slowPlayCount: entry.slowPlayCount + 1,
                lastRate: rate,
            }));
        },

        recordPeek: (sessionKey, sentence) => {
            updateEntry(sessionKey, sentence, (entry) => ({
                ...entry,
                score: entry.score + WEIGHT_PEEK,
                peekCount: entry.peekCount + 1,
            }));
        },

        getTopStruggleSentences: (sessionKey, limit = 3) => {
            const state = get();
            if (!sessionKey || state.sessionKey !== sessionKey) {
                return [];
            }
            return selectTopStruggleSentences(state.entries, limit);
        },

        getLookedUpWordCount: (sessionKey) => {
            const state = get();
            if (!sessionKey || state.sessionKey !== sessionKey) {
                return 0;
            }
            return state.lookedUpWords.length;
        },
    };
});

export default useSentenceFrictionStore;
