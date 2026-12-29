import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { SWRConfig } from 'swr';

import Word from '../word';
import { WordPopoverHost } from '../WordPopoverHost';
import { useWordPopoverStore } from '../wordPopoverStore';
import {
    isContextualHintDismissed,
    PLAYER_LISTENING_SHORTCUTS_HINT_ID,
} from '@/frontend/components/shared/ContextualHintStrip';
import { renderSentenceTokens } from '@/frontend/features/player/components/srt-layout/sentence-token-renderer';
import type { Sentence } from '@/common/types/SentenceC';
import { playerApi } from '@/frontend/features/player/playerApi';
import { videoLearningApi } from '@/frontend/features/video-learning/videoLearningApi';
import useSetting from '@/frontend/features/settings/settingsStore';
import { useVocabularyStore } from '@/frontend/features/player/vocabularyStore';

vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string) => key,
        i18n: { language: 'zh-CN' },
    }),
}));

vi.mock('@/frontend/infrastructure/audio/AudioPlayer', () => ({
    playWord: vi.fn(async () => undefined),
    getTtsUrl: vi.fn(async () => null),
    playAudioUrl: vi.fn(async () => undefined),
}));

vi.mock('@/frontend/features/settings/settingsApi', () => ({
    settingsApi: {
        listTtsVoices: vi.fn(async () => ({ selected: 'af_heart', voices: [] })),
    },
}));

vi.mock('@/frontend/features/player/playerApi', () => ({
    playerApi: {
        translateWord: vi.fn(async ({ word }: { word: string }) => ({
            word,
            phonetic: '/test/',
            definitions: [{ partOfSpeech: 'verb', meaning: `meaning of ${word}`, examples: [] }],
            tags: [],
        })),
    },
}));

vi.mock('@/frontend/features/video-learning/videoLearningApi', () => ({
    videoLearningApi: {
        recordWordEncounter: vi.fn(async () => undefined),
        getWordMemory: vi.fn(async () => null),
        contextPack: vi.fn(async () => null),
        favoriteWord: vi.fn(async () => ({ success: true })),
        deleteWord: vi.fn(async () => ({ success: true })),
        updateWordState: vi.fn(async () => ({ success: true })),
    },
}));

const renderWithHost = (ui: React.ReactNode) =>
    render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
            {ui}
            <WordPopoverHost />
        </SWRConfig>,
    );

describe('Word + WordPopoverHost', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        window.localStorage.clear();
        useWordPopoverStore.getState().closePopover();
        useWordPopoverStore.getState().setLastClickedWordAnchor(null);
        useSetting.setState({ values: new Map() });
        useVocabularyStore.getState().clearVocabularyWords();
    });

    it('未激活时不挂载浮层、也不触发任何词典查询；点击单个单词才查词并展示释义', async () => {
        renderWithHost(
            <Word
                word="reluctant"
                original="reluctant"
                lemma="reluctant"
                sentenceText="He was reluctant to agree."
                sentenceIndex={0}
                sentenceHash="hash-1"
                popKey="hash-1:0:0"
                show={true}
            />,
        );

        expect(playerApi.translateWord).not.toHaveBeenCalled();
        expect(screen.queryByTestId('openai-word-pop-card')).toBeNull();

        fireEvent.click(screen.getByText('reluctant'));

        expect(await screen.findByText('meaning of reluctant')).toBeDefined();
        expect(playerApi.translateWord).toHaveBeenCalledTimes(1);
        expect(playerApi.translateWord).toHaveBeenCalledWith(expect.objectContaining({
            word: 'reluctant',
            context: 'He was reluctant to agree.',
        }));
    });

    it('同一句内划词选中多个连续单词时自动组合为词组浮层并查词', async () => {
        renderWithHost(
            <p>
                <Word
                    word="make"
                    original="make"
                    lemma="make"
                    sentenceText="Please make sure it works."
                    sentenceIndex={3}
                    sentenceHash="hash-2"
                    popKey="hash-2:3:1"
                    show={true}
                />{' '}
                <Word
                    word="sure"
                    original="sure"
                    lemma="sure"
                    sentenceText="Please make sure it works."
                    sentenceIndex={3}
                    sentenceHash="hash-2"
                    popKey="hash-2:3:2"
                    show={true}
                />
            </p>,
        );

        const firstWord = screen.getByText('make');
        const secondWord = screen.getByText('sure');
        const firstTextNode = firstWord.firstChild!;
        const secondTextNode = secondWord.firstChild!;

        const range = document.createRange();
        range.setStart(firstTextNode, 0);
        range.setEnd(secondTextNode, 4);
        range.getBoundingClientRect = () => new DOMRect(10, 20, 80, 18);

        const selection = window.getSelection()!;
        selection.removeAllRanges();
        selection.addRange(range);

        fireEvent.mouseUp(document);

        expect(await screen.findByText('meaning of make sure')).toBeDefined();
        expect(playerApi.translateWord).toHaveBeenCalledWith(expect.objectContaining({
            word: 'make sure',
            context: 'Please make sure it works.',
        }));
        expect(videoLearningApi.getWordMemory).toHaveBeenCalledWith('make sure');
    });

    it('悬停延迟期间触发节点已从 DOM 卸载时，不得在 (0,0) 处打开浮层', () => {
        vi.useFakeTimers();
        try {
            const { unmount } = renderWithHost(
                <Word
                    word="talk"
                    original="talk"
                    lemma="talk"
                    sentenceText="Let us talk later."
                    sentenceIndex={1}
                    sentenceHash="hash-talk"
                    popKey="hash-talk:1:2"
                    show={true}
                />,
            );

            fireEvent.mouseEnter(screen.getByText('talk'));
            // 字幕切换导致原词节点在 90ms 延迟触发前被卸载
            unmount();
            vi.advanceTimersByTime(120);

            expect(useWordPopoverStore.getState().open).toBe(false);
        } finally {
            vi.useRealTimers();
        }
    });

    it('点击打开单词卡后即使原字幕节点随后卸载，浮层仍锚定在最后已知位置而不会跳到左上角', async () => {
        const { unmount } = render(
            <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
                <Word
                    word="talk"
                    original="talk"
                    lemma="talk"
                    sentenceText="Let us talk later."
                    sentenceIndex={1}
                    sentenceHash="hash-talk"
                    popKey="hash-talk:1:2"
                    show={true}
                />
            </SWRConfig>,
        );

        const hostResult = render(
            <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
                <WordPopoverHost />
            </SWRConfig>,
        );

        const wordSpan = screen.getByText('talk').closest('[data-word="true"]') as HTMLElement;
        wordSpan.getBoundingClientRect = () => new DOMRect(420, 720, 48, 28);

        fireEvent.click(wordSpan);
        expect(await hostResult.findByText('meaning of talk')).toBeDefined();

        // 模拟字幕推进：旧句中的 <Word> 卸载，但若不降级到已记录的 anchorRect，getBoundingClientRect 会变成 (0,0,0,0)
        unmount();
        wordSpan.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0);

        // 触发重新布局后，浮层改由快照矩形锚定，不会因 detached 节点退化到左上角 (8px, 8px)
        fireEvent(window, new Event('resize'));

        await waitFor(() => {
            const floatingWrapper = hostResult.getByLabelText('talk');
            expect(floatingWrapper.style.transform).toContain('712px');
        });
        const styleAttr = hostResult.getByLabelText('talk').getAttribute('style') ?? '';
        expect(styleAttr).not.toMatch(/translate(?:3d)?\(8px,\s*8px/);
    });

    it('划词首尾落在标点/空格、拖选单个词或跨合并句折行时都能正常弹出词卡，卡片内复制划选不误触发', async () => {
        renderWithHost(
            <span data-sentence-unit="u-1" data-sentence-unit-text="Please make sure.">
                <span>
                    <Word
                        word="make"
                        original="make"
                        lemma="make"
                        sentenceText="Please make"
                        sentenceIndex={0}
                        sentenceHash="hash-u:0"
                        popKey="hash-u:0:0"
                        show={true}
                    />{' '}
                </span>
                <span>
                    <Word
                        word="sure"
                        original="sure"
                        lemma="sure"
                        sentenceText="sure."
                        sentenceIndex={1}
                        sentenceHash="hash-u:1"
                        popKey="hash-u:1:0"
                        show={true}
                    />
                    <span>.</span>
                </span>
            </span>,
        );

        const firstWord = screen.getByText('make');
        const punct = screen.getByText('.');

        // 1) 起点在词内、终点落在词尾句号上（跨了句行与标点）
        const phraseRange = document.createRange();
        phraseRange.setStart(firstWord.firstChild!, 0);
        phraseRange.setEnd(punct.firstChild!, 1);
        phraseRange.getBoundingClientRect = () => new DOMRect(12, 24, 90, 18);

        const selection = window.getSelection()!;
        selection.removeAllRanges();
        selection.addRange(phraseRange);
        fireEvent.mouseUp(document);

        expect(await screen.findByText('meaning of make sure')).toBeDefined();
        expect(playerApi.translateWord).toHaveBeenCalledWith(expect.objectContaining({
            word: 'make sure',
            context: 'Please make sure.',
        }));

        // 关闭按钮可直接关闭词卡
        fireEvent.click(screen.getByRole('button', { name: 'close' }));
        expect(useWordPopoverStore.getState().open).toBe(false);

        // 2) 拖拽选中单个单词时不再与 onClick 互相让路失效
        const singleRange = document.createRange();
        singleRange.setStart(firstWord.firstChild!, 0);
        singleRange.setEnd(firstWord.firstChild!, 4);
        singleRange.getBoundingClientRect = () => new DOMRect(12, 24, 40, 18);
        selection.removeAllRanges();
        selection.addRange(singleRange);
        fireEvent.mouseUp(document);

        expect(await screen.findByText('meaning of make')).toBeDefined();

        // 3) 在卡片正文内部划选文字不会触发新的查词弹窗
        const meaningNode = screen.getByText('meaning of make');
        const insideRange = document.createRange();
        insideRange.setStart(meaningNode.firstChild!, 0);
        insideRange.setEnd(meaningNode.firstChild!, 5);
        insideRange.getBoundingClientRect = () => new DOMRect(20, 40, 30, 14);
        selection.removeAllRanges();
        selection.addRange(insideRange);
        const callCountBefore = vi.mocked(playerApi.translateWord).mock.calls.length;
        fireEvent.mouseUp(document);
        expect(vi.mocked(playerApi.translateWord).mock.calls.length).toBe(callCountBefore);
    });

    it('未命中任何词典返回 null 时仍保留词头、收藏与关闭按钮，不再只展示光秃秃的暂无释义', async () => {
        vi.mocked(playerApi.translateWord).mockResolvedValueOnce(null);
        renderWithHost(
            <Word
                word="unmatchedphrase"
                original="unmatchedphrase"
                sentenceText="An unmatchedphrase here."
                sentenceIndex={2}
                sentenceHash="hash-3"
                popKey="hash-3:2:0"
                show={true}
            />,
        );

        fireEvent.click(screen.getByText('unmatchedphrase'));
        expect(await screen.findByText('noDefinition')).toBeDefined();
        expect(screen.getByLabelText('unmatchedphrase')).toBeDefined();
        expect(screen.getByRole('button', { name: 'favoriteWord' })).toBeDefined();
        expect(screen.getByRole('button', { name: 'close' })).toBeDefined();
    });

    it('悬停打开的词卡在点击 AI 解释后自动固定为 click 态且失败时不抹掉已有释义', async () => {
        useSetting.setState({ values: new Map([['providers.dictionary', 'openai']]) });
        renderWithHost(
            <Word
                word="insight"
                original="insight"
                sentenceText="That is a sharp insight."
                sentenceIndex={4}
                sentenceHash="hash-4"
                popKey="hash-4:4:0"
                show={true}
            />,
        );

        const targetSpan = screen.getByText('insight').closest('[data-word="true"]') as HTMLElement;
        vi.useFakeTimers();
        fireEvent.mouseEnter(targetSpan);
        act(() => {
            vi.advanceTimersByTime(100);
        });
        vi.useRealTimers();

        expect(await screen.findByText('meaning of insight')).toBeDefined();
        expect(useWordPopoverStore.getState().mode).toBe('hover');

        // 模拟 AI 刷新失败（返回 null）：卡片内按下后 mode 立即锁定为 click，且原词典释义不被抹空
        vi.mocked(playerApi.translateWord).mockResolvedValueOnce(null as never);
        const aiBtn = screen.getByRole('button', { name: 'aiDictionary' });
        fireEvent.pointerDown(aiBtn);
        fireEvent.mouseDown(aiBtn);
        fireEvent.click(aiBtn);

        await waitFor(() => {
            expect(playerApi.translateWord).toHaveBeenCalledWith(expect.objectContaining({
                word: 'insight',
                forceRefresh: true,
            }));
        });
        expect(useWordPopoverStore.getState().open).toBe(true);
        expect(useWordPopoverStore.getState().mode).toBe('click');
        expect(screen.getByText('meaning of insight')).toBeDefined();
    });

    it('词汇提示关闭（off / calm）时不发起 contextPack 请求，主动提示（coach）时才发起', async () => {
        useSetting.setState({ values: new Map([['player.vocabularyGuidance', 'off']]) });
        renderWithHost(
            <Word
                word="subtle"
                original="subtle"
                lemma="subtle"
                sentenceText="A subtle nuance."
                sentenceIndex={5}
                sentenceHash="hash-5"
                popKey="hash-5:5:0"
                show={true}
            />,
        );

        fireEvent.click(screen.getByText('subtle'));
        expect(await screen.findByText('meaning of subtle')).toBeDefined();
        expect(videoLearningApi.contextPack).not.toHaveBeenCalled();

        // 切到 coach 后重开才拉取 contextPack
        fireEvent.click(screen.getByRole('button', { name: 'close' }));
        act(() => {
            useSetting.setState({ values: new Map([['player.vocabularyGuidance', 'coach']]) });
        });
        fireEvent.click(screen.getByText('subtle'));
        await waitFor(() => {
            expect(videoLearningApi.contextPack).toHaveBeenCalledWith(expect.objectContaining({
                text: 'A subtle nuance.',
                guidance: 'coach',
            }));
        });
    });

    it('关闭浮层后清理乐观状态，再次打开同词卡以词表最新状态为准而不残留旧覆盖', async () => {
        renderWithHost(
            <Word
                word="ephemeral"
                original="ephemeral"
                lemma="ephemeral"
                sentenceText="Fame is ephemeral."
                sentenceIndex={6}
                sentenceHash="hash-6"
                popKey="hash-6:6:0"
                show={true}
            />,
        );

        fireEvent.click(screen.getByText('ephemeral'));
        expect(await screen.findByText('meaning of ephemeral')).toBeDefined();

        // 标为已掌握写入乐观态
        fireEvent.click(screen.getByRole('button', { name: 'markWordKnown' }));
        await waitFor(() => {
            expect(videoLearningApi.updateWordState).toHaveBeenCalledWith('ephemeral', 'known');
        });

        // 关闭浮层，并模拟外部词表把该词清空
        fireEvent.click(screen.getByRole('button', { name: 'close' }));
        act(() => {
            useVocabularyStore.getState().clearVocabularyWords();
        });

        // 再次打开同一 popKey，再次点击 markWordKnown 应发送 'known'（而非被旧乐观态 'known' 反转为 'learning'）
        vi.mocked(videoLearningApi.updateWordState).mockClear();
        fireEvent.click(screen.getByText('ephemeral'));
        expect(await screen.findByText('meaning of ephemeral')).toBeDefined();
        fireEvent.click(screen.getByRole('button', { name: 'markWordKnown' }));
        await waitFor(() => {
            expect(videoLearningApi.updateWordState).toHaveBeenCalledWith('ephemeral', 'known');
        });
    });

    it('悬停暂停配置按需在 mouseEnter 时读取，不依赖渲染期订阅即可即时生效', async () => {
        const { usePlayer } = await import('@/frontend/features/player/playerStore');
        const pauseSpy = vi.fn();
        usePlayer.setState({ pause: pauseSpy as never });

        renderWithHost(
            <Word
                word="hoverable"
                original="hoverable"
                lemma="hoverable"
                sentenceText="A hoverable word."
                sentenceIndex={7}
                sentenceHash="hash-7"
                popKey="hash-7:7:0"
                show={true}
            />,
        );

        const wordSpan = screen.getByText('hoverable').closest('[data-word="true"]') as HTMLElement;

        act(() => {
            useSetting.setState({ values: new Map([['player.pauseOnWordHover', 'false']]) });
        });
        fireEvent.mouseEnter(wordSpan);
        expect(pauseSpy).not.toHaveBeenCalled();

        act(() => {
            useSetting.setState({ values: new Map([['player.pauseOnWordHover', 'true']]) });
        });
        fireEvent.mouseEnter(wordSpan);
        expect(pauseSpy).toHaveBeenCalledTimes(1);
    });

    it('句内打开查词时向 sentenceFrictionStore 记录一次查词卡壳信号', async () => {
        const { usePlayer } = await import('@/frontend/features/player/playerStore');
        const { usePlaybackSession } = await import('@/frontend/features/player/playbackSessionStore');
        const { useSentenceFrictionStore } = await import('@/frontend/features/player/sentenceFrictionStore');
        useSentenceFrictionStore.getState().clear();
        usePlaybackSession.setState({ videoId: 'vid-lookup', srtHash: 'hash-lookup' });
        usePlayer.setState({
            sentences: [{
                fileHash: 'hash-lookup',
                index: 3,
                start: 10,
                end: 13,
                adjustedStart: null,
                adjustedEnd: null,
                text: 'She was resilient under pressure.',
                textZH: '',
                key: 'hash-lookup-3',
                transGroup: 1,
                translationKey: 'hash-lookup:3',
                struct: { original: 'She was resilient under pressure.', blocks: [] },
            }],
        });

        renderWithHost(
            <Word
                word="resilient"
                original="resilient"
                lemma="resilient"
                sentenceText="She was resilient under pressure."
                sentenceIndex={3}
                sentenceHash="hash-lookup-3"
                popKey="hash-lookup-3:0"
                show={true}
            />,
        );

        fireEvent.click(screen.getByText('resilient'));
        expect(await screen.findByText('meaning of resilient')).toBeDefined();

        const entry = useSentenceFrictionStore.getState().entries['hash-lookup-3'];
        expect(entry?.lookupCount).toBe(1);
        expect(entry?.score).toBe(2);
        expect(entry?.lookedUpWords).toEqual(['resilient']);
    });

    it('同句内 Shift+Click 2-5 个词直接按 DOM 顺序组块并以 phrase 形态唤起词卡，超 5 词回退普通单击', async () => {
        const words = ['do', 'not', 'sit', 'on', 'the', 'fence', 'today'];
        renderWithHost(
            <p>
                {words.map((w, idx) => (
                    <span key={w}>
                        <Word
                            word={w}
                            original={w}
                            lemma={w}
                            sentenceText="Do not sit on the fence today."
                            sentenceIndex={8}
                            sentenceHash="hash-shift"
                            partIndex={idx}
                            popKey={`hash-shift:8:${idx}`}
                            show={true}
                        />{' '}
                    </span>
                ))}
            </p>,
        );

        const sitEl = screen.getByText('sit').closest('[data-word="true"]') as HTMLElement;
        const fenceEl = screen.getByText('fence').closest('[data-word="true"]') as HTMLElement;
        const doEl = screen.getByText('do').closest('[data-word="true"]') as HTMLElement;
        const todayEl = screen.getByText('today').closest('[data-word="true"]') as HTMLElement;

        sitEl.getBoundingClientRect = () => new DOMRect(100, 200, 24, 18);
        fenceEl.getBoundingClientRect = () => new DOMRect(190, 200, 42, 18);

        // 先单击 sit 记录锚点，仅 sit 获得锚点微环，其余词不受影响
        fireEvent.click(sitEl);
        expect(await screen.findByText('meaning of sit')).toBeDefined();
        expect(sitEl).toHaveAttribute('data-chunk-anchor', 'true');
        expect(sitEl).toHaveClass('ring-1', 'ring-accent/40', 'rounded-xs');
        expect(fenceEl).not.toHaveAttribute('data-chunk-anchor');
        expect(fenceEl).not.toHaveClass('ring-accent/40');
        expect(isContextualHintDismissed(PLAYER_LISTENING_SHORTCUTS_HINT_ID)).toBe(false);

        fireEvent.click(fenceEl, { shiftKey: true });
        expect(await screen.findByText('meaning of sit on the fence')).toBeDefined();
        expect(isContextualHintDismissed(PLAYER_LISTENING_SHORTCUTS_HINT_ID)).toBe(true);
        expect(useWordPopoverStore.getState().target).toMatchObject({
            kind: 'phrase',
            word: 'sit on the fence',
            virtualRect: { left: 100, top: 200, right: 232, bottom: 218, width: 132, height: 18 },
        });

        // 超过 5 词（do..today 共 7 词）不触发组块，回退为普通单词点击，锚点转移到 today
        fireEvent.click(doEl);
        expect(doEl).toHaveAttribute('data-chunk-anchor', 'true');
        expect(sitEl).not.toHaveAttribute('data-chunk-anchor');
        fireEvent.click(todayEl, { shiftKey: true });
        expect(await screen.findByText('meaning of today')).toBeDefined();
        expect(useWordPopoverStore.getState().target?.kind).toBe('word');
        expect(todayEl).toHaveAttribute('data-chunk-anchor', 'true');
        expect(doEl).not.toHaveAttribute('data-chunk-anchor');
    });

    it('renderSentenceTokens 根据 chunkHighlightMode 包裹语块胶囊，双击唤起短语卡且保留单击普通词行为', async () => {
        const sentence = {
            index: 9,
            fileHash: 'hash-chunk',
            key: 'hash-chunk:9',
            text: 'We must figure out this issue in the long run.',
        } as unknown as Sentence;

        useVocabularyStore.getState().setVocabularyWords(['figure out']);

        const { container, rerender } = renderWithHost(
            <p>
                {renderSentenceTokens({
                    sentence,
                    text: sentence.text ?? '',
                    chunkHighlightMode: 'active',
                })}
            </p>,
        );

        const vocabSpan = container.querySelector('[data-phrase-span="figure out"]') as HTMLElement;
        const builtinSpan = container.querySelector('[data-phrase-span="in the long run"]') as HTMLElement;
        expect(vocabSpan).not.toBeNull();
        expect(vocabSpan.getAttribute('data-phrase-source')).toBe('vocab');
        expect(builtinSpan).not.toBeNull();
        expect(builtinSpan.getAttribute('data-phrase-source')).toBe('builtin');

        // 单击普通词仍只查单词
        fireEvent.click(screen.getByText('figure'));
        expect(await screen.findByText('meaning of figure')).toBeDefined();
        expect(useWordPopoverStore.getState().target?.kind).toBe('word');

        // 双击语块直接以 phrase 形态查词
        fireEvent.doubleClick(builtinSpan);
        expect(await screen.findByText('meaning of in the long run')).toBeDefined();
        expect(useWordPopoverStore.getState().target?.kind).toBe('phrase');

        // chunkHighlightMode='off' 时不包裹语块胶囊
        rerender(
            <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
                <p>
                    {renderSentenceTokens({
                        sentence,
                        text: sentence.text ?? '',
                        chunkHighlightMode: 'off',
                    })}
                </p>
                <WordPopoverHost />
            </SWRConfig>,
        );
        expect(container.querySelector('[data-phrase-span]')).toBeNull();
    });
});
