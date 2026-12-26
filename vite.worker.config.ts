import { defineConfig } from 'vite';
import path from 'node:path';

/**
 * Electron utilityProcess 重计算子进程打包配置。
 *
 * 与主进程共用 Node 22 目标与原生模块 external 列表，
 * 输出至 `.vite/build/compute-worker.cjs`，由 ComputeWorkerClient 按需拉起。
 */
export default defineConfig({
    build: {
        sourcemap: true,
        target: 'node22',
        rollupOptions: {
            external: [
                'onnxruntime-node',
            ],
            output: {
                strict: false,
            },
        },
    },
    resolve: {
        alias: {
            '@': path.resolve(__dirname, './src'),
        },
    },
});
