#!/usr/bin/env node
/**
 * 多主题 × 亮/暗自动化视觉巡检脚本（独立按需运行，不在 vitest 范围内）。
 *
 * 启动真实 Electron 主进程（`.vite/build/main.cjs`）并使用隔离的临时 `userDataDir`，
 * 在 1280×800 与 1024×720 视口下遍历核心代表主题组合：
 * - `dp-neutral`（light / dark）
 * - `dp-butter`（light）
 * - `dp-gothic`（dark）
 * - `dp-y2k`（light / dark）
 *
 * 依次巡检 `/#/`、示范片段播放页（`player-demo`）、`/#/settings/learning`、`/#/context-studio`，输出全量截图与 JSON 体检报告。
 *
 * 用法：
 *   node qa/scripts/theme-visual-audit.mjs --out /tmp/cumin-theme-audit
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from '@playwright/test';

const projectRoot = fileURLToPath(new URL('../..', import.meta.url));
const mainEntryPath = path.join(projectRoot, '.vite', 'build', 'main.cjs');

const onboardingConstants = await import(
    new URL('../../src/common/constants/onboarding.ts', import.meta.url).href
);
const systemConfigKeys = await import(
    new URL('../../src/common/constants/systemConfigKeys.ts', import.meta.url).href
);
const qaTestIds = await import(
    new URL('../../src/common/constants/qa-testids.ts', import.meta.url).href
);

const { CURRENT_ONBOARDING_VERSION } = onboardingConstants;
const { ONBOARDING_COMPLETED_VERSION_KEY } = systemConfigKeys;
const { APP_SHELL_TESTIDS, NAV_TESTIDS, PLAYER_UI_TESTIDS, SETTINGS_SIDEBAR_TESTID } = qaTestIds;

const CONFIG_FILE_NAME = 'config.dev.json';
const LAUNCH_TIMEOUT_MS = 120_000;
const ENTRY_TIMEOUT_MS = 15_000;
const PLAYER_READY_TIMEOUT_MS = 25_000;
const THEME_SWITCH_TIMEOUT_MS = 15_000;
const HORIZONTAL_OVERFLOW_TOLERANCE_PX = 2;
const DEMO_CLIP_BUTTON_TESTID = 'home-demo-clip-btn';

const THEME_MATRIX = [
    { family: 'neutral', slug: 'dp-neutral', mode: 'light', expectDark: false },
    { family: 'neutral', slug: 'dp-neutral', mode: 'dark', expectDark: true },
    { family: 'butter', slug: 'dp-butter', mode: 'light', expectDark: false },
    { family: 'gothic', slug: 'dp-gothic', mode: 'dark', expectDark: true },
    { family: 'y2k', slug: 'dp-y2k', mode: 'light', expectDark: false },
    { family: 'y2k', slug: 'dp-y2k', mode: 'dark', expectDark: true },
];

const VIEWPORTS = [
    { name: '1280x800', width: 1280, height: 800 },
    { name: '1024x720', width: 1024, height: 720 },
];

const PAGES = [
    { id: 'home', hash: '#/' },
    { id: 'player-demo', hash: '#/player/demo' },
    { id: 'settings-learning', hash: '#/settings/learning' },
    { id: 'context-studio', hash: '#/context-studio' },
];

/** 解析命令行参数。 */
function parseArgs(argv) {
    let outDir = path.join(os.tmpdir(), 'cumin-theme-audit');
    let showHelp = false;

    for (let i = 0; i < argv.length; i += 1) {
        const arg = argv[i];
        if (arg === '--help' || arg === '-h') {
            showHelp = true;
            continue;
        }
        if (arg === '--out') {
            const next = argv[i + 1];
            if (!next || next.startsWith('-')) {
                throw new Error('参数 --out 缺少输出目录路径');
            }
            outDir = next;
            i += 1;
            continue;
        }
        if (arg.startsWith('--out=')) {
            const value = arg.slice('--out='.length);
            if (!value) {
                throw new Error('参数 --out= 不能为空');
            }
            outDir = value;
            continue;
        }
        throw new Error(`未识别的参数：${arg}`);
    }

    return { outDir: path.resolve(outDir), showHelp };
}

/** 防止巡检产物落入仓库目录。 */
function assertOutputOutsideRepo(outDir) {
    const rel = path.relative(projectRoot, outDir);
    const insideRepo = rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
    if (insideRepo) {
        throw new Error(`--out 目录不能位于仓库内（当前：${outDir}），请指向 /tmp 等外部目录`);
    }
}

/** 构造清理后的 Electron 子进程环境变量（与 qa/support/electron-session.ts 对齐）。 */
function buildCleanElectronEnv() {
    const env = {};
    for (const [key, value] of Object.entries(process.env)) {
        if (value === undefined || key === 'ELECTRON_RUN_AS_NODE' || key === 'NODE_OPTIONS') {
            continue;
        }
        env[key] = value;
    }
    return env;
}

/** 构造 Electron 启动参数（隔离 userDataDir + Linux/Wayland GPU 兜底）。 */
function buildElectronLaunchArgs(userDataDir) {
    const args = ['.', `--user-data-dir=${userDataDir}`];
    if (process.env.QA_DISABLE_GPU !== '0') {
        args.push('--disable-gpu');
    }
    if (process.env.QA_ELECTRON_NO_SANDBOX === '1') {
        args.push('--no-sandbox');
    }
    return args;
}

/** 创建隔离 userData 目录并预置中文语言与独立媒体库路径。 */
async function createIsolatedUserDataDir() {
    const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'cuminlang-theme-audit-'));
    await fs.promises.writeFile(
        path.join(dir, CONFIG_FILE_NAME),
        JSON.stringify({
            i18n: { language: 'zh-CN' },
            storage: { path: path.join(dir, 'library') },
        }),
        'utf8',
    );
    return dir;
}

/** 通过应用 IPC 跳过首次引导并等待主导航就绪。 */
async function passOnboardingGate(page) {
    await page.waitForFunction(() => Boolean(window.electron), null, { timeout: ENTRY_TIMEOUT_MS });
    await page.evaluate(async (params) => {
        await window.electron.call('system/config/set', params);
    }, { key: ONBOARDING_COMPLETED_VERSION_KEY, value: CURRENT_ONBOARDING_VERSION });
    await page.reload();
    await page.getByTestId(NAV_TESTIDS.settings).waitFor({ timeout: ENTRY_TIMEOUT_MS });
}

/**
 * 同步 Electron 主窗口内容区尺寸与 Chromium 视口模拟尺寸。
 *
 * 首页挂载会异步调用 `changeWindowSize('home')` 尝试锁定窗口尺寸，
 * 因此必须在导航就绪后解锁并重新应用目标视口，保证平铺与浮动桌面管理器下结果一致。
 */
async function applyViewport(app, page, viewport) {
    await app.evaluate(
        ({ BrowserWindow }, { width, height }) => {
            const win = BrowserWindow.getAllWindows()[0];
            if (!win || win.isDestroyed()) {
                return;
            }
            win.setResizable(true);
            win.setMinimumSize(Math.min(width, 800), Math.min(height, 600));
            win.setContentSize(width, height);
        },
        { width: viewport.width, height: viewport.height },
    );
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.evaluate(async () => {
        if (document.fonts && document.fonts.ready) {
            await document.fonts.ready;
        }
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
}

/** 通过 IPC 切换外观主题家族与亮/暗模式，并等待 DOM 属性生效。 */
async function switchAppearance(page, baseAppearance, combo) {
    await page.evaluate(async (payload) => {
        await window.electron.call('settings/appearance/save', payload);
    }, {
        ...baseAppearance,
        theme: combo.mode,
        themeFamily: combo.family,
    });

    try {
        await page.waitForFunction(
            ({ rootTestId, expectedSlug, expectedDark }) => {
                const root = document.querySelector(`[data-testid="${rootTestId}"]`) ?? document.documentElement;
                const slug = root.getAttribute('data-astryx-theme');
                const hasDark = document.documentElement.classList.contains('dark');
                return slug === expectedSlug && hasDark === expectedDark;
            },
            {
                rootTestId: APP_SHELL_TESTIDS.root,
                expectedSlug: combo.slug,
                expectedDark: combo.expectDark,
            },
            { timeout: THEME_SWITCH_TIMEOUT_MS },
        );
    } catch {
        // 不提前中止整轮巡检：交由后续 DOM 体检收集实际属性值并写入失败报告
    }

    await page.evaluate(async () => {
        if (document.fonts && document.fonts.ready) {
            await document.fonts.ready;
        }
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
}

/** 等待当前页面动画与排版进入稳定态。 */
async function waitForPageSettled(page) {
    await page.evaluate(async () => {
        if (typeof document.getAnimations === 'function') {
            await Promise.race([
                Promise.allSettled(document.getAnimations().map((anim) => anim.finished)),
                new Promise((resolve) => setTimeout(resolve, 400)),
            ]);
        }
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
}

/**
 * 暂停并释放当前页面内所有 `<video>` / `<audio>` 媒体句柄，避免切换页面或退出时残留文件流。
 */
async function releasePlayerMediaHandles(page) {
    await page.evaluate(() => {
        const mediaElements = document.querySelectorAll('video, audio');
        for (const media of mediaElements) {
            try {
                media.pause();
                media.removeAttribute('src');
                media.load();
            } catch {
                // 忽略已卸载或不可操作元素的异常
            }
        }
    });
}

/**
 * 打开内置 20 秒示范片段播放页并等待主字幕与音频渲染就绪。
 *
 * 首次从空历史首页优先点击「先用示范片段体验（10 秒上手）」按钮走完整用户动线；
 * 后续巡检复用已入库的 `videoId`（或直接通过 `watch-history/open-demo` IPC 幂等获取）。
 */
async function openDemoPlayerPage(page, demoState) {
    if (!demoState.videoId) {
        const demoButton = page.getByTestId(DEMO_CLIP_BUTTON_TESTID);
        const buttonVisible = await demoButton.isVisible().catch(() => false);
        if (buttonVisible) {
            await demoButton.click();
            await page.waitForFunction(
                () => /^#\/player\/[^/?#]+/.test(window.location.hash),
                null,
                { timeout: PLAYER_READY_TIMEOUT_MS },
            );
            const matchedHash = await page.evaluate(() => window.location.hash);
            const match = matchedHash.match(/^#\/player\/([^/?#]+)/);
            if (match?.[1]) {
                demoState.videoId = decodeURIComponent(match[1]);
                demoState.hash = `#/player/${encodeURIComponent(demoState.videoId)}`;
            }
        }
    }

    if (!demoState.videoId) {
        const opened = await page.evaluate(async () => {
            return window.electron.call('watch-history/open-demo');
        });
        if (!opened?.videoId) {
            throw new Error('通过 watch-history/open-demo 打开示范片段失败：未返回 videoId');
        }
        demoState.videoId = opened.videoId;
        demoState.hash = `#/player/${encodeURIComponent(opened.videoId)}`;
    }

    await page.evaluate((targetHash) => {
        if (window.location.hash !== targetHash) {
            window.location.hash = targetHash;
        }
    }, demoState.hash);

    await page.waitForFunction(
        ({ mainSubtitleTestId, podcastCounterTestId, podcastProgressTestId }) => {
            if (!window.location.hash.startsWith('#/player/')) {
                return false;
            }
            const media = document.querySelector('video, audio');
            if (!media || media.error || media.readyState < 1) {
                return false;
            }
            const mainSubtitle = document.querySelector(`[data-testid="${mainSubtitleTestId}"]`);
            if (mainSubtitle && (mainSubtitle.textContent?.trim().length ?? 0) > 0) {
                return true;
            }
            const podcastCounter = document.querySelector(`[data-testid="${podcastCounterTestId}"]`);
            if (podcastCounter && /\d+\s*\/\s*\d+/.test(podcastCounter.textContent ?? '')) {
                return Boolean(document.querySelector(`[data-testid="${podcastProgressTestId}"]`));
            }
            return false;
        },
        {
            mainSubtitleTestId: PLAYER_UI_TESTIDS.mainSubtitleContent,
            podcastCounterTestId: PLAYER_UI_TESTIDS.podcastSentenceCounter,
            podcastProgressTestId: PLAYER_UI_TESTIDS.podcastSentenceProgress,
        },
        { timeout: PLAYER_READY_TIMEOUT_MS },
    );

    // 暂停示范音频，防止截屏与 DOM 体检期间自动切句导致帧不稳定
    await page.evaluate(() => {
        for (const media of document.querySelectorAll('video, audio')) {
            try {
                media.pause();
            } catch {
                // 忽略暂停异常
            }
        }
    });
}

/** 切换 Hash 路由并等待目标页面主要内容就绪。 */
async function navigateToPage(page, pageSpec, demoState) {
    if (pageSpec.id === 'player-demo') {
        await openDemoPlayerPage(page, demoState);
        await waitForPageSettled(page);
        return demoState.hash;
    }

    await page.evaluate((targetHash) => {
        if (window.location.hash !== targetHash) {
            window.location.hash = targetHash;
        }
    }, pageSpec.hash);

    if (pageSpec.id === 'home') {
        await page.getByTestId(NAV_TESTIDS.home).waitFor({ timeout: ENTRY_TIMEOUT_MS });
    } else if (pageSpec.id === 'settings-learning') {
        await page.getByTestId(SETTINGS_SIDEBAR_TESTID).waitFor({ timeout: ENTRY_TIMEOUT_MS });
        await page.waitForFunction(
            () => Boolean(document.querySelector('form') && document.querySelector('h1, h2')),
            null,
            { timeout: ENTRY_TIMEOUT_MS },
        );
    } else if (pageSpec.id === 'context-studio') {
        await page.getByTestId(NAV_TESTIDS.vocabulary).waitFor({ timeout: ENTRY_TIMEOUT_MS });
        await page.waitForFunction(
            (sidebarTestId) => !document.querySelector(`[data-testid="${sidebarTestId}"]`)
                && Boolean(document.querySelector('h1'))
                && Boolean(document.querySelector('input[type="search"], [role="radiogroup"]')),
            SETTINGS_SIDEBAR_TESTID,
            { timeout: ENTRY_TIMEOUT_MS },
        );
    }

    await waitForPageSettled(page);
    return pageSpec.hash;
}

/** 在页面内执行横向溢出、原始 i18n 键名泄漏及主题属性体检。 */
async function inspectPageDom(page, combo) {
    return page.evaluate(
        ({ rootTestId, expectedSlug, expectedMode, expectedDark, overflowTolerance }) => {
            const root = document.querySelector(`[data-testid="${rootTestId}"]`) ?? document.documentElement;
            const scrollWidth = document.documentElement.scrollWidth;
            const clientWidth = document.documentElement.clientWidth;
            const overflowPx = Math.max(0, scrollWidth - clientWidth);
            const horizontalOverflowOk = scrollWidth <= clientWidth + overflowTolerance;

            const actualThemeSlug = root.getAttribute('data-astryx-theme');
            const actualHasDarkClass = document.documentElement.classList.contains('dark');
            const actualDataTheme = document.documentElement.dataset.theme ?? null;
            const themeSlugOk = actualThemeSlug === expectedSlug;
            const darkClassOk = actualHasDarkClass === expectedDark;
            const dataThemeOk = actualDataTheme === expectedMode;

            const i18nKeyPattern = /^[a-z]+[A-Z][a-zA-Z]*\.[a-zA-Z0-9_.]+$/;
            const selector = [
                'button',
                'label',
                '[role="button"]',
                '[role="tab"]',
                '[role="radio"]',
                '[role="switch"]',
                '[role="menuitem"]',
                'h1',
                'h2',
                'h3',
                'h4',
                'h5',
                'h6',
                'a',
                'p',
                'span',
            ].join(', ');

            const leaks = [];
            const seenLeaks = new Set();

            const recordLeak = (tag, source, text) => {
                const key = `${source}:${text}`;
                if (seenLeaks.has(key)) {
                    return;
                }
                seenLeaks.add(key);
                leaks.push({ tag, source, text });
            };

            const elements = document.querySelectorAll(selector);
            for (const element of elements) {
                const style = window.getComputedStyle(element);
                if (
                    style.display === 'none'
                    || style.visibility === 'hidden'
                    || Number.parseFloat(style.opacity) === 0
                ) {
                    continue;
                }
                const rect = element.getBoundingClientRect();
                if (rect.width <= 0 || rect.height <= 0) {
                    continue;
                }

                const tag = element.tagName.toLowerCase();
                const ariaLabel = element.getAttribute('aria-label')?.trim();
                if (ariaLabel && i18nKeyPattern.test(ariaLabel)) {
                    recordLeak(tag, 'aria-label', ariaLabel);
                }

                // 仅检查直接文本节点，避免外层容器重复拼接子元素文本造成误报
                for (const child of element.childNodes) {
                    if (child.nodeType !== Node.TEXT_NODE) {
                        continue;
                    }
                    const raw = child.textContent ?? '';
                    for (const segment of raw.split(/\s+/)) {
                        const token = segment.trim();
                        if (token && i18nKeyPattern.test(token)) {
                            recordLeak(tag, 'text', token);
                        }
                    }
                }
            }

            return {
                scrollWidth,
                clientWidth,
                overflowPx,
                horizontalOverflowOk,
                actualThemeSlug,
                actualHasDarkClass,
                actualDataTheme,
                themeSlugOk,
                darkClassOk,
                dataThemeOk,
                i18nLeaks: leaks,
                i18nLeaksOk: leaks.length === 0,
            };
        },
        {
            rootTestId: APP_SHELL_TESTIDS.root,
            expectedSlug: combo.slug,
            expectedMode: combo.mode,
            expectedDark: combo.expectDark,
            overflowTolerance: HORIZONTAL_OVERFLOW_TOLERANCE_PX,
        },
    );
}

async function main() {
    let parsed;
    try {
        parsed = parseArgs(process.argv.slice(2));
    } catch (error) {
        console.error(`[theme-visual-audit] 参数错误：${error instanceof Error ? error.message : String(error)}`);
        return 2;
    }

    if (parsed.showHelp) {
        console.log('用法：node qa/scripts/theme-visual-audit.mjs [--out /tmp/cumin-theme-audit]');
        return 0;
    }

    try {
        assertOutputOutsideRepo(parsed.outDir);
    } catch (error) {
        console.error(`[theme-visual-audit] ${error instanceof Error ? error.message : String(error)}`);
        return 2;
    }

    if (!fs.existsSync(mainEntryPath)) {
        console.error(
            `[theme-visual-audit] 未找到构建产物 ${mainEntryPath}。`
            + '请先执行 `node qa/support/build.mjs` 或完整构建后再运行视觉巡检。',
        );
        return 1;
    }

    const screenshotsRoot = path.join(parsed.outDir, 'screenshots');
    await fs.promises.mkdir(screenshotsRoot, { recursive: true });

    const userDataDir = await createIsolatedUserDataDir();
    let app = null;
    let page = null;

    try {
        app = await electron.launch({
            args: buildElectronLaunchArgs(userDataDir),
            cwd: projectRoot,
            env: buildCleanElectronEnv(),
            timeout: LAUNCH_TIMEOUT_MS,
        });

        page = await app.firstWindow();
        await page.waitForURL((url) => url.protocol === 'file:', { timeout: ENTRY_TIMEOUT_MS });
        await passOnboardingGate(page);

        const baseAppearance = await page.evaluate(async () => {
            return window.electron.call('settings/appearance/detail');
        });

        const demoState = { videoId: null, hash: null };
        const results = [];

        for (const combo of THEME_MATRIX) {
            await switchAppearance(page, baseAppearance, combo);

            for (const viewport of VIEWPORTS) {
                for (const pageSpec of PAGES) {
                    const resolvedHash = await navigateToPage(page, pageSpec, demoState);
                    await applyViewport(app, page, viewport);

                    const inspection = await inspectPageDom(page, combo);
                    const screenshotDir = path.join(screenshotsRoot, `${combo.slug}-${combo.mode}`, viewport.name);
                    await fs.promises.mkdir(screenshotDir, { recursive: true });
                    const screenshotPath = path.join(screenshotDir, `${pageSpec.id}.png`);
                    await page.screenshot({ path: screenshotPath });

                    let lingeringMediaHandles = 0;
                    if (pageSpec.id === 'player-demo') {
                        await releasePlayerMediaHandles(page);
                    } else {
                        lingeringMediaHandles = await page.evaluate(
                            () => document.querySelectorAll('video, audio').length,
                        );
                    }
                    const mediaHandlesOk = lingeringMediaHandles === 0;

                    const failures = [];
                    if (!inspection.horizontalOverflowOk) {
                        failures.push(
                            `横向溢出：scrollWidth=${inspection.scrollWidth} > clientWidth=${inspection.clientWidth} + ${HORIZONTAL_OVERFLOW_TOLERANCE_PX}`,
                        );
                    }
                    if (!inspection.i18nLeaksOk) {
                        failures.push(
                            `检测到 ${inspection.i18nLeaks.length} 处原始 i18n 键名泄漏：${inspection.i18nLeaks.map((item) => item.text).join(', ')}`,
                        );
                    }
                    if (!inspection.themeSlugOk) {
                        failures.push(
                            `data-astryx-theme 不匹配：期望 ${combo.slug}，实际 ${String(inspection.actualThemeSlug)}`,
                        );
                    }
                    if (!inspection.darkClassOk) {
                        failures.push(
                            `.dark 类不匹配：期望 ${combo.expectDark}，实际 ${inspection.actualHasDarkClass}`,
                        );
                    }
                    if (!inspection.dataThemeOk) {
                        failures.push(
                            `data-theme 不匹配：期望 ${combo.mode}，实际 ${String(inspection.actualDataTheme)}`,
                        );
                    }
                    if (!mediaHandlesOk) {
                        failures.push(
                            `离开播放页后仍残留 ${lingeringMediaHandles} 个未关闭媒体元素句柄`,
                        );
                    }

                    results.push({
                        themeFamily: combo.family,
                        themeSlug: combo.slug,
                        mode: combo.mode,
                        viewport: viewport.name,
                        pageId: pageSpec.id,
                        hash: resolvedHash,
                        screenshotPath,
                        passed: failures.length === 0,
                        failures,
                        metrics: {
                            ...inspection,
                            lingeringMediaHandles,
                            mediaHandlesOk,
                        },
                    });
                }
            }
        }

        const failedResults = results.filter((entry) => !entry.passed);
        const report = {
            generatedAt: new Date().toISOString(),
            outDir: parsed.outDir,
            viewports: VIEWPORTS,
            themes: THEME_MATRIX.map(({ family, slug, mode }) => ({ family, slug, mode })),
            pages: PAGES,
            summary: {
                totalChecks: results.length,
                passedChecks: results.length - failedResults.length,
                failedChecks: failedResults.length,
                horizontalOverflowFailures: results.filter((r) => !r.metrics.horizontalOverflowOk).length,
                i18nLeakFailures: results.filter((r) => !r.metrics.i18nLeaksOk).length,
                themeAttributeFailures: results.filter(
                    (r) => !r.metrics.themeSlugOk || !r.metrics.darkClassOk || !r.metrics.dataThemeOk,
                ).length,
                mediaHandleFailures: results.filter((r) => !r.metrics.mediaHandlesOk).length,
            },
            results,
        };

        const reportPath = path.join(parsed.outDir, 'report.json');
        await fs.promises.writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');

        console.log(JSON.stringify({ reportPath, summary: report.summary }, null, 2));
        if (failedResults.length > 0) {
            for (const entry of failedResults) {
                console.error(
                    `[theme-visual-audit] FAIL ${entry.themeSlug}/${entry.mode} ${entry.viewport} ${entry.pageId}: ${entry.failures.join('；')}`,
                );
            }
            return 1;
        }
        return 0;
    } finally {
        if (page && !page.isClosed()) {
            await releasePlayerMediaHandles(page).catch(() => undefined);
        }
        if (app) {
            await app.close().catch(() => undefined);
        }
        await fs.promises.rm(userDataDir, { recursive: true, force: true }).catch(() => undefined);
    }
}

process.exitCode = await main();
