import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';

vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string, opts?: string | Record<string, unknown>) => {
            const template = typeof opts === 'string'
                ? opts
                : typeof opts?.defaultValue === 'string'
                    ? opts.defaultValue
                    : key;
            if (!opts || typeof opts === 'string') return template;
            return template.replace(/\{\{(\w+)\}\}/g, (_, k: string) =>
                opts[k] === undefined ? `{{${k}}}` : String(opts[k]),
            );
        },
        i18n: { language: 'zh-CN', changeLanguage: vi.fn() },
    }),
}));

import ContextStudioPage from '../ContextStudioPage';

const mockGetVocabulary = vi.fn();
const mockGetReviewQueue = vi.fn();
const mockGetWordMemory = vi.fn();
const mockRateReview = vi.fn();
const mockListSavedSentences = vi.fn();
const mockGetWordContexts = vi.fn();
const mockUpdateSavedSentence = vi.fn();
const mockRateSavedSentence = vi.fn();

vi.mock('@/frontend/features/video-learning/videoLearningApi', () => ({
    videoLearningApi: {
        getVocabulary: (...args: unknown[]) => mockGetVocabulary(...args),
        getReviewQueue: (...args: unknown[]) => mockGetReviewQueue(...args),
        getWordMemory: (...args: unknown[]) => mockGetWordMemory(...args),
        updateWordState: vi.fn().mockResolvedValue({ success: true }),
        deleteWord: vi.fn().mockResolvedValue({ success: true }),
        generateDefinition: vi.fn().mockResolvedValue({ success: true, data: 'AI 释义' }),
        rateReview: (...args: unknown[]) => mockRateReview(...args),
        exportVocabularyTemplate: vi.fn().mockResolvedValue({ success: true, data: '' }),
        importVocabulary: vi.fn().mockResolvedValue({ success: true }),
    },
}));

vi.mock('../contextStudioApi', () => ({
    contextStudioApi: {
        listSavedSentences: (...args: unknown[]) => mockListSavedSentences(...args),
        getWordContexts: (...args: unknown[]) => mockGetWordContexts(...args),
        updateSavedSentence: (...args: unknown[]) => mockUpdateSavedSentence(...args),
        rateSavedSentence: (...args: unknown[]) => mockRateSavedSentence(...args),
        unsaveSentence: vi.fn().mockResolvedValue(true),
    },
}));

vi.mock('@/frontend/features/learning-data/MemoryMapSection', () => ({
    default: () => <div data-testid="mock-memory-map" />,
}));

vi.mock('@/frontend/features/video-learning/components/WordEditDialog', () => ({
    default: () => null,
}));

describe('ContextStudioPage - Three-column workspace (Words & Sentences)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockGetVocabulary.mockResolvedValue({
            success: true,
            data: [
                {
                    id: 1,
                    word: 'serendipity',
                    translate: 'n. 机缘巧合',
                    status: 'learning',
                    created_at: '2026-11-12T00:00:00Z',
                    updated_at: '2026-11-12T00:00:00Z',
                },
            ],
        });
        mockGetReviewQueue.mockResolvedValue({
            items: [
                {
                    id: 1,
                    word: 'serendipity',
                    translate: 'n. 机缘巧合',
                    status: 'learning',
                    mastery: 0.2,
                    confidence: 0.5,
                    schedule: {
                        dueAt: '2026-11-12T00:00:00Z',
                        state: 'learning',
                        reps: 1,
                        lapses: 0,
                        stability: 1.5,
                        difficulty: 5,
                        lastReviewAt: null,
                        lastRating: null,
                    },
                    context: null,
                },
            ],
            dueCount: 1,
            nextDueAt: null,
            stats: { last7Days: { reviewed: 0, retention: null }, last30Days: { reviewed: 0, retention: null } },
        });
        mockRateReview.mockResolvedValue({
            card: { id: 1, word: 'serendipity' },
            status: 'familiar',
        });
        mockRateSavedSentence.mockImplementation(async ({ sentenceKey, rating }: { sentenceKey: string; rating: string }) => ({
            id: 10,
            sentenceKey,
            videoId: 'vid-1',
            videoTitle: 'Steve Jobs Stanford',
            fileHash: 'hash-1',
            sentenceIndex: 12,
            startTime: 45,
            endTime: 50,
            text: 'Stay hungry, stay foolish.',
            textZh: '求知若饥，虚心若愚。',
            note: '经典结语',
            tag: 'expression',
            reviewState: 'learning',
            reviewReps: 1,
            reviewLapses: rating === 'again' ? 1 : 0,
            lastRating: rating,
            dueAt: '2026-12-28T00:00:00Z',
            createdAt: '2026-11-12T00:00:00Z',
            updatedAt: '2026-12-27T00:00:00Z',
        }));
        mockListSavedSentences.mockResolvedValue([
            {
                id: 10,
                sentenceKey: 'hash-1:12',
                videoId: 'vid-1',
                videoTitle: 'Steve Jobs Stanford',
                fileHash: 'hash-1',
                sentenceIndex: 12,
                startTime: 45,
                endTime: 50,
                text: 'Stay hungry, stay foolish.',
                textZh: '求知若饥，虚心若愚。',
                note: '经典结语',
                tag: 'expression',
                createdAt: '2026-11-12T00:00:00Z',
                updatedAt: '2026-11-12T00:00:00Z',
            },
            {
                id: 11,
                sentenceKey: 'hash-1:20',
                videoId: 'vid-1',
                videoTitle: 'Steve Jobs Stanford',
                fileHash: 'hash-1',
                sentenceIndex: 20,
                startTime: 80,
                endTime: 85,
                text: 'Connecting the dots looking backwards.',
                textZh: '回顾往昔，串联点滴。',
                note: '',
                tag: 'grammar',
                createdAt: '2026-11-12T00:00:00Z',
                updatedAt: '2026-11-12T00:00:00Z',
            },
        ]);
        mockGetWordContexts.mockResolvedValue([
            {
                id: 'enc-1',
                videoId: 'vid-2',
                videoTitle: 'TED Talk',
                context: 'It was pure serendipity.',
                contextZh: '这纯粹是机缘巧合。',
                createdAt: '2026-11-12T00:00:00Z',
                source: 'encounter',
            },
        ]);
        mockGetWordMemory.mockResolvedValue(null);
    });

    it('renders both word and sentence assets and switches detail canvas cleanly', async () => {
        render(
            <MemoryRouter>
                <ContextStudioPage />
            </MemoryRouter>,
        );

        // 等待加载完成，默认选中第一个生词 serendipity 及其真实语境（并高亮目标词本身）
        await waitFor(() => {
            expect(screen.getByRole('heading', { name: 'serendipity' })).toBeDefined();
        });
        expect(mockGetReviewQueue).toHaveBeenCalledWith(50);
        expect(screen.queryByRole('radio', { name: '金句' })).toBeNull();
        await waitFor(() => {
            expect(
                screen.getByText((_, el) => el?.tagName === 'P' && el.textContent === 'It was pure serendipity.'),
            ).toBeDefined();
            expect(screen.getByTestId('word-context-highlight').textContent).toBe('serendipity');
        });

        // 在右侧单词详情卡片直接提交今日复习评分，同步更新词条状态并消去待复习标记
        const canvas = screen.getByLabelText('语境学习画布');
        fireEvent.click(within(canvas).getByRole('button', { name: '想起来了' }));
        await waitFor(() => {
            expect(mockRateReview).toHaveBeenCalledWith('serendipity', 'good');
            expect(within(canvas).queryByText('今日待复习')).toBeNull();
            expect(screen.getAllByText('有印象').length).toBeGreaterThanOrEqual(2);
        });

        // 点击中栏的金句卡片，右侧切换为金句详情画布；验证列表直接呈现笔记预览，详情页为可选标签芯片
        const sentenceCard = screen.getByText('Stay hungry, stay foolish.');
        expect(screen.getAllByText('经典结语').length).toBeGreaterThanOrEqual(1);
        fireEvent.click(sentenceCard);

        await waitFor(() => {
            expect(screen.getByDisplayValue('经典结语')).toBeDefined();
            expect(screen.getAllByText('Steve Jobs Stanford').length).toBeGreaterThanOrEqual(2);
        });
        expect(screen.queryByRole('radio', { name: '通用' })).toBeNull();
        const exprChip = screen.getByRole('button', { name: '地道表达' });
        expect(exprChip.getAttribute('aria-pressed')).toBe('true');
        fireEvent.click(exprChip);
        await waitFor(() => {
            expect(mockUpdateSavedSentence).toHaveBeenCalledWith({
                sentenceKey: 'hash-1:12',
                tag: 'general',
            });
        });
    });

    it('filters list between words and sentences via left navigation and filters sentences by tag', async () => {
        function LocationProbe() {
            const loc = useLocation();
            return <div data-testid="location-probe">{`${loc.pathname}${loc.search}`}</div>;
        }

        render(
            <MemoryRouter>
                <LocationProbe />
                <ContextStudioPage />
            </MemoryRouter>,
        );

        await waitFor(() => {
            expect(screen.getByRole('heading', { name: 'serendipity' })).toBeDefined();
        });

        // 点击左侧「收藏金句」过滤，左侧次级菜单切换为金句标签筛选与顺序连播
        const sentenceFilterBtn = screen.getByRole('button', { name: /收藏金句/i });
        fireEvent.click(sentenceFilterBtn);

        expect(screen.queryByRole('button', { name: /serendipity/i })).toBeNull();
        expect(screen.getByText('Stay hungry, stay foolish.')).toBeDefined();
        expect(screen.getByText('Connecting the dots looking backwards.')).toBeDefined();
        expect(screen.getByRole('button', { name: /顺序连播/i })).toBeDefined();

        // 按标签过滤为长难句（grammar）
        const sidebar = document.querySelector('aside') as HTMLElement;
        const grammarTagBtn = within(sidebar).getByRole('button', { name: /长难句/i });
        fireEvent.click(grammarTagBtn);

        expect(screen.queryByText('Stay hungry, stay foolish.')).toBeNull();
        expect(screen.getByText('Connecting the dots looking backwards.')).toBeDefined();

        // 点击「精读全文」验证深链跳转参数
        const openReaderBtn = screen.getByRole('button', { name: /精读全文/i });
        fireEvent.click(openReaderBtn);
        expect(screen.getByTestId('location-probe').textContent).toBe('/reader/vid-1?sentence=20');
    });

    it('runs P0 active recall review session from header CTA and schedules rating', async () => {
        render(
            <MemoryRouter>
                <ContextStudioPage />
            </MemoryRouter>,
        );

        await waitFor(() => {
            expect(screen.getByRole('heading', { name: 'serendipity' })).toBeDefined();
        });

        const startReviewTab = screen.getByRole('radio', { name: /今日训练 \(1\)/i });
        fireEvent.click(startReviewTab);

        // 等待语境加载并确认释义处于遮罩回忆阶段
        await waitFor(() => {
            expect(screen.getByRole('button', { name: /显示答案/i })).toBeDefined();
        });
        expect(screen.queryByText('n. 机缘巧合')).toBeNull();

        // 点击显示答案，出现词义与四档评分按钮
        fireEvent.click(screen.getByRole('button', { name: /显示答案/i }));
        expect(screen.getByText('n. 机缘巧合')).toBeDefined();

        fireEvent.click(screen.getByRole('button', { name: /想起来了/i }));

        await waitFor(() => {
            expect(mockRateReview).toHaveBeenCalledWith('serendipity', 'good', { videoId: 'vid-2' });
        });
        await waitFor(() => {
            expect(screen.getByText('本轮语境复习已完成')).toBeDefined();
        });
    });

    it('switches primary canvas between workspace and full-height memory map', async () => {
        render(
            <MemoryRouter>
                <ContextStudioPage />
            </MemoryRouter>,
        );

        await waitFor(() => {
            expect(screen.getByRole('heading', { name: 'serendipity' })).toBeDefined();
        });

        const mapTab = screen.getByRole('radio', { name: /记忆全景/i });
        fireEvent.click(mapTab);

        expect(screen.getByTestId('mock-memory-map')).toBeDefined();
        expect(screen.queryByRole('heading', { name: 'serendipity' })).toBeNull();

        const workspaceTab = screen.getByRole('radio', { name: /语境资产/i });
        fireEvent.click(workspaceTab);

        expect(screen.getByRole('heading', { name: 'serendipity' })).toBeDefined();
        await waitFor(() => {
            expect(
                screen.getByText((_, el) => el?.tagName === 'P' && el.textContent === 'It was pure serendipity.'),
            ).toBeDefined();
        });
    });

    it('opens memory panorama directly via ?view=memory deep link', async () => {
        render(
            <MemoryRouter initialEntries={['/context-studio?view=memory']}>
                <ContextStudioPage />
            </MemoryRouter>,
        );

        await waitFor(() => {
            expect(screen.getByTestId('mock-memory-map')).toBeDefined();
        });
    });

    it('syncs selected sentence and filter to search params and restores selection on return', async () => {
        function LocationProbe() {
            const loc = useLocation();
            return <div data-testid="location-probe">{`${loc.pathname}${loc.search}`}</div>;
        }

        const firstRender = render(
            <MemoryRouter initialEntries={['/context-studio']}>
                <LocationProbe />
                <ContextStudioPage />
            </MemoryRouter>,
        );

        await waitFor(() => {
            expect(screen.getByText('Connecting the dots looking backwards.')).toBeDefined();
        });

        fireEvent.click(screen.getByRole('button', { name: /收藏金句/i }));
        fireEvent.click(screen.getByText('Connecting the dots looking backwards.'));

        const syncedUrl = screen.getByTestId('location-probe').textContent ?? '';
        expect(syncedUrl).toContain('filter=sentences');
        expect(syncedUrl).toContain('sentenceKey=hash-1%3A20');

        firstRender.unmount();

        render(
            <MemoryRouter initialEntries={[syncedUrl]}>
                <ContextStudioPage />
            </MemoryRouter>,
        );

        await waitFor(() => {
            const canvas = screen.getByLabelText('语境学习画布');
            expect(within(canvas).getByText('回顾往昔，串联点滴。')).toBeDefined();
            expect(within(canvas).getByText('Steve Jobs Stanford')).toBeDefined();
        });
    });

    it('imports vocabulary via native selectVocabularyFile dialog rather than deprecated File.path', async () => {
        const { videoLearningApi } = await import('@/frontend/features/video-learning/videoLearningApi');
        (videoLearningApi as unknown as Record<string, unknown>).selectVocabularyFile = vi
            .fn()
            .mockResolvedValue(['/tmp/words.xlsx']);

        render(
            <MemoryRouter initialEntries={['/context-studio']}>
                <ContextStudioPage />
            </MemoryRouter>,
        );

        await waitFor(() => {
            expect(screen.getByRole('button', { name: /导入/i })).toBeDefined();
        });

        fireEvent.click(screen.getByRole('button', { name: /导入/i }));

        await waitFor(() => {
            expect(videoLearningApi.importVocabulary).toHaveBeenCalledWith('/tmp/words.xlsx');
        });
    });

    it('exports vocabulary template as binary xlsx rather than base64 plain text', async () => {
        const { videoLearningApi } = await import('@/frontend/features/video-learning/videoLearningApi');
        // "PK" base64 -> "UEs="
        vi.mocked(videoLearningApi.exportVocabularyTemplate).mockResolvedValueOnce({
            success: true,
            data: 'UExL',
        });

        const capturedBlobs: Blob[] = [];
        const createObjectURL = vi.fn((blob: Blob) => {
            capturedBlobs.push(blob);
            return 'blob:mock-url';
        });
        const revokeObjectURL = vi.fn();
        vi.stubGlobal('URL', {
            ...URL,
            createObjectURL,
            revokeObjectURL,
        });

        const anchorClicks: string[] = [];
        const origCreateElement = document.createElement.bind(document);
        const createSpy = vi.spyOn(document, 'createElement').mockImplementation(((tagName: string) => {
            const el = origCreateElement(tagName);
            if (tagName === 'a') {
                el.click = () => {
                    anchorClicks.push((el as HTMLAnchorElement).download);
                };
            }
            return el;
        }) as typeof document.createElement);

        try {
            render(
                <MemoryRouter initialEntries={['/context-studio']}>
                    <ContextStudioPage />
                </MemoryRouter>,
            );

            await waitFor(() => {
                expect(screen.getByRole('button', { name: '导出' })).toBeDefined();
            });

            fireEvent.click(screen.getByRole('button', { name: '导出' }));

            await waitFor(() => {
                expect(anchorClicks).toHaveLength(1);
            });
            expect(anchorClicks[0]).toMatch(/\.xlsx$/);
            expect(capturedBlobs[0]?.type).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        } finally {
            createSpy.mockRestore();
            vi.unstubAllGlobals();
        }
    });

    it('exports current words and saved sentences as an Anki UTF-8 TSV blob download', async () => {
        const capturedBlobs: Blob[] = [];
        const createObjectURL = vi.fn((blob: Blob) => {
            capturedBlobs.push(blob);
            return 'blob:anki-tsv-url';
        });
        const revokeObjectURL = vi.fn();
        vi.stubGlobal('URL', {
            ...URL,
            createObjectURL,
            revokeObjectURL,
        });

        const anchorDownloads: string[] = [];
        const origCreateElement = document.createElement.bind(document);
        const createSpy = vi.spyOn(document, 'createElement').mockImplementation(((tagName: string) => {
            const el = origCreateElement(tagName);
            if (tagName === 'a') {
                el.click = () => {
                    anchorDownloads.push((el as HTMLAnchorElement).download);
                };
            }
            return el;
        }) as typeof document.createElement);

        try {
            render(
                <MemoryRouter initialEntries={['/context-studio']}>
                    <ContextStudioPage />
                </MemoryRouter>,
            );

            await waitFor(() => {
                expect(screen.getByRole('heading', { name: 'serendipity' })).toBeDefined();
            });

            const ankiBtn = screen.getByRole('button', { name: '导出 Anki (.tsv)' });
            fireEvent.click(ankiBtn);

            expect(anchorDownloads).toEqual(['cuminlang-anki.tsv']);
            expect(capturedBlobs).toHaveLength(1);
            expect(capturedBlobs[0]?.type).toBe('text/tab-separated-values;charset=utf-8');
            expect(revokeObjectURL).toHaveBeenCalledWith('blob:anki-tsv-url');

            const content = await capturedBlobs[0].text();
            expect(content).toContain('#separator:tab\n#html:false\n#tags column:4\n');
            expect(content).toContain('serendipity\tn. 机缘巧合\t\tcuminlang cuminlang::word cuminlang::status::learning');
            expect(content).toContain('Stay hungry, stay foolish.\t求知若饥，虚心若愚。\t经典结语 | Steve Jobs Stanford [00:45-00:50]\tcuminlang cuminlang::sentence cuminlang::tag::expression');
        } finally {
            createSpy.mockRestore();
            vi.unstubAllGlobals();
        }
    });

    it('filters saved sentences by media source and supports sentence expression recall in Today Training', async () => {
        mockListSavedSentences.mockResolvedValue([
            {
                id: 10,
                sentenceKey: 'hash-1:12',
                videoId: 'vid-1',
                videoTitle: 'Steve Jobs Stanford',
                fileHash: 'hash-1',
                sentenceIndex: 12,
                startTime: 45,
                endTime: 50,
                text: 'Stay hungry, stay foolish.',
                textZh: '求知若饥，虚心若愚。',
                note: '经典结语',
                tag: 'expression',
                createdAt: '2026-11-12T00:00:00Z',
                updatedAt: '2026-11-12T00:00:00Z',
            },
            {
                id: 12,
                sentenceKey: 'hash-2:3',
                videoId: 'vid-3',
                videoTitle: 'Tech Podcast Ep1',
                videoPath: '/audio/podcast.mp3',
                fileHash: 'hash-2',
                sentenceIndex: 3,
                startTime: 10,
                endTime: 15,
                text: 'Think from first principles.',
                textZh: '从第一性原理出发思考。',
                note: '',
                tag: 'grammar',
                createdAt: '2026-11-13T00:00:00Z',
                updatedAt: '2026-11-13T00:00:00Z',
            },
        ]);

        render(
            <MemoryRouter>
                <ContextStudioPage />
            </MemoryRouter>,
        );

        await waitFor(() => {
            expect(screen.getByText('Tech Podcast Ep1')).toBeDefined();
        });

        // 切换到收藏金句后，按来源过滤仅查看播客条目，且纯音频隐藏「跟读练习」展示「播放室精听」
        fireEvent.click(screen.getByRole('button', { name: /收藏金句/i }));
        const sourceSelect = screen.getByRole('combobox', { name: '按内容来源筛选' });
        fireEvent.click(sourceSelect);
        fireEvent.click(screen.getByRole('option', { name: 'Tech Podcast Ep1' }));

        expect(screen.queryByText('Stay hungry, stay foolish.')).toBeNull();
        expect(screen.getByText('Think from first principles.')).toBeDefined();
        expect(screen.getByRole('button', { name: '播放室精听' })).toBeDefined();
        expect(screen.queryByRole('button', { name: '跟读练习' })).toBeNull();

        // 切进「今日训练」，可切换为「金句 (2)」主动输出回忆
        fireEvent.click(screen.getByRole('radio', { name: /今日训练/i }));
        const sentenceModeTab = await screen.findByRole('radio', { name: /金句 \(2\)/i });
        fireEvent.click(sentenceModeTab);

        expect(screen.getByText('求知若饥，虚心若愚。')).toBeDefined();
        expect(screen.queryByText('Stay hungry, stay foolish.')).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: /显示英文表达/i }));
        expect(screen.getByText('Stay hungry, stay foolish.')).toBeDefined();
        fireEvent.click(screen.getByRole('button', { name: '脱口而出' }));
        expect(await screen.findByText('从第一性原理出发思考。')).toBeDefined();
        expect(mockRateSavedSentence).toHaveBeenCalledWith({
            sentenceKey: 'hash-1:12',
            rating: 'good',
        });

        // 在下一张金句卡上支持 Space 翻开 + 数字键 3 评分进入完成态
        fireEvent.keyDown(window, { code: 'Space', key: ' ' });
        expect(screen.getByText('Think from first principles.')).toBeDefined();
        fireEvent.keyDown(window, { key: '3' });
        expect(await screen.findByText('本轮金句表达回忆完成')).toBeDefined();
        expect(mockRateSavedSentence).toHaveBeenCalledWith({
            sentenceKey: 'hash-2:3',
            rating: 'good',
        });
    });

    it('直达 /context-studio?view=review 时等待资产加载完成后正确呈现待复习卡片', async () => {
        let resolveQueue!: (value: Awaited<ReturnType<typeof mockGetReviewQueue>>) => void;
        mockGetReviewQueue.mockImplementationOnce(
            () => new Promise((resolve) => {
                resolveQueue = resolve;
            }),
        );

        render(
            <MemoryRouter initialEntries={['/context-studio?view=review']}>
                <ContextStudioPage />
            </MemoryRouter>,
        );

        await waitFor(() => {
            expect(resolveQueue).toBeTypeOf('function');
        });
        expect(screen.queryByText('今日待复习已全部清零')).toBeNull();

        resolveQueue({
            items: [
                {
                    id: 1,
                    word: 'serendipity',
                    translate: 'n. 机缘巧合',
                    status: 'learning',
                    mastery: 0.2,
                    confidence: 0.5,
                    schedule: {
                        dueAt: '2026-11-12T00:00:00Z',
                        state: 'learning',
                        reps: 1,
                        lapses: 0,
                        stability: 1.5,
                        difficulty: 5,
                        lastReviewAt: null,
                        lastRating: null,
                    },
                    context: null,
                },
            ],
            dueCount: 1,
            nextDueAt: null,
            stats: { last7Days: { reviewed: 0, retention: null }, last30Days: { reviewed: 0, retention: null } },
        });

        expect(await screen.findByText('serendipity')).toBeDefined();
        expect(screen.queryByText('今日待复习已全部清零')).toBeNull();
    });

    it('工作台删除或标熟待复习单词后同步更新待复习计数与今日训练队列', async () => {
        render(
            <MemoryRouter>
                <ContextStudioPage />
            </MemoryRouter>,
        );

        await waitFor(() => {
            expect(screen.getByRole('heading', { name: 'serendipity' })).toBeDefined();
        });
        expect(screen.getByRole('radio', { name: /今日训练 \(1\)/i })).toBeDefined();

        fireEvent.click(screen.getByRole('button', { name: '移除词条' }));
        await waitFor(() => {
            expect(screen.queryByRole('heading', { name: 'serendipity' })).toBeNull();
        });

        expect(screen.getByRole('radio', { name: '今日训练' })).toBeDefined();
        fireEvent.click(screen.getByRole('radio', { name: '今日训练' }));
        expect(await screen.findByText('今日待复习已全部清零')).toBeDefined();
    });

    it('左栏底部呈现语义准确的「导入与导出」轻量 ghost 操作，空列表时禁用导出 Anki', async () => {
        mockGetVocabulary.mockResolvedValueOnce({ success: true, data: [] });
        mockGetReviewQueue.mockResolvedValueOnce({
            items: [],
            dueCount: 0,
            nextDueAt: null,
            stats: { last7Days: { reviewed: 0, retention: null }, last30Days: { reviewed: 0, retention: null } },
        });
        mockListSavedSentences.mockResolvedValueOnce([]);

        render(
            <MemoryRouter>
                <ContextStudioPage />
            </MemoryRouter>,
        );

        await waitFor(() => {
            expect(screen.getByText('导入与导出')).toBeDefined();
        });
        expect(screen.queryByText(/\.xlsx/i)).toBeNull();

        const importBtn = screen.getByRole('button', { name: '导入' });
        const exportBtn = screen.getByRole('button', { name: '导出' });
        const ankiBtn = screen.getByRole('button', { name: '导出 Anki (.tsv)' });

        expect(importBtn.getAttribute('data-variant')).toBe('ghost');
        expect(exportBtn.getAttribute('data-variant')).toBe('ghost');
        expect(ankiBtn.getAttribute('data-variant')).toBe('ghost');
        expect(ankiBtn).toHaveAttribute('aria-disabled', 'true');
    });
});
