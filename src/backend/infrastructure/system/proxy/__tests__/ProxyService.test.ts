import { beforeEach, describe, expect, it, vi } from 'vitest';

const { appSetProxy, sessionSetProxy, storeValues } = vi.hoisted(() => ({
    appSetProxy: vi.fn(),
    sessionSetProxy: vi.fn(),
    storeValues: new Map<string, string>([
        ['proxy.mode', 'none'],
        ['proxy.url', ''],
        ['proxy.bypass_rules', ''],
    ]),
}));

vi.mock('electron', () => ({
    app: {
        isPackaged: true,
        getPath: () => '/tmp/cuminlang-proxy-service-test',
        setProxy: (...args: unknown[]) => appSetProxy(...args),
    },
    session: {
        defaultSession: {
            setProxy: (...args: unknown[]) => sessionSetProxy(...args),
        },
    },
}));

vi.mock('@/backend/infrastructure/logger', () => ({
    getMainLogger: () => ({ info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

vi.mock('@/backend/infrastructure/settings/store', () => ({
    storeGet: (key: string) => storeValues.get(key) ?? '',
}));

vi.mock('@/backend/infrastructure/system/proxy/readSystemProxy', () => ({
    readSystemProxy: vi.fn().mockResolvedValue(null),
}));

import { onProxySettingChange, testProxyConnectivity } from '@/backend/infrastructure/system/proxy/ProxyService';

describe('ProxyService.testProxyConnectivity', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        appSetProxy.mockResolvedValue(undefined);
        sessionSetProxy.mockResolvedValue(undefined);
        storeValues.set('proxy.mode', 'none');
        storeValues.set('proxy.url', '');
        storeValues.set('proxy.bypass_rules', '');
    });

    it.each([
        [204, true, true],
        [200, true, true],
        [502, false, false],
    ])('响应状态码 %i 时返回 ok=%s 且记录 statusCode 与非负耗时', async (status, responseOk, expectedOk) => {
        const fetchMock = vi.fn<typeof fetch>().mockResolvedValue({
            ok: responseOk,
            status,
        } as Response);

        const result = await testProxyConnectivity(fetchMock);

        expect(fetchMock).toHaveBeenCalledWith(
            'https://www.youtube.com/generate_204',
            expect.objectContaining({
                method: 'HEAD',
                signal: expect.any(AbortSignal),
            }),
        );
        expect(result.ok).toBe(expectedOk);
        expect(result.statusCode).toBe(status);
        expect(result.latencyMs).toBeGreaterThanOrEqual(0);
        expect(result.error).toBeUndefined();
    });

    it('网络错误或超时时返回 ok=false 与错误详情，不向外抛未捕获异常', async () => {
        const cause = new Error('connect ECONNREFUSED 127.0.0.1:7890');
        const networkError = new TypeError('fetch failed', { cause });
        const fetchMock = vi.fn<typeof fetch>().mockRejectedValue(networkError);

        const result = await testProxyConnectivity(fetchMock);

        expect(result.ok).toBe(false);
        expect(result.statusCode).toBeUndefined();
        expect(result.latencyMs).toBeGreaterThanOrEqual(0);
        expect(result.error).toContain('ECONNREFUSED');
    });

    it('等待 proxyApplyQueue 全部应用完成后再发起连通性探测', async () => {
        const events: string[] = [];
        let releaseSetProxy!: () => void;
        appSetProxy.mockImplementation(
            () =>
                new Promise<void>((resolve) => {
                    releaseSetProxy = () => {
                        events.push('proxy-applied');
                        resolve();
                    };
                }),
        );

        storeValues.set('proxy.mode', 'custom');
        storeValues.set('proxy.url', 'http://127.0.0.1:7890');
        onProxySettingChange();

        const fetchMock = vi.fn<typeof fetch>().mockImplementation(async () => {
            events.push('fetch-called');
            return { ok: true, status: 204 } as Response;
        });

        const probePromise = testProxyConnectivity(fetchMock);
        await vi.waitFor(() => {
            expect(appSetProxy).toHaveBeenCalledTimes(1);
        });
        expect(fetchMock).not.toHaveBeenCalled();

        releaseSetProxy();
        const result = await probePromise;

        expect(result.ok).toBe(true);
        expect(events).toEqual(['proxy-applied', 'fetch-called']);
    });
});
