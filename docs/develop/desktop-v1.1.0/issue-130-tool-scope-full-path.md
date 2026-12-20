# issue #130 方案：工具面板的检索范围显示完整路径

> 状态：正式方案，待实施（未改代码）。行号基线 release/desktop/1.1.0 @ 3a008bf。
> 本文同时定义两块共用件：工作区锚点通道（3.1）和路径展示组件 `LinePath`（3.2）。#129 的方案引用它们，两个需求谁先实施，谁负责建。
> 路径约定：desktop 的路径省略 `apps/desktop/src/` 前缀，`pages/chat/` 这一段也省略；core 的路径省略 `packages/core/src/` 前缀。

## 0. 方案

- 问题：检索类工具行的「搜索范围」显示的是调用方的原始入参。相对路径原样显示，入参缺省时显示「(工作区根目录)」。多仓库、多 worktree 场景下看不出实际检索的是哪个目录。
- 做法：范围字段一律显示绝对路径。相对入参按该行所属会话的工作区根补全，入参缺省时显示工作区根本身。
- 根的取法与 core 的解析基准一致：controller 会话的行用 `controllerWorkspace`，桌面端它是 home 目录；worker 会话的行用 `task.workspace?.path`，没有时回退到 `controllerWorkspace`。
- renderer 没有文件系统，这几个根由主进程经 `getAppInfo` 传过来（3.1）。长路径用单行、尾部可见的 `LinePath` 展示（3.2）。
- 改动面：只改桌面端。主进程一处、IPC 契约一处，renderer 侧是渲染上下文、四处字段和两个 Provider。core 的路径解析本来就是这个语义，不动。
- 合流方式：桌面单产品改动，走 `release/desktop/1.1.0`，合入 commit 引 `Fixes #130`。

## 1. 现状

### 1.1 四处范围字段的取值

| 位置 | 工具 | 现在的取值 |
| --- | --- | --- |
| `rows/tool-renderers/renderers/search-files.ts:21` | search_files。Glob 在 `claude-code-tools.ts:69` 换名复用同一个 renderer | `scalarText(args.path) ?? '(工作区根目录)'` |
| `rows/tool-renderers/renderers/worker-tools.ts:45` | search_content | 同上 |
| `rows/tool-renderers/renderers/claude-code-tools.ts:76` | Grep | 同上 |
| `rows/tool-renderers/renderers/acp-kinds.ts:32` | 全部 ACP kind 共用的「路径」字段 | `firstArg('path', 'file_path')`，原样 |

### 1.2 渲染上下文里没有根

`ToolRenderContext`（`rows/tool-renderers/registry.ts:19-25`）只有工具、参数、结果三样，`PairedTool`（`rows/paired-tool.ts:7-14`）也只有调用与结果。`kind: 'code'` 的字段画成 `LinePre`（`rows/tool-renderers/tool-renderer-item.tsx:93-96`），内容自动折行（`rows/line-parts.tsx:102`），没有完整值提示。

### 1.3 core 的解析基准

本节的路径在 `services/` 下。

- search_files：`expandHome` 之后按工作区根归一（`tools/search-files.ts:33-39`），根是 `deps.cwd`。
- search_content：`resolve(workspace, expandHome(path).path)`（`tools/search-content.ts:34`）。
- controller 工具集的 cwd 是注入的 `controllerWorkspace`（`agents/controller-agent.ts:79`）。桌面端把它固定为 home（`shared/platform-config.ts:167`）。
- worker 工具集的 cwd 是 `taskWorkspaceDir(task)`（`task-execute-engine/worker-wiring.ts:98`、`:159`），即 `task.workspace?.path ?? ctx.workspaceDir`（`task-execute-engine/worker-tracking.ts:359-361`）。
- ACP 会话以 `cwd: this.workspaceDir` 打开（`agents/acp/acp-worker-run.ts:150`），与 worker 工具集同根。

## 2. 规格

范围字段的显示规则，按顺序判定：

| 入参 | 有根 | 没有根 |
| --- | --- | --- |
| 缺省 | 工作区根的绝对路径 | `(工作区根目录)` |
| `~` 开头 | 用 home 展开为绝对路径 | 原样 |
| `/` 开头 | 原样 | 原样 |
| 相对路径 | 拼到工作区根下，再做一次纯字符串规范化（处理 `.`、`..`、重复斜杠，不访问文件系统） | 原样，加后缀「（相对路径）」 |

- 根的取法：controller 会话的行用 `controllerWorkspace`；worker 会话的行用 `task.workspace?.path`，没有时回退到 `controllerWorkspace`。ACP 行在 worker 会话里，用同一个根。
- 「没有根」只出现在测试里，或锚点还没取回来的时候。锚点在应用启动时确定，运行期不变。
- 展示：单行，最具体的一段始终可见，完整路径在 `title` 上。

## 3. 改动清单

### 3.1 工作区锚点通道（共用件）

- `shared/ipc-contract.ts:243-247` 的 `AppInfo` 加一个字段：

  ```ts
  /** renderer 没有文件系统，工作区相关的路径由主进程给。 */
  workspace: { controllerWorkspace: string; defaultWorkerWorkspace: string; home: string };
  ```

- `main/application.ts:201` 组装它。`controllerWorkspace` 与 `home` 原样给；`defaultWorkerWorkspace` 先过 core 的 `normalizeWorkspacePath`（从 `@wayang-ai/core/infra/workspace-registry` 引入），这与 `services/tools/add-task.ts:291` 给任务盖 workspace 用的是同一个函数。#129 判断「默认工作区」时靠两边相等。
- renderer 侧新增 `shared/lib/use-workspace-anchors.ts`：包一层 `wayang.getAppInfo()`（`shared/lib/wayang-api.ts:67`），结果在模块级缓存。桥不可用或调用失败时返回 `undefined`，不抛。
- 沿用 `getAppInfo` 的原因：它是现成的主进程到 renderer 的只读通道，服务起来之前就能应答（`shared/ipc-contract.ts:131-135`）。preload 的转发（`preload/index.ts:114`）与参数校验（`shared/ipc-contract.ts:407`）都不用改。

### 3.2 路径展示组件 `LinePath`（共用件）

- 加在 `rows/line-parts.tsx`，与 `LineText`、`LinePre` 并列。
- 结构：以最后一个 `/` 为界把路径拆成头、尾两段，尾段带斜杠。两段放进一个 flex 行，头段 `min-w-0 truncate`，尾段不收缩。
- 效果：放得下时是完整路径；放不下时头段末尾自己出省略号，尾段始终可见，例如 `/Users/pgyou/src/waya…/wayang-ai/packages/core`。宽度连尾段都放不下时，尾段在容器内截断。
- 完整路径放在 `title` 上。原生 `title` 是现有做法（`workers/worker-panel.tsx:44`、`parts/signal-group.tsx:102`）。
- 不量宽度：省略由 CSS 完成。侧边页最小宽度是 320（`workers/use-worker-panel.ts:23`），按固定字符数折叠在这个宽度下仍会折行。

### 3.3 根的注入

- `rows/tool-renderers/registry.ts` 新增 `WorkspaceRootContext`，类型 `string | undefined`。
- `ToolRendererItem`（`rows/tool-renderers/tool-renderer-item.tsx:28-30`）读这个 context，传给 `buildToolRenderContext(tool, workspaceRoot)`（`rows/tool-renderers/field-utils.ts:37`）；`ToolRenderContext` 加 `workspaceRoot?: string`。
- 两处 Provider：
  - `chat-area.tsx`：controller 时间线，值为锚点里的 `controllerWorkspace`。
  - `workers/worker-conversation.tsx`：接一个 `workspaceRoot` prop 并提供。`workers/worker-side-page.tsx:155` 传 `task.workspace?.path ?? controllerWorkspace`。
- 用 context 而不逐层传 prop：渲染链是 `chat-area` → `timeline-block` → `render-row` → `AssistantRow` → `ToolRendererItem`，中间三层不用改签名；值是字符串，memo 化的行不受影响。

### 3.4 字段取值与展示

- `rows/tool-renderers/field-utils.ts` 新增两个函数：
  - `scopePath(...keys)`：与 `firstArg` 同口径，按第 2 节的规则取值。
  - `normalizeLexicalPath`：纯字符串的 `.`、`..`、重复斜杠规范化。
- `registry.ts` 的 `FieldSpec.kind` 增加取值 `'path'`。`FieldBlock`（`tool-renderer-item.tsx:87-102`）对它渲染 `LinePath`。
- 四处字段改为 `kind: 'path'` 加 `scopePath`：

| 文件 | 改动 |
| --- | --- |
| `renderers/search-files.ts:21` | `scopePath('path')`。Glob 经复用同时覆盖 |
| `renderers/worker-tools.ts:45` | `scopePath('path')` |
| `renderers/claude-code-tools.ts:76` | `scopePath('path')` |
| `renderers/acp-kinds.ts:32` | `scopePath('path', 'file_path')`。这个字段由全部 ACP kind 共用（读、改、删、移动、搜索等），改的是所有 ACP 行的「路径」 |

- 三处 `(工作区根目录)` 字面量收进 `scopePath` 的缺省分支。

### 3.5 测试

| 测试 | 内容 |
| --- | --- |
| `rows/tool-renderers/__tests__/tool-renderers.test.tsx` | 用 `WorkspaceRootContext.Provider` 给根：相对入参得到绝对路径；入参缺省得到根；`~` 展开；含 `..` 得到规范化后的结果；长路径的 `title` 是完整值。不给根：相对入参带「（相对路径）」，入参缺省仍是占位，现有断言（`:141-154`）不变 |
| `rows/__tests__/line-parts.test.tsx`（新建） | 头尾两段拼起来等于原路径；`title` 是完整值；根目录、不含斜杠、以斜杠结尾三种边界 |
| `main/__tests__/session-service.test.ts`、`shared/__tests__/ipc-contract.test.ts`、`pages/settings/__tests__/settings-page.test.tsx` | `AppInfo` 的夹具和断言补 `workspace`，其中 `defaultWorkerWorkspace` 是归一后的值 |
| `rows/tool-renderers/__tests__/tool-renderers-coverage.test.tsx`、`registry.test.ts` | 按 `kind: 'path'` 校准 |

门槛：在 `apps/desktop` 下跑 `pnpm exec vitest run`、`pnpm run lint`、`pnpm run build`。

## 4. 验收

issue #130 的三条：

| 验收点 | 对应 |
| --- | --- |
| 范围字段为完整路径 | 第 2 节的规则。覆盖 search_files、Glob、Grep、search_content，以及全部 ACP kind 的「路径」字段 |
| 长路径有折叠不破版 | `LinePath`：单行，尾段可见，`title` 是完整值 |
| 渲染测试覆盖，含相对路径转绝对或原样标注来源 | 3.5 第一行的两组用例 |
