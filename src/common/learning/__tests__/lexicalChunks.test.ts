import { describe, expect, it } from 'vitest';
import {
    BUILTIN_LEXICAL_CHUNKS,
    detectPhraseSpans,
    lookupBuiltinChunk,
    type PhraseTokenPart,
} from '@/common/learning/lexicalChunks';

const tokenizeSimple = (text: string): PhraseTokenPart[] =>
    text
        .split(/(\s+|[,.?!;:—–])/u)
        .filter((token) => token.length > 0)
        .map((content) => ({
            content,
            isWord: /^[a-z0-9'-]+$/i.test(content),
        }));

describe('lexicalChunks', () => {
    it('内置至少 200 条不重复的高频英语语块并覆盖核心口语表达', () => {
        expect(BUILTIN_LEXICAL_CHUNKS.length).toBeGreaterThanOrEqual(200);

        const uniqueKeys = new Set(BUILTIN_LEXICAL_CHUNKS.map((item) => item.phrase));
        expect(uniqueKeys.size).toBe(BUILTIN_LEXICAL_CHUNKS.length);

        const requiredPhrases = [
            'sit on the fence',
            'figure out',
            'pull off',
            'take for granted',
            'get away with',
            'come up with',
            'look forward to',
            'break down',
            'end up',
            'make sense',
            'turn out',
            'point out',
            'carry on',
            'give up',
            'run out of',
            'in the long run',
            'on the other hand',
            'at the end of the day',
            'out of the blue',
            'once in a while',
        ];
        for (const phrase of requiredPhrases) {
            const entry = lookupBuiltinChunk(phrase);
            expect(entry, `missing required chunk: ${phrase}`).not.toBeNull();
            expect(entry?.meaning.trim().length).toBeGreaterThan(0);
        }
    });

    it('lookupBuiltinChunk 归一化大小写与连续空格', () => {
        expect(lookupBuiltinChunk('  Sit   On   The   Fence  ')?.phrase).toBe('sit on the fence');
        expect(lookupBuiltinChunk('FIGURE\tOUT!')?.phrase).toBe('figure out');
        expect(lookupBuiltinChunk('totally nonexistent expression')).toBeNull();
        expect(lookupBuiltinChunk('   ')).toBeNull();
    });

    it('detectPhraseSpans 支持内置语块、lemma 变形匹配与最长前缀优先', () => {
        const parts: PhraseTokenPart[] = [
            { content: 'She', isWord: true, lemma: 'she' },
            { content: ' ', isWord: false },
            { content: 'finally', isWord: true, lemma: 'finally' },
            { content: ' ', isWord: false },
            { content: 'came', isWord: true, lemma: 'come' },
            { content: ' ', isWord: false },
            { content: 'up', isWord: true, lemma: 'up' },
            { content: ' ', isWord: false },
            { content: 'with', isWord: true, lemma: 'with' },
            { content: ' ', isWord: false },
            { content: 'a', isWord: true, lemma: 'a' },
            { content: ' ', isWord: false },
            { content: 'plan', isWord: true, lemma: 'plan' },
            { content: ' ', isWord: false },
            { content: 'in', isWord: true, lemma: 'in' },
            { content: ' ', isWord: false },
            { content: 'the', isWord: true, lemma: 'the' },
            { content: ' ', isWord: false },
            { content: 'long', isWord: true, lemma: 'long' },
            { content: ' ', isWord: false },
            { content: 'run', isWord: true, lemma: 'run' },
        ];

        const spans = detectPhraseSpans(parts);

        // 最长前缀匹配 "come up with"（而非仅匹配 "come up"），且同时命中后半句 "in the long run"
        expect(spans).toHaveLength(2);
        expect(spans[0]).toMatchObject({
            canonical: 'come up with',
            surface: 'came up with',
            source: 'builtin',
            startPartIndex: 4,
            endPartIndex: 8,
        });
        expect(spans[1]).toMatchObject({
            canonical: 'in the long run',
            surface: 'in the long run',
            source: 'builtin',
            startPartIndex: 14,
            endPartIndex: 20,
        });
    });

    it('用户已收藏语块优先于同长内置语块，并支持自定义多词表达', () => {
        const parts = tokenizeSimple('We should figure out this quantum leap together');
        const saved = new Set(['figure out', 'quantum leap', 'single']);

        const spans = detectPhraseSpans(parts, saved);

        expect(spans.map((s) => ({ canonical: s.canonical, source: s.source }))).toEqual([
            { canonical: 'figure out', source: 'vocab' },
            { canonical: 'quantum leap', source: 'vocab' },
        ]);
    });

    it.each([
        ['comma', 'Try to figure, out the issue'],
        ['period', 'I need to give. Up next is news'],
        ['question', 'Did it turn? Out there is rain'],
        ['exclamation', 'Watch! Out now'],
        ['semicolon', 'Let us carry; on Monday we meet'],
        ['colon', 'Make: sense of this'],
        ['em-dash', 'We can pull—off the road'],
    ])('严格在句内标点（%s）处断开，不跨标点误连', (_label, text) => {
        const spans = detectPhraseSpans(tokenizeSimple(text));
        expect(spans).toEqual([]);
    });

    it('块级分词路径中 leadingGap 含断句标点时同样断开', () => {
        const parts: PhraseTokenPart[] = [
            { content: 'figure', isWord: true, lemma: 'figure' },
            { content: 'out', isWord: true, lemma: 'out', leadingGap: ', ' },
        ];
        expect(detectPhraseSpans(parts)).toEqual([]);

        const connectedParts: PhraseTokenPart[] = [
            { content: 'figure', isWord: true, lemma: 'figure' },
            { content: 'out', isWord: true, lemma: 'out', leadingGap: ' ' },
        ];
        expect(detectPhraseSpans(connectedParts)).toHaveLength(1);
    });
});
