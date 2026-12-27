import { defineConfig } from 'vitest/config'
import babel from '@rolldown/plugin-babel'
import react, { reactCompilerPreset } from '@vitejs/plugin-react'
import path from 'path'

const reactCompilerEnv = process.env.REACT_COMPILER?.toLowerCase()
const enableReactCompiler =
  reactCompilerEnv !== '0' && reactCompilerEnv !== 'false' && reactCompilerEnv !== 'off'

export default defineConfig({
  plugins: [
    react(),
    ...(enableReactCompiler
      ? [
          babel({
            // 仅编译前端代码：后端使用 Inversify 装饰器语法且不含 React 组件，限定到 src/frontend 可避免 Babel 解析报错并省去后端测试的无效转译。
            include: /[/\\]src[/\\]frontend[/\\].*\.(?:[jt]sx?)(?:$|\?)/,
            presets: [reactCompilerPreset()],
          }),
        ]
      : []),
  ],
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    include: ['src/**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}'],
    exclude: ['node_modules', 'dist', '.idea', '.git', '.cache'],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.{ts,tsx}'],
      exclude: [
        // 测试与脚手架本身不计入
        'src/**/*.{test,spec}.*',
        'src/test/**',
        'src/mobile/**',
        // 类型与纯常量声明
        'src/**/*.d.ts',
      ],
      // 覆盖率基线（2026-11 实测：lines 62.20% / stmts 61.31% / funcs 57.26% / branches 53.07%，
      // 各留 3–4 个点余量防环境或常规增量抖动）。只防倒退，不虚高卡死常规改动。
      thresholds: {
        lines: 58,
        statements: 57,
        functions: 53,
        branches: 49,
        // 控制器层（薄壳 + IPC 边界）单独设防倒退底线。
        // 2026-11 实测：lines ~66% / stmts ~54% / funcs ~24%（routeContract 覆盖注册链路、
        // registerRoute 测试覆盖校验与日志语义）。
        'src/backend/controllers/**': {
          lines: 60,
          statements: 48,
          functions: 22,
        },
      },
    },
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
})
