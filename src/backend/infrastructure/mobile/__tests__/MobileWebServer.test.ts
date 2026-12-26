import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import MobileWebServer from '@/backend/infrastructure/mobile/MobileWebServer';
import type { MobileWebDataSource } from '@/backend/infrastructure/mobile/MobileWebServer';

// 日志模块是系统边界：测试里静音，避免真实落盘和对 Electron app 的依赖。
vi.mock('@/backend/infrastructure/logger', () => ({
    getMainLogger: () => ({
        debug: vi.fn(),
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
    }),
}));

/** 测试用访问令牌。 */
const TEST_TOKEN = 'test-token-abcdefghijklmnopqrstuvwxyz012345';

/**
 * 构造一个只会回固定数据的最小数据源；本组用例只关心鉴权行为。
 */
const createSource = (): MobileWebDataSource => ({
    listRecent: async () => [],
    getWatchDetail: async () => ({ id: 'x' }) as never,
    resolveVideoFile: async () => '',
    getThumbnail: async () => '',
    saveProgress: async () => undefined,
    lookupWord: async () => null,
    translateTexts: async (texts) => texts,
});

describe('MobileWebServer 访问令牌鉴权', () => {
    let staticDirectory: string;
    let server: MobileWebServer | null = null;
    let baseUrl: string = '';

    beforeEach(async () => {
        staticDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'dp-mobile-web-test-'));
        fs.writeFileSync(path.join(staticDirectory, 'index.html'), '<!doctype html><title>ok</title>');
        server = new MobileWebServer({
            staticDirectory,
            source: createSource(),
            token: TEST_TOKEN,
        });
        // 监听 0 号端口由系统分配空闲端口，避免测试之间抢占固定端口。
        await server.start(0);
        const port = server.boundPort();
        expect(port).not.toBeNull();
        baseUrl = `http://127.0.0.1:${port}`;
    });

    afterEach(async () => {
        await server?.stop();
        server = null;
        fs.rmSync(staticDirectory, { recursive: true, force: true });
    });

    it('没有令牌时拒绝静态资源与接口', async () => {
        const page = await fetch(`${baseUrl}/`);
        expect(page.status).toBe(401);

        const api = await fetch(`${baseUrl}/api/recent`);
        expect(api.status).toBe(401);
        await expect(api.json()).resolves.toMatchObject({
            error: expect.stringContaining('访问令牌'),
        });
    });

    it('令牌错误时拒绝访问', async () => {
        const response = await fetch(`${baseUrl}/api/recent?t=wrong-token`);
        expect(response.status).toBe(401);
    });

    it('查询参数携带令牌可以访问，并在响应里下发 Cookie', async () => {
        const response = await fetch(`${baseUrl}/api/recent?t=${TEST_TOKEN}`);
        expect(response.status).toBe(200);
        const setCookie = response.headers.get('set-cookie') ?? '';
        expect(setCookie).toContain('cuminlang_mobile_token=');
        expect(setCookie).toContain('HttpOnly');
        expect(setCookie).toContain('SameSite=Strict');
        // 会话 Cookie 在浏览器重启/主屏 Web App 被回收后会丢，必须带明确有效期。
        expect(setCookie).toMatch(/Max-Age=\d+/);
    });

    it('有效 Cookie 优先于地址里残留的过期令牌', async () => {
        const response = await fetch(`${baseUrl}/api/recent?t=stale-token-from-old-bookmark`, {
            headers: { Cookie: `cuminlang_mobile_token=${TEST_TOKEN}` },
        });
        expect(response.status).toBe(200);
    });

    it('Cookie 已失效但地址里是新令牌时放行并刷新 Cookie', async () => {
        const response = await fetch(`${baseUrl}/api/recent?t=${TEST_TOKEN}`, {
            headers: { Cookie: 'cuminlang_mobile_token=stale-token' },
        });
        expect(response.status).toBe(200);
        expect(response.headers.get('set-cookie') ?? '').toContain(`cuminlang_mobile_token=${TEST_TOKEN}`);
    });

    it('请求头携带令牌可以访问', async () => {
        const response = await fetch(`${baseUrl}/api/recent`, {
            headers: { 'X-CuminLang-Token': TEST_TOKEN },
        });
        expect(response.status).toBe(200);
    });

    it('Cookie 里的令牌可以访问后续请求', async () => {
        const response = await fetch(`${baseUrl}/api/recent`, {
            headers: { Cookie: `cuminlang_mobile_token=${TEST_TOKEN}` },
        });
        expect(response.status).toBe(200);
    });

    it('浏览器直接打开时返回可读的 HTML 提示页而不是 JSON', async () => {
        const response = await fetch(`${baseUrl}/`, {
            headers: { Accept: 'text/html,application/xhtml+xml' },
        });
        expect(response.status).toBe(401);
        expect(response.headers.get('content-type')).toContain('text/html');
        await expect(response.text()).resolves.toContain('访问令牌');
    });

    it('重新生成令牌后旧令牌立即失效', async () => {
        server?.setToken('a-brand-new-token-value-000000000');

        const old = await fetch(`${baseUrl}/api/recent?t=${TEST_TOKEN}`);
        expect(old.status).toBe(401);

        const fresh = await fetch(`${baseUrl}/api/recent?t=a-brand-new-token-value-000000000`);
        expect(fresh.status).toBe(200);
    });
});

describe('手机页的浏览器访问链路', () => {
    let server: MobileWebServer | null = null;
    let baseUrl = '';
    let staticDirectory = '';

    beforeEach(async () => {
        // 这里**不**读 `resources/mobile`：那是 `pnpm run build:mobile` 的产物，
        // 在 `.gitignore` 里被排除。直接依赖它会让本组用例变成「本地有产物就绿、
        // 干净 clone / CI 上必红」——CI 第一次真跑时就因此挂了 3 条
        // （`手机页产物缺失：/home/runner/work/DashPlayer/DashPlayer/resources/mobile`）。
        //
        // 本组要验证的是 HTTP 层的行为：令牌换 Cookie、Cookie 鉴权、安全响应头、
        // 以及「静态文件能按路径发出去」。这些与 Vite 产物的具体内容无关，
        // 只需要一个含 `#root` 的 index.html 和一个可取的静态文件。
        // 与同文件第一个 describe 用 `mkdtemp` 的做法保持一致（那组也是自造目录）。
        staticDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'dp-mobile-page-test-'));
        fs.writeFileSync(
            path.join(staticDirectory, 'index.html'),
            '<!doctype html><html><body><div id="root"></div></body></html>',
        );
        fs.writeFileSync(path.join(staticDirectory, 'favicon-32.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
        server = new MobileWebServer({
            staticDirectory,
            source: createSource(),
            token: TEST_TOKEN,
        });
        await server.start(0);
        baseUrl = `http://127.0.0.1:${server.boundPort()}`;
    });

    afterEach(async () => {
        await server?.stop();
        server = null;
        fs.rmSync(staticDirectory, { recursive: true, force: true });
    });

    it('带令牌打开页面会下发 Cookie 并 302 剥离 ?t= 参数，之后靠 Cookie 正常访问', async () => {
        // 1) 用户在手机浏览器里打开设置页展示的地址（带 ?t=），服务端种下 Cookie 并 302 跳到无令牌地址。
        const page = await fetch(`${baseUrl}/?t=${TEST_TOKEN}&view=recent`, {
            headers: { Accept: 'text/html' },
            redirect: 'manual',
        });
        expect(page.status).toBe(302);
        expect(page.headers.get('location')).toBe('/?view=recent');
        expect(page.headers.get('cache-control')).toBe('no-store');

        const setCookie = page.headers.get('set-cookie') ?? '';
        expect(setCookie).toContain('cuminlang_mobile_token=');
        const cookie = setCookie.split(';')[0];
        expect(cookie).toContain(TEST_TOKEN);

        // 2) 浏览器跟随重定向后，地址栏已无令牌，靠 Cookie 正常拿到 HTML 页面。
        const afterRedirect = await fetch(`${baseUrl}/`, {
            headers: { Accept: 'text/html', Cookie: cookie },
        });
        expect(afterRedirect.status).toBe(200);
        await expect(afterRedirect.text()).resolves.toContain('id="root"');

        // 3) 静态资源与接口也靠 Cookie 走通。
        const asset = await fetch(`${baseUrl}/favicon-32.png`, { headers: { Cookie: cookie } });
        expect(asset.status).toBe(200);

        const api = await fetch(`${baseUrl}/api/recent`, { headers: { Cookie: cookie } });
        expect(api.status).toBe(200);
    });

    it('伪造的 Cookie 不会被当成有效令牌', async () => {
        const response = await fetch(`${baseUrl}/api/recent`, {
            headers: { Cookie: 'cuminlang_mobile_token=forged-token' },
        });
        expect(response.status).toBe(401);
    });

    it('页面响应带 CSP 与防嵌套头', async () => {
        const response = await fetch(`${baseUrl}/`, {
            headers: {
                Accept: 'text/html',
                Cookie: `cuminlang_mobile_token=${TEST_TOKEN}`,
            },
        });
        expect(response.status).toBe(200);
        expect(response.headers.get('content-security-policy')).toContain("default-src 'self'");
        expect(response.headers.get('x-frame-options')).toBe('DENY');
        expect(response.headers.get('referrer-policy')).toBe('no-referrer');
        expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    });

    it('静态服务拒绝指向静态目录外的软链接和 .map 源码映射文件', async () => {
        const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dp-mobile-outside-'));
        const secretPath = path.join(outsideDir, 'secret.txt');
        fs.writeFileSync(secretPath, 'outside-secret', 'utf8');
        fs.symlinkSync(secretPath, path.join(staticDirectory, 'escape.txt'));
        fs.writeFileSync(path.join(staticDirectory, 'app.js.map'), '{"mappings":""}', 'utf8');

        try {
            const symlinkResp = await fetch(`${baseUrl}/escape.txt`, {
                headers: { Cookie: `cuminlang_mobile_token=${TEST_TOKEN}` },
            });
            expect(symlinkResp.status).toBe(404);
            await expect(symlinkResp.text()).resolves.not.toContain('outside-secret');

            const mapResp = await fetch(`${baseUrl}/app.js.map`, {
                headers: { Cookie: `cuminlang_mobile_token=${TEST_TOKEN}` },
            });
            expect(mapResp.status).toBe(404);
        } finally {
            fs.rmSync(outsideDir, { recursive: true, force: true });
        }
    });

    it('POST 接口带跨源 Origin 头时返回 403，同源 Origin 正常放行', async () => {
        const postWithOrigin = (origin: string) => fetch(`${baseUrl}/api/videos/x/progress`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-CuminLang-Token': TEST_TOKEN,
                Origin: origin,
            },
            body: JSON.stringify({ position: 10 }),
        });

        expect((await postWithOrigin('https://evil.example')).status).toBe(403);
        expect((await postWithOrigin('http://192.168.1.99:9999')).status).toBe(403);
        expect((await postWithOrigin('null')).status).toBe(403);
        expect((await postWithOrigin(baseUrl)).status).toBe(200);
    });

    it('loopback 绑定模式校验 Host 头属于回环地址以防 DNS Rebinding', async () => {
        await server?.stop();
        server = new MobileWebServer({
            staticDirectory,
            source: createSource(),
            token: TEST_TOKEN,
        });
        await server.start(0, '127.0.0.1');
        const port = server.boundPort()!;

        const sendWithHost = (hostHeader: string): Promise<number> => new Promise((resolve, reject) => {
            const req = http.request(
                {
                    hostname: '127.0.0.1',
                    port,
                    path: '/api/recent',
                    method: 'GET',
                    headers: {
                        Host: hostHeader,
                        'X-CuminLang-Token': TEST_TOKEN,
                    },
                },
                (res) => {
                    res.resume();
                    resolve(res.statusCode ?? 0);
                },
            );
            req.on('error', reject);
            req.end();
        });

        await expect(sendWithHost(`127.0.0.1:${port}`)).resolves.toBe(200);
        await expect(sendWithHost(`localhost:${port}`)).resolves.toBe(200);
        await expect(sendWithHost(`evil.rebind.example:${port}`)).resolves.toBe(403);
        await expect(sendWithHost(`192.168.1.5:${port}`)).resolves.toBe(403);
    });

    it('进度写回只接受 0 到 24 小时之间的 JSON 数字', async () => {
        const post = (position: unknown) => fetch(`${baseUrl}/api/videos/x/progress`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-CuminLang-Token': TEST_TOKEN,
            },
            body: JSON.stringify({ position }),
        });

        expect((await post('120')).status).toBe(400);
        expect((await post([120])).status).toBe(400);
        expect((await post(-1)).status).toBe(400);
        expect((await post(Number.MAX_SAFE_INTEGER)).status).toBe(400);
        expect((await post(120)).status).toBe(200);
    });

    it('付费接口按来源限流，超限返回 429 与 Retry-After', async () => {
        const translate = () => fetch(`${baseUrl}/api/translate`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-CuminLang-Token': TEST_TOKEN,
            },
            body: JSON.stringify({ texts: ['a'] }),
        });

        for (let index = 0; index < 60; index += 1) {
            expect((await translate()).status).toBe(200);
        }
        const limited = await translate();
        expect(limited.status).toBe(429);
        expect(limited.headers.get('retry-after')).toBe('60');
        await expect(limited.json()).resolves.toMatchObject({
            error: expect.stringContaining('频繁'),
        });
    });

    it('视频或缩略图文件不存在（ENOENT）时返回 404 而非 500', async () => {
        await server?.stop();
        const missingPath = path.join(staticDirectory, 'missing-file.mp4');
        server = new MobileWebServer({
            staticDirectory,
            source: {
                ...createSource(),
                resolveVideoFile: async () => missingPath,
                getThumbnail: async () => missingPath,
            },
            token: TEST_TOKEN,
        });
        await server.start(0);
        const testBaseUrl = `http://127.0.0.1:${server.boundPort()}`;

        const videoResp = await fetch(`${testBaseUrl}/api/videos/missing/stream`, {
            headers: { 'X-CuminLang-Token': TEST_TOKEN },
        });
        const thumbResp = await fetch(`${testBaseUrl}/api/videos/missing/thumb`, {
            headers: { 'X-CuminLang-Token': TEST_TOKEN },
        });

        expect(videoResp.status).toBe(404);
        expect(thumbResp.status).toBe(404);
    });

    it('请求体超过 16 KiB 时及时返回 413 JSON 而不挂起连接', async () => {
        const oversizedBody = JSON.stringify({ texts: ['a'.repeat(20 * 1024)] });
        const response = await fetch(`${baseUrl}/api/translate`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-CuminLang-Token': TEST_TOKEN,
            },
            body: oversizedBody,
            signal: AbortSignal.timeout(2_000),
        });

        expect(response.status).toBe(413);
        await expect(response.json()).resolves.toMatchObject({
            error: expect.stringContaining('过大'),
        });
    });
});
