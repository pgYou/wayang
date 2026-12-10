# Issue #122 调研与方案：controller 支持读文件 / 查文件

基线：main @ 7b4ae8a（2026-12-10）。只读调研，未改任何文件。行号均指该基线。

标注约定：【已核实】= 本次读过对应代码或 issue 原文；【推断】= 由已核实证据推出、未直接读码确认；【待核实】= 受调研步数预算限制未读到，实施前需补看。

## 0. 结论

1. 缺口确认：`createControllerTools` 共 18 个工具，面向文件系统的只读工具只有 `search_files`（按文件名 glob）；缺 `read_file`（内容读取）与 `search_content`（内容检索）。`inspect_json` 也没有，但不在 #122 的期望行为与验收内。【已核实 index.ts:169-240】
2. worker 版 `read_file` / `search_content` 工厂只依赖 `cwd`，没有 worker 会话上下文耦合，可直接复用同一工厂；controller 版只需加「策略门 + 更紧的默认上限」，做法沿用 `searchFilesTool` 已有的双形态先例（传 `userHome` 即走 controller 门禁）。【已核实】
3. 权限口径：controller 自己的工具没有交互审批通道，现有先例是工具内策略门（home 边界 + 敏感列表，`ask` 视为拒绝）。`permission-bridge` 的 `SAFE_WAYANG_MCP_TOOLS` 只管 ACP worker 经 MCP 桥调用的工具，与 controller 自身工具无关，本次不动。建议：只读能力免交互审批，按策略硬约束放行 / 拒绝。【已核实 + 建议】
4. 命名建议复用 `read_file` / `search_content`（与 controller 现有 `search_files` 同名复用先例一致）；桌面端大概率零新增注册即可复用现有渲染。【推断，见 6.2】
5. 提示词指引写进 `controller-prompt.ts`（内置默认，属 #120 的第一层），先硬编码，不依赖 #120 注入机制；`controller-rules.ts` 是启动期 AGENTS.md 加载器，不适合放这段。
6. 主要风险是上下文成本（#97）与 `search_content` 的同步 grep 阻塞 controller 事件循环。

## 1. 现状调研

### 1.1 controller 工具注册表全貌（`packages/core/src/services/tools/index.ts:169-240`）

| 工具 | 注册行 | 注入依赖 | 用途（按命名与依赖归纳） |
| --- | --- | --- | --- |
| add_task | 171-186 | addTask、工作区校验、getTurnContext、permissionConfig 等 | 建任务并派发 worker |
| list_tasks | 187 | listTasks | 列任务 |
| cancel_task | 188-191 | cancelTask、abortWorker | 取消任务并中止 worker |
| get_task_detail | 192-196 | getTask、getWorkerConversation、readTranscriptWindow | 查任务详情 |
| read_worker_conversation | 197-208 | sessionDir、会话 / transcript 读取函数 | 读 worker 会话窗口 |
| get_worker_status | 209-220 | listWorkers、readTranscript 等 | 查 worker 状态 |
| update_task | 221 | updateTask | 改任务 |
| query_signals | 222 | queryMessages | 查信号 |
| skip_reply | 223 | 无 | 本轮静默 |
| read_notebook | 224 | getNotebook | 读笔记 |
| update_notebook | 225 | setNotebook | 写笔记 |
| search_files | 226 | cwd、userHome | 按文件名 glob 搜文件 |
| ask_user_question | 227 | inquire | 问用户 |
| chat_worker | 228-230 | sendMessageToWorker | 给 worker 发消息 |
| respond_permission | 231-233 | resolvePermission | 回应 worker 的权限请求 |
| respond_inquiry | 234-236 | resolveInquiry | 回应 worker 的询问 |
| use_skill | 237 | registry | 加载技能 |
| dispose_worker | 238 | disposeWorker | 释放 worker |

与 issue #122 正文列出的 18 个工具完全一致。worker 侧对照（index.ts:242-259）：`read_file: readFileTool({ cwd })`（246）、`search_files: searchFilesTool({ cwd })`（250）、`search_content: searchContentTool({ cwd })`（251）。

### 1.2 worker 版实现与复用评估

| 维度 | read_file（read-file.ts） | search_content（search-content.ts） | search_files（search-files.ts，已有 controller 形态） |
| --- | --- | --- | --- |
| 工厂签名 | `readFileTool({ cwd })`（41） | `searchContentTool({ cwd })`（13） | `searchFilesTool({ cwd, userHome? })`（7） |
| 会话上下文耦合 | 无（无 sessionDir / 权限中间件 / transcript 依赖） | 无 | 无 |
| 访问门禁 | 无，靠工厂外的 permission middleware | 无 | 传 `userHome` 即走 `decideAccess`（41-61） |
| 输出上限 | 默认 500 行（8）；`maxChars` ≤ `MAX_RESULT_CHARS`、`maxLineChars`，均带显式截断标记（79-89） | 无；仅 execSync `maxBuffer` 1MB（38-42） | 无条数上限（69-70） |
| 其他 | 先脱敏后截断（63-65）；整文件读入后再切片（62） | 同步 `execSync` 跑 grep，超时 15s（38）；路径只 `resolve`、未经策略规范化（34） | fg 忽略 node_modules / .git（63-67） |

复用评估：不需要抽新的公共 util。两个工厂本身就是纯 `(path, 参数) → 文本` 函数，直接在同一工厂上加可选参数即可；`searchFilesTool` 已经是「同一工厂、`userHome` 有无决定是否门禁」的先例（search-files.ts:9-14 的注释明确说明 worker 形态留给中间件、controller 形态走共享策略）。

### 1.3 权限与审批口径

三条彼此独立的路径：

- worker（puppet）工具：由 permission middleware 按 worker 自己的范围（task workspace / task allowedDirs / config）套同一套策略。【已核实 search-files.ts:9-13 注释；中间件本体待核实】
- controller 自身工具：没有交互审批通道，`ask` 一律按拒绝处理；`search_files` 的做法是在工具内调用 `decideAccess({ access: 'read', userHome, cwd, path })`，敏感路径与「home 之外」分别返回两种措辞的 `[ERROR]`，并回显调用方给的路径而非规范化后的真实路径（search-files.ts:41-61）。`respond_permission` 是用来回应 worker 请求的，不是 controller 给自己申请审批的通道。
- ACP 桥（第三方 worker 经 MCP 调 wayang 工具）：`SAFE_WAYANG_MCP_TOOLS = { update_progress, ask_question }` 是显式枚举，注释写明「不做前缀匹配、注册表里新增的工具默认仍在审批门后」，且这些工具「不做文件系统 IO」；其余一律 ask。（permission-bridge.ts:141-153、193-203）

结论：给 controller 加读文件 / 查内容，不需要也不应该改 `SAFE_WAYANG_MCP_TOOLS`（往里加一个做文件 IO 的工具会破坏该集合的不变量）。验收第 5 条「ACP 桥不受影响」靠「不动这个枚举」来满足。

### 1.4 上下文成本约束（#97）

#97 正文给出的放大因子与本设计直接相关的有两条：工具结果原样落库、随每次唤醒全量重发；单次唤醒内 maxSteps 50，每个 tool-call 步都重发完整上下文。controller 是会话级长生命周期代理，所以读进来的内容是「永久占位」的成本，每次读还要额外付一次全上下文请求。设计上必须同时约束单次输出的体积和读取次数。

### 1.5 提示词现状

- `controller-rules.ts` 是启动期规则加载器：只读 `<userHome>/AGENTS.md` 与 `<cwd>/AGENTS.md` 各一次，渲染成 `# Project rules` 段落，字节上限 32KB，prompt「static per process」（controller-rules.ts:1-22、41、67）。它是用户项目规则的通道，不是内建行为指引的载体。
- `controller-prompt.ts` 共 458 行，内部分节与现有工具相关段落的位置、行文风格本次未读。【待核实】现有测试 `__tests__/controller-prompt-workers.test.ts`、`controller-rules.test.ts` 存在。

### 1.6 桌面渲染注册表

`ToolRenderer { name, icon?, label, summary?, fields }`，按裸工具名查找，未命中走 DefaultToolItem 兜底；两种登记形态：首批 7 个工具各占一个文件（含 `renderers/read-file.ts`），其余是按通道汇成的轻量数据表（`renderers/controller-tools.ts` 等）。（registry.ts:4-15、56-73）

## 2. 方案设计

### 2.1 工具：复用命名 + 同一工厂加 controller 形态

```ts
// read-file.ts —— 工厂扩展（worker 调用点不传新参数，行为不变）
export function readFileTool(deps: {
  cwd: string;
  userHome?: string;         // controller 形态：按共享策略门禁
  defaultMaxLines?: number;  // controller 形态收紧默认值
  defaultMaxChars?: number;
  defaultMaxLineChars?: number;
}) { /* ... */ }

// index.ts —— createControllerTools 内新增两行
read_file: readFileTool({ cwd: deps.cwd, userHome: deps.userHome,
  defaultMaxLines: 200, defaultMaxChars: 12000, defaultMaxLineChars: 1000 }),
search_content: searchContentTool({ cwd: deps.cwd, userHome: deps.userHome, maxResultLines: 200 }),
```

- 参数面保持与 worker 版一致：`path` / `offset` / `limit` / `maxChars` / `maxLineChars` / `redact`。任务里提到的 `maxBytes` 建议落成 worker 同名的 `maxChars`（字符口径），不新造参数名，便于结果格式一致和桌面字段复用。
- 默认值收紧（建议值，实施时可调）：行数 500 → 200；未显式传 `maxChars` 时套默认总上限 12000 字符；默认单行上限 1000 字符，防止单条超长行（如 JSONL 记录）吃光整个预算。显式传入的上限仍受 `MAX_RESULT_CHARS` 约束。工具 description 需按生效的默认值生成。
- 门禁顺序：`expandHome` → `normalizePath(expanded, { base: workspace })` → `decideAccess({ access: 'read', ... })` → 通过后读规范化路径；拒绝时返回 `[ERROR] read_file: refusing to read "<调用方路径>" — ...`，措辞结构照搬 search-files.ts:55-60。`read_file` 必须逐文件门禁（敏感列表是文件级的），不能只门禁所在目录。
- `search_content` 的 controller 形态要补两点 worker 版没有的东西：
  1. 目录门禁同 `search_files`，并对命中的每个文件再过一次 `decideAccess` 做结果后过滤。原因：只门禁搜索目录挡不住「允许目录里的敏感文件」，对 `search_files` 只泄露文件名，对 `search_content` 会泄露内容行。
  2. 结果条数上限（如 200 行）并加截断提示。
- `search_content` 当前用 `execSync`，最长同步阻塞 15 秒。若 puppet worker 与 controller 同进程，这 15 秒会卡住 controller 的信号处理与心跳。【推断，同进程与否待核实】建议 controller 形态走异步 `execFile`（参数数组，不拼 shell 字符串），worker 路径保持不动。

### 2.2 注册与口径同步

只改 `createControllerTools`（index.ts:169-240）加两个条目；`createWorkerTools` 的 246、251 两行不动。是否还有别处枚举 controller 工具名（policy 的工具名枚举、测试断言、CLI 展示映射）需要同步，本次未查。【待核实】

### 2.3 提示词指引（写进 controller-prompt.ts）

新增一节「工作方式：自行做简单验证与信息收集」。以下是草案，实施时按该文件现有分节与行文风格改写：

```
## Verify and gather context yourself (within limits)

Use `search_files`, `search_content` and `read_file` for lightweight checks instead of forwarding everything:

- Spot-check worker deliverables: read the changed file around the reported lines (`offset` / `limit`),
  or `search_content` for a key symbol or config key the worker claims to have added or changed.
  Compare against the task's acceptance criteria; do not rely on the worker's self-report alone.
- Gather context before planning: read the relevant config, type definitions or AGENTS.md sections
  so task descriptions are precise.

Boundaries — these tools are for verification and information gathering, NOT for doing the work:

- Never edit files or run commands: anything that produces changes, needs many reads, or needs a
  build / test run is a worker task (dispatch it, or chat with the worker).
- Keep reads targeted and small: locate first, then read only the lines you need. Every result stays
  in your context for the rest of the session and is re-sent on every wake-up, so a large read is a
  lasting cost. If a check needs more than a handful of reads, delegate it.
- Reads are limited to the user's home directory; sensitive locations are refused. A refusal is
  final: do not retry with alternate paths.
```

硬边界其实由工具集保证（controller 没有 `write_file` / `edit_file` / `bash`，物理上改不了东西），提示词管的是软边界：步数、读取量、别替 worker 干活。

### 2.4 与 #120 的关系：先硬编码

建议直接写进 `controller-prompt.ts`，不等注入机制。理由：#120 第一层明确「内置提示词继续随版本调优，prompts/ 仍是默认值唯一来源」，本段就属于这一层；#120 未落地，等它会阻塞 #122。两者的衔接点只有快照测试：#120 验收要求「未配置覆盖时与现状逐字一致」，所以后落地的一方要基于先落地的一方拍基线。若同版交付，建议 #122 先合，#120 在其上做快照；若 #120 先合，#122 改 prompt 时同步更新快照断言（这是预期的默认值变更，不是回归）。#120 落地后选择「整段替换」的用户会丢掉这段指引，属其设计内的行为。

### 2.5 权限范围

- 现状：controller 没有独立的 allowedDirs 配置。`ControllerToolDeps.permissionConfig` 只注入给 `add_task` 用来校验任务 `allowedDirs` 的边界（index.ts:73-84，仅 grep 命中行）；controller 现有读范围就是 `search_files` 的 home 边界 + 敏感列表（index.ts:226、search-files.ts:41-61）。
- 建议：两个新工具沿用同一范围与同一门禁，不新造配置。理由是 controller 要抽查的交付物可能位于主仓之外（AGENTS.md 的 worktree 布局），按任务工作区收窄会挡住正常验证；且与现有先例一致。
- 审批口径：免交互审批、按策略放行 / 拒绝。这和 issue 字面的「默认需审批」有出入，见 6.1 D2。
- 可选的后续加固（不进 #122）：给 controller 单独配读根集合；controller 形态默认 `redact: true`。

## 3. 验收映射（issue #122 共 5 条，任务里点名的前 4 条对应前四项）

| 验收条目 | 落地点 | 验证方式 |
| --- | --- | --- |
| 1. 可读指定文件（支持行范围）并按 pattern 检索内容，结果格式与 worker 版一致 | 同一工厂（2.1） | 单测断言同输入下 controller 形态与 worker 形态输出逐字一致（放行场景），含三种截断标记 |
| 2. permission 有效，拒绝时返回明确错误 | 工具内策略门（1.3、2.1） | 单测覆盖：home 内放行、敏感路径拒绝、home 外拒绝、符号链接祖先指向 home 外拒绝；拒绝文案回显调用方路径 |
| 3. 提示词含「简单验证 / 信息收集」指引 | controller-prompt.ts 新节（2.3） | prompt 段落断言 / 快照测试 |
| 4. worker 会话与 transcript 不受影响；工具枚举与 permission 口径同步 | createWorkerTools 调用点不动（index.ts:246、251） | 既有 `read-file.test.ts`、`search-files.test.ts` 保持全绿；controller 工具枚举测试同步更新 |
| 5. ACP 桥不受影响 | 不动 `SAFE_WAYANG_MCP_TOOLS`（permission-bridge.ts:150-153） | 既有 `permission-bridge.test.ts` 不改且全绿 |

桌面渲染影响：

- 复用命名方案：`read_file` 已有专用渲染器（renderers/read-file.ts），controller 的工具行按名字命中即可，预计零新增条目。前提是查找按工具名跨通道生效。【推断，待核实 getToolRenderer】`search_content` 目前是否有专用条目也未核实，没有则走 DefaultToolItem 兜底。
- 若改用新名（`read_controller_file` / `search_controller_content`）：需在 `renderers/controller-tools.ts` 加两条轻量条目——`{ name, label: '读取文件', summary: args.path, fields: path / offset / limit / maxChars + 结果（code，限行） }` 与 `{ name, label: '检索内容', summary: args.query, fields: query / path / include + 结果 }`，并同步 `tool-renderers-coverage` 测试。

## 4. 风险

| 风险 | 说明 | 对策 |
| --- | --- | --- |
| 上下文膨胀 | 结果永久进 controller 上下文并每次唤醒重发（#97）；每个读操作本身又是一次全上下文请求 | 默认上限收紧（2.1）+ 提示词约束读取次数（2.3）；上线后按 #97 的用量口径观察 |
| 同步 grep 阻塞 | `execSync` 最长 15 秒（search-content.ts:38），可能卡住同进程的 controller | controller 形态改异步 `execFile` |
| 敏感内容经内容检索泄露 | 只门禁目录挡不住允许目录内的敏感文件 | 命中文件逐个过策略后过滤（2.1） |
| controller 越界干活 | 把步数花在自己读而不是派发 | 结构上无写 / 执行工具；提示词写明边界 |
| 与 #120 的落地顺序 | 快照基线互相影响 | 见 2.4 |
| 正则方言 | query 直接交给 grep（BRE），LLM 易写 JS 风格正则 | 低风险，description 里点明；worker 版同样存在 |
| 路径规范化差异 | worker 版 `search_content` 只 `resolve`、未规范化；本次只给 controller 形态补规范化，worker 行为不动 | 明确不改 worker 路径，满足验收第 4 条 |

顺带发现（不在 #122 范围）：controller 现有的 `search_files` 结果没有条数上限（search-files.ts:69-70），大范围 glob 同样会撑爆上下文。

## 5. 测试与门槛

新增单测：controller 形态 `read_file`（放行、三类拒绝、默认上限生效、与 worker 输出一致）；controller 形态 `search_content`（门禁、敏感文件后过滤、条数截断、grep 退出码 1 返回 No matches found）；prompt 指引段落；controller 工具枚举。门槛：`pnpm run lint`、`pnpm exec vitest run`、`pnpm run build`。

## 6. 需确认的决策点与待核实项

决策点：

- D1 命名：复用 `read_file` / `search_content`（推荐，贴合 `search_files` 先例、桌面零改动）还是新名。
- D2 审批：免交互审批 + 策略门（推荐）还是 issue 字面的「默认需审批」。现有架构下 controller 自身工具没有审批通道，做真审批要新开机制，且会与 #97 的成本目标冲突。
- D3 `redact` 默认值：建议与 worker 一致默认 false。改成默认 true 的收益有限（敏感文件本就被列表挡住），代价是源码里 `token: user.token,` 这类行会被整段打码，影响验证。
- D4 提示词：先硬编码（推荐）。
- D5 上限参数名：`maxChars`（推荐）还是 `maxBytes`。

待核实（实施前补看）：

1. `controller-prompt.ts` 的内部分节、现有工具段落的写法与插入位置。
2. controller 代理装配处是否给 `createControllerTools` 的返回值再包一层 permission middleware（间接证据指向没有）。
3. `common.ts` 里 `MAX_RESULT_CHARS` 的取值与 `safeExecute` 的错误返回格式。
4. 桌面 `getToolRenderer` 是否按工具名跨通道查找；`search_content` 现在有无渲染条目；coverage 测试的断言口径。
5. 是否已有断言 controller 工具枚举的测试需要同步。
6. `decideAccess` 的完整规则（`sensitiveMode` 取值、`extraWorkspaceRoots` 语义）。
7. puppet worker 是否与 controller 同进程。
8. `ControllerToolDeps` 中 `workspaceDir` / `generalWorkspaceDir` / `undeclaredWorkspace` 的语义。

建议实施顺序：read-file.ts 工厂扩展 → search-content.ts 门禁 + 后过滤 + 上限 → index.ts 注册 → controller-prompt.ts 指引 → 单测 → 桌面确认 → 三道门槛。
