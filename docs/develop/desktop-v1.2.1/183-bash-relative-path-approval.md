# 方案：#183 bash 相对路径写入共享访问目录 / 任务 allowedDirs 误弹审批

- 日期：2026-12-31　分支：`release/desktop/1.2.1`　类型：bug（permission）
- 范围：`permission-rules/bash-capability.ts` 一个文件 + 单测。**core 行为，随桌面包内联生效**，不单独发 core。规模 **S**。
- 状态：定稿（维护者已确认 2026-12-31；相对写命中敏感列表改为询问，接受）。

## 1. 根因

相对路径写命令（工作区 `/w`，`globalAllowedDirs` 含 `/s`）经四步裁决，丢在第三步：

1. 候选扫描（`bash-access.ts:259`）只收绝对 / `~` 拼写，`echo hi > ../s/NOTES.md` 不产生候选。
2. 重定向层（`bash-access.ts:395`）→ `redirectWriteScopeAsk`（`bash-capability.ts:430`）；写类命令由能力闸 write 段（`:349`）取相对操作数。两处都按命令实际 cwd（`cdChain.cwd ?? scope.workspace`，`bash-access.ts:398` / `:484`）`resolvePath` 成绝对路径——**这步是对的**。
3. 包含判断 `insideWorkspace`（`bash-capability.ts:138`，调用点 `:354` / `:438`）只做 `isPathWithin(scope.workspace, abs)`，不进路径策略，`taskAllowedDirs` / `globalAllowedDirs` 一概不认 → `write-scope` ask。

绝对路径走 `decidePath` → `decideAccess`（`policy.ts:487-494`，config-allowed / task-allowed），所以同一文件两种结果。**读方向不受影响**：read 段（`:369`）本就对相对操作数调 `decidePath(…, 'read')`。

## 2. 目标行为

- 相对写目标按命令实际 cwd 解析（不变），解析后走 `decidePath(scope, abs, 'write')`：`allow` → 静默；其余 → 询问，原因不变。
- 解析不了（含 `$(…)` / `$VAR` 的操作数已被 `relativeOperands` 跳过）→ 现状不动，交给上层 dynamic / unknown 询问。

## 3. 改动

`bash-capability.ts`：删 `insideWorkspace`（:137-143）及 `isPathWithin` import；加 `relativeWriteAsk(scope, abs)`：`decidePath(…, 'write')`，`allow` → `undefined`；命中敏感列表 → `toToolDecision(verdict, 'write')`（带 `matchedEntry`，`sensitiveMode: 'deny'` 时原样 deny）；否则沿用 `write-scope` ask 与文案。write 段（`:354`）与 `redirectWriteScopeAsk`（`:438`）改调它；两处 ask **仍不带 `askPaths`**，审批记忆范围不变。

单测（`bash-capability.test.ts`，复用 `scope()` 工厂）：`globalAllowedDirs: [shared]` 下 `echo hi > ../shared/NOTES.md` / `tee` / `cp x ../shared/y` → `allow`；`taskAllowedDirs: [shared]` 一条；`cd sub && echo hi > ../shared/x` → `allow`（钉住按实际 cwd）；回归：`tee ../y` 仍 `write-scope`，`echo hi > .ssh/x` → `sensitive-list`（§4）。

## 4. 不做

- 不放宽 symlink：相对写从纯词法包含判断改为与绝对拼写一致的 realpath 判断（`normalizePath`，`policy.ts:297-311`，对最深存在祖先做 realpath）；ws 内 symlink 指向外部的由静默变询问（更紧），不构成放行面扩大。不碰敏感目录优先级。副作用：相对写命中敏感列表由静默变询问（实测 `echo hi > .ssh/x` 现为 allow），方向从紧，顺带钉住。
- 不把相对路径并入候选扫描（连带改审计方向与 `askPaths`，超出本 issue）。

## 5. 验收

- issue 表格两种写法都静默；`echo hi > ../outside.md` 仍 `write-scope`；`cat ../shared/x` 改前改后都放行。
- `bash-capability` / `permission-rules` / `run-process-access` / `review-099-regressions` 四个测试文件全绿。
