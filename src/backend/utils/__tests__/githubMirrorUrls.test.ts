import { describe, expect, it } from 'vitest';

import {
    buildGithubReleaseCandidateUrls,
    GITHUB_RELEASE_MIRROR_PREFIXES,
} from '@/backend/utils/githubMirrorUrls';

describe('buildGithubReleaseCandidateUrls', () => {
    it('为 GitHub Release 资产链接生成「官方优先 + 国内镜像」去重保序候选列表', () => {
        const official = 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8.tar.bz2';

        const urls = buildGithubReleaseCandidateUrls(official);

        expect(urls).toEqual([
            official,
            ...GITHUB_RELEASE_MIRROR_PREFIXES.map((prefix) => `${prefix}${official}`),
        ]);
        expect(urls[0]).toBe(official);
        expect(new Set(urls).size).toBe(urls.length);
    });

    it.each([
        ['ModelScope 链接', 'https://www.modelscope.cn/models/unsloth/embeddinggemma-2-GGUF/resolve/master/model.gguf'],
        ['HuggingFace 镜像链接', 'https://hf-mirror.com/ggml-org/parakeet-GGUF/resolve/main/model.bin'],
        ['已包装的加速镜像链接', 'https://gh-proxy.org/https://github.com/ggml-org/llama.cpp/releases/download/b12292/llama.tar.gz'],
        ['非 Release 资产的 GitHub 仓库主页', 'https://github.com/k2-fsa/sherpa-onnx'],
        ['非 HTTPS 的 GitHub 链接', 'http://github.com/k2-fsa/sherpa-onnx/releases/download/v1/model.tar.bz2'],
        ['非法 URL 字符串', 'not-a-valid-url'],
    ])('非 GitHub Release HTTPS 链接原样返回单元素数组：%s', (_label, input) => {
        expect(buildGithubReleaseCandidateUrls(input)).toEqual([input]);
    });
});
