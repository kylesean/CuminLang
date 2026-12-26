import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { App } from '../frontend/app/App';

let currentT = (key: string) => key;

vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: currentT,
    }),
}));

vi.mock('@/frontend/i18n', () => ({
    applyLanguageSetting: vi.fn().mockResolvedValue(undefined),
}));

/** 后端 IPC 调用替身；测试按路径指定启动门槛的返回值。 */
const electronCall = window.electron.call as unknown as ReturnType<typeof vi.fn>;

/** 按路径给启动门槛用到的 IPC 调用配置返回值。 */
function stubStartupState(options: {
    /** system/config/get 的返回值，代表引导完成版本。 */
    onboardingCompletedVersion: string | null;
    /** 迁移是否失败。 */
    migrationFailed: boolean;
}): void {
    electronCall.mockImplementation((path: string) => {
        if (path === 'system/config/get') {
            return Promise.resolve(options.onboardingCompletedVersion);
        }
        if (path === 'migration-failure/detail') {
            return Promise.resolve(
                options.migrationFailed
                    ? {
                          failed: true,
                          phase: 'drizzle',
                          errorMessage: 'SQLITE_BUSY: database is locked',
                      }
                    : { failed: false, phase: null, errorMessage: null }
            );
        }
        if (path === 'watch-history/list/basic' || path === 'watch-history/list') {
            return Promise.resolve([]);
        }
        return Promise.resolve({});
    });
}

describe('应用启动门槛', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        currentT = (key: string) => key;
        window.location.hash = '#/';
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('从未完成过引导时，启动进入首次使用引导页', async () => {
        stubStartupState({ onboardingCompletedVersion: null, migrationFailed: false });

        render(<App />);

        expect(await screen.findByText('steps.storage.heroTitle')).toBeDefined();
    });

    it('已完成过引导时，启动直接进入主界面', async () => {
        stubStartupState({ onboardingCompletedVersion: '1', migrationFailed: false });

        render(<App />);

        expect(await screen.findByRole('button', { name: 'home' })).toBeDefined();
        expect(screen.queryByText('steps.storage.heroTitle')).toBeNull();
    });

    it('迁移失败时优先进入启动恢复页，不再进入引导页', async () => {
        stubStartupState({ onboardingCompletedVersion: null, migrationFailed: true });

        render(<App />);

        expect(await screen.findByText(/SQLITE_BUSY/)).toBeDefined();
        expect(screen.queryByText('steps.storage.heroTitle')).toBeNull();
        expect(screen.queryByRole('status', { name: 'loading' })).toBeNull();
    });

    it('启动门槛尚未判定完成时展示加载指示，不留白屏', () => {
        // 两个门槛都挂着不返回，模拟判定尚未完成
        electronCall.mockImplementation(() => new Promise(() => undefined));

        render(<App />);

        expect(screen.getByRole('status', { name: 'loading' })).toBeDefined();
        expect(screen.getByText('loading')).toBeDefined();
    });

    it('主界面访问未知路径时重定向回首页，不渲染空白 Outlet', async () => {
        window.location.hash = '#/unknown-route-xyz';
        stubStartupState({ onboardingCompletedVersion: '1', migrationFailed: false });

        render(<App />);

        expect(await screen.findByRole('button', { name: 'home' })).toBeDefined();
        expect(window.location.hash).toBe('#/');
    });

    it('非 main 启动阶段不注册 WordPopoverHost 的全局 mouseup 监听', async () => {
        const addEventSpy = vi.spyOn(document, 'addEventListener');
        try {
            stubStartupState({ onboardingCompletedVersion: null, migrationFailed: false });
            render(<App />);

            expect(await screen.findByText('steps.storage.heroTitle')).toBeDefined();
            const mouseupAdds = addEventSpy.mock.calls.filter(([eventName]) => eventName === 'mouseup');
            expect(mouseupAdds).toHaveLength(0);
        } finally {
            addEventSpy.mockRestore();
        }
    });

    it('切换语言导致 t 引用变化时，不重置 6 秒自动检查更新定时器', () => {
        vi.useFakeTimers();
        electronCall.mockImplementation((path: string) => {
            if (path === 'system/check-update') {
                return Promise.resolve({ status: 'ok', releases: [], shouldNotify: false });
            }
            return new Promise(() => undefined);
        });

        const { rerender } = render(<App />);

        vi.advanceTimersByTime(4000);
        // 模拟语言切换产生新 t 函数引用并触发重渲染
        currentT = (key: string) => `en:${key}`;
        rerender(<App />);

        // 再过 2000ms（累计 6000ms）应即刻触发检查，而非被重置重新等 6000ms
        vi.advanceTimersByTime(2000);
        const checkUpdateCalls = electronCall.mock.calls.filter(([path]) => path === 'system/check-update');
        expect(checkUpdateCalls).toHaveLength(1);
    });
});
