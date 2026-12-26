import { useSyncExternalStore } from 'react';

let playbackClockTime = 0;
const listeners = new Set<() => void>();

/**
 * 更新独立播放时钟时间（秒）。
 *
 * 仅在值实际变化时通知订阅者，把 22Hz 高频时间推送隔离在 Zustand 主 store 之外，
 * 避免无关播放器订阅者每帧被全量扇出唤醒。
 */
export const setPlaybackClockTime = (time: number): void => {
    if (Object.is(playbackClockTime, time)) {
        return;
    }
    playbackClockTime = time;
    for (const listener of listeners) {
        listener();
    }
};

/** 读取独立播放时钟的当前时间（秒）。 */
export const getPlaybackClockTime = (): number => playbackClockTime;

/** 订阅独立播放时钟变化，返回取消订阅函数。 */
export const subscribePlaybackClock = (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
};

/**
 * 订阅高频精确播放时间（秒）。
 *
 * 仅用于进度条、时间码、句内进度线等真正需要 22Hz 刷新的叶子组件。
 */
export const useExactPlayTime = (): number =>
    useSyncExternalStore(subscribePlaybackClock, getPlaybackClockTime, getPlaybackClockTime);
