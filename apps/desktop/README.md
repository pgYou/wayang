# @wayang-ai/desktop

Wayang 桌面端（macOS）。Electron 壳：主进程当 RPC 客户端、UtilityProcess 承载无头
server（NDJSON-RPC，与 CLI 同协议只换传输层）；renderer 为 React 19 + Tailwind v4
的 shadcn 风格界面。设计与实现现状见 `docs/develop/desktop-app-design.md`。

## 环境要求

- Node ≥ 20，仓库根执行过 `pnpm install`（workspace：`apps/*`、`packages/*`）；
- 打包只面向 Apple Silicon macOS（arm64 dmg）；本包源码经平台配置模块
  （`src/shared/platform-config.ts`）取路径，未做 Windows / Linux 桌面目标。

## 日常开发

```bash
# 仓库根（首次）
pnpm install && pnpm run build         # cli/core/protocol 产物就绪（MCP 桥源 apps/cli/dist/）

# apps/desktop
pnpm run dev                         # 经 scripts/dev.mjs 启动 electron-vite dev（热更 renderer）
pnpm test                        # vitest 单测
pnpm run lint                        # tsc --noEmit + eslint src/
```

dev 的运行期数据与日志落在仓库根的 `.wayang-desktop/`（已 gitignore），每个 checkout
各一份：`data/`（配置 `config.json`、会话、窗口状态、Chromium 档案）、`logs/`（`main.log`
与 server 日志）、`caches/`。启动壳 `scripts/dev.mjs` 只是把这三个目录经 `WAYANG_DESKTOP_*`
env 交给应用（路径的取值与 Electron 侧的重定向都在平台配置模块 `src/shared/platform-config.ts`），
启动时会把三个位置打印出来。已经设好的同名 env 原样保留；绕过启动壳直接跑
`electron-vite dev` 就是 Electron 默认目录（`~/Library/Application Support/@wayang-ai/desktop`
等）。换 checkout、清空重来都只动这一个目录。

## 构建与分发

```bash
# 仓库根（推荐）：turbo 先构建 cli / core / protocol，再打包
pnpm run desktop:dist                  # build + 依赖 staging + electron-builder（dmg）
pnpm run desktop:dist:dir              # 同上但 --dir：解包 .app（冒烟 / 检视用）

# apps/desktop（上游产物需已就绪，即先在仓库根跑过 pnpm run build）
pnpm run build                         # electron-vite build + MCP 桥复制进 out/main/
pnpm run dist
pnpm run dist:dir
```

产物在 `apps/desktop/release/`（已 gitignore）：`mac-arm64/Wayang.app` 是解包应用，
`Wayang-<version>-arm64.dmg` 是分发物。dmg 构建需要 macOS 宿主（electron-builder 的
vendor `dmgbuild` 是 macOS 二进制）。

发版走 tag：在 main 上打 `desktop-v<version>` 并推送，`.github/workflows/desktop-release.yml`
在 GitHub 的 arm64 macOS runner（`macos-15`）上校验 tag、跑 lint / test、`pnpm run desktop:dist`，
然后建 GitHub Release 并挂上 dmg（说明取自 `CHANGELOG.md` 的对应段落；版本带 prerelease 段的
标为 pre-release）。这个前缀与 npm 发布的 `v*` 互不重叠。手动 `workflow_dispatch` 只构建、
把 dmg 作为 workflow artifact 上传，用来演练。

打包形态要点（设计文档 §2.10）：

- **配置**：`electron-builder.config.ts`（脚本经 `--config` 显式加载；package.json
  不再放 `build` 字段）。目标锁定 arm64 的 dmg；desktop 与 `apps/cli` 的版本必须
  一致（配置加载时检查——发布 tag 以 CLI 版本为准）。
- **签名**：ad-hoc（本仓没有 Developer ID 证书）。`codesign --verify --deep --strict`
  通过，本机可直接运行；Gatekeeper 不认 ad-hoc 签名，别的 Mac 上下载来的 dmg 会被
  拦——对外分发要等证书（Developer ID 签名 + 公证）。
- **asar + 整目录解包**：`asarUnpack: ["out/main/**"]`——utility 入口与 MCP 桥
  以构建哈希 chunk 命名，清单式 unpack 会随哈希漂移静默失效；Electron 41 下
  `utilityProcess.fork` 与「electron 可执行文件 + asar 内路径」两种形态均实测可用，
  整目录解包保留为稳健基线（纯 `node`/外部进程 spawn 仍需物理文件）。
- **运行时 node_modules**：electron-vite 把全部源码内联进 `out/`，唯 ajv 的
  生成代码在运行期 `require("ajv/dist/runtime/*")` / `require("ajv-formats/dist/formats")`，
  因此 `dependencies` 仅声明 ajv / ajv-formats，`scripts/stage-runtime-deps.mjs`
  按解析闭包把它们复制到 `.runtime-node-modules/` 并经 `files` 显式入包
  （electron-builder 对 workspace 提升布局的自动收集不稳定，勿依赖）。
  claude-agent-sdk 驱动随 core 一起内联成 `out/main/chunks/` 下的独立 chunk，
  claude-code worker 在打包版开箱可用（本机仍需装 Claude Code CLI，`cliPath` 指
  向它）；`scripts/check-external-imports.mjs` 在每次 dist 后自检 `out/main`
  不残留任何包内无法解析的裸 import。
- **图标**：`assets/logo/wayang-app-icon.icns`（打包，由 1024 母版
  `wayang-app-icon-1024.png` 而来）与 dev 用的 `wayang-app-icon-dev-1024.png`（同一
  张图加左上角 DEV 缎带）都由 `scripts/gen-app-icon.mjs` 从品牌标
  `wayang-mark-icon.svg` 生成，产物入库、打包不依赖生成器；留边到 Apple 图标网格
  （圆角方块占 824/1024）。macOS 的 Dock 图标取自 app bundle：打包态用 bundle 里的
  icns；dev 跑的是 node_modules 里的 `Electron.app`（bundle 图标是 Electron 的），
  所以启动时经 `app.dock.setIcon()` 显示带缎带的 dev 变体（`src/main/app-icon.ts`，
  仅 dev）——和打包版同时开着时在 Dock 里分得清。
- **单实例**：`src/main/index.ts` 首行 `requestSingleInstanceLock`——第二实例
  直接退出，锁持有方聚焦已有窗口（Application 注册 `second-instance`）。锁在
  userData 里，所以 dev 的数据目录换到仓库内之后，两份 checkout 可以同时跑 dev。
- **应用标识**：appId `ai.wayang.desktop`、productName `Wayang`；打包应用
  userData 为 `~/Library/Application Support/Wayang`（经 extraMetadata 注入
  productName），与 dev 的仓库内目录互不相干。
