/**
 * 内容寻址 ASR 缓存命中记录。
 */
export interface AsrCacheEntry {
    /** 完整 SRT 文本内容。 */
    srtContent: string;
    /** 生成该字幕的识别引擎标识。 */
    engine: string;
}

/**
 * 写入 ASR 缓存的输入参数。
 */
export interface UpsertAsrCacheInput {
    /** 音频内容指纹（含引擎前缀的稳定哈希键）。 */
    audioFingerprint: string;
    /** 识别引擎标识。 */
    engine: string;
    /** 完整 SRT 文本内容。 */
    srtContent: string;
}

/**
 * 内容寻址 ASR 字幕缓存仓储契约。
 */
export default interface AsrCacheRepository {
    /**
     * 按内容指纹查找缓存字幕。
     *
     * @param fingerprint 音频内容指纹。
     * @returns 命中时返回 SRT 内容与引擎；未命中返回 `null`。
     */
    findByFingerprint(fingerprint: string): Promise<AsrCacheEntry | null>;

    /**
     * 按内容指纹写入或更新缓存字幕。
     */
    upsert(entry: UpsertAsrCacheInput): Promise<void>;

    /**
     * 仅保留最近更新的 `maxEntries` 条记录，裁剪更早条目防止表无限增长。
     *
     * @param maxEntries 允许保留的最大条目数。
     * @returns 实际删除的条目数。
     */
    pruneOldest(maxEntries: number): Promise<number>;
}
