import { beforeEach, describe, expect, it } from 'vitest';
import type { Sentence } from '@/common/types/SentenceC';
import {
    STRUGGLE_SCORE_THRESHOLD,
    useSentenceFrictionStore,
} from '@/frontend/features/player/sentenceFrictionStore';

const makeSentence = (index: number, fileHash = 'hash-a'): Sentence => ({
    fileHash,
    index,
    start: index * 3,
    end: index * 3 + 2.5,
    adjustedStart: null,
    adjustedEnd: null,
    text: `Sentence number ${index}.`,
    textZH: `第 ${index} 句`,
    key: `${fileHash}-${index}`,
    transGroup: index + 1,
    translationKey: `${fileHash}:${index}`,
    struct: { original: `Sentence number ${index}.`, blocks: [] },
});

describe('sentenceFrictionStore 隐式卡壳句捕获', () => {
    beforeEach(() => {
        useSentenceFrictionStore.getState().clear();
    });

    it('按权重累计信号（replay +2, lookup +2 去重词表, slowPlay +1, peek +1）', () => {
        const key = 'v1::hash-a';
        const s0 = makeSentence(0);
        const store = useSentenceFrictionStore.getState();

        store.recordReplay(key, s0);
        store.recordLookup(key, s0, 'Reluctant');
        store.recordLookup(key, s0, ' reluctant ');
        store.recordLookup(key, s0, 'nuance');
        store.recordSlowPlay(key, s0, 0.8);
        store.recordSlowPlay(key, s0, 1.0); // 非降速应忽略
        store.recordPeek(key, s0);

        const entry = useSentenceFrictionStore.getState().entries[s0.key];
        expect(entry.score).toBe(2 + 2 + 2 + 2 + 1 + 1);
        expect(entry.replayCount).toBe(1);
        expect(entry.lookupCount).toBe(3);
        expect(entry.slowPlayCount).toBe(1);
        expect(entry.peekCount).toBe(1);
        expect(entry.lastRate).toBe(0.8);
        expect(entry.lookedUpWords).toEqual(['reluctant', 'nuance']);
        expect(useSentenceFrictionStore.getState().getLookedUpWordCount(key)).toBe(2);
    });

    it('getTopStruggleSentences 过滤低于阈值的句子并按分数降序截取前 N 句', () => {
        const key = 'v1::hash-a';
        const s0 = makeSentence(0);
        const s1 = makeSentence(1);
        const s2 = makeSentence(2);
        const s3 = makeSentence(3);
        const s4 = makeSentence(4);
        const store = useSentenceFrictionStore.getState();

        // s0: score 2 (< 3, 不应进入)
        store.recordReplay(key, s0);
        // s1: score 3
        store.recordReplay(key, s1);
        store.recordPeek(key, s1);
        // s2: score 6
        store.recordReplay(key, s2);
        store.recordLookup(key, s2, 'vivid');
        store.recordReplay(key, s2);
        // s3: score 4
        store.recordLookup(key, s3, 'subtle');
        store.recordLookup(key, s3, 'grasp');
        // s4: score 5
        store.recordReplay(key, s4);
        store.recordLookup(key, s4, 'eloquent');
        store.recordSlowPlay(key, s4, 0.75);

        const top = useSentenceFrictionStore.getState().getTopStruggleSentences(key);
        expect(top).toHaveLength(3);
        expect(top.map((item) => item.sentence.index)).toEqual([2, 4, 3]);
        expect(top.every((item) => item.score >= STRUGGLE_SCORE_THRESHOLD)).toBe(true);
    });

    it('切换视频会话时自动清空旧视频信号，且跨会话查询返回空', () => {
        const s0 = makeSentence(0, 'hash-a');
        const s1 = makeSentence(0, 'hash-b');
        const store = useSentenceFrictionStore.getState();

        store.recordReplay('v1::hash-a', s0);
        store.recordLookup('v1::hash-a', s0, 'ephemeral');
        expect(useSentenceFrictionStore.getState().getTopStruggleSentences('v1::hash-a')).toHaveLength(1);
        expect(useSentenceFrictionStore.getState().getTopStruggleSentences('v2::hash-b')).toEqual([]);
        expect(useSentenceFrictionStore.getState().getLookedUpWordCount('v2::hash-b')).toBe(0);

        // 记录新视频信号时自动清掉旧会话
        store.recordReplay('v2::hash-b', s1);
        expect(useSentenceFrictionStore.getState().sessionKey).toBe('v2::hash-b');
        expect(useSentenceFrictionStore.getState().entries[s0.key]).toBeUndefined();
        expect(useSentenceFrictionStore.getState().getLookedUpWordCount('v2::hash-b')).toBe(0);

        // syncSession(null) 清空全部
        store.syncSession(null);
        expect(useSentenceFrictionStore.getState().entries).toEqual({});
        expect(useSentenceFrictionStore.getState().lookedUpWords).toEqual([]);
    });
});
