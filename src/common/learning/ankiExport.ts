import type { SavedSentenceTag } from '@/common/types/contextStudio';
import type { WordStatus } from '@/common/types/vocabulary';

export interface AnkiExportWord {
    word: string;
    translate?: string | null;
    status?: WordStatus | string;
    context?: string | null;
    note?: string | null;
    videoTitle?: string | null;
    startTime?: number | null;
    endTime?: number | null;
}

export interface AnkiExportSentence {
    text: string;
    textZh?: string | null;
    note?: string | null;
    tag?: SavedSentenceTag | string | null;
    videoTitle?: string | null;
    startTime?: number | null;
    endTime?: number | null;
}

export interface BuildAnkiTsvInput {
    words?: readonly AnkiExportWord[];
    sentences?: readonly AnkiExportSentence[];
}

const ANKI_TSV_HEADERS = [
    '#separator:tab',
    '#html:false',
    '#tags column:4',
] as const;

/**
 * 将单个字段安全转义为单行 TSV 单元格。
 * Anki 在 `#separator:tab` + `#html:false` 下遇到未转义制表符或换行会拆列/拆行。
 */
function sanitizeAnkiField(raw: string | null | undefined): string {
    if (!raw) {
        return '';
    }
    const normalized = raw.replace(/\r\n?/g, '\n').replace(/\t+/g, ' ');
    return normalized
        .split('\n')
        .map((segment) => segment.trim())
        .filter((segment) => segment.length > 0)
        .join(' / ');
}

/**
 * 将标签数组规整为 Anki 合法的空格分隔标签列（单个标签内不允许包含空白字符）。
 */
function formatAnkiTags(tags: readonly (string | null | undefined)[]): string {
    const unique: string[] = [];
    const seen = new Set<string>();
    for (const raw of tags) {
        if (!raw) continue;
        const cleaned = raw
            .trim()
            .replace(/[\s\t\r\n]+/g, '-');
        if (!cleaned || seen.has(cleaned)) continue;
        seen.add(cleaned);
        unique.push(cleaned);
    }
    return unique.join(' ');
}

export function formatAnkiTimecode(seconds: number): string {
    const safe = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
    const hours = Math.floor(safe / 3600);
    const minutes = Math.floor((safe % 3600) / 60);
    const secs = safe % 60;
    const mm = String(minutes).padStart(2, '0');
    const ss = String(secs).padStart(2, '0');
    return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}

function formatSourceMeta(
    videoTitle: string | null | undefined,
    startTime: number | null | undefined,
    endTime: number | null | undefined,
): string {
    const cleanTitle = sanitizeAnkiField(videoTitle);
    const hasStart = typeof startTime === 'number' && Number.isFinite(startTime) && startTime >= 0;
    const hasEnd = typeof endTime === 'number' && Number.isFinite(endTime) && hasStart && endTime > startTime;

    const timecode = hasStart
        ? hasEnd
            ? `[${formatAnkiTimecode(startTime)}-${formatAnkiTimecode(endTime)}]`
            : `[${formatAnkiTimecode(startTime)}]`
        : '';

    if (cleanTitle && timecode) {
        return `${cleanTitle} ${timecode}`;
    }
    return cleanTitle || timecode;
}

/**
 * 将语境工坊的生词与收藏金句构建为可直接导入 Anki 的 UTF-8 TSV 文本。
 *
 * 列顺序：正面 \t 背面 \t 语境笔记与来源时间码 \t 标签
 */
export function buildAnkiTsv({ words = [], sentences = [] }: BuildAnkiTsvInput): string {
    const lines: string[] = [...ANKI_TSV_HEADERS];

    for (const item of words) {
        const front = sanitizeAnkiField(item.word);
        if (!front) continue;
        const back = sanitizeAnkiField(item.translate);
        const contextParts = [
            sanitizeAnkiField(item.context),
            sanitizeAnkiField(item.note),
            formatSourceMeta(item.videoTitle, item.startTime, item.endTime),
        ].filter((part) => part.length > 0);
        const notesColumn = contextParts.join(' | ');
        const tagsColumn = formatAnkiTags([
            'cuminlang',
            'cuminlang::word',
            item.status ? `cuminlang::status::${item.status}` : null,
        ]);
        lines.push([front, back, notesColumn, tagsColumn].join('\t'));
    }

    for (const item of sentences) {
        const front = sanitizeAnkiField(item.text);
        if (!front) continue;
        const back = sanitizeAnkiField(item.textZh);
        const contextParts = [
            sanitizeAnkiField(item.note),
            formatSourceMeta(item.videoTitle, item.startTime, item.endTime),
        ].filter((part) => part.length > 0);
        const notesColumn = contextParts.join(' | ');
        const tagsColumn = formatAnkiTags([
            'cuminlang',
            'cuminlang::sentence',
            item.tag && item.tag !== 'general' ? `cuminlang::tag::${item.tag}` : null,
        ]);
        lines.push([front, back, notesColumn, tagsColumn].join('\t'));
    }

    return `${lines.join('\n')}\n`;
}
