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
 * 依次巡检 `/#/`、`/#/settings/learning`、`/#/context-studio`，输出全量截图与 JSON 体检报告。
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
const { APP_SHELL_TESTIDS, NAV_TESTIDS, SETTINGS_SIDEBAR_TESTID } = qaTestIds;

const CONFIG_FILE_NAME = 'config.dev.json';
const LAUNCH_TIMEOUT_MS = 120_000;
const ENTRY_TIMEOUT_MS = 15_000;
const THEME_SWITCH_TIMEOUT_MS = 15_000;
const HORIZONTAL_OVERFLOW_TOLERANCE_PX = 2;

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

/** 切换 Hash 路由并等待目标页面主要内容就绪。 */
async function navigateToPage(page, pageSpec) {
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

    try {
        app = await electron.launch({
            args: buildElectronLaunchArgs(userDataDir),
            cwd: projectRoot,
            env: buildCleanElectronEnv(),
            timeout: LAUNCH_TIMEOUT_MS,
        });

        const page = await app.firstWindow();
        await page.waitForURL((url) => url.protocol === 'file:', { timeout: ENTRY_TIMEOUT_MS });
        await passOnboardingGate(page);

        const baseAppearance = await page.evaluate(async () => {
            return window.electron.call('settings/appearance/detail');
        });

        const results = [];

        for (const combo of THEME_MATRIX) {
            await switchAppearance(page, baseAppearance, combo);

            for (const viewport of VIEWPORTS) {
                for (const pageSpec of PAGES) {
                    await navigateToPage(page, pageSpec);
                    await applyViewport(app, page, viewport);

                    const inspection = await inspectPageDom(page, combo);
                    const screenshotDir = path.join(screenshotsRoot, `${combo.slug}-${combo.mode}`, viewport.name);
                    await fs.promises.mkdir(screenshotDir, { recursive: true });
                    const screenshotPath = path.join(screenshotDir, `${pageSpec.id}.png`);
                    await page.screenshot({ path: screenshotPath });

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

                    results.push({
                        themeFamily: combo.family,
                        themeSlug: combo.slug,
                        mode: combo.mode,
                        viewport: viewport.name,
                        pageId: pageSpec.id,
                        hash: pageSpec.hash,
                        screenshotPath,
                        passed: failures.length === 0,
                        failures,
                        metrics: inspection,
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
        if (app) {
            await app.close().catch(() => undefined);
        }
        await fs.promises.rm(userDataDir, { recursive: true, force: true }).catch(() => undefined);
    }
}

process.exitCode = await main();
