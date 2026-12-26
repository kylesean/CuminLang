import fs from 'fs';
import path from 'path';
import { injectable } from 'inversify';
import { getMainLogger } from '@/backend/infrastructure/logger';
import { startCancelableCliProcess } from '@/backend/infrastructure/media/runCancelableCliProcess';
import { CancelByUserError } from '@/backend/utils/errors/errors';
import { OutputTail } from '@/backend/utils/output-tail';
import { getRuntimeResourcePath } from '@/backend/utils/runtimeEnv';
import type YtDlpGateway from '@/backend/services/gateways/ytdlp/YtDlpGateway';
import type {
    YtDlpDownloadRequest,
    YtDlpDownloadResult,
    YtDlpRunningTask,
} from '@/backend/services/gateways/ytdlp/YtDlpGateway';

/**
 * yt-dlp 单次下载允许的行内进度正则：`[download]  45.2% of ...`。
 */
const PROGRESS_LINE_PATTERN = /\[download\]\s+(\d+(?:\.\d+)?)%/;

/**
 * 媒体扩展名集合；视频模式合并输出固定为 mp4，音频模式常见 m4a/opus/webm/mp3/aac。
 */
const VIDEO_EXTENSIONS = ['.mp4', '.mkv', '.webm'];
const AUDIO_EXTENSIONS = ['.m4a', '.opus', '.webm', '.mp3', '.aac'];
const MEDIA_EXTENSIONS = [...new Set([...VIDEO_EXTENSIONS, ...AUDIO_EXTENSIONS])];

/**
 * yt-dlp 分轨中间产物正则：合并前的单流文件（如 `Title [id].f137.mp4`、`Title [id].f140.m4a`）。
 * 成功合并后 yt-dlp 会自动清理；仅当流下载失败或用户取消时才会残留，
 * 此类文件不能当作最终成品。
 */
const INTERMEDIATE_MEDIA_PATTERN = /\.f\d+\.(mp4|mkv|webm|m4a|opus|mp3|aac)$/i;

/**
 * 基于 child_process 的 yt-dlp 网关实现。
 *
 * 与 FfmpegProcessRunner 同一范式：spawn + 逐行解析 stdout 进度 +
 * OutputTail 保留 stderr 尾部 + SIGTERM→SIGKILL 优雅取消。
 * 产物文件路径优先取 `--print after_move:filepath` 的输出，
 * 并在结束时回扫输出目录兜底（字幕文件不保证逐个打印）。
 */
@injectable()
export class YtDlpProcessGatewayImpl implements YtDlpGateway {
    private readonly logger = getMainLogger('YtDlpProcessGatewayImpl');


    /**
     * 启动一个可取消的 yt-dlp 下载任务。
     *
     * 参数约定：
     * - 单视频（--no-playlist），优先 mp4 容器，合成交给项目自带的 ffmpeg；
     * - 只抓英语字幕（官方或自动），统一转成 srt；
     * - 代理通过进程环境变量继承（HTTP(S)_PROXY 已由 ProxyService 写入）。
     */
    public download(request: YtDlpDownloadRequest): YtDlpRunningTask {
        const stderrTail = new OutputTail();

        // 下载落盘的二进制可能丢失执行位，启动前显式补齐（Windows 上为无害操作）。
        if (process.platform !== 'win32') {
            fs.chmodSync(request.ytDlpBinaryPath, 0o755);
        }

        const isAudioOnly = request.mode === 'audio';
        const formatArgs = isAudioOnly
            ? ['-f', 'ba[ext=m4a]/ba']
            : ['-f', 'bv*[ext=mp4]+ba[ext=m4a]/b[ext=mp4]/b', '--merge-output-format', 'mp4'];

        const args = [
            '--no-playlist',
            ...formatArgs,
            '--write-subs', '--write-auto-subs',
            // 只取英语轨：YouTube 的 zh-Hans 绝大多数是「英语自动字幕 → 机翻」的产物，
            // 断句与用词都不如本项目自己的翻译管线；多抓一轨只会多占带宽、多一次 429 限流机会。
            '--sub-langs', 'en,en-orig',
            '--convert-subs', 'srt',
            // 断点续传与容错重试：长视频弱网/分片抖动时自动续传而非整片重来。
            '--continue',
            '--retries', '10',
            '--fragment-retries', '10',
            // HTTP 429 限流需要退避重试；字幕逐轨下载之间再加间隔。
            '--retry-sleep', 'http:4',
            '--sleep-subtitles', '1',
            // 合并与字幕转格式依赖 ffmpeg，指向项目运行时 lib 目录（内含 ffmpeg/ffprobe）。
            '--ffmpeg-location', getRuntimeResourcePath('lib'),
            '--newline', '--progress',
            '--print', 'after_move:filepath', '--no-simulate',
            // 字幕轨被限流（429）时不能拖死整个任务：跳过该轨继续下载视频，
            // 视频落盘后由“视频为主”语义兜底，缺字幕在结果里如实呈现。
            '--ignore-errors',
            // 先试 android 客户端（部分 IP 下可绕过人机验证，LingoTube 即此路线），失败退回默认客户端。
            '--extractor-args', 'youtube:player_client=android,default',
            ...(request.cookiesFilePath ? ['--cookies', request.cookiesFilePath] : []),
            '-P', request.outputDir,
            // 标题截断到 80 字节，避免超长文件名触碰到文件系统上限。
            '-o', '%(title).80B [%(id)s].%(ext)s',
            '--',
            request.url,
        ];

        const producedPaths: string[] = [];
        let stdoutRemainder = '';

        const consumeStdoutLine = (line: string): void => {
            if (!line) return;
            const progress = this.tryParseProgress(line);
            if (progress !== null) {
                request.onProgress?.(progress, line);
                return;
            }
            // 非方括号日志、非进度行即 `--print` 输出的产物绝对路径。
            const trimmed = line.trim();
            if (trimmed && !trimmed.startsWith('[') && !trimmed.includes('%')) {
                producedPaths.push(trimmed);
            }
        };

        return startCancelableCliProcess<YtDlpDownloadResult>(
            {
                executablePath: request.ytDlpBinaryPath,
                args,
                env: { ...process.env },
                onStdoutChunk: (text) => {
                    const combined = stdoutRemainder + text;
                    const lines = combined.split(/\r?\n/);
                    stdoutRemainder = lines.pop() ?? '';
                    for (const line of lines) {
                        consumeStdoutLine(line);
                    }
                },
                onStderrChunk: (text) => {
                    stderrTail.push(text);
                },
            },
            ({ code, durationMs, cancelled }, resolve, reject) => {
                // 取消优先判定：无论退出码是否碰巧为 0，只要用户已请求取消，就绝不能把部分产物当成功提交。
                if (cancelled) {
                    reject(new CancelByUserError(`yt-dlp 已取消（退出码 ${code}）`));
                    return;
                }
                if (stdoutRemainder) {
                    consumeStdoutLine(stdoutRemainder);
                    stdoutRemainder = '';
                }
                // 媒体为主、字幕尽力：字幕下载失败等可恢复情形会让 yt-dlp 以非零码退出，
                // 但完整音视频已落盘时仍按成功处理，由上层在结果里体现“无字幕”。
                if (code === 0 || this.hasCompletedMedia(request.outputDir)) {
                    if (code !== 0) {
                        this.logger.warn('yt-dlp exited nonzero but media completed; treating as success', {
                            exitCode: code,
                            stderrTail: stderrTail.logTail(),
                        });
                    }
                    resolve(this.collectResult(request.outputDir, producedPaths, durationMs));
                    return;
                }
                reject(new Error(
                    `yt-dlp 下载失败（退出码 ${code}，耗时 ${(durationMs / 1000).toFixed(1)}s）：`
                    + stderrTail.logTail().join(' '),
                ));
            },
        );
    }

    /**
     * 判断输出目录里是否已有完整落盘的视频或音频文件。
     *
     * 只认音视频扩展名且大小大于零的普通文件；`.part` 半成品扩展名不同，天然排除；
     * 分轨中间产物（`.fNNN.*`）不算完成，避免合并失败时把单流半成品当成品。
     *
     * @param outputDir 输出目录。
     * @returns 存在完整媒体文件时返回 `true`。
     */
    private hasCompletedMedia(outputDir: string): boolean {
        try {
            for (const name of fs.readdirSync(outputDir)) {
                if (INTERMEDIATE_MEDIA_PATTERN.test(name)) {
                    continue;
                }
                if (!MEDIA_EXTENSIONS.some((ext) => name.toLowerCase().endsWith(ext))) {
                    continue;
                }
                const stat = fs.statSync(path.join(outputDir, name));
                if (stat.isFile() && stat.size > 0) {
                    return true;
                }
            }
        } catch {
            return false;
        }
        return false;
    }

    /**
     * 汇总本次下载产物：媒体取首个音视频容器路径（stdout 未打印时回扫输出目录），
     * 字幕取输出目录下全部 srt（与媒体同基名）。
     */
    private collectResult(outputDir: string, producedPaths: string[], durationMs: number): YtDlpDownloadResult {
        const existed = new Set(producedPaths);
        try {
            for (const name of fs.readdirSync(outputDir)) {
                existed.add(path.join(outputDir, name));
            }
        } catch {
            // 输出目录不可读时只信任 stdout 收集结果，后续定位不到媒体会显式报错。
        }
        // 排除分轨中间产物：失败/取消残留的 `.fNNN.*` 不能被选成成品媒体。
        const all = [...existed].filter((p) => !INTERMEDIATE_MEDIA_PATTERN.test(p));
        const videoPath = all.find((p) => MEDIA_EXTENSIONS.some((ext) => p.toLowerCase().endsWith(ext)));
        if (!videoPath) {
            throw new Error(`yt-dlp 结束但未找到媒体产物（耗时 ${(durationMs / 1000).toFixed(1)}s），输出目录：${outputDir}`);
        }
        const videoBaseName = path.basename(videoPath, path.extname(videoPath));
        const srtPaths = all.filter((p) => {
            if (!p.toLowerCase().endsWith('.srt')) return false;
            return path.basename(p).startsWith(videoBaseName);
        });
        return { videoPath, srtPaths };
    }

    /**
     * 从 stdout 行解析下载百分比；非进度行返回 null。
     */
    private tryParseProgress(line: string): number | null {
        const match = PROGRESS_LINE_PATTERN.exec(line);
        if (!match) return null;
        const percent = parseFloat(match[1]);
        return Number.isFinite(percent) ? percent : null;
    }
}
