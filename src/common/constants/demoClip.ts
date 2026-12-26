/** 内置示范片段所在的媒体库子目录名。 */
export const DEMO_CLIP_DIR_NAME = 'demo';

/** 内置示范片段的纯本地 PCM WAV 音频文件名。 */
export const DEMO_CLIP_AUDIO_FILENAME = 'cuminlang-demo-intro.wav';

/** 内置示范片段的英文 SRT 字幕文件名。 */
export const DEMO_CLIP_SRT_FILENAME = 'cuminlang-demo-intro.en.srt';

/** 示范音频采样率（16kHz 单声道 16-bit PCM，可直接被浏览器与本地语音链路解析）。 */
export const DEMO_CLIP_SAMPLE_RATE = 16_000;

/** 示范音频默认时长（秒）。 */
export const DEMO_CLIP_DURATION_SECONDS = 20;

export interface DemoClipCue {
    index: number;
    startSec: number;
    endSec: number;
    text: string;
}

/**
 * 5 句自然地道英文学习对话，覆盖点词查词、连读弱读、循环跟读与语境收藏核心流程。
 */
export const DEMO_CLIP_CUES: readonly DemoClipCue[] = [
    {
        index: 1,
        startSec: 0.4,
        endSec: 3.9,
        text: 'Welcome to CuminLang — click any unfamiliar word in this line to look it up instantly.',
    },
    {
        index: 2,
        startSec: 4.3,
        endSec: 8.1,
        text: 'Instead of memorizing isolated flashcards, you pick up phrases right inside real conversations.',
    },
    {
        index: 3,
        startSec: 8.5,
        endSec: 12.3,
        text: 'Notice how native speakers blend "want to" into "wanna" and "kind of" into "kinda" naturally.',
    },
    {
        index: 4,
        startSec: 12.7,
        endSec: 16.4,
        text: 'Try looping this sentence a couple of times, then shadow along to build effortless rhythm and flow.',
    },
    {
        index: 5,
        startSec: 16.8,
        endSec: 19.8,
        text: 'Bookmark expressions that resonate with you, and revisit them anytime in your Context Studio.',
    },
] as const;

function formatSrtTimestamp(seconds: number): string {
    const totalMs = Math.max(0, Math.round(seconds * 1000));
    const hours = Math.floor(totalMs / 3_600_000);
    const minutes = Math.floor((totalMs % 3_600_000) / 60_000);
    const secs = Math.floor((totalMs % 60_000) / 1000);
    const ms = totalMs % 1000;
    const pad2 = (n: number) => String(n).padStart(2, '0');
    const pad3 = (n: number) => String(n).padStart(3, '0');
    return `${pad2(hours)}:${pad2(minutes)}:${pad2(secs)},${pad3(ms)}`;
}

/** 精确时间轴英文 SRT 文本，与 DEMO_CLIP_CUES 一一对应。 */
export const DEMO_CLIP_SRT_CONTENT = `${DEMO_CLIP_CUES.map(
    (cue) => `${cue.index}\n${formatSrtTimestamp(cue.startSec)} --> ${formatSrtTimestamp(cue.endSec)}\n${cue.text}`,
).join('\n\n')}\n`;

/** 每句起点的柔和五声部提示音频率（Hz），让分段切换可听可感知且不刺耳。 */
const CUE_CHIME_FREQUENCIES = [392.0, 440.0, 493.88, 523.25, 587.33] as const;

/**
 * 生成纯本地 16kHz 单声道 16-bit PCM WAV 缓冲区。
 *
 * 无需外部素材或 ffmpeg 即可在 `<audio>`/`<video>` 中真实播放推进，
 * 并在每个示范句起点叠加柔和渐入渐出的分段提示音。
 *
 * @param durationSeconds 音频时长（秒），默认 20 秒。
 */
export function generateDemoWavBuffer(durationSeconds = DEMO_CLIP_DURATION_SECONDS): Buffer {
    const safeDuration = Number.isFinite(durationSeconds) && durationSeconds > 0
        ? durationSeconds
        : DEMO_CLIP_DURATION_SECONDS;
    const sampleRate = DEMO_CLIP_SAMPLE_RATE;
    const numChannels = 1;
    const bitsPerSample = 16;
    const bytesPerSample = bitsPerSample / 8;
    const totalSamples = Math.max(1, Math.round(safeDuration * sampleRate));
    const dataByteLength = totalSamples * numChannels * bytesPerSample;
    const headerSize = 44;
    const buffer = Buffer.alloc(headerSize + dataByteLength);

    // RIFF / WAVE / fmt / data 标准 PCM 头
    buffer.write('RIFF', 0, 'ascii');
    buffer.writeUInt32LE(36 + dataByteLength, 4);
    buffer.write('WAVE', 8, 'ascii');
    buffer.write('fmt ', 12, 'ascii');
    buffer.writeUInt32LE(16, 16);
    buffer.writeUInt16LE(1, 20);
    buffer.writeUInt16LE(numChannels, 22);
    buffer.writeUInt32LE(sampleRate, 24);
    buffer.writeUInt32LE(sampleRate * numChannels * bytesPerSample, 28);
    buffer.writeUInt16LE(numChannels * bytesPerSample, 32);
    buffer.writeUInt16LE(bitsPerSample, 34);
    buffer.write('data', 36, 'ascii');
    buffer.writeUInt32LE(dataByteLength, 40);

    // 在各示范句时间窗口内合成柔和提示音与轻柔基音，保证真实波形推进
    for (let cueIdx = 0; cueIdx < DEMO_CLIP_CUES.length; cueIdx++) {
        const cue = DEMO_CLIP_CUES[cueIdx];
        if (cue.startSec >= safeDuration) {
            break;
        }
        const startSample = Math.max(0, Math.floor(cue.startSec * sampleRate));
        const endSample = Math.min(totalSamples, Math.floor(Math.min(cue.endSec, safeDuration) * sampleRate));
        const baseFreq = CUE_CHIME_FREQUENCIES[cueIdx % CUE_CHIME_FREQUENCIES.length];
        const fifthFreq = baseFreq * 1.5;

        for (let i = startSample; i < endSample; i++) {
            const t = (i - startSample) / sampleRate;
            const remaining = (endSample - i) / sampleRate;
            // 25ms 柔和起音 + 指数衰减，避免爆音
            const attack = Math.min(1, t / 0.025);
            const release = Math.min(1, remaining / 0.08);
            const chimeEnv = Math.exp(-t * 3.8);
            const padEnv = 0.018 * Math.min(1, t / 0.15) * release;
            const sampleFloat = (
                0.14 * chimeEnv * Math.sin(2 * Math.PI * baseFreq * t)
                + 0.05 * chimeEnv * Math.sin(2 * Math.PI * fifthFreq * t)
                + padEnv * Math.sin(2 * Math.PI * (baseFreq * 0.5) * t)
            ) * attack * release;

            const clamped = Math.max(-1, Math.min(1, sampleFloat));
            const pcm = Math.round(clamped * 32767);
            buffer.writeInt16LE(pcm, headerSize + i * bytesPerSample);
        }
    }

    return buffer;
}
