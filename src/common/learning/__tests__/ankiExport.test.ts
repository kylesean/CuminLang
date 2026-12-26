import { describe, expect, it } from 'vitest';
import { buildAnkiTsv, formatAnkiTimecode } from '../ankiExport';

describe('buildAnkiTsv', () => {
    it('outputs Anki import header comments and four tab-separated columns for words and sentences', () => {
        const tsv = buildAnkiTsv({
            words: [
                {
                    word: 'serendipity',
                    translate: 'n. 机缘巧合',
                    status: 'learning',
                    context: 'It was pure serendipity.',
                    videoTitle: 'TED Talk',
                    startTime: 12,
                    endTime: 18,
                },
            ],
            sentences: [
                {
                    text: 'Stay hungry, stay foolish.',
                    textZh: '求知若饥，虚心若愚。',
                    note: '经典结语',
                    tag: 'expression',
                    videoTitle: 'Steve Jobs Stanford',
                    startTime: 45,
                    endTime: 50,
                },
            ],
        });

        const lines = tsv.trimEnd().split('\n');
        expect(lines.slice(0, 3)).toEqual([
            '#separator:tab',
            '#html:false',
            '#tags column:4',
        ]);
        expect(lines).toHaveLength(5);

        const wordCols = lines[3].split('\t');
        expect(wordCols).toEqual([
            'serendipity',
            'n. 机缘巧合',
            'It was pure serendipity. | TED Talk [00:12-00:18]',
            'cuminlang cuminlang::word cuminlang::status::learning',
        ]);

        const sentenceCols = lines[4].split('\t');
        expect(sentenceCols).toEqual([
            'Stay hungry, stay foolish.',
            '求知若饥，虚心若愚。',
            '经典结语 | Steve Jobs Stanford [00:45-00:50]',
            'cuminlang cuminlang::sentence cuminlang::tag::expression',
        ]);
    });

    it('safely escapes tabs, CR/LF newlines, and whitespace inside tags without breaking column count', () => {
        const tsv = buildAnkiTsv({
            words: [
                {
                    word: 'break\tdown\nfast',
                    translate: 'v. 拆解\r\n分解\t分析',
                    status: 'familiar',
                },
            ],
            sentences: [
                {
                    text: 'Line 1\nLine 2\tquoted',
                    textZh: '第一行\r\n第二行',
                    note: '注意连读\n弱读\t重音',
                    tag: 'my custom tag',
                    videoTitle: 'Talk\tEp 1',
                    startTime: 3665,
                    endTime: 3672,
                },
            ],
        });

        const dataLines = tsv.trimEnd().split('\n').slice(3);
        expect(dataLines).toHaveLength(2);

        for (const row of dataLines) {
            expect(row.split('\t')).toHaveLength(4);
        }

        expect(dataLines[0].split('\t')).toEqual([
            'break down / fast',
            'v. 拆解 / 分解 分析',
            '',
            'cuminlang cuminlang::word cuminlang::status::familiar',
        ]);
        expect(dataLines[1].split('\t')).toEqual([
            'Line 1 / Line 2 quoted',
            '第一行 / 第二行',
            '注意连读 / 弱读 重音 | Talk Ep 1 [1:01:05-1:01:12]',
            'cuminlang cuminlang::sentence cuminlang::tag::my-custom-tag',
        ]);
    });

    it('omits empty-front entries and general sentence tag, and returns only headers when empty', () => {
        const emptyTsv = buildAnkiTsv({ words: [], sentences: [] });
        expect(emptyTsv).toBe('#separator:tab\n#html:false\n#tags column:4\n');

        const filteredTsv = buildAnkiTsv({
            words: [{ word: '   \t\n  ', translate: 'ignored' }],
            sentences: [
                {
                    text: '   ',
                    textZh: '空白句应跳过',
                },
                {
                    text: 'Keep going.',
                    textZh: '继续前进。',
                    tag: 'general',
                    startTime: 9,
                },
            ],
        });

        const dataLines = filteredTsv.trimEnd().split('\n').slice(3);
        expect(dataLines).toHaveLength(1);
        expect(dataLines[0].split('\t')).toEqual([
            'Keep going.',
            '继续前进。',
            '[00:09]',
            'cuminlang cuminlang::sentence',
        ]);
    });

    it.each([
        [0, '00:00'],
        [59.9, '00:59'],
        [65, '01:05'],
        [3600, '1:00:00'],
        [-10, '00:00'],
    ])('formats timecode %s seconds as %s', (seconds, expected) => {
        expect(formatAnkiTimecode(seconds)).toBe(expected);
    });
});
