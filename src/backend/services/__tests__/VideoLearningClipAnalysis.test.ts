import { describe, expect, it, vi } from 'vitest';
import VideoLearningClipAnalysis from '@/backend/services/VideoLearningClipAnalysis';
import type { SubtitleVocabularyAnalysisService } from '@/backend/services/SubtitleVocabularyAnalysisService';
import type { SrtSentence } from '@/common/types/SentenceC';

function makeSrt(id: string): SrtSentence {
    return {
        fileHash: `hash-${id}`,
        sentences: [
            {
                index: 0,
                text: `resilient sentence ${id}`,
                startTime: 0,
                endTime: 2,
            },
        ],
    } as unknown as SrtSentence;
}

describe('VideoLearningClipAnalysis LRU 缓存边界', () => {
    it('candidates 缓存上限 32，访问刷新 recency 且超出时淘汰最久未用字幕键', async () => {
        const analyze = vi.fn(async (fileHash: string) => ({
            fileHash,
            vocabularyRevision: 1,
            lineMatches: [[{ original: 'resilient', normalized: 'resilient' }]],
        }));
        const vocabService = {
            analyze,
            getStatus: vi.fn(() => ({ status: 'completed' as const, progress: 100 })),
            isActive: vi.fn(() => false),
            invalidate: vi.fn(),
            cancelActive: vi.fn(),
        } as unknown as SubtitleVocabularyAnalysisService;

        const clipAnalysis = new VideoLearningClipAnalysis(() => vocabService);

        for (let i = 0; i < 32; i++) {
            await clipAnalysis.collectCandidates('/media/v.mp4', `srt-${i}`, makeSrt(String(i)));
        }
        expect(analyze).toHaveBeenCalledTimes(32);

        // 读取 srt-0 刷新 LRU 顺序，使其保留在缓存中。
        expect(clipAnalysis.getCachedCandidates('/media/v.mp4', 'srt-0')).toHaveLength(1);

        // 写入第 33 个字幕键：应淘汰最久未访问的 srt-1，保留 srt-0 与 srt-32。
        await clipAnalysis.collectCandidates('/media/v.mp4', 'srt-32', makeSrt('32'));
        expect(clipAnalysis.getCachedCandidates('/media/v.mp4', 'srt-0')).toHaveLength(1);
        expect(clipAnalysis.getCachedCandidates('/media/v.mp4', 'srt-1')).toBeUndefined();
        expect(clipAnalysis.getCachedCandidates('/media/v.mp4', 'srt-32')).toHaveLength(1);
    });
});
