import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest';
import { render, screen, cleanup, within, fireEvent, waitFor } from '@testing-library/react';
import { SWRConfig } from 'swr';

vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string) => key,
        i18n: { language: 'zh-CN', changeLanguage: vi.fn() },
    }),
}));

import ProxySetting from '@/frontend/features/settings/ProxySetting';

const KEY = 'settings/proxy/detail';
const originalElectron = typeof window !== 'undefined' ? window.electron : undefined;

const originalPointerMethods = {
    hasPointerCapture: HTMLElement.prototype.hasPointerCapture,
    setPointerCapture: HTMLElement.prototype.setPointerCapture,
    releasePointerCapture: HTMLElement.prototype.releasePointerCapture,
    scrollIntoView: HTMLElement.prototype.scrollIntoView,
};

beforeAll(() => {
    if (typeof window !== 'undefined') {
        HTMLElement.prototype.hasPointerCapture = () => false;
        HTMLElement.prototype.setPointerCapture = () => {};
        HTMLElement.prototype.releasePointerCapture = () => {};
        HTMLElement.prototype.scrollIntoView = () => {};
    }
});

afterAll(() => {
    if (typeof window !== 'undefined') {
        HTMLElement.prototype.hasPointerCapture = originalPointerMethods.hasPointerCapture;
        HTMLElement.prototype.setPointerCapture = originalPointerMethods.setPointerCapture;
        HTMLElement.prototype.releasePointerCapture = originalPointerMethods.releasePointerCapture;
        HTMLElement.prototype.scrollIntoView = originalPointerMethods.scrollIntoView;
    }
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

/** 代理模式分段控件里的某个档位。 */
const findModeRadio = async (name: string) => {
    const group = await screen.findByRole('radiogroup', { name: 'proxy.modeTitle' }, { timeout: 3000 });
    return within(group).getByRole('radio', { name });
};

const renderPage = () => {
    return render(
        <SWRConfig value={{ provider: () => new Map() }}>
            <ProxySetting />
        </SWRConfig>
    );
};

describe('ProxySetting（SWR 版本）', () => {
    it('detail 返回 custom 时页面显示“自定义”', async () => {
        const calls: unknown[] = [];
        window.electron = {
            call: vi.fn((path: string, params: unknown) => {
                if (path === KEY) return Promise.resolve({ mode: 'custom', url: '', bypassRules: '' });
                if (path === 'settings/proxy/save') calls.push(params);
                return Promise.resolve(undefined);
            }),
        } as never;

        renderPage();
        expect(await findModeRadio('proxy.modeCustom')).toBeChecked();
        expect(calls).toHaveLength(0);
    });

    it('detail 返回 none 时页面显示“没有代理”', async () => {
        window.electron = {
            call: vi.fn((path: string) => {
                if (path === KEY) return Promise.resolve({ mode: 'none', url: '', bypassRules: '' });
                return Promise.resolve(undefined);
            }),
        } as never;

        renderPage();
        expect(await findModeRadio('proxy.modeNone')).toBeChecked();
    });

    it('system 模式未探测到系统代理时显示直连警告', async () => {
        window.electron = {
            call: vi.fn((path: string) => {
                if (path === KEY) {
                    return Promise.resolve({ mode: 'system', url: '', bypassRules: '', systemProxy: { detected: false, url: null } });
                }
                return Promise.resolve(undefined);
            }),
        } as never;

        renderPage();
        expect(await screen.findByRole('alert', {}, { timeout: 3000 })).toBeDefined();
        expect(screen.getByText('proxy.directConnectionWarning')).toBeDefined();
    });

    it('system 模式探测到系统代理时不显示直连警告', async () => {
        window.electron = {
            call: vi.fn((path: string) => {
                if (path === KEY) {
                    return Promise.resolve({ mode: 'system', url: '', bypassRules: '', systemProxy: { detected: true, url: 'http://127.0.0.1:10808' } });
                }
                return Promise.resolve(undefined);
            }),
        } as never;

        renderPage();
        expect(await findModeRadio('proxy.modeSystem')).toBeChecked();
        expect(screen.queryByText('proxy.directConnectionWarning')).toBeNull();
    });

    it('custom 模式地址为空时显示直连警告，填写地址后消失并提交保存', async () => {
        const savedCalls: unknown[] = [];
        window.electron = {
            call: vi.fn((path: string, params: unknown) => {
                if (path === KEY) {
                    return Promise.resolve({ mode: 'custom', url: '', bypassRules: '', systemProxy: { detected: false, url: null } });
                }
                if (path === 'settings/proxy/save') {
                    savedCalls.push(params);
                }
                return Promise.resolve(undefined);
            }),
        } as never;

        renderPage();
        expect(await screen.findByRole('alert', {}, { timeout: 3000 })).toBeDefined();
        expect(screen.getByText('proxy.directConnectionWarning')).toBeDefined();

        const urlInput = screen.getByPlaceholderText('http://127.0.0.1:7890');
        fireEvent.change(urlInput, { target: { value: 'http://127.0.0.1:7890' } });

        await waitFor(() => {
            expect(screen.queryByText('proxy.directConnectionWarning')).toBeNull();
        });

        const form = urlInput.closest('form');
        expect(form).not.toBeNull();
        fireEvent.submit(form!);
        await waitFor(() => {
            expect(savedCalls).toEqual([
                { mode: 'custom', url: 'http://127.0.0.1:7890', bypassRules: '' },
            ]);
        });
    });

    it.each([
        ['127.0.0.1:7890', 'proxy.validation.missingScheme'],
        ['socks5://127.0.0.1', 'proxy.validation.missingSocksPort'],
        ['http://', 'proxy.validation.missingHost'],
    ])('custom 模式填写非法代理地址 %s 时展示校验错误 %s 且不调用保存接口', async (badUrl, expectedMessageKey) => {
        const savedCalls: unknown[] = [];
        window.electron = {
            call: vi.fn((path: string, params: unknown) => {
                if (path === KEY) {
                    return Promise.resolve({ mode: 'custom', url: 'http://127.0.0.1:7890', bypassRules: '', systemProxy: { detected: false, url: null } });
                }
                if (path === 'settings/proxy/save') {
                    savedCalls.push(params);
                }
                return Promise.resolve(undefined);
            }),
        } as never;

        renderPage();
        const urlInput = await screen.findByDisplayValue('http://127.0.0.1:7890', {}, { timeout: 3000 });
        fireEvent.change(urlInput, { target: { value: badUrl } });

        expect(await screen.findByText(expectedMessageKey)).toBeInTheDocument();

        const form = urlInput.closest('form');
        expect(form).not.toBeNull();
        fireEvent.submit(form!);

        const alert = await screen.findByRole('alert', {}, { timeout: 3000 });
        expect(alert.textContent).toContain(expectedMessageKey);
        expect(savedCalls).toHaveLength(0);

        // 修正为合法地址后错误清除并正常提交保存
        fireEvent.change(urlInput, { target: { value: 'socks5://127.0.0.1:1080' } });
        fireEvent.submit(form!);

        await waitFor(() => {
            expect(savedCalls).toEqual([
                { mode: 'custom', url: 'socks5://127.0.0.1:1080', bypassRules: '' },
            ]);
        });
        await waitFor(() => {
            expect(screen.queryByRole('alert')).toBeNull();
        });
    });

    it('点击连通性自检先 flush 保存最新代理再调用 settings/proxy/test，并展示延迟或失败原因', async () => {
        const callOrder: string[] = [];
        let testResponse: { ok: boolean; latencyMs: number; statusCode?: number; error?: string } = {
            ok: true,
            latencyMs: 138,
            statusCode: 204,
        };
        window.electron = {
            call: vi.fn((path: string) => {
                if (path === KEY) {
                    return Promise.resolve({
                        mode: 'custom',
                        url: 'http://127.0.0.1:7890',
                        bypassRules: '',
                        systemProxy: { detected: false, url: null },
                    });
                }
                if (path === 'settings/proxy/save') {
                    callOrder.push('save');
                    return Promise.resolve(undefined);
                }
                if (path === 'settings/proxy/test') {
                    callOrder.push('test');
                    return Promise.resolve(testResponse);
                }
                return Promise.resolve(undefined);
            }),
        } as never;

        renderPage();
        const urlInput = await screen.findByDisplayValue('http://127.0.0.1:7890', {}, { timeout: 3000 });
        fireEvent.change(urlInput, { target: { value: 'http://127.0.0.1:7891' } });

        const testButton = screen.getByRole('button', { name: '测试 YouTube 连通性' });
        fireEvent.click(testButton);

        const resultEl = await screen.findByTestId('proxy-connectivity-result', {}, { timeout: 3000 });
        expect(resultEl.textContent).toContain('138 ms');
        expect(callOrder).toEqual(['save', 'test']);

        // 再次探测失败时展示失败原因
        testResponse = {
            ok: false,
            latencyMs: 6000,
            error: 'connect ECONNREFUSED 127.0.0.1:7891',
        };
        fireEvent.click(testButton);

        await waitFor(() => {
            expect(screen.getByTestId('proxy-connectivity-result').textContent).toContain('ECONNREFUSED');
        });
    });
});
