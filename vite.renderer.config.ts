import { defineConfig } from 'vite';
import babel from '@rolldown/plugin-babel';
import react, { reactCompilerPreset } from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import path from 'node:path';

import { DESKTOP_CONTENT_SECURITY_POLICY } from './src/common/constants/content-security-policy';

const reactCompilerEnv = process.env.REACT_COMPILER?.toLowerCase();
const enableReactCompiler =
    reactCompilerEnv !== '0' && reactCompilerEnv !== 'false' && reactCompilerEnv !== 'off';

/**
 * 生产构建时给页面注入 CSP。
 *
 * 只在 build 生效（apply: 'build'）：开发模式的页面由 Vite dev server 提供，
 * 热更新需要内联脚本与 websocket 连接，套上生产策略会直接跑不起来。
 */
const contentSecurityPolicy = () => ({
    name: 'dashplayer-content-security-policy',
    apply: 'build' as const,
    transformIndexHtml: () => ({
        tags: [
            {
                tag: 'meta',
                attrs: {
                    'http-equiv': 'Content-Security-Policy',
                    content: DESKTOP_CONTENT_SECURITY_POLICY,
                },
                injectTo: 'head-prepend' as const,
            },
        ],
    }),
});

// https://vitejs.dev/config
export default defineConfig({
    plugins: [
        tailwindcss(),
        contentSecurityPolicy(),
        react(),
        ...(enableReactCompiler ? [babel({ presets: [reactCompilerPreset()] })] : []),
    ],
    resolve: {
        alias: {
            '@': path.resolve(__dirname, './src'),
        },
    },
    build: {
        sourcemap: true,
        rolldownOptions: {
            output: {
                codeSplitting: {
                    minSize: 10_000,
                    // 仅归并首屏静态依赖链（tags: ['$initial']），防止懒加载路由专用的
                    // Astryx 子模块（如 Markdown）或低频图标被顺带并入首屏 preload。
                    groups: [
                        {
                            name: 'vendor-react',
                            test: /[\\/]node_modules[\\/](react|react-dom|react-router|react-router-dom|scheduler)[\\/]/,
                            tags: ['$initial'],
                            priority: 40,
                        },
                        {
                            name: 'vendor-astryx',
                            test: /[\\/]node_modules[\\/](@astryxdesign[\\/]core|@stylexjs[\\/]stylex)[\\/]/,
                            tags: ['$initial'],
                            priority: 30,
                        },
                        {
                            name: 'vendor-icons',
                            test: /[\\/]node_modules[\\/]lucide-react[\\/]/,
                            tags: ['$initial'],
                            priority: 25,
                        },
                        {
                            name: 'vendor-i18n',
                            test: /[\\/]node_modules[\\/](i18next|react-i18next)[\\/]/,
                            tags: ['$initial'],
                            priority: 20,
                        },
                        {
                            name: 'vendor-state',
                            test: /[\\/]node_modules[\\/](zustand|swr)[\\/]/,
                            tags: ['$initial'],
                            priority: 15,
                        },
                    ],
                },
            },
        },
    },
});
