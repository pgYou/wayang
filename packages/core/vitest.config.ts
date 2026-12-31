import path from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: [
      // `@/*` is package-local only; cross-package reads use `@wayang-ai/*`.
      { find: '@', replacement: path.resolve(__dirname, 'src') },
    ],
  },
  test: {
    globals: true,
    include: ['src/**/*.test.ts'],
    // 测试强度纪律（AGENTS.md「测试强度」）：单条用例 / 钩子上限 10s，显式写出，不靠 vitest 默认。
    testTimeout: 10_000,
    hookTimeout: 10_000,
    // CI runner 吃不消时限 worker 数（≤4）；本地维持 vitest 默认。
    maxWorkers: process.env.CI ? 4 : undefined,
  },
});
