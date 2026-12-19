import { resolve } from 'node:path';
import { defineConfig, externalizeDepsPlugin } from 'electron-vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  main: {
    // claude-agent-sdk is a dependency of core (not of desktop) and must NOT
    // be externalized: core is inlined here, so rollup follows its dynamic
    // import of the SDK and emits the driver (sdk.mjs) as its own chunk under
    // out/main/chunks/ — the packaged app resolves it without a node_modules
    // tree. Only the driver ships; cli.js / vendor/ stay out (product
    // decision: the user installs Claude Code locally). A build-time self
    // check (scripts/check-external-imports.mjs) fails dist if out/main ever
    // regresses to bare imports that nothing in the package can resolve.
    plugins: [externalizeDepsPlugin({ exclude: ['@wayang-ai/core', '@wayang-ai/protocol', '@wayang-ai/shared'] })],
    build: {
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/main/index.ts'),
          'utility-entry': resolve(__dirname, 'src/utility/server-host.ts'),
        },
      },
    },
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: {
      rollupOptions: {
        input: { index: resolve(__dirname, 'src/preload/index.ts') },
        output: {
          // Sandboxed renderers (Electron) require a CJS preload.
          format: 'cjs',
          entryFileNames: '[name].js',
        },
      },
    },
  },
  renderer: {
    // 多入口结构（renderer/<window-name>/index.html）：当前唯一主窗口；
    // 未来并列窗口各加一个 rollupOptions.input 条目即可。
    root: 'src/renderer',
    // `@assets` 指向仓库根 assets/（renderer root 之外）——dev server 的
    // 文件白名单显式放开仓库根，不依赖 workspace 探测。
    server: { fs: { allow: [resolve(__dirname, '../..')] } },
    resolve: {
      // npm 把 apps/cli 的 react@18 提升到了根 node_modules，而 desktop 用 react@19；
      // 显式指向本包 node_modules，避免提升到根的依赖（lucide-react 等）解析到 react 18。
      // 已用构建产物验证：renderer 包内只有一份 react@19（无 __SECRET_INTERNALS_ 标识）。
      dedupe: ['react', 'react-dom'],
      alias: [
        { find: /^react(\/.*)?$/, replacement: resolve(__dirname, 'node_modules/react$1') },
        { find: /^react-dom(\/.*)?$/, replacement: resolve(__dirname, 'node_modules/react-dom$1') },
        // 仓库级静态资产（assets/logo 单一来源）：`@assets/...` 解析到仓库根 assets/。
        // 必须排在 `@` 之前（字符串前缀匹配，先到先得）。
        { find: '@assets', replacement: resolve(__dirname, '../../assets') },
        // `@/` 与 tsconfig paths / vitest alias 同源：解析到本包 src/（含 '/' 边界，不误伤 @scope 包）。
        { find: '@', replacement: resolve(__dirname, 'src') },
      ],
    },
    plugins: [react(), tailwindcss()],
    build: {
      rollupOptions: {
        input: {
          'main-window': resolve(__dirname, 'src/renderer/main-window/index.html'),
        },
      },
    },
  },
});
