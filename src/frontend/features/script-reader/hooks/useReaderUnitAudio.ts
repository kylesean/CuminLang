import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReaderDocumentSummary } from '@/common/types/contextStudio';
import type { SentenceBlock } from '@/frontend/features/player/lib/sentence-grouping';
import { playContextAudio, stopActiveAudio } from '@/frontend/infrastructure/audio/AudioPlayer';

export interface PlayingAudioScope {
    videoId: string;
    index: number;
}

export interface UseReaderUnitAudioReturn {
    playingAudioScope: PlayingAudioScope | null;
    playSingleUnit: (unit: SentenceBlock) => Promise<void>;
    stopSingleAudio: () => void;
}

/**
 * 封装精读文稿的单句点读播放、epoch 并发取消及卸载静音清理。
 */
export function useReaderUnitAudio(
    activeDoc: ReaderDocumentSummary | null,
): UseReaderUnitAudioReturn {
    const [playingAudioScope, setPlayingAudioScope] = useState<PlayingAudioScope | null>(null);
    const audioEpochRef = useRef(0);

    const stopSingleAudio = useCallback(() => {
        audioEpochRef.current += 1;
        stopActiveAudio();
        setPlayingAudioScope(null);
    }, []);

    useEffect(() => () => {
        audioEpochRef.current += 1;
        stopActiveAudio();
    }, []);

    const playSingleUnit = useCallback(async (unit: SentenceBlock) => {
        if (!activeDoc || unit.sentences.length === 0) return;
        const docId = activeDoc.videoId;
        const epoch = ++audioEpochRef.current;
        const first = unit.sentences[0];
        const last = unit.sentences[unit.sentences.length - 1];
        const fullText = unit.sentences.map((s) => s.text.trim()).filter(Boolean).join(' ');
        setPlayingAudioScope({ videoId: docId, index: unit.repr.index });
        try {
            await playContextAudio({
                text: fullText,
                videoPath: activeDoc.videoPath,
                startTime: first.adjustedStart ?? first.start,
                endTime: last.adjustedEnd ?? last.end,
                playbackRate: 1,
                waitForEnd: true,
            });
        } catch {
            // 播放失败静默收回播放态
        } finally {
            if (audioEpochRef.current === epoch) {
                setPlayingAudioScope(null);
            }
        }
    }, [activeDoc]);

    return {
        playingAudioScope,
        playSingleUnit,
        stopSingleAudio,
    };
}
