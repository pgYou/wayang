# #164 release 包屏蔽 reload / Force Reload（方案）

> 分支：`release/desktop/1.2.0` · 日期：2026-12-25 · 状态：方案稿，未改代码

## 现状

- 应用自身无任何菜单代码：主进程 grep `Menu.` / `setApplicationMenu` / `buildFromTemplate` / `before-input-event` 无命中，1.1.1 发布包 `app.asar`（2025-12-23 构建）`strings` 计数同为 0；窗口参数与 webPreferences 均与菜单无关（`apps/desktop/src/main/window-manager.ts:59-85`、`apps/desktop/src/main/security-guard.ts:53-60`）。
- Electron 41.7.1 在 `will-finish-launching` 无条件安装默认菜单（无 isPackaged 条件，源码从二进制提取核实）：`lib/browser/init.ts`（`app.once("will-finish-launching", setDefaultApplicationMenu)`）+ `lib/browser/default-menu.ts`（template = appMenu/fileMenu/editMenu/viewMenu/windowMenu；`menuWasSet` 仅由 `Menu.setApplicationMenu` 置位，见 `lib/browser/api/menu.ts`）。提取自 `node_modules/.pnpm/electron@41.7.1_supports-color@7.2.0/.../Electron Framework.framework`。
- 默认 viewMenu 含 reload（CmdOrCtrl+R）/ forceReload（Shift+CmdOrCtrl+R）（`menu-item-roles.ts`）。因此 release 包 Cmd+R / Shift+Cmd+R 可用（推断，实施前先在 1.1.1 包人工按一次校准）；F5 / F12 Electron 从未绑定。

## 方案

- 仅当 `app.isPackaged`：基于默认菜单构建，删除 role 为 reload / forceReload 的项，其余全部保留（含 editMenu，macOS 复制粘贴依赖它），然后 `Menu.setApplicationMenu`；此后 Electron 默认菜单安装逻辑直接 return。
- 开发态不动（继续默认菜单）。
- 不加 before-input-event 兜底、不加设置开关、不设 devTools:false（均已被维护者否决/收敛）。
- 已知限制（如实）：Cmd+Opt+I 开发者工具从菜单仍可打开（维护者知悉，暂不去除）。

## 改动面

- 新建 `apps/desktop/src/main/packaged-menu.ts`（~15 行）+ `apps/desktop/src/main/application.ts` `start()` 一处调用（~3 行）。

## 验收（打包版手测）

- Cmd+R / Shift+Cmd+R 不再刷新；Cmd+C/V/X、Cmd+W 等其余快捷键正常；F5/F12 本就不绑定。
- 开发态行为不变。

## CHANGELOG 草稿

- 功能迭代：release 包移除 reload / 强制刷新快捷键 (#164)
