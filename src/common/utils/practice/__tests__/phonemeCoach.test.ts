import { describe, expect, it } from 'vitest';
import type { SentencePracticeWordResult } from '@/common/contracts/sentence-practice';
import {
    buildPhonemeCoachTips,
    PHONEME_COACH_RULE_COUNT,
    resolvePhonemeCoachTip,
} from '@/common/utils/practice/phonemeCoach';

describe('phonemeCoach', () => {
    it('内置不少于 35 条确定性口腔动作指导规则', () => {
        expect(PHONEME_COACH_RULE_COUNT).toBeGreaterThanOrEqual(35);
    });

    it.each([
        ['θ', 's', '舌尖', 'tongue tip'],
        ['ð', 'd', '声带', 'voiced'],
        ['æ', 'ɛ', '下巴', 'jaw'],
        ['ɹ', 'l', '卷起', 'tongue'],
        ['v', 'w', '上齿', 'upper teeth'],
        ['ɪ', 'iː', '短促', 'lax'],
        ['ʊ', 'uː', '放松', 'loosely'],
        ['ŋ', 'n', '软腭', 'soft palate'],
        ['ʃ', 's', '圆', 'round'],
        ['tʃ', 'ts', '爆破', 'stop'],
        ['dʒ', 'tʃ', '声带', 'vocal cords'],
        ['ʒ', 'ɹ', '摩擦', 'friction'],
        ['eɪ', 'ɛ', '滑', 'glide'],
        ['aɪ', 'ɑ', '滑', 'glide'],
        ['oʊ', 'ɔ', '收圆', 'round'],
        ['aʊ', 'ɑ', '收圆', 'rounded'],
    ] as const)(
        '母语干扰配对 /%s/ → /%s/ 同时提供中英文可执行口腔动作指导',
        (ipa, heardIpa, zhCue, enCue) => {
            const zhTip = resolvePhonemeCoachTip(ipa, heardIpa, 'zh-CN');
            const enTip = resolvePhonemeCoachTip(ipa, heardIpa, 'en-US');

            expect(zhTip).toContain(zhCue);
            expect(enTip.toLowerCase()).toContain(enCue.toLowerCase());
            expect(zhTip).not.toBe(enTip);
        },
    );

    it.each(['p', 't', 'k', 'b', 'd', 'ɡ'] as const)(
        '词尾爆破音 /%s/ 提醒避免拖出多余 /ə/ 音节',
        (plosive) => {
            const zhTip = resolvePhonemeCoachTip(plosive, null, 'zh-CN', { isWordFinal: true });
            const enTip = resolvePhonemeCoachTip(plosive, null, 'en-US', { isWordFinal: true });

            expect(zhTip).toContain('/ə/');
            expect(enTip).toContain('/ə/');
        },
    );

    it('优先提取 error 音素，其次严重 weak（<60），跳过非 match 词与 ok/轻度 weak 音素', () => {
        const words: SentencePracticeWordResult[] = [
            {
                expected: 'missingword',
                heard: null,
                status: 'missing',
                phonemes: [{ ipa: 'θ', heardIpa: 's', score: 10, status: 'error' }],
            },
            {
                expected: 'think',
                heard: 'think',
                status: 'match',
                phonemes: [
                    { ipa: 'θ', heardIpa: 's', score: 25, status: 'error' },
                    { ipa: 'ɪ', heardIpa: 'iː', score: 52, status: 'weak' },
                    { ipa: 'ŋ', heardIpa: 'ŋ', score: 88, status: 'ok' },
                    { ipa: 'k', heardIpa: 'k', score: 64, status: 'weak' },
                ],
            },
            {
                expected: 'very',
                heard: 'very',
                status: 'match',
                phonemes: [
                    { ipa: 'v', heardIpa: 'w', score: 32, status: 'error' },
                    { ipa: 'ɛ', heardIpa: 'ɛ', score: 91, status: 'ok' },
                ],
            },
            {
                expected: 'good',
                heard: 'good',
                status: 'match',
                phonemes: [
                    { ipa: 'ɡ', heardIpa: 'ɡ', score: 80, status: 'ok' },
                    { ipa: 'ʊ', heardIpa: 'uː', score: 55, status: 'weak' },
                    { ipa: 'd', heardIpa: 't', score: 40, status: 'error' },
                ],
            },
        ];

        const tips = buildPhonemeCoachTips(words, 'zh-CN', 4);
        expect(tips).toHaveLength(4);
        // 前三条应是全部 error（按分数升序：think /θ/ 25 -> very /v/ 32 -> good /d/ 40）
        expect(tips.slice(0, 3).map((tip) => [tip.word, tip.ipa, tip.status])).toEqual([
            ['think', 'θ', 'error'],
            ['very', 'v', 'error'],
            ['good', 'd', 'error'],
        ]);
        // 第 4 条为严重 weak（<60），跳过 score=64 的轻度 weak
        expect(tips[3]).toMatchObject({
            word: 'think',
            ipa: 'ɪ',
            heardIpa: 'iː',
            status: 'weak',
        });
        // good 词尾 /d/ 走词尾爆破音指导
        expect(tips[2].tip).toContain('/ə/');
    });

    it('遵守 maxTips 上限并在多词有错时优先覆盖不同问题词', () => {
        const words: SentencePracticeWordResult[] = [
            {
                expected: 'three',
                heard: 'three',
                status: 'match',
                phonemes: [
                    { ipa: 'θ', heardIpa: 's', score: 15, status: 'error' },
                    { ipa: 'ɹ', heardIpa: 'l', score: 20, status: 'error' },
                ],
            },
            {
                expected: 'that',
                heard: 'that',
                status: 'match',
                phonemes: [
                    { ipa: 'ð', heardIpa: 'd', score: 35, status: 'error' },
                ],
            },
        ];

        const tips = buildPhonemeCoachTips(words, 'en-US', 2);
        expect(tips.map((t) => t.word)).toEqual(['three', 'that']);
    });
});
