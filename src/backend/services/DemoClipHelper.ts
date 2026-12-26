import path from 'path';
import type FileSystemGateway from '@/backend/services/gateways/storage/FileSystemGateway';
import {
    DEMO_CLIP_AUDIO_FILENAME,
    DEMO_CLIP_DIR_NAME,
    DEMO_CLIP_SRT_CONTENT,
    DEMO_CLIP_SRT_FILENAME,
    generateDemoWavBuffer,
} from '@/common/constants/demoClip';

export interface EnsureDemoClipFilesParams {
    /** 媒体库根目录（由 StorageDirectoryProvider 提供）。 */
    mediaRoot: string;
    /** 文件系统访问入口。 */
    fileSystemGateway: Pick<
        FileSystemGateway,
        'ensureDirectory' | 'fileExists' | 'writeBinaryFile' | 'writeTextFile'
    >;
}

export interface DemoClipFilesResult {
    demoDir: string;
    videoPath: string;
    srtPath: string;
    createdAudio: boolean;
    createdSrt: boolean;
}

/**
 * 幂等确保内置示范片段（纯本地 WAV 音频 + 英文 SRT 字幕）落盘至 `<mediaRoot>/demo/`。
 *
 * 已存在的文件直接复用、不重复覆写，保证离线 0 秒可用且不干扰用户可能手动编辑的字幕。
 */
export async function ensureDemoClipFiles({
    mediaRoot,
    fileSystemGateway,
}: EnsureDemoClipFilesParams): Promise<DemoClipFilesResult> {
    const demoDir = path.join(mediaRoot, DEMO_CLIP_DIR_NAME);
    const videoPath = path.join(demoDir, DEMO_CLIP_AUDIO_FILENAME);
    const srtPath = path.join(demoDir, DEMO_CLIP_SRT_FILENAME);

    await fileSystemGateway.ensureDirectory(demoDir);

    let createdAudio = false;
    if (!await fileSystemGateway.fileExists(videoPath)) {
        await fileSystemGateway.writeBinaryFile(videoPath, generateDemoWavBuffer());
        createdAudio = true;
    }

    let createdSrt = false;
    if (!await fileSystemGateway.fileExists(srtPath)) {
        await fileSystemGateway.writeTextFile(srtPath, DEMO_CLIP_SRT_CONTENT);
        createdSrt = true;
    }

    return {
        demoDir,
        videoPath,
        srtPath,
        createdAudio,
        createdSrt,
    };
}
