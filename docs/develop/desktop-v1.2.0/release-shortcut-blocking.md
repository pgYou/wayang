# #164 Spike：release 包开发者快捷键（F12 / F5 / Cmd+R）— 根因与「显式屏蔽」方案

> 分支：`release/desktop/1.2.0`（HEAD `138a5a4`）· 日期：2026-12-25 · 状态：方案稿，未改代码
> 方向已按维护者澄清反转：**目标是让 release 包「确定」屏蔽开发者快捷键**，开发态保留；不是恢复刷新。

## 0. 结论摘要（TL;DR）

1. **源码里没有任何快捷键/菜单代码**（主进程与已发布的 `app.asar` 均验证无命中），当前行为完全由 Electron 内置默认菜单决定。
2. **「打包态没有默认菜单」这一假设不成立**：Electron 41.7.1 的 `lib/browser/default-menu.ts` 在 `will-finish-launching` 时**无条件**安装默认菜单，不区分 `isPackaged`；唯一跳过条件是应用自己先调用了 `Menu.setApplicationMenu`。
3. 因此现状（推断，见 §2）：
   - **F5 / F12**：在 dev 和 release 都无效——Electron 从未绑定这两个键（Chrome 的 F5/F12 是浏览器层快捷键，Electron 不继承）。这不是「屏蔽成功」，而是本来就没有。
   - **Cmd+R / Shift+Cmd+R / Cmd+Opt+I**：在 1.1.1 release 包里**大概率仍然可用**（默认菜单 View → Reload / Toggle Developer Tools）。维护者「现状恰好已不生效」的判断只对 F5/F12 成立。
4. 推荐方案（S）：release 态显式设置一个**不含 reload / toggleDevTools roles** 的最小应用菜单 + `before-input-event` 兜底拦截；不加设置开关。这会是**用户可感知**的变化（Cmd+R 失效、View 菜单项变化），建议写 CHANGELOG。

## 1. 诉求与验收（按维护者澄清后）

| 项 | 要求 |
|---|---|
| 产品决策 | release 包**必须**没有 F12 / F5 / Cmd+R 等开发者快捷键（刷新与 DevTools 都算开发者功能） |
| 显式性 | 由**我们自己的代码**保证，不依赖 Electron 隐式默认行为（默认菜单将来可能变） |
| 开发态 | 非 `app.isPackaged` 下保留 Electron 默认菜单（Cmd+R 刷新、Cmd+Opt+I DevTools），方便调试 |
| 开关 | 屏蔽是产品决策 → **不建议**提供开关（见 §3.4） |
| 验收 | 打包版：Cmd+R / Shift+Cmd+R / Cmd+Opt+I / F5 / F12 / Ctrl+Shift+I 均无效；复制粘贴/撤销/缩放/退出等常规快捷键不受影响；dev 态行为不变 |

## 2. 根因 / 现状机制（验证 ✅ / 推断 🔶）

### 2.1 应用侧（✅ 验证）

| 证据 | 位置 | 结论 |
|---|---|---|
| `new BrowserWindow({...})` 无 `autoHideMenuBar`、无 `type`、无菜单相关参数；`titleBarStyle: 'hidden'`（macOS 仍保留系统应用菜单栏，🔶 推断不影响菜单） | `apps/desktop/src/main/window-manager.ts:59-85` | 窗口参数不是原因 |
| `hardenedWebPreferences` 仅 `preload / contextIsolation / nodeIntegration:false / sandbox:true`，**无 `devTools: false`** | `apps/desktop/src/main/security-guard.ts:53-60` | DevTools 未被禁用 |
| 主进程 grep `Menu.` / `setApplicationMenu` / `setMenu(` / `buildFromTemplate` / `before-input-event` / `toggleDevTools` / `openDevTools` / `isPackaged`（仅 `app-icon.ts:39` 一处，与按键无关） | `apps/desktop/src/main/`（排除 `__tests__`） | 应用从未设置/移除菜单，也从未拦截按键 |
| 已安装 release 包 `/Applications/Wayang.app`（1.1.1，内含 Electron Framework 41.7.1）的 `Contents/Resources/app.asar` 用 `strings` 计数：`setApplicationMenu` / `setMenu` / `buildFromTemplate` / `before-input-event` / `toggleDevTools` / `openDevTools` / `devTools` / `autoHideMenuBar` **全部为 0** | 本机已发布产物（2025-12-23 构建） | 发布包主进程同样没有菜单/按键代码 |
| 渲染进程 grep `\bF5\b\|\bF12\b` 无命中；`keydown` 命中文件均为 Escape/滚动/tooltip 逻辑 | `apps/desktop/src/renderer` | 渲染层也没有处理或拦截这两个键 |
| `app.whenReady().then(() => void this.start())`；`start()` 内装配 `SecurityGuard` / `WindowManager` 并创建窗口 | `apps/desktop/src/main/application.ts:118`, `:181-186` | 可插入显式菜单的位置（§3.1） |

### 2.2 Electron 侧（✅ 验证，直接来自本机 Electron 41.7.1 二进制内嵌的 `lib/browser/*.ts` 编译产物）

从 `node_modules/.pnpm/electron@41.7.1_supports-color@7.2.0/node_modules/electron/dist/Electron.app/Contents/Frameworks/Electron Framework.framework/Electron Framework` 提取：

- `lib/browser/init.ts`：`app.once("will-finish-launching", setDefaultApplicationMenu)` —— 默认菜单在 `ready` 之前安装，dev / 打包态**同一代码路径**。
- `lib/browser/default-menu.ts`：
  ```js
  setDefaultApplicationMenu = () => { if (menuWasSet) return;
    const template = [...(darwin ? [{role:"appMenu"}] : []), {role:"fileMenu"}, {role:"editMenu"}, {role:"viewMenu"}, {role:"windowMenu"}];
    Menu.setApplicationMenu(Menu.buildFromTemplate(template)); }
  ```
  **无 `isPackaged` / `NODE_ENV` 条件**；`menuWasSet` 仅由 `Menu.setApplicationMenu()` 置位（`lib/browser/api/menu.ts`：`a.setApplicationMenu=function(e){...; setApplicationMenuWasSet(); ...}`）。
- `viewMenu` role 的 accelerator（`menu-item-roles.ts`）：`reload: CmdOrCtrl+R`、`forceReload: Shift+CmdOrCtrl+R`、`toggleDevTools: Alt+Command+I`（mac）/ `Ctrl+Shift+I`（Win/Linux）、`resetZoom / zoomIn / zoomOut`、`togglefullscreen: Control+Command+F`（mac）/ `F11`。**没有 F5 / F12。**

### 2.3 现状判定

| 快捷键 | dev（`electron .`） | release 1.1.1 包 | 依据 |
|---|---|---|---|
| Cmd+R 刷新 | 可用 | **🔶 推断可用** | ✅ 默认菜单无条件安装 + ✅ 发布包无菜单代码；未做真机按键验证（原因见 §5） |
| Shift+Cmd+R 强刷 | 可用 | 🔶 推断可用 | 同上 |
| Cmd+Opt+I DevTools | 可用 | **🔶 推断可用** | 同上；且 `webPreferences.devTools` 未关闭 |
| F5 / F12 | 无效 | 无效 | ✅ Electron 任何平台都未绑定；🔶 Chromium-in-Electron 不实现 Chrome 的 F5/F12 浏览器级快捷键 |
| Ctrl+Shift+I（mac 上） | 无效 | 无效 | ✅ mac 上 toggleDevTools 绑定的是 Alt+Command+I，不是 Ctrl+Shift+I |

**结论**：维护者所说的「现状已屏蔽」只对 F5/F12 成立；Cmd+R / Cmd+Opt+I 在 release 包中并未被屏蔽。本次修复后 release 行为**会**变化，属于用户可感知改动。

> 备注：`application.ts:225` 注释提到「refresh (Cmd+R)」依赖 `did-finish-load` 重放（§2.7）。该重放对首次加载同样生效，去掉 Cmd+R 不影响正常启动收敛。

## 3. 方案（把屏蔽显式化）

### 3.1 【推荐·主】显式最小应用菜单（去掉 reload / toggleDevTools roles）

- 位置：新建 `apps/desktop/src/main/packaged-menu.ts`（~30 行），在 `application.ts start()` 创建窗口前调用：
  ```ts
  import { app, Menu } from 'electron';
  /** Release 包的显式应用菜单：不含 reload / forceReload / toggleDevTools（#164）。 */
  export function buildPackagedMenuTemplate(): Electron.MenuItemConstructorOptions[] {
    return [
      ...(process.platform === 'darwin' ? [{ role: 'appMenu' as const }] : []),
      { role: 'fileMenu' }, { role: 'editMenu' },
      { label: 'View', submenu: [{ role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }] },
      { role: 'windowMenu' },
    ];
  }
  export function installPackagedMenu(): void {
    if (!app.isPackaged || Menu.getApplicationMenu()) return;
    Menu.setApplicationMenu(Menu.buildFromTemplate(buildPackagedMenuTemplate()));
  }
  ```
- 原理：我们调用 `setApplicationMenu` 后，Electron 的 `setDefaultApplicationMenu` 直接 return（§2.2），于是 **Cmd+R / Shift+Cmd+R / Cmd+Opt+I 的 accelerator 根本不存在**——这是 macOS 上唯一可靠的屏蔽方式，因为菜单 key-equivalent 由 NSMenu 在事件到达 `webContents` **之前**处理，`before-input-event` 看不到 Cmd+R。
- **必须保留 `editMenu`**：macOS 上输入框的 Cmd+C/V/X/A/Z 依赖 editMenu role 的 accelerator，去掉会导致无法复制粘贴。`appMenu` 保留 Cmd+Q / Hide / About；`windowMenu` 保留 Cmd+W / Cmd+M。
- 开关量用 `app.isPackaged`（产品事实），**不要**用 `ELECTRON_RENDERER_URL`（打包产物也可能带该变量启动）。dev 态不调用 → Electron 默认菜单原样保留。

### 3.2 【推荐·兜底】`before-input-event` 拦截开发者快捷键

- 位置：`SecurityGuard.install(window)`（`security-guard.ts:63`）内追加（需 `import { app }`）：
  ```ts
  if (app.isPackaged) {
    contents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown' && input.type !== 'keyUp') return;
      if (isDevShortcut(input)) event.preventDefault();
    });
  }
  ```
  `isDevShortcut`：`F5`、`F12`、`Cmd/Ctrl+R`（含 Shift）、`Alt+Cmd+I`、`Ctrl+Shift+I/J/C`、`Alt+Cmd+U`。**不**拦 `Control+Command+F`（全屏是产品功能）。
- 作用：把「release 屏蔽开发者按键」写进我们自己的代码（显式性）；覆盖将来若有人加回菜单、或非 macOS 平台的 accelerator 路径；成本 ~12 行。
- 局限（如实）：在 macOS 上对 Cmd+R 单独无效（被 NSMenu 先吃掉）；必须与 3.1 搭配。

### 3.3 【可选·最强】`devTools: !app.isPackaged`

- 位置：`security-guard.ts:53-60 hardenedWebPreferences`。
- 效果：release 包彻底禁用 DevTools（含 `openDevTools()` 程序调用），比菜单屏蔽更强。
- 代价：支持/排查时**再也无法**让用户打开控制台看报错；与 1.2.0 线「保留排查手段」的倾向冲突 → **不建议**进本次范围，留给维护者决策。

### 3.4 设置开关：不建议

- 屏蔽是产品决策，加开关 = 增加设置项 + IPC + 状态存储（M），收益低；CLAUDE.md 要求最简。
- 若将来确有需求，最省的逃生口是环境变量（如 `WAYANG_DEV_SHORTCUTS=1` 跳过 3.1/3.2），不进 1.2.0。

### 3.5 权衡一览

| 方案 | 屏蔽 Cmd+R（mac） | 屏蔽 DevTools 快捷键 | 显式性 | 改动面 | 副作用 |
|---|---|---|---|---|---|
| A 显式最小菜单（3.1） | ✅ | ✅（accelerator 不存在） | 高 | S（新文件 ~30 行 + 3 行调用） | View 菜单少了 Reload / Toggle DevTools 两项（可见） |
| B before-input-event（3.2） | ❌ 单独不够 | ✅ 非菜单路径 | 高 | S（~12 行） | 无 |
| C devTools:false（3.3） | ❌ 不影响刷新 | ✅ 彻底 | 高 | S（1 行） | 无法远程排查；不可逆（release） |
| **A+B（推荐）** | ✅ | ✅ | 高 | **S** | 见 A |

## 4. 改动面

| 文件 | 改动 | 规模 |
|---|---|---|
| `apps/desktop/src/main/packaged-menu.ts`（新） | `buildPackagedMenuTemplate()`（纯函数）+ `installPackagedMenu()` | ~30 行 |
| `apps/desktop/src/main/application.ts` | `start()` 内、`windows.create()` 前调用 `installPackagedMenu()` | +2~3 行 |
| `apps/desktop/src/main/security-guard.ts` | `install()` 内加 `before-input-event` 守卫 + `isDevShortcut()`；`import { app }` | ~+15 行 |
| 测试（**需维护者确认是否加**，CLAUDE.md：先问） | `security-guard.test.ts`（现 8 例）+1~2 例：打包态 keyDown F5/Cmd+R → `preventDefault`、普通按键放行、非打包态不挂监听；可选 `packaging.test.ts` +1 例：release 菜单模板不含 `reload`/`toggleDevTools` role 且含 `editMenu` | +~40 行 |

不涉及：渲染进程、preload、IPC、`electron-builder.config.ts`、`security-guard` 其它守卫。

## 5. 本次 Spike 的实测情况（如实）

- ✅ 已做：读 issue；源码 grep；从 Electron 41.7.1 二进制提取 `default-menu.ts` / `init.ts` / `menu-item-roles.ts` 编译产物；对已安装 1.1.1 release 包的 `app.asar` 做字符串计数。
- ❌ 未做：真机按键验证。原因：本机 `osascript` 无「辅助访问」权限（`System Events` 报 `-1719`），无法读取运行中 Wayang 的菜单栏也无法注入 Cmd+R / Cmd+Opt+I；`dist:dir` 临时打包同样无法观测，且与主仓共享 `node_modules` 会写入 turbo 缓存（违背主仓只读），故未建 worktree。
- 🔶 因此 §2.3 中「release 包 Cmd+R / Cmd+Opt+I 当前可用」是基于源码与产物的推断，建议实施前先按 §6 第 0 步用现成的 1.1.1 包花 1 分钟人工确认（若实测 Cmd+R 已无效，说明存在未发现的机制，需回查）。

## 6. 测试计划（打包版手动验收）

前置：`pnpm desktop:dist:dir` 产出 `apps/desktop/release/mac-arm64/Wayang.app`（或安装 dmg）。

**第 0 步（基线，可选但推荐）**：先在当前 1.1.1 包上按 Cmd+R / Cmd+Opt+I，确认它们**是否**有效，以校准 §2.3 的推断。

**release 包（必须全部通过）**
1. 聚焦窗口，输入框里打几个字（不发送）→ 按 **Cmd+R**：输入内容仍在、页面无重载闪烁（可同时观察 Dock/标题不抖动）。
2. **Shift+Cmd+R**：同上无反应。
3. **Cmd+Opt+I**：不出现 Developer Tools 窗口（Mission Control / `Cmd+\`` 窗口切换列表中无新窗口）。
4. **F12**、**F5**、**Ctrl+Shift+I**：均无反应。
5. 菜单栏 **View**：只有 Zoom In / Zoom Out / Reset Zoom（及可能的全屏项），**没有** Reload / Force Reload / Toggle Developer Tools。
6. 回归——常规快捷键仍可用：输入框 **Cmd+C / Cmd+V / Cmd+X / Cmd+A / Cmd+Z**；**Cmd+Q** 退出；**Cmd+W** 关窗；**Cmd+M** 最小化；**Cmd+0 / Cmd++ / Cmd+-** 缩放；**Ctrl+Cmd+F** 全屏切换；外链仍交给系统浏览器（`security-guard.ts:69-74` 行为不变）。
7. 应用启动、刷新重放（§2.7）、自动更新流程不受影响（冷启动后状态正常到达）。

**dev 态（回归，必须不变）**
8. `pnpm desktop:dev` 下 **Cmd+R** 仍刷新、**Cmd+Opt+I** 仍能打开 DevTools；View 菜单仍为 Electron 默认。

**自动化（若维护者同意加测试）**
9. 单测覆盖失败路径：打包态 F5 / Cmd+R / F12 的 keyDown 被阻止；`Cmd+C`、字母键放行；`app.isPackaged=false` 时未注册 `before-input-event` 监听。

## 7. 建议 CHANGELOG 条目草稿

**建议：值得写。** 虽然目标是「显式化」，但按 §2.3 推断，1.1.1 → 1.2.0 用户会实际失去 Cmd+R / Cmd+Opt+I，且 View 菜单项可见变化——属于用户可感知的行为变化，不写会让人误以为是 bug。归类建议 `Security` 或 `Changed`。

```md
### Security
- release 包现在由应用自身显式移除 Reload（⌘R / ⇧⌘R）、Toggle Developer Tools（⌥⌘I）等开发者快捷键与对应菜单项，并在主进程拦截 F5 / F12 等按键，不再依赖 Electron 的默认菜单行为；复制粘贴、缩放、全屏等常规快捷键不受影响。开发模式行为不变。（#164）
```

若第 0 步实测证明 Cmd+R 在 1.1.1 中**已经**无效，则改为更轻的措辞（"内部加固，无用户可感知变化"），或并入 `Internal` 类目而不单列。

---
*产物：仅本文件。未建 worktree、未打包、未改动仓库文件。*
