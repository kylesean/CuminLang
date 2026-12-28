import { describe, expect, it } from 'vitest';
import { analyzeConnectedSpeech } from '@/common/utils/practice/connectedSpeech';

describe('connectedSpeech', () => {
    it.each([
        ['an', 'apple'],
        ['check', 'it'],
        ['turn', 'on'],
        ['an', 'hour'],
        ['take', 'off'],
    ] as const)('识别辅元连读：%s ‿ %s', (first, second) => {
        const analysis = analyzeConnectedSpeech([{ text: first }, { text: second }]);
        expect(analysis.links).toEqual([
            { fromIndex: 0, toIndex: 1, kind: 'linking' },
        ]);
    });

    it('不会对以辅音滑音起首或元音结尾的词误标辅元连读', () => {
        const university = analyzeConnectedSpeech([{ text: 'a' }, { text: 'university' }]);
        expect(university.links).toEqual([]);

        const newApple = analyzeConnectedSpeech([{ text: 'new' }, { text: 'apple' }]);
        expect(newApple.links).toEqual([]);

        const theApple = analyzeConnectedSpeech([{ text: 'the' }, { text: 'apple' }]);
        expect(theApple.links).toEqual([]);
    });

    it.each([
        ['next', 'time'],
        ['good', 'day'],
        ['stop', 'talking'],
        ['big', 'cat'],
        ['some', 'more'],
        ['feel', 'like'],
    ] as const)('识别同辅音叠合或失去爆破：%s ‿ %s', (first, second) => {
        const analysis = analyzeConnectedSpeech([{ text: first }, { text: second }]);
        expect(analysis.links).toEqual([
            { fromIndex: 0, toIndex: 1, kind: 'elision' },
        ]);
    });

    it.each([
        ['what', 'you', '/tʃ/'],
        ['did', 'you', '/dʒ/'],
        ['miss', 'your', '/ʃ/'],
        ['as', 'you', '/ʒ/'],
    ] as const)('识别腭化同化：%s + %s → %s', (first, second, hintIpa) => {
        const analysis = analyzeConnectedSpeech([{ text: first }, { text: second }]);
        expect(analysis.links).toEqual([
            { fromIndex: 0, toIndex: 1, kind: 'assimilation', hintIpa },
        ]);
    });

    it('识别高频弱读功能词并给出标准弱读音标', () => {
        const sentence = ['I', 'can', 'go', 'to', 'the', 'park', 'for', 'a', 'cup', 'of', 'tea', 'from', 'home'];
        const analysis = analyzeConnectedSpeech(sentence.map((text) => ({ text })));

        expect(analysis.weakForms).toEqual([
            { wordIndex: 1, word: 'can', weakIpa: '/kən/' },
            { wordIndex: 3, word: 'to', weakIpa: '/tə/' },
            { wordIndex: 4, word: 'the', weakIpa: '/ðə/' },
            { wordIndex: 6, word: 'for', weakIpa: '/fər/' },
            { wordIndex: 7, word: 'a', weakIpa: '/ə/' },
            { wordIndex: 9, word: 'of', weakIpa: '/əv/' },
            { wordIndex: 11, word: 'from', weakIpa: '/frəm/' },
        ]);
    });

    it('提供音标时优先依据 IPA 判断边界', () => {
        const analysis = analyzeConnectedSpeech([
            { text: 'foo', phonetic: '/fʊt/' },
            { text: 'bar', phonetic: '/ɑːm/' },
        ]);
        expect(analysis.links).toEqual([
            { fromIndex: 0, toIndex: 1, kind: 'linking' },
        ]);
    });
});
