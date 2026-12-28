import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { DpTaskState, type DpTask } from '@/common/contracts/dp-task';
import useDpTaskCenter from '@/frontend/app/stores/dpTaskStore';
import useYoutubeImportUi from '@/frontend/features/youtube-import/youtubeImportUiStore';
import YoutubeImportDialog from '@/frontend/features/youtube-import/YoutubeImportDialog';
import YoutubeImportTaskRow from '@/frontend/features/youtube-import/YoutubeImportTaskRow';

const LocationDisplay = () => {
    const location = useLocation();
    return <div data-testid="current-path">{location.pathname}</div>;
};

describe('YoutubeImportDialog 与 YoutubeImportTaskRow', () => {
    const originalElectron = typeof window !== 'undefined' ? window.electron : undefined;

    beforeEach(() => {
        useYoutubeImportUi.setState({
            open: true,
            url: '',
            mode: 'video',
            submitting: false,
            tasks: [],
            playTarget: null,
        });
        useDpTaskCenter.setState({ tasks: new Map() });
    });

    afterEach(() => {
        cleanup();
        if (typeof window !== 'undefined') {
            if (originalElectron === undefined) {
                delete (window as { electron?: unknown }).electron;
            } else {
                window.electron = originalElectron;
            }
        }
    });

    it('切换为仅音频模式后提交导入透传 mode=audio，且失败重试沿用原任务 mode', async () => {
        const startCalls: Array<{ url: string; mode?: string }> = [];
        let nextTaskId = 10;
        window.electron = {
            dpLogger: { write: vi.fn() },
            call: vi.fn((route: string, params: unknown) => {
                if (route === 'youtube-import/start') {
                    startCalls.push(params as { url: string; mode?: string });
                    return Promise.resolve({ taskId: nextTaskId++ });
                }
                if (route === 'dp-task/detail') {
                    const id = params as number;
                    return Promise.resolve({
                        id,
                        status: DpTaskState.INIT,
                        progress: null,
                        result: null,
                        created_at: '',
                        updated_at: '',
                    });
                }
                return Promise.resolve(undefined);
            }),
        } as never;

        render(
            <MemoryRouter>
                <YoutubeImportDialog open onOpenChange={vi.fn()} />
            </MemoryRouter>,
        );

        const group = screen.getByRole('radiogroup', { name: /Download Mode|下载模式|导入模式/i });
        const audioRadio = within(group).getByRole('radio', { name: /Audio only|仅音频/i });
        fireEvent.click(audioRadio);
        expect(audioRadio).toBeChecked();

        const urlInput = screen.getByRole('textbox');
        fireEvent.change(urlInput, { target: { value: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' } });

        const submitButton = screen.getByRole('button', { name: 'Import' });
        fireEvent.click(submitButton);

        await waitFor(() => {
            expect(startCalls).toEqual([
                { url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', mode: 'audio' },
            ]);
        });

        // 即使把选择器切回完整视频，对失败的 audio 任务点重试仍应沿用 audio
        fireEvent.click(within(group).getByRole('radio', { name: /Full video|完整视频/i }));
        const failedTask: DpTask = {
            id: 10,
            status: DpTaskState.FAILED,
            progress: null,
            progressMeta: { code: 'failed', params: { reason: 'generic' } },
            result: 'network error',
            created_at: '',
            updated_at: '',
        };
        act(() => {
            useDpTaskCenter.setState({ tasks: new Map([[10, failedTask]]) });
        });

        const retryButton = await screen.findByRole('button', { name: 'Retry' });
        fireEvent.click(retryButton);

        await waitFor(() => {
            expect(startCalls).toEqual([
                { url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', mode: 'audio' },
                { url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', mode: 'audio' },
            ]);
        });
    });

    it('失败原因为 needCookies 时显示「配置 Cookies」并关闭弹窗跳转 /settings/import', () => {
        const failedTask: DpTask = {
            id: 21,
            status: DpTaskState.FAILED,
            progress: null,
            progressMeta: { code: 'failed', params: { reason: 'needCookies' } },
            result: 'Sign in to confirm you are not a bot',
            created_at: '',
            updated_at: '',
        };
        useDpTaskCenter.setState({ tasks: new Map([[21, failedTask]]) });

        render(
            <MemoryRouter initialEntries={['/']}>
                <YoutubeImportTaskRow
                    entry={{
                        taskId: 21,
                        url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
                        videoId: 'dQw4w9WgXcQ',
                        mode: 'video',
                        createdAt: Date.now(),
                    }}
                />
                <LocationDisplay />
            </MemoryRouter>,
        );

        const cookiesButton = screen.getByRole('button', { name: /Configure Cookies|配置 Cookies/i });
        expect(screen.queryByRole('button', { name: /Check Proxy|检查代理/i })).toBeNull();

        fireEvent.click(cookiesButton);
        expect(useYoutubeImportUi.getState().open).toBe(false);
        expect(screen.getByTestId('current-path')).toHaveTextContent('/settings/import');
    });

    it.each(['regionBlocked', 'rateLimited', 'generic'] as const)(
        '失败原因为 %s 时显示「检查代理」并关闭弹窗跳转 /settings/proxy',
        (reason) => {
            const failedTask: DpTask = {
                id: 31,
                status: DpTaskState.FAILED,
                progress: null,
                progressMeta: { code: 'failed', params: { reason } },
                result: 'download failed',
                created_at: '',
                updated_at: '',
            };
            useDpTaskCenter.setState({ tasks: new Map([[31, failedTask]]) });

            render(
                <MemoryRouter initialEntries={['/']}>
                    <YoutubeImportTaskRow
                        entry={{
                            taskId: 31,
                            url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
                            videoId: 'dQw4w9WgXcQ',
                            mode: 'audio',
                            createdAt: Date.now(),
                        }}
                    />
                    <LocationDisplay />
                </MemoryRouter>,
            );

            const proxyButton = screen.getByRole('button', { name: /Check Proxy|检查代理/i });
            expect(screen.queryByRole('button', { name: /Configure Cookies|配置 Cookies/i })).toBeNull();

            fireEvent.click(proxyButton);
            expect(useYoutubeImportUi.getState().open).toBe(false);
            expect(screen.getByTestId('current-path')).toHaveTextContent('/settings/proxy');
        },
    );

    it.each(['unavailable', 'diskFull'] as const)(
        '失败原因为 %s 时不显示代理或 Cookies 快捷跳转按钮',
        (reason) => {
            const failedTask: DpTask = {
                id: 41,
                status: DpTaskState.FAILED,
                progress: null,
                progressMeta: { code: 'failed', params: { reason } },
                result: 'not available',
                created_at: '',
                updated_at: '',
            };
            useDpTaskCenter.setState({ tasks: new Map([[41, failedTask]]) });

            render(
                <MemoryRouter>
                    <YoutubeImportTaskRow
                        entry={{
                            taskId: 41,
                            url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
                            videoId: 'dQw4w9WgXcQ',
                            mode: 'video',
                            createdAt: Date.now(),
                        }}
                    />
                </MemoryRouter>,
            );

            expect(screen.queryByRole('button', { name: /Configure Cookies|配置 Cookies/i })).toBeNull();
            expect(screen.queryByRole('button', { name: /Check Proxy|检查代理/i })).toBeNull();
        },
    );

    it('导入完成态携带 comprehensionPreview 时直接渲染 i+1 可理解度徽标与生词估算', () => {
        const doneTask: DpTask = {
            id: 51,
            status: DpTaskState.DONE,
            progress: null,
            progressMeta: { code: 'done' },
            result: JSON.stringify({
                videoId: 'vid-yt-51',
                fileName: 'Demo [dQw4w9WgXcQ].mp4',
                attachedSrtFileName: 'Demo [dQw4w9WgXcQ].en.srt',
                comprehensionPreview: {
                    comprehension: 0.91,
                    comprehensionBand: 'high',
                    estimatedUnknownCount: 12,
                    isSweetSpot: true,
                },
            }),
            created_at: '',
            updated_at: '',
        };
        useDpTaskCenter.setState({ tasks: new Map([[51, doneTask]]) });

        render(
            <MemoryRouter>
                <YoutubeImportTaskRow
                    entry={{
                        taskId: 51,
                        url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
                        videoId: 'dQw4w9WgXcQ',
                        mode: 'video',
                        createdAt: Date.now(),
                    }}
                />
            </MemoryRouter>,
        );

        const badge = screen.getByTestId('youtube-import-comprehension-badge');
        expect(badge.textContent).toContain('91%');
        expect(badge.textContent).toContain('12');
    });
});
