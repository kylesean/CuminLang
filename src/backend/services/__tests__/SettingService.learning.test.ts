import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
    app: {
        isPackaged: false,
        getPath: () => '/tmp/dashplayer-setting-learning-test',
        getVersion: () => '6.1.0',
    },
    ipcMain: undefined,
    ipcRenderer: undefined,
}));

const loggerWarn = vi.hoisted(() => vi.fn());
vi.mock('@/backend/infrastructure/logger', () => ({
    getMainLogger: () => ({
        info: vi.fn(),
        debug: vi.fn(),
        warn: loggerWarn,
        error: vi.fn(),
    }),
}));

import { SettingServiceImpl } from '@/backend/services/SettingService';
import type { SettingsStore } from '@/backend/services/gateways/SettingsStore';
import { SettingKeyObj, type SettingKey } from '@/common/types/store_schema';
import type { LearningSettingSaveVO } from '@/common/types/vo/learning-setting-vo';
import type { RuntimeWritableSettingKey } from '@/common/contracts/runtime-settings';

const createStore = (initial: Partial<Record<SettingKey, string>> = {}) => {
    const values = new Map<string, string>(Object.entries(SettingKeyObj) as Array<[string, string]>);
    for (const [key, value] of Object.entries(initial)) {
        values.set(key, value as string);
    }
    return {
        get: vi.fn((key: SettingKey) => values.get(key) ?? ''),
        set: vi.fn((key: SettingKey, value: string) => {
            values.set(key, value);
            return true;
        }),
        has: vi.fn((key: SettingKey) => values.has(key)),
        values,
    };
};

const createService = (store: ReturnType<typeof createStore>) => {
    const storeUpdate = vi.fn();
    const service = new SettingServiceImpl(
        { storeUpdate, error: vi.fn(), info: vi.fn() } as never,
        { createModelById: vi.fn() } as never,
        store as unknown as SettingsStore,
        { getDirectory: vi.fn() } as never,
    );
    return { service, storeUpdate };
};

describe('SettingService 学习与播放设置及新快捷键契约', () => {
    let store: ReturnType<typeof createStore>;
    let service: SettingServiceImpl;
    let storeUpdate: ReturnType<typeof vi.fn>;

    beforeEach(() => {
        loggerWarn.mockClear();
        store = createStore();
        ({ service, storeUpdate } = createService(store));
    });

    it('getLearningDetail 返回全部 12 项设置的默认值', async () => {
        const detail = await service.getLearningDetail();

        expect(detail).toEqual({
            autoPlayNext: false,
            pauseOnWordHover: false,
            vocabularyGuidance: 'calm',
            adaptiveChinese: true,
            sceneCues: false,
            autoRefineWithLocalAsr: true,
            chunkHighlight: 'subtle',
            slowReplayRate: '0.8',
            coachLevel: 'phoneme',
            connectedSpeechHints: true,
            endRecapMode: 'banner',
            dailyGoalMinutes: '10',
        });
    });

    it('saveLearning 持久化全部 12 项设置并推送运行时更新', async () => {
        const next: LearningSettingSaveVO = {
            autoPlayNext: true,
            pauseOnWordHover: true,
            vocabularyGuidance: 'intensive',
            adaptiveChinese: false,
            sceneCues: true,
            autoRefineWithLocalAsr: false,
            chunkHighlight: 'active',
            slowReplayRate: '0.75',
            coachLevel: 'basic',
            connectedSpeechHints: false,
            endRecapMode: 'auto',
            dailyGoalMinutes: '20',
        };

        await service.saveLearning(next);

        expect(await service.getLearningDetail()).toEqual(next);
        expect(storeUpdate).toHaveBeenCalledWith('player.chunkHighlight', 'active');
        expect(storeUpdate).toHaveBeenCalledWith('player.slowReplayRate', '0.75');
        expect(storeUpdate).toHaveBeenCalledWith('pronunciation.coachLevel', 'basic');
        expect(storeUpdate).toHaveBeenCalledWith('pronunciation.connectedSpeechHints', 'false');
        expect(storeUpdate).toHaveBeenCalledWith('learning.endRecapMode', 'auto');
        expect(storeUpdate).toHaveBeenCalledWith('learning.dailyGoalMinutes', '20');
        expect(storeUpdate).toHaveBeenCalledTimes(12);
    });

    it('saveLearning 遇到非法枚举时整单拒绝且不产生部分落盘', async () => {
        const initial = await service.getLearningDetail();

        await expect(service.saveLearning({
            ...initial,
            autoPlayNext: true,
            chunkHighlight: 'neon' as LearningSettingSaveVO['chunkHighlight'],
        })).rejects.toThrow(/player\.chunkHighlight/);

        expect(store.values.get('player.autoPlayNext')).toBe('false');
        expect(store.values.get('player.chunkHighlight')).toBe('subtle');
        expect(storeUpdate).not.toHaveBeenCalled();
    });

    it('快捷键详情与保存支持 peekSubtitle 与 slowReplaySentence', async () => {
        const initial = await service.getShortcutSettingsDetail();
        expect(initial.peekSubtitle).toBe('\\');
        expect(initial.slowReplaySentence).toBe('q');

        await service.saveShortcutSettings({
            ...initial,
            peekSubtitle: 'backslash,h',
            slowReplaySentence: 'shift+q',
        });

        const updated = await service.getShortcutSettingsDetail();
        expect(updated.peekSubtitle).toBe('backslash,h');
        expect(updated.slowReplaySentence).toBe('shift+q');
        expect(storeUpdate).toHaveBeenCalledWith('shortcut.peekSubtitle', 'backslash,h');
        expect(storeUpdate).toHaveBeenCalledWith('shortcut.slowReplaySentence', 'shift+q');
    });

    it('getRuntimeSettings 包含 8 个新键并对非法枚举与 adaptiveChinese 发出告警而不抛错', async () => {
        const badStore = createStore({
            'player.adaptiveChinese': 'maybe',
            'player.chunkHighlight': 'invalid-mode',
            'player.slowReplayRate': '0.5',
            'pronunciation.coachLevel': 'expert',
            'pronunciation.connectedSpeechHints': 'yes',
            'learning.endRecapMode': 'popup',
            'learning.dailyGoalMinutes': '99',
        });
        const { service: badService } = createService(badStore);

        const snapshot = await badService.getRuntimeSettings();

        expect(snapshot['shortcut.peekSubtitle']).toBe('\\');
        expect(snapshot['shortcut.slowReplaySentence']).toBe('q');
        expect(snapshot['player.chunkHighlight']).toBe('invalid-mode');
        expect(snapshot['player.slowReplayRate']).toBe('0.5');
        expect(snapshot['pronunciation.coachLevel']).toBe('expert');
        expect(snapshot['pronunciation.connectedSpeechHints']).toBe('yes');
        expect(snapshot['learning.endRecapMode']).toBe('popup');
        expect(snapshot['learning.dailyGoalMinutes']).toBe('99');

        const warnedMessages = loggerWarn.mock.calls.map(([msg]) => String(msg));
        for (const key of [
            'player.adaptiveChinese',
            'player.chunkHighlight',
            'player.slowReplayRate',
            'pronunciation.coachLevel',
            'pronunciation.connectedSpeechHints',
            'learning.endRecapMode',
            'learning.dailyGoalMinutes',
        ]) {
            expect(warnedMessages.some((msg) => msg.includes(key))).toBe(true);
        }
    });

    it.each<[RuntimeWritableSettingKey, string, string]>([
        ['player.chunkHighlight', 'active', 'invalid'],
        ['player.slowReplayRate', '0.7', '0.5'],
        ['pronunciation.coachLevel', 'basic', 'master'],
        ['pronunciation.connectedSpeechHints', 'false', 'maybe'],
        ['learning.endRecapMode', 'off', 'modal'],
        ['learning.dailyGoalMinutes', '15', '30'],
    ])('saveRuntimeSetting 校验并保存新业务键 %s', async (key, validValue, invalidValue) => {
        await expect(service.saveRuntimeSetting({ key, value: invalidValue })).rejects.toThrow();

        await service.saveRuntimeSetting({ key, value: validValue });
        expect(store.values.get(key)).toBe(validValue);
        expect(storeUpdate).toHaveBeenCalledWith(key, validValue);
    });
});
