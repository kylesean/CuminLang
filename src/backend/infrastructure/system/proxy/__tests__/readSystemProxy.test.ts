import { promisify } from 'node:util';
import { describe, expect, it, vi } from 'vitest';
import { parseMacScutil, parseWindowsReg } from '@/backend/infrastructure/system/proxy/readSystemProxy';

describe('macOS scutil 输出解析', () => {
    it('解析 HTTP-only 配置', () => {
        const output = `
<dictionary> {
    HTTPEnable : 1
    HTTPPort : 7890
    HTTPProxy : 127.0.0.1
    HTTPSEnable : 0
}`;
        expect(parseMacScutil(output)).toEqual({
            proxyUrl: 'http://127.0.0.1:7890',
            noProxy: [],
        });
    });

    it('解析 HTTPS-only 配置，不使用未启用的 HTTP 字段', () => {
        const output = `
<dictionary> {
    HTTPEnable : 0
    HTTPSEnable : 1
    HTTPSPort : 8443
    HTTPSProxy : 10.0.0.5
}`;
        expect(parseMacScutil(output)).toEqual({
            proxyUrl: 'http://10.0.0.5:8443',
            noProxy: [],
        });
    });

    it('HTTPS 与 HTTP 同时启用时优先取 HTTPS 条目', () => {
        const output = `
<dictionary> {
    HTTPEnable : 1
    HTTPPort : 7890
    HTTPProxy : 127.0.0.1
    HTTPSEnable : 1
    HTTPSPort : 8443
    HTTPSProxy : 10.0.0.5
}`;
        expect(parseMacScutil(output)).toEqual({
            proxyUrl: 'http://10.0.0.5:8443',
            noProxy: [],
        });
    });

    it('解析 ExceptionsList 嵌套数组为 noProxy 列表', () => {
        const output = `
<dictionary> {
    ExceptionsList : <array> {
        0 : localhost
        1 : 127.0.0.1
        2 : *.local
    }
    HTTPEnable : 1
    HTTPPort : 7890
    HTTPProxy : 127.0.0.1
}`;
        expect(parseMacScutil(output)).toEqual({
            proxyUrl: 'http://127.0.0.1:7890',
            noProxy: ['localhost', '127.0.0.1', '*.local'],
        });
    });

    it('全部未启用时返回 null', () => {
        const output = `
<dictionary> {
    HTTPEnable : 0
    HTTPSEnable : 0
}`;
        expect(parseMacScutil(output)).toBeNull();
    });

    it('启用但缺少地址字段时返回 null，而不是拼出无效 URL', () => {
        const output = `
<dictionary> {
    HTTPEnable : 1
    HTTPSEnable : 0
}`;
        expect(parseMacScutil(output)).toBeNull();
    });
});

describe('Windows reg query 输出解析', () => {
    it('解析启用的代理配置', () => {
        const output = `
HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings
    ProxyEnable    REG_DWORD    0x1
    ProxyServer    REG_SZ    http://127.0.0.1:7890
    ProxyOverride    REG_SZ    localhost;<local>
`;
        expect(parseWindowsReg(output)).toEqual({
            proxyUrl: 'http://127.0.0.1:7890',
            noProxy: ['localhost', '<local>'],
        });
    });

    it('ProxyServer 不带协议时补全 http://', () => {
        const output = `
    ProxyEnable    REG_DWORD    0x1
    ProxyServer    REG_SZ    127.0.0.1:7890
`;
        expect(parseWindowsReg(output)).toEqual({
            proxyUrl: 'http://127.0.0.1:7890',
            noProxy: [],
        });
    });

    it('ProxyServer 带分号多协议时取第一个并保留协议语义', () => {
        const httpOutput = `
    ProxyEnable    REG_DWORD    0x1
    ProxyServer    REG_SZ    http=127.0.0.1:8080;https=127.0.0.1:8443
`;
        expect(parseWindowsReg(httpOutput)).toEqual({
            proxyUrl: 'http://127.0.0.1:8080',
            noProxy: [],
        });

        const socksOutput = `
    ProxyEnable    REG_DWORD    0x1
    ProxyServer    REG_SZ    socks=127.0.0.1:1080
`;
        expect(parseWindowsReg(socksOutput)).toEqual({
            proxyUrl: 'socks5://127.0.0.1:1080',
            noProxy: [],
        });

        const httpsOutput = `
    ProxyEnable    REG_DWORD    0x1
    ProxyServer    REG_SZ    https=127.0.0.1:8443
`;
        expect(parseWindowsReg(httpsOutput)).toEqual({
            proxyUrl: 'https://127.0.0.1:8443',
            noProxy: [],
        });
    });

    it('未启用时返回 null', () => {
        const output = `
    ProxyEnable    REG_DWORD    0x0
    ProxyServer    REG_SZ    http://127.0.0.1:7890
`;
        expect(parseWindowsReg(output)).toBeNull();
    });
});

describe('Linux 系统环境变量代理快照', () => {
    it('忽略模块加载之后对 process.env 的覆盖写入', async () => {
        const origPlatform = process.platform;
        Object.defineProperty(process, 'platform', { configurable: true, value: 'linux' });
        // Windows 环境变量大小写不敏感，先清空所有候选键再写入目标值，避免后写的空串覆盖前者。
        for (const key of ['https_proxy', 'HTTPS_PROXY', 'http_proxy', 'HTTP_PROXY', 'all_proxy', 'ALL_PROXY', 'no_proxy', 'NO_PROXY']) {
            vi.stubEnv(key, '');
        }
        vi.stubEnv('https_proxy', 'http://127.0.0.1:7890');
        vi.stubEnv('no_proxy', 'localhost,127.0.0.1');

        try {
            vi.resetModules();
            const { readSystemProxy: freshReadSystemProxy } = await import('@/backend/infrastructure/system/proxy/readSystemProxy');
            // 模拟 ProxyService.applyProxyEnv 后续覆盖 process.env
            process.env.https_proxy = 'http://127.0.0.1:9999';
            process.env.no_proxy = '';

            await expect(freshReadSystemProxy()).resolves.toEqual({
                proxyUrl: 'http://127.0.0.1:7890',
                noProxy: ['localhost', '127.0.0.1'],
            });
        } finally {
            Object.defineProperty(process, 'platform', { configurable: true, value: origPlatform });
            vi.unstubAllEnvs();
        }
    });
});

describe('macOS/Windows 系统命令调用超时与窗口隐藏保护', () => {
    it.each([
        [
            'darwin',
            'scutil',
            ['--proxy'],
            '<dictionary> {\n  HTTPEnable : 1\n  HTTPProxy : 127.0.0.1\n  HTTPPort : 7890\n}',
            { proxyUrl: 'http://127.0.0.1:7890', noProxy: [] },
        ],
        [
            'win32',
            'reg',
            ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'],
            '    ProxyEnable    REG_DWORD    0x1\n    ProxyServer    REG_SZ    127.0.0.1:7890',
            { proxyUrl: 'http://127.0.0.1:7890', noProxy: [] },
        ],
    ])('%s 平台执行 %s 时强制携带 timeout: 5000 与 windowsHide: true', async (
        platform,
        expectedFile,
        expectedArgs,
        stdout,
        expectedResult,
    ) => {
        const origPlatform = process.platform;
        Object.defineProperty(process, 'platform', { configurable: true, value: platform });

        const execFileAsyncMock = vi.fn(async () => ({ stdout, stderr: '' }));
        const execFileMock = Object.assign(vi.fn(), {
            [promisify.custom]: execFileAsyncMock,
        });

        try {
            vi.resetModules();
            vi.doMock('child_process', () => ({ execFile: execFileMock }));
            const { readSystemProxy: freshReadSystemProxy } = await import('@/backend/infrastructure/system/proxy/readSystemProxy');

            await expect(freshReadSystemProxy()).resolves.toEqual(expectedResult);
            expect(execFileAsyncMock).toHaveBeenCalledWith(
                expectedFile,
                expectedArgs,
                { timeout: 5_000, windowsHide: true },
            );
        } finally {
            vi.doUnmock('child_process');
            Object.defineProperty(process, 'platform', { configurable: true, value: origPlatform });
        }
    });
});
