# 方案：#163 「最大并发」表单的归属语义（release/desktop/1.2.0）

> 只读方案，不改代码、不 commit。所有 file:line 均在本分支当前工作树上核对过。

## 1. Issue 诉求

[#163](https://github.com/pgYou/wayang/issues/163)（OPEN，无评论）：设置页「最大并发」表单项位于 Puppet 分组 / 「编辑 Puppet 默认参数」弹窗，但它实际控制**所有** worker 共用的并发上限，交互语义与实际行为不符，容易让人误以为只作用于 puppet。issue 给两个可接受方向：① 移到全局 / 所有 worker 相关的设置区；② 在 UI 上明确标注「对所有 worker 生效、共享同一并发上限」。若将来有按 worker 类型的并发配置，UI 需区分清楚。

维护者已确认进 1.2.0。

## 2. 现状核对

### 2.1 桌面端：表单在哪、长什么样

设置页左侧导航六组：模型 / Agent / 权限 / 工作区 / 高级 / 关于（`apps/desktop/src/renderer/main-window/pages/settings/settings-nav.tsx:5-13`），Agent 组渲染 `AgentGroup`（`pages/settings/settings-page.tsx:68`）。

`AgentGroup` 由三块组成（`components/settings/agent-group.tsx:49-57`）：

| 区块 | 内容 | 位置 |
|---|---|---|
| `Controller` 卡 | 模型 + 提示词追加 | `agent-group.tsx:59-71` |
| `Puppet` 卡 | 「Worker 模型」行 + 三条只读行（最大并发 / 最大轮数 / 工具选择）+ 提示词追加；标题行右侧「编辑」图标打开弹窗 | `agent-group.tsx:73-154` |
| `第三方 Worker` 列表 | `config.workers[id]` 每行一张 `WorkerCard`，可添加 claude-code / acp / codebuddy / opencode 四类 | `agent-group.tsx:262-302`；类型枚举 `packages/protocol/src/types/config.ts:71-74` |

误导点具体在三处文案：

- `agent-group.tsx:124` 卡片只读行 label=`"最大并发"`，testId=`puppet-max-concurrency`（`:123`），视觉上归属 Puppet 卡。
- `agent-group.tsx:142-143` 弹窗 title=`"编辑 Puppet 默认参数"`，description=`"puppet worker 的并发数、轮数上限与工具调用模式。"`——**这句是明确写错的**：并发数不是 puppet 的。
- `components/settings/puppet-defaults-form.tsx:59` 表单字段 label=`"最大并发"`，无 hint（`FormField` 支持 `hint`，`form-field.tsx:13,24`，同表单「最大轮数」已用 `hint="留空不限"`，`:62`）。
- 代码注释同样把它归为 puppet 参数：`puppet-defaults-form.tsx:7-11`「puppet worker 默认参数（worker.maxConcurrency / maxTurns / toolChoice）」，`agent-group.tsx:27-30`「Puppet 的默认参数也在它那张卡里」。

写入链路：`applyPuppetDefaultsForm` 把 `maxConcurrency` 写进 `config.worker`（`puppet-defaults-form.tsx:40`）→ `planConfigUpdates` 比较前后值生成 `update_worker_settings` patch（`apps/desktop/src/shared/config-update-plan.ts:189`；测试 `apps/desktop/src/shared/__tests__/config-update-plan.test.ts:198-201` 注明「并发数照常热更」）。

### 2.2 core 侧：issue 引用复核（5 处全部属实）

| issue 引用 | 核对结果 |
|---|---|
| `packages/core/src/infra/system-context.ts:117-118` | ✅ `get maxConcurrency() { return this.config.worker.maxConcurrency; }`，直接读全局 `worker` 块 |
| `packages/core/src/services/config/config-update.ts:114,278` | ✅ `WORKER_SETTINGS_KEYS = ['model','maxConcurrency','toolChoice']`；`updateWorkerSettings` 白名单写入 `this.config.worker`，effective 标为 `'next-spawn'`（`:278-289`） |
| `packages/core/src/services/task-execute-engine/engine-base.ts:48-49` | ✅ `protected get maxConcurrency()` 每次经 `ctx.maxConcurrency` 现读，注释明说「read at each dispatch decision」 |
| `packages/core/src/services/task-execute-engine/worker-dispatch.ts:40-43` | ✅ `scheduleNext()`：`while (hasPending() && getOccupiedSlots() < maxConcurrency)`，循环内按 `task.workerType ?? PUPPET_WORKER_TYPE` 取 meta（`:46-47`）——**不区分 worker 类型**，claude-code 等第三方 worker 同样从这个池子拿坑位 |
| `worker-tracking.ts:35` | ✅ `getOccupiedSlots()` = `getActiveWorkers().length`，注释「running + idle workers (both count against maxConcurrency)」 |

结论：`maxConcurrency` 是**引擎级全局槽位数**，所有类型 worker 共享，且 idle worker 也占坑。而同一表单里的另两项确实是 puppet 专属：`maxTurns` 只在 `worker-agent.ts:264` 读 `config.worker?.maxTurns`（claude-code worker 读的是自己那行的 `this.config.maxTurns`，`claude-code-worker/worker-run.ts:99-103`）；`toolChoice` 只在 `worker-agent.ts:113-127` 消费。协议层文档也把 `toolChoice` 注明「for puppet workers」（`packages/protocol/src/types/config.ts:329-331`），`maxConcurrency` 则只有一个裸 `maxConcurrency: number`（`:326`）无任何归属说明。

### 2.3 文档现状

`docs/guides/configuration.md:291` 已写明「`worker.maxConcurrency` 是全局上限——最多同时跑几个 worker，与 worker 个数无关」——即 CLI 文档是对的，只有桌面端 UI 文案错位。`docs/develop/desktop-app-design.md:261` 把「Agent 绑定与 `maxConcurrency`」列在同一工作项，历史原因：桌面端早期只有 puppet 一种 worker，表单自然长在 Puppet 卡里；第三方 worker 是 v1.1.0 之后加的（`prompt-injection-research.md:194` 的表格仍只列 Puppet）。

## 3. 方案比较

### (a) 表单移到全局 / 独立位置

两种落点：

- **a1：Agent 页新增一张「Worker 运行参数」卡**，置于 Controller 卡之上或 Puppet 卡之下，放「最大并发」一行，用 `DraftRow`（`pages/settings/parts/draft-row.tsx`，高级页「运行参数」在用）就地编辑。Puppet 卡只剩最大轮数 / 工具选择两项。
- **a2：挪到「高级 → 运行参数」**（`pages/settings/parts/advanced-group.tsx:60-80`），和 `idleTimeoutMs`、`signalWindowSize` 并列。

| 维度 | a1 | a2 |
|---|---|---|
| 语义正确性 | ✅ 结构即语义 | ✅ |
| claude-code 用户可发现性 | ✅ 与「添加 worker」同页 | ❌ 藏在高级页，且该 section 整体带 `restart` 徽标（`:60`），而并发是热更的，徽标语义冲突 |
| 改动面 | **M**：新 section + 编辑交互；`PuppetDefaultsFormValues` / `puppetDefaultsForm` / `applyPuppetDefaultsForm` 拆字段（`maxConcurrency` 是协议必填项 `config.ts:326`，拆出后校验 `最大并发需为正整数` 要搬家）；`agent-group.tsx:74-91` 的弹窗状态要拆成两套 | M：同样要拆表单，还要新建 `setWorkerMaxConcurrency` draft 函数 |
| 测试影响 | `settings-page.test.tsx:303-335`、`settings-forms.test.tsx:355-371, 473, 585-591` 全部要重写；onboard 相关断言需核对 | 同左 |
| 风险 | 一个卡上两个编辑入口；onboard 向导也渲染 `AgentGroup`（见 §4.1），新卡要考虑 `thirdPartyWorkers={false}` 时怎么摆 | 并发配置与 Agent 配置分到两个页面，puppet-only 的「最大轮数」与全局的「最大并发」分离，用户要跨页理解 |

### (b) 留在 Puppet 表单，改标签与说明文案明示全局

改动只在文案层：卡片行加说明、弹窗描述改写、表单字段加 hint、注释改写。结构、写入链路、校验、testId 全部不动。

| 维度 | b |
|---|---|
| 语义正确性 | ⚠️ 结构仍是「长在 Puppet 卡里」，靠文字纠正；对快速扫视的用户，位置暗示仍在 |
| claude-code 用户可发现性 | ⚠️ 只添加了第三方 worker、从没点开 Puppet 卡的用户仍可能不知道这个值管到自己——但这类用户通常也不需要改并发（默认 3，`config-draft.ts:13`） |
| 改动面 | **S**：2 个组件文件、3 个测试文件改文案断言 |
| 测试影响 | 现有断言只需加 expectation，不需重写 |
| 风险 | 低；零行为变化、零 core 改动 |

### 推荐：(b)，并把「全局」写进三处可见文案 + 注释

理由：

1. **1.2.0 scope 已定三项**（`apps/desktop/CHANGELOG.md:7`），#163 是中途加进来的体验修复，按 S 处理合适；(a) 的拆表单会碰到 onboard 共用逻辑，收口风险不对等。
2. **同一弹窗里另两项确实是 puppet 专属**，三项共用一个 `PuppetDefaultsForm` 值对象 / 校验 / 写回函数，被设置页与 onboard 两处复用（`puppet-defaults-form.tsx:7-11`）。为了一项拆成两个入口，破坏的是现有的一套保存 / 取消流。
3. **真正的问题是文案写错**（`agent-group.tsx:143` 直说「puppet worker 的并发数」），而不是位置本身。把「所有 worker 共用」写进行标签、行说明、弹窗描述三处，扫视 Puppet 卡的用户在任何一层都能看到。
4. **为未来留口**：若真做按类型的并发（`workers[id].maxConcurrency` 之类），表单无论如何要重构成「全局一行 + 每类型一行」，届时再做 a1，现在做 (a) 是提前付成本。

对 claude-code 分组用户的可发现性，(b) 之外再补一个零成本动作：`ThirdPartyWorkersSection` 标题（`agent-group.tsx:277-280`）下加一行灰色说明「并发上限由 Puppet 卡的「最大并发」统一控制（所有 worker 类型共用）」。这一条可选，但建议做，它把 (b) 唯一的短板补上。

## 4. 边界

### 4.1 onboard 向导：同款表单，是

`pages/onboard/onboard-wizard.tsx:87` 与 `wizard-steps.tsx:45` 直接渲染 `<AgentGroup thirdPartyWorkers={false} showPrompts={false} …/>`，即 Agent 一步里有完整的 Puppet 卡（含「最大并发」行与「编辑 Puppet 默认参数」弹窗）。因此：

- 方案 (b) 改的是 `AgentGroup` 内部文案，**向导自动同步**，不需要单独改。
- 向导里 `thirdPartyWorkers={false}` 不摆第三方列表，§3 推荐里「第三方 Worker 标题下的说明」自然不出现；向导场景用户还没加第三方 worker，只靠 Puppet 卡行说明即可。
- 向导草稿默认值 `worker: { maxConcurrency: 3 }`（`renderer/shared/lib/config-draft.ts:13`）。`apps/desktop/src/shared/onboard.ts:40` 注释把 `maxConcurrency` 列为「可选、其余可跳过」，与协议必填（`config.ts:326`）靠默认值兜底——与本 issue 无关，不动。

### 4.2 多 worker 类型未来扩展时的语义

现状协议：`worker: { model?, maxConcurrency, prompt?, toolChoice?, maxTurns? }` 是「puppet 默认参数 + 一个全局槽位数」的混合块（`config.ts:323-340` 附近）；第三方 worker 每行 `config.workers[id]` 自带 `maxTurns` / `cliPath` 等，**没有**自己的并发字段。若未来要按类型限并发：

- 协议层加 `workers[id].maxConcurrency`（每类型上限），`worker.maxConcurrency` 保留为总上限；引擎 `scheduleNext` 的 `while` 条件要加一层 per-type 计数（`worker-dispatch.ts:43`）。
- UI 层按 §3 的 a1 重构：全局一行在「Worker 运行参数」卡，每类型一行在各自 `WorkerCard` / `WorkerForm`（`worker-form.tsx`）。
- 本方案的文案应避免写死「永远只有这一个并发数」，用「所有 worker 类型共用」这种描述现状、不排除未来的措辞。

### 4.3 配置热更生效（只说明现状，不改行为）

已核实：

- 保存后走 `update_worker_settings` patch `{ maxConcurrency }`（`config-update-plan.ts:189`），core `updateWorkerSettings` 原地改 `config.worker`（`config-update.ts:283-284`），返回 `effective: 'next-spawn'`（`:287`）。
- 引擎只在 `scheduleNext()` 消费该值，且每次循环条件现读 getter（`worker-dispatch.ts:43` → `engine-base.ts:48-49` → `system-context.ts:117-118`），无需重启、无需重新接线。
- `scheduleNext()` 的触发点：任务入队 `add()`（`task-lifecycle.ts:43`）、worker 结束 / 转空闲 / 被销毁等状态变化（`worker-dispatch.ts:366, 387, 404, 422, 431, 451`；`worker-tracking.ts:353`）。

由此推出运行中任务的表现（代码阅读推断，未跑运行时验证）：

- **调低**：不会终止任何运行中 / 空闲的 worker；只是 `getOccupiedSlots() >= 新值` 时 `while` 不再派发，待有 worker 结束或 idle worker 被 TTL 回收（`long-running-design.md:63`：idle 也占坑）后，新任务才按新上限继续。
- **调高**：值立即生效，但**不会立刻补派**已排队的 pending 任务——`updateWorkerSettings` 不调用 `scheduleNext`；要等下一次触发点（新任务入队、某个 worker 结束等）才把空闲坑位填上。pending 队列为空时用户感知不到差别。
- UI 上该行**不带** `restart` 徽标（`agent-group.tsx:122-126` 的 `PuppetRow` 未传 `restart`，而「最大轮数」传了 `restart`，`:130`）——与热更语义一致，方案不动它。高级页「运行参数」section 整体带 `restart`（`advanced-group.tsx:60`），这也是 a2 落点不合适的理由之一。

本方案不改以上任何行为。

## 5. 测试计划（组件级）

现有测试位置：

- `components/settings/__tests__/settings-forms.test.tsx:355-371`（值对象 / 校验 / 写回）、`:585-591`（`PuppetDefaultsForm` 渲染：`labels()` 与输入）
- `pages/settings/__tests__/settings-page.test.tsx:303-335`（Puppet 卡三条只读行、弹窗打开 / 校验 / 保存）
- `pages/onboard/__tests__/onboard-wizard.test.tsx:227` 附近（向导 Agent 步）

方案 (b) 需增 / 改的断言：

| # | 测试 | 断言 | 性质 |
|---|---|---|---|
| T1 | `settings-page.test.tsx` Puppet 卡 | `puppet-max-concurrency` 行文本包含「所有 worker」 | 新增 |
| T2 | `settings-page.test.tsx` 弹窗 | 打开 `puppet-defaults-dialog` 后 `textContent` 包含「所有 worker」且**不再**包含「puppet worker 的并发数」 | 新增（含反向断言） |
| T3 | `settings-forms.test.tsx:585-591` | 若 `FormField` 加 `hint`：`labels()` 仍为 `['最大并发','最大轮数','工具选择']`（label 不改），另断言 hint 文案存在 | 修改 |
| T4 | `settings-forms.test.tsx:368-371` | 失败路径不变：空值 / `2.5` 仍报 `最大并发需为正整数`；`applyPuppetDefaultsForm` 仍抛 | 不改，回归 |
| T5 | `settings-page.test.tsx:326-335` | 保存流不变：`lastSaved()` 的 `worker.maxConcurrency` 仍为 5 | 不改，回归 |
| T6 | `onboard-wizard.test.tsx` | Agent 步渲染出同一句全局说明 | 新增（一条） |
| T7 | `settings-page.test.tsx` 第三方 Worker 区（若采纳 §3 补充说明） | `agent-workers` 区文本包含「最大并发」 | 新增 |

gate：`apps/desktop` 的 vitest 跑上述 3 个测试文件；core / protocol 零改动，不需要跑其测试。

## 6. 预估改动面

**预期 S。**

| 文件 | 改动 | 约行数 |
|---|---|---|
| `components/settings/agent-group.tsx` | `:27-30` 注释；`:124` 行 label 改为「最大并发（所有 worker 共用）」或 `PuppetRow` 加 `hint` prop 渲染灰色说明（`:239-260`）；`:143` 弹窗 description 改写；`:277-280` 第三方标题下加一行说明（可选） | ~15 |
| `components/settings/puppet-defaults-form.tsx` | `:7-11` 注释改写；`:59` `FormField` 加 `hint="所有 worker 类型共用，含第三方 worker"` | ~4 |
| `settings-page.test.tsx` / `settings-forms.test.tsx` / `onboard-wizard.test.tsx` | T1–T3、T6、T7 | ~15 |
| `apps/desktop/CHANGELOG.md` | §7 条目 | 1 行 |

不改：`puppet-defaults-form` 的值对象 / 校验 / 写回、`config-update-plan.ts`、core / protocol、`docs/guides/configuration.md`（已正确）。testId `puppet-max-concurrency` 保留——改名会连带 6 处测试断言且对用户不可见，不值。

若维护者倾向 (a1)，预估升为 **M**（新 section + 拆表单 + 重写 ~40 行测试 + 核对 onboard），建议单开 issue 排进 1.3.0。

## 7. 建议 CHANGELOG 条目草稿

放入 `apps/desktop/CHANGELOG.md` → `## v1.2.0` → `### 桌面端` → `#### 体验优化`：

> - **设置页「最大并发」明示为全局上限**：该项一直写在 Puppet 卡与「编辑 Puppet 默认参数」弹窗里，但它实际是所有 worker 类型（含第三方 worker）共用的并发槽位数，idle worker 也占坑；此前的弹窗描述「puppet worker 的并发数」是错的。现在 Puppet 卡该行、弹窗描述与表单字段说明都标明「所有 worker 共用」，第三方 Worker 列表标题下也加了一句指引；保存仍走 `update_worker_settings` 热更，运行中的 worker 不受影响、下次派发按新值生效。仅文案改动，配置键与行为不变（#163）

（若 1.2.0 收口时 scope 段落 `CHANGELOG.md:7` 要同步，加一句「另含 #163 文案修复」。）
