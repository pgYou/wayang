# issue #129 方案：任务详情展示 workspace 与 allowedDirs

> 状态：正式方案，待实施（未改代码）。行号基线 release/desktop/1.1.0 @ 3a008bf。
> 本文依赖 #130 方案定义的两块共用件：工作区锚点通道与 `LinePath`。两个需求谁先实施，谁负责建。
> 路径约定：desktop 的路径省略 `apps/desktop/src/` 前缀，`pages/chat/` 这一段也省略；core 的路径省略 `packages/core/src/` 前缀。

## 0. 方案

- 问题：侧边页的任务详情卡不显示任务的 workspace 与 allowedDirs。排查「任务在哪个目录干活」「为什么访问不了某个路径」时只能翻 transcript。
- 做法：卡片加两行。「工作区」显示路径与 slug，是默认工作区时加「默认」标记；「授权目录」逐条列出，没有时显示「无额外授权目录」。
- 数据已经到位：两个字段随任务状态原样到了 renderer，core、protocol、RPC 都不改。改动只在卡片和一个取值处。
- 「默认」的判定：`task.workspace.path` 等于主进程给的 `defaultWorkerWorkspace`。两边经过同一个函数做了 realpath（#130 方案 3.1），可以直接比较。
- 合流方式：桌面单产品改动，走 `release/desktop/1.1.0`，合入 commit 引 `Fixes #129`。

## 1. 现状

### 1.1 数据链路

| 环节 | 位置 |
| --- | --- |
| 类型 | `packages/protocol/src/types/task.ts:54` 的 `workspace?: { path: string; slug: string }`，`:62` 的 `taskAllowedDirs?: string[]`，两个都可缺省 |
| 写入 | `services/tools/add-task.ts:298-299` 给任务盖上 workspace；`:501` 写入 taskAllowedDirs |
| 入队 | `services/task-execute-engine/task-lifecycle.ts:39`，整个 TaskDetail 原样进 `tasks.pending` |
| 桌面白名单 | `shared/ipc-contract.ts:53`、`:70` |
| renderer | `shared/lib/store.ts:239` 的 `useTasks`、`:256` 的 `useAllTasks`；`workers/worker-side-page.tsx:38` 按 worker 查出任务 |
| 渲染 | `workers/worker-side-page.tsx:146` 渲染 `workers/task-detail-card.tsx`。卡片现有字段是标题、描述、状态、优先级、Worker、开始、结果、错误 |

### 1.2 两个值的语义

- workspace 没有声明时，core 用宿主注入的 `undeclaredTaskWorkspace` 盖章（`services/tools/add-task.ts:286-291`）。桌面端注入的是 `defaultWorkerWorkspace`（`shared/platform-config.ts:199`），也就是设置页的 `desktop.defaultWorkerWorkspace`，没设置时是 `~/.agents/wayang-workspace`（`shared/platform-config.ts:155-158`）。
- 早于 workspace 机制的任务没有这个字段，协议要求读取方回退到会话自己的工作区（`packages/protocol/src/types/task.ts:49-53`）。
- `taskAllowedDirs` 缺失或为空，表示没有额外授权目录，访问工作区之外按权限策略逐次审批（`infra/permission/policy.ts:496-497`）。

## 2. 规格

| 行 | 有值时 | 缺失或为空时 |
| --- | --- | --- |
| 工作区 | `LinePath` 显示 `workspace.path`，右侧是 slug 徽标。路径等于 `defaultWorkspace` 时多一个「默认」徽标 | 「未记录（按会话默认工作区执行）」 |
| 授权目录 | 每个目录一行 `LinePath`，按存储顺序 | 「无额外授权目录」 |

- 两行都占整行，不进现有的两列网格。卡片在最小 320px 的侧边页里，两列放不下长路径。
- 徽标用 `Badge` 加 `LINE_BADGE_CLASS`（`rows/line-parts.tsx:24`），用法同 `rows/signal-row.tsx:60`。
- 锚点取回来之前不显示「默认」。

## 3. 改动清单

### 3.1 `workers/task-detail-card.tsx`

- props 加 `defaultWorkspace?: string`。
- 在「开始」那一组之后、「结果」之前加两个 `LineBlock`，内容按第 2 节。
- 路径用 `LinePath`（#130 方案 3.2）。

### 3.2 `workers/worker-side-page.tsx`

- 调一次 `useWorkspaceAnchors()`（#130 方案 3.1），把其中的 `defaultWorkerWorkspace` 经 `defaultWorkspace` 传给卡片。

### 3.3 测试

| 测试 | 内容 |
| --- | --- |
| `workers/__tests__/task-detail-card.test.tsx`（新建） | 有 workspace：路径与 slug 都在，`title` 是完整路径。等于默认值：出现「默认」。不等于：不出现。没有 workspace：显示「未记录」，不抛。allowedDirs 多条时逐条显示；缺失与空数组都显示「无额外授权目录」 |
| `workers/__tests__/worker-side-page.test.tsx` | 卡片拿到 `defaultWorkspace` |

现有覆盖只经 `worker-side-page.test.tsx` 间接测到卡片，它的 render helper 在 `:109-114`，任务工厂在 `:28-38`。

门槛：在 `apps/desktop` 下跑 `pnpm exec vitest run`、`pnpm run lint`、`pnpm run build`。

## 4. 验收

issue #129 的三条：

| 验收点 | 对应 |
| --- | --- |
| 详情面板可见两字段及默认值标注 | 第 2 节 |
| 数据缺失时不报错 | 两个字段都按可选处理；3.3 的缺失用例 |
| 渲染有测试覆盖 | 3.3 |
