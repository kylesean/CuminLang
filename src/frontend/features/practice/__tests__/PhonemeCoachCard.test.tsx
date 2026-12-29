import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { PhonemeCoachTip } from '@/common/utils/practice/phonemeCoach';
import type { SentencePracticeResultVO } from '@/common/contracts/sentence-practice';
import useSetting from '@/frontend/features/settings/settingsStore';
import PhonemeCoachCard from '../components/PhonemeCoachCard';
import PracticeDiffSentence from '../components/PracticeDiffSentence';
import type { PracticeUnit } from '../practiceUnit';

vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (_key: string, opts?: { defaultValue?: string }) => opts?.defaultValue ?? _key,
    }),
}));

vi.mock('@/frontend/features/player/components/translatable-line/word', () => ({
    default: ({
        children,
        classNames,
    }: {
        children?: React.ReactNode;
        classNames?: { word?: string };
    }) => <span className={classNames?.word}>{children}</span>,
}));

const sampleUnit: PracticeUnit = {
    key: 'unit-1',
    anchor: {
        key: 'unit-1',
        fileHash: 'hash-1',
        index: 0,
        start: 0,
        end: 3,
        text: 'Check it for an apple.',
        textZH: '检查一下这个苹果。',
    } as PracticeUnit['anchor'],
    fileHash: 'hash-1',
    index: 0,
    text: 'Check it for an apple.',
    textZH: '检查一下这个苹果。',
    range: { start: 0, end: 3 },
    sentences: [],
};

describe('PhonemeCoachCard', () => {
    afterEach(() => {
        cleanup();
    });

    it('渲染问题词、音素对比、口腔动作指导并支持直触 A/B 对比播放', () => {
        const onCompareAudio = vi.fn();
        const tips: PhonemeCoachTip[] = [
            {
                word: 'think',
                ipa: 'θ',
                heardIpa: 's',
                score: 28,
                status: 'error',
                tip: '舌尖轻放上下齿间吹气，不要缩回齿背发成 /s/，声带保持不振动。',
            },
            {
                word: 'very',
                ipa: 'v',
                heardIpa: 'w',
                score: 52,
                status: 'weak',
                tip: '上齿轻咬下唇内侧并振动声带摩擦出声，不要撅起双唇发成 /w/。',
            },
        ];

        render(
            <PhonemeCoachCard
                tips={tips}
                canCompareAudio={true}
                onCompareAudio={onCompareAudio}
            />,
        );

        const card = screen.getByTestId('shadowing-phoneme-feedback');
        expect(card).toBeDefined();
        expect(screen.getAllByTestId('phoneme-coach-tip')).toHaveLength(2);
        expect(card.textContent).toContain('think');
        expect(card.textContent).toContain('/θ/ → /s/');
        expect(card.textContent).toContain('舌尖轻放上下齿间吹气');

        fireEvent.click(screen.getByRole('button', { name: '对比原声/录音' }));
        expect(onCompareAudio).toHaveBeenCalledTimes(1);
    });

    it('无建议列表时不渲染卡片，无自录音频时隐藏对比按钮', () => {
        const { container } = render(<PhonemeCoachCard tips={[]} />);
        expect(container.querySelector('[data-testid="shadowing-phoneme-feedback"]')).toBeNull();

        render(
            <PhonemeCoachCard
                tips={[
                    {
                        word: 'good',
                        ipa: 'd',
                        heardIpa: null,
                        score: 35,
                        status: 'error',
                        tip: '词尾浊爆破 /d/ 收音干脆。',
                    },
                ]}
                canCompareAudio={false}
            />,
        );
        expect(screen.queryByRole('button', { name: '对比原声/录音' })).toBeNull();
    });
});

describe('PracticeDiffSentence connected speech hints', () => {
    beforeEach(() => {
        useSetting.setState({
            values: new Map([['pronunciation.connectedSpeechHints', 'true']]),
        });
    });

    afterEach(() => {
        cleanup();
    });

    it('开启连读弱读提示时渲染连读弧线 ‿ 与弱读标注，关闭后不渲染', () => {
        const { rerender } = render(<PracticeDiffSentence unit={sampleUnit} />);

        const links = screen.getAllByTestId('connected-speech-link');
        expect(links.length).toBeGreaterThanOrEqual(2);
        expect(links[0].textContent).toBe('‿');
        expect(document.querySelector('[data-weak-form="/fər/"]')).not.toBeNull();
        expect(document.querySelector('[data-weak-form="/ən/"]')).not.toBeNull();

        act(() => {
            useSetting.setState({
                values: new Map([['pronunciation.connectedSpeechHints', 'false']]),
            });
        });
        rerender(<PracticeDiffSentence unit={sampleUnit} />);

        expect(screen.queryAllByTestId('connected-speech-link')).toHaveLength(0);
        expect(document.querySelector('[data-weak-form]')).toBeNull();
    });

    it('弱读提示不覆盖漏词与错词的错误高亮样式', () => {
        const result: SentencePracticeResultVO = {
            score: 60,
            transcript: 'Check it apple',
            audioPath: null,
            words: [
                { expected: 'check', heard: 'check', status: 'match' },
                { expected: 'it', heard: 'it', status: 'match' },
                { expected: 'for', heard: 'four', status: 'sub' },
                { expected: 'an', heard: null, status: 'missing' },
                { expected: 'apple', heard: 'apple', status: 'match' },
            ],
        };

        render(<PracticeDiffSentence unit={sampleUnit} result={result} />);

        const subWord = screen.getByText('for');
        expect(subWord.className).toContain('text-warning-text');

        const missingWord = screen.getByText('an');
        expect(missingWord.className).toContain('text-error-text');
    });
});
