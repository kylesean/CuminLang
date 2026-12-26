/**
 * 国内常用的 GitHub Release 加速镜像前缀（顺序即回退优先级）。
 *
 * 为什么引入第三方加速镜像仍然安全：
 * 1. 所有通过本工具生成的候选源在下载完成后，均强制经过本地钉死的 SHA-256 校验，
 *    任何镜像或中间代理都无法篡改下载内容（摘要不一致会立即删除文件并拒绝安装）。
 * 2. 配合 `probeReachableDownloadUrl` 并行 HEAD 探测，在海外或代理环境下自动优先命中
 *    官方直链，在直连受限环境下自动择优切换至最快可达镜像。
 */
export const GITHUB_RELEASE_MIRROR_PREFIXES = [
    'https://gh-proxy.org/',
    'https://ghfast.top/',
] as const;

/** 判断链接是否为 GitHub Release 资产直链（`https://github.com/<owner>/<repo>/releases/download/...`）。 */
function isGithubReleaseAssetUrl(rawUrl: string): boolean {
    try {
        const parsed = new URL(rawUrl);
        return parsed.protocol === 'https:'
            && parsed.hostname === 'github.com'
            && /^\/[^/]+\/[^/]+\/releases\/download\/.+/.test(parsed.pathname);
    } catch {
        return false;
    }
}

/**
 * 为 GitHub Release 资产链接生成有序候选下载地址列表（去重保序）。
 *
 * - 对于 `https://github.com/.../releases/download/...` 资产链接：官方直链置首位，
 *   其后依次附加国内 GitHub Release 加速镜像。
 * - 非 GitHub Release 链接（含已代理链接、非 HTTPS 或其他域名）：原样返回单元素数组。
 */
export function buildGithubReleaseCandidateUrls(officialUrl: string): string[] {
    if (!isGithubReleaseAssetUrl(officialUrl)) {
        return [officialUrl];
    }
    const candidates = [
        officialUrl,
        ...GITHUB_RELEASE_MIRROR_PREFIXES.map((prefix) => `${prefix}${officialUrl}`),
    ];
    return Array.from(new Set(candidates));
}
