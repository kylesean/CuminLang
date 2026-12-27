import path from 'node:path';

import { buildGithubReleaseCandidateUrls } from '@/backend/utils/githubMirrorUrls';

/**
 * 说话人分离模型的固定安装信息。
 *
 * 两个文件缺一不可：Pyannote 分割模型负责「哪里是语音」，WeSpeaker 声纹
 * 嵌入模型负责「这段是谁」。只有分割模型时无法聚类，只有嵌入模型时无法
 * 切出可比较的语音段。
 */

/** 分割模型（Pyannote segmentation 3.0）安装目录名。 */
export const DIARIZATION_SEGMENTATION_DIRECTORY = 'sherpa-onnx-pyannote-segmentation-3-0';

/** 分割模型文件名；官方归档内同时提供 model.onnx 与 model.int8.onnx，用完整精度版保证聚类稳定性。 */
export const DIARIZATION_SEGMENTATION_FILE = 'model.onnx';

/** 分割模型归档文件名。 */
export const DIARIZATION_SEGMENTATION_ARCHIVE_NAME = 'sherpa-onnx-pyannote-segmentation-3-0.tar.bz2';

/** 分割模型归档的 SHA256（下载后校验，防止镜像或代理被篡改）。 */
export const DIARIZATION_SEGMENTATION_ARCHIVE_SHA256 = '24615ee884c897d9d2ba09bb4d30da6bb1b15e685065962db5b02e76e4996488';

/** 分割模型归档官方下载地址。 */
export const DIARIZATION_SEGMENTATION_DOWNLOAD_URL =
    'https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-segmentation-models/sherpa-onnx-pyannote-segmentation-3-0.tar.bz2';

/** 分割模型有序候选下载地址（官方直链优先，国内加速镜像兜底；下载后强制 SHA-256 校验）。 */
export const DIARIZATION_SEGMENTATION_DOWNLOAD_URLS: readonly string[] = buildGithubReleaseCandidateUrls(
    DIARIZATION_SEGMENTATION_DOWNLOAD_URL,
);

/** 声纹嵌入模型安装目录名（英语 VoxCeleb ResNet34-LM，与分割模型分开放便于各自替换）。 */
export const DIARIZATION_EMBEDDING_DIRECTORY = 'wespeaker-en-voxceleb-resnet34-lm';

/** 声纹嵌入模型文件名。 */
export const DIARIZATION_EMBEDDING_FILE = 'wespeaker_en_voxceleb_resnet34_LM.onnx';

/** 声纹嵌入模型精确字节数，用于完整性校验。 */
export const DIARIZATION_EMBEDDING_BYTES = 26530589;

/** 声纹嵌入模型 SHA256。 */
export const DIARIZATION_EMBEDDING_SHA256 = 'ce2c5db3fb2c438f1d58de35577c951bc27ea0d41ef74968de4a480a1a59e39b';

/** 声纹嵌入模型官方下载地址。 */
export const DIARIZATION_EMBEDDING_DOWNLOAD_URL =
    'https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/wespeaker_en_voxceleb_resnet34_LM.onnx';

/** 声纹嵌入模型有序候选下载地址（官方直链优先，国内加速镜像兜底；下载后强制 SHA-256 校验）。 */
export const DIARIZATION_EMBEDDING_DOWNLOAD_URLS: readonly string[] = buildGithubReleaseCandidateUrls(
    DIARIZATION_EMBEDDING_DOWNLOAD_URL,
);

/** 旧版中文 3D-Speaker 声纹嵌入模型目录名（仅用于存量用户回退兼容与删除清理）。 */
export const LEGACY_DIARIZATION_EMBEDDING_DIRECTORY = '3dspeaker-eres2net-base-16k';

/** 旧版中文 3D-Speaker 声纹嵌入模型文件名。 */
export const LEGACY_DIARIZATION_EMBEDDING_FILE = '3dspeaker_speech_eres2net_base_sv_zh-cn_3dspeaker_16k.onnx';

/** 声纹嵌入模型下载工作目录名（断点续传依赖固定路径）。 */
export const DIARIZATION_EMBEDDING_WORK_DIRECTORY = '.diarization-embedding-download';

/**
 * 解析本地已安装的声纹嵌入模型路径。
 *
 * 优先使用新版英语 VoxCeleb 模型；未安装时回退已安装的旧版 3D-Speaker 模型，
 * 避免升级后存量用户本地模型突然失效。
 */
export function resolveInstalledDiarizationEmbeddingPath(
    modelsRoot: string,
    fileExistsSync: (p: string) => boolean,
): string | null {
    const primaryPath = path.join(modelsRoot, DIARIZATION_EMBEDDING_DIRECTORY, DIARIZATION_EMBEDDING_FILE);
    if (fileExistsSync(primaryPath)) {
        return primaryPath;
    }
    const legacyPath = path.join(modelsRoot, LEGACY_DIARIZATION_EMBEDDING_DIRECTORY, LEGACY_DIARIZATION_EMBEDDING_FILE);
    if (fileExistsSync(legacyPath)) {
        return legacyPath;
    }
    return null;
}
