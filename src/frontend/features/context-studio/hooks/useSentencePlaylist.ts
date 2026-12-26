import { useCallback, useEffect, useRef, useState } from 'react';
import type { SavedSentenceVO } from '@/common/types/contextStudio';
import { playContextAudio, stopActiveAudio } from '@/frontend/infrastructure/audio/AudioPlayer';

export interface UseSentencePlaylistOptions {
    /** 当前可顺序连播的金句队列。 */
    sentences: readonly SavedSentenceVO[];
    /** 连播推进到某条金句时同步画布选中态。 */
    onSelectSentence: (sentence: SavedSentenceVO) => void;
}

export interface UseSentencePlaylistReturn {
    playlistPlaying: boolean;
    startSentencePlaylist: () => Promise<void>;
    stopSentencePlaylist: () => void;
}

/**
 * 管理语境工坊金句的顺序连播状态、运行期取消代次与卸载清理。
 */
export function useSentencePlaylist({
    sentences,
    onSelectSentence,
}: UseSentencePlaylistOptions): UseSentencePlaylistReturn {
    const [playlistPlaying, setPlaylistPlaying] = useState(false);
    const playlistRunIdRef = useRef(0);
    const onSelectSentenceRef = useRef(onSelectSentence);

    useEffect(() => {
        onSelectSentenceRef.current = onSelectSentence;
    }, [onSelectSentence]);

    const stopSentencePlaylist = useCallback(() => {
        playlistRunIdRef.current += 1;
        setPlaylistPlaying(false);
        stopActiveAudio();
    }, []);

    useEffect(() => {
        return () => {
            playlistRunIdRef.current += 1;
            stopActiveAudio();
        };
    }, []);

    const startSentencePlaylist = useCallback(async () => {
        if (sentences.length === 0) return;

        const runId = playlistRunIdRef.current + 1;
        playlistRunIdRef.current = runId;
        setPlaylistPlaying(true);

        try {
            for (const item of sentences) {
                if (playlistRunIdRef.current !== runId) {
                    break;
                }
                onSelectSentenceRef.current(item);
                await playContextAudio({
                    text: item.text,
                    videoPath: item.videoPath,
                    startTime: item.startTime,
                    endTime: item.endTime,
                    waitForEnd: true,
                });
            }
        } finally {
            if (playlistRunIdRef.current === runId) {
                setPlaylistPlaying(false);
            }
        }
    }, [sentences]);

    return {
        playlistPlaying,
        startSentencePlaylist,
        stopSentencePlaylist,
    };
}
