# add_task 漏传 title 的修复实施方案（issue #133）

状态：方案稿（只读调研产出，未落盘、未改代码）。方向以 issue #133 为准，对照备忘录 `add-task-title-missing-research.md`（597a6b3）逐项标注对齐情况。

标注约定：【实测】= 本轮读码或读 issue 原文核实；【推断】= 本轮未验证；【引用】= issue #133 给出的数据，未复算。下文路径省略前缀 `packages/core/src/`。

## 0. 结论

- 方向不变，按 issue 的三层实施：(1) SDK 的 `experimental_repairToolCall` 兜底，作为主修复；(2) schema describe 与提示词写明「title 必填且写在 description 之前」；(3) 落盘的校验错误瘦身。`title` 保持必填，不改成 optional。
- 与备忘录的关系：issue 取的是备忘录的 R2（repairToolCall），而不是备忘录推荐的 R1（title 改 optional、execute 内派生）。R1 的首行清洗规则只以「小模型失败时的启发式兜底」形式保留在修复函数里。备忘录标注「未核对」的 controller 调用点，本轮已补齐：controller 走 `streamText`，接入点是 `services/agents/controller-agent/turn-run.ts:87`。
- 改动全部在 core：9 个文件，其中 2 个新增。CLI 与桌面端同时生效；protocol、桌面端、CLI 的代码不动。

## 1. 现状复核

| # | 项 | 位置 | 核实结论 |
|---|---|---|---|
| 1 | add_task schema | `services/tools/add-task.ts:401-423` | `title: z.string().max(50)`（:404）必填且排第一；`description`（:405）必填；其后是 priority(.default)、workerType(optional)、multiStage(.default)、assignToWorker、workspace、allowedDirs、runTimeoutMs(optional，已废弃)。工具描述在 :402。【实测】 |
| 2 | execute 入参与 TaskDetail 组装 | `add-task.ts:424-427`（解构 9 个入参）、:484（`options?.toolCallId`）、:490-505（TaskDetail） | `title` 在 :492 原样写入，没有任何缺省或派生逻辑。【实测】 |
| 3 | 成功结果文案 | `add-task.ts:511-515`（复用 worker）、:521-526（已启动 worker）、:528-532（排队） | 三处成功返回都经 `withWorkspaceRules`（:382-393）。:510 是「worker 无法接收」的失败返回。【实测】 |
| 4 | 工具装配 | `services/tools/index.ts:169-186`；依赖接口 `AddTaskToolDeps` 在 `add-task.ts:18`，`ControllerToolDeps` 在 `index.ts:94-147` | 只是装配入口，没有额外校验。【实测】 |
| 5 | SDK 层校验链路 | `services/tools/common.ts:56-67`（`defineTool`，:66 把 zod schema 直接作为 `inputSchema`）、:33-50（`safeExecute`） | 校验失败时 execute 不运行，safeExecute 的 try/catch 不介入。【实测】 |
| 6 | SDK 修复流程 | `ai` 6.0.218；`dist/index.mjs:3998-4021`（JSON 解析加 schema 校验，失败抛 `InvalidToolInputError`）、:3930-3959（有修复钩子则先调用；返回 null 则原样抛出；返回非空则重新解析校验）、:3960-3976（落成 `invalid: true` 的调用） | 与 issue 描述的流程一致。每个调用只有一次修补机会；修复函数抛错时被 `ToolCallRepairError` 替换。【实测】 |
| 7 | 钩子类型 | `ai/dist/index.d.ts:1218-1227`（`ToolCallRepairFunction`）、:1173-1184（`InvalidToolInputError`）、:4941（`ToolCallRepairError`）、:2823（`streamText` 的 `experimental_repairToolCall`） | 入参含 `toolCall / tools / inputSchema / system / messages / error`，返回 `Promise<ToolCall \| null>`。【实测】 |
| 8 | 校验失败的落盘 | `services/agents/utils/build-assistant-entry.ts:126-149` | tool-error part → `errorText`（:135）→ `clampToolOutput`（:141）→ `isError: true`、`status: 'failed'`、`errorType: 'ToolInputValidationError'`（:143-145）。【实测】 |
| 9 | controller 的 LLM 调用点 | `controller-agent/turn-run.ts:87-131` → `services/agents/base-agent.ts:163`（`streamLoop`）→ :258-281（`streamText`） | controller 走 `streamText`，不是 `generateText`。core 与 apps 的非测试代码里，`generateText` 只有 `context/compaction.ts:110`（摘要器）。【实测】 |
| 10 | controller 装配 | `services/agents/controller-agent.ts:86`（`createControllerTools`）、:149（`new ControllerAgent(...)`）；`controller-agent/agent-base.ts:62-76`（构造）、:80-81 | `recorder` 先创建，再同时交给工具层与 agent，这是现成的共享范式，自动补全标记照此传递。【实测】 |
| 11 | tool-call-recorder 覆盖面 | `services/agents/utils/tool-call-recorder.ts:92-129` | 只在 execute 包装层登记（:110），校验失败的调用没有记录。包装用 `...def`（:105）保留 `inputSchema`，`options` 原样透传（:107-112），`toolCallId` 不变。【实测】 |

31% 数据口径【引用】：来自桌面端 1.0.1 的 dogfooding 会话 `20261205-110426-k0hu`，controller 模型 GLM-5.3-flash，取 12-10 22:00 前后的快照。`add_task` 调用 154 次，失败 48 次（31.2%），全部是 `title` 缺失（`invalid_type`，`path: ["title"]`）。判别变量是键顺序：先写 `description` 的 48 次全部失败，先写 `title` 的 106 次全部成功。每次失败中位数 22 秒、1,718 output token，然后整个上下文重发一次。

## 2. 与备忘录 R1 / R2 / M / B 层的对齐

| 备忘录条目 | issue #133 的取法 | 对齐结论 |
|---|---|---|
| R1 服务端派生（title 改 optional，execute 内派生） | 不采纳。title 保持必填，由 controller 撰写 | 不一致，以 issue 为准。本方案不含派生路线 | 
| R1 的 `resolveTaskTitle` 清洗规则 | 移入修复函数，作为小模型失败时的启发式兜底 | 部分吸收（见 3.1.5） |
| R1 的「无有效首行时返回可操作错误」 | 无有效首行时返回 null，保留原始校验错误，走现有重试 | 语义一致：都不创建空标题任务。表现不同：仍是校验失败 |
| R1 的结果回显「derived from description」 | 改为 add_task 成功结果里追加「本次 title 是自动补全，下次自己写」 | 目标一致（告知 controller），措辞与位置不同 |
| R2 repairToolCall 确定性修补 | 第 1 层，主修复 | 采纳 |
| R3 provider strict 模式 | 不做 | 一致 |
| M1 描述文案 | 第 2 层。文案改为「必填，且必须写在 description 之前」 | 采纳，措辞不同。备忘录里「tool description 首句改写」未纳入 issue，本方案不做 |
| M2 schema 瘦身（移除 runTimeoutMs） | 未纳入 | 不做，超出 issue 范围 |
| M3 zod 自定义错误文案 | 第 3 层：在落盘层改写成结构化文本 | 目标一致，实现位置不同 |
| B1 保留 invalid、tool-error、重试链路 | 修复函数返回 null 即走原路径 | 一致 |
| B2 观测 | 自动补全 warn 日志；失败数沿用落盘的 tool-error 结果 | 采纳。接入点本轮已核对，见 3.1.7 |
| B3 派生失败的保守回退 | 同 R1 第三行 | 一致 |
| 备忘录未核对项：generateText 还是 streamText、钩子接入点 | — | 本轮补齐：`streamText`（`base-agent.ts:258`），接入点 `turn-run.ts:87`【实测】 |
| 备忘录定性：主因是 title 属派生性冗余字段（假设） | issue 实证：判别变量是先写哪个键 | issue 的数据更具体，备忘录的假设未被证实。本方案不依赖该假设 |

## 3. 方案细化

### 3.1 第一层：修复钩子兜底（主修复）

#### 3.1.1 `base-agent.ts` 透传

- `StreamLoopOptions`（`base-agent.ts:63-92`）在 `prepareStep`（:87）之后增加 `repairToolCall?: ToolCallRepairFunction<ToolSet>`（注释：Tool-call repair hook forwarded to streamText's experimental_repairToolCall. Runs when a tool call fails input validation (or names an unknown tool), BEFORE the invalid call is reported back to the model. Return a repaired tool call to execute it as a normal call; return null to keep the SDK's default invalid / tool-error / retry path. Must never throw — the SDK replaces the original error with ToolCallRepairError when it does.）
- `streamText` 调用处（`base-agent.ts:258-281`）在 :266 之后加一行，写法与 `prepareStep` 相同：`...(opts.repairToolCall && { experimental_repairToolCall: opts.repairToolCall })`。
- `ToolCallRepairFunction` 与 `PrepareStepFunction` 从 `ai` 的同一条 import 引入。
- 不传该选项的调用方入参不变。worker 不直接调 `streamLoop`，走 `base-agent.ts:388` 的内部包装【推断】，同样不传。【实测：两处调用点均未传】

#### 3.1.2 controller 接入位置

调用链【实测】：`ControllerTurnRun._run`（`turn-run.ts:44`）→ `this.streamLoop({...})`（:87-131，tools 在 :94）→ `BaseAgent.streamLoop`（`base-agent.ts:163`）→ `streamText`（:258）。

- 在 `_run` 内、:87 之前构造修复函数，并作为 `repairToolCall` 传入。
- 必须每轮构造，不能放在构造函数里：`this.resetAbortController()`（`turn-run.ts:27`）每轮换 abort 通道，`this.refreshModel(...)`（:35）每轮重解析模型，修复函数要闭包当轮的信号与模型。
- 自动补全标记的共享照 `recorder` 的做法：在 `ControllerAgent.create()` 里、调 `createControllerTools`（`controller-agent.ts:86`）之前创建，同时传给工具层和 `new ControllerAgent(...)`（:149）。构造函数（`agent-base.ts:62-76`）在 `controllerRules` 之后加一个可选参数并保存为字段。
- 模型绑定取 `this.model`（`base-agent.ts:259` 用的同一实例）。它的可见性本轮未读：若是 private，加一个 protected 访问器。【待确认】

#### 3.1.3 修复函数

新增 `services/agents/controller-agent/tool-call-repair.ts`，导出纯函数工厂 `createAddTaskTitleRepair(deps)`。`deps` 含 `tools`、标记表、`generateTitle`、`logger`。

修复函数逻辑（伪代码）：
```
return async ({ toolCall, tools, error }) => {
  try {
    if (toolCall.toolName !== 'add_task') return null;
    if (!InvalidToolInputError.isInstance(error)) return null;   // NoSuchToolError 不处理
    const args = parseArgs(toolCall.input);                       // 字符串 → JSON.parse；非字符串视为 null
    if (args === null || typeof args !== 'object' || Array.isArray(args)) return null;
    if ('title' in args) return null;                             // 其它校验错误原样保留
    if (typeof args.description !== 'string') return null;        // 没有可用的标题来源

    let title = cleanTitle(await deps.generateTitle(args.description));   // ① 小模型
    let source: 'llm' | 'heuristic' = 'llm';
    if (title === '') { title = deriveTitleFromDescription(args.description); source = 'heuristic'; }  // ② 启发式
    if (title === '') return null;

    const parsed = await tools.add_task.inputSchema.safeParse({ title, ...args });   // ③ 预先校验
    if (!parsed.success) return null;

    deps.tracker.register(toolCall.toolCallId, source);                                 // ④ 标记 + 日志
    deps.logger.warn({ agent: 'controller', toolCallId: toolCall.toolCallId, source, title },
      'add_task title auto-completed: controller omitted the required title');
    return { ...toolCall, input: JSON.stringify({ title, ...args }) };
  } catch {
    return null;                                                  // 任何内部错误都不外抛
  }
};
```

要点：
1. 返回后 SDK 会再跑一次 `doParseToolCall`（`index.mjs:3958`）。通过后按正常调用执行，`toolCallId` 不变，add_task 的 execute 读到的 `options.toolCallId`（`add-task.ts:484`）就是标记表里的键。【实测】
2. 预先校验用的是钩子入参里的 `tools`（即传给 `streamText` 的 `this.tools`）。它被 `recordToolCalls` 包装过，但 `inputSchema` 被保留（`tool-call-recorder.ts:105`）。【实测】
3. `description` 也缺失、或其它字段不合法时，预先校验不通过返回 null，模型看到原始报错并照旧重试。【实测：流程】
4. 补全后的 input 写成 `title` 在第一位。落盘的 tool-call 记录取的是 SDK 校验后的解析值，按 schema 键序输出时 `title` 本来就在首位【推断：zod 行为，未核对】。实施时在单测里断言落盘 input 的首键是 `title`。
5. 整轮已 abort 时直接返回 null，不发小模型请求也不补全。

#### 3.1.4 小模型生成标题

- 写法照 `context/compaction.ts:107-115`：新建 `AbortController`，`setTimeout` 超时，`try / finally` 清理定时器，`generateText({ model, system, prompt, abortSignal })`。
- 模型用 controller 自己的绑定。不透传 `resolvedModel` 的 temperature 与 maxOutputTokens（`base-agent.ts:270-271`），避免过小的输出上限把结果截成空串。【设计决策】
- `system` 要求：只输出标题本身，不超过 50 个字符，语言与 description 一致，不带引号、井号或 Markdown。`prompt` 传 description 全文。
- 超时建议 8 秒（`ADD_TASK_TITLE_TIMEOUT_MS`，实施时按模型延迟定）。只调一次，不重试。摘要器的 60 秒超时加多次重试不适合这里：钩子在步骤关键路径上，issue 实测现状每次失败中位数 22 秒，补全耗时应明显低于它。【引用 + 设计决策】
- 信号取当轮 abort 信号与超时信号的合并（`AbortSignal.any`）。运行环境是否支持未核对。【待确认】
- 失败、超时、返回空串三种情况都退化为启发式，并打一条 debug 日志记原因（`llm_error` / `llm_timeout` / `llm_empty`）。
- `base-agent` 的空闲 watchdog（`base-agent.ts:72-76`，默认 5 分钟）在钩子期间是否暂停未核对。即使没有暂停，8 秒也远小于默认阈值；若用户把 `llmIdleTimeoutMs` 配得更短则可能误触发。【推断】

#### 3.1.5 启发式清洗规则

`deriveTitleFromDescription(description)` 纯函数，规则取自备忘录 R1 的 `resolveTaskTitle`：
1. 按换行拆分，逐行处理。
2. 跳过空白行与围栏行（行首三个反引号或波浪号）。
3. 去掉行首 Markdown 前缀（可重复）：标题 # 到 ######、无序列表 - * +、有序列表 数字. 或 数字)、引用 >；再去掉两端 `**`、`__`、`*`、`_`。
4. 去掉后为空的行跳过，继续下一行。
5. 去掉行尾闭合井号，内部空白折叠成单个空格，两端 trim。
6. 按 Unicode 码点截断到 50（`Array.from(s).slice(0, 50).join('')`），同时保证 `s.length <= 50`。zod `.max(50)` 按码点还是 UTF-16 码元计数未核对，两个上限都满足则两种口径都合法。【待确认】
7. 没有有效行时返回空串，调用方返回 null。

`cleanTitle` 用于小模型返回值：trim，去掉两端引号、反引号、井号、星号，折叠空白，同样截断。结果为空串则退化为启发式。

#### 3.1.6 标记表与 add_task 的结果回显

- 标记表（`TitleRepairTracker`）用一个集合：`register(toolCallId, source)` 记录，`isTitleAutoCompleted(toolCallId)` 查询（查询即删除，不跨轮常驻）。add_task 在 execute 入口读取，各条提前返回路径也消费。兜底加容量上限（如超过 1000 条丢最旧）。
- `AddTaskToolDeps`（`add-task.ts:18`）与 `ControllerToolDeps`（`tools/index.ts`）各加可选的 `isTitleAutoCompleted`，在 `createControllerTools`（:171-186）透传。
- `add-task.ts` 的 execute 在解构之后（:427 之后、任何提前返回之前）读取标记生成说明；三处成功返回（:512、:523、:529）在交给 `withWorkspaceRules` 之前追加。:510 的失败返回不追加。
- 说明文案（工具结果里用英文）：`Note: the title was auto-filled from the description because this call omitted it. Write the title key yourself next time — as the FIRST key.`
- controller 自己写了 `title`、依赖未注入、或没有 `toolCallId` 时，说明为空串，结果逐字节不变。

#### 3.1.7 日志与指标

- 每次自动补全一条 warn，字段：`agent`、`toolCallId`、`source`（`llm` 或 `heuristic`）、`title`、`durationMs`。这条日志就是 issue 验收里「自动补全的次数」。
- `source` 占比要留意：`heuristic` 偏高说明小模型调用常失败；`llm` 占 100% 且自动补全数等于总调用数，说明模型从不写 title。

#### 3.1.8 边界

- controller 不再看到这类失败，靠结果说明与提示词约束。
- 补全的 title 会写进 TaskDetail（`add-task.ts:492`）并对用户可见。质量主要靠小模型；启发式标题可能断词或是套话，只在 LLM 失败时出现，且可从日志分辨。
- 同一步里多个调用都缺 title 时，SDK 串行还是并发调用修复函数未核对。函数自身无共享可变状态，两种情况都正确；最坏情况是多个小模型请求延迟叠加。【推断】

### 3.2 第二层：schema describe 与提示词

- `add-task.ts:404`：`Required. Brief task title, max 50 characters. Write this key FIRST, before description.`
- `add-task.ts:405`：`Detailed task description for the Worker. Write it AFTER the required title key.`
- `services/agents/prompts/controller-prompt.ts:61` 起的 Task delegation 段落里，在「How to write a good task description」（:78）之前加一小节，给出实参顺序示例，并提醒一步里创建多个任务时每个调用都带自己的 `title`。模板字符串里的反引号按现有写法转义（:73-76）。
- schema 的类型不变：`title` 仍是 `z.string().max(50)`，只改 describe 文本。
- 这一层针对的是判别变量（先写哪个键），成本低，但对模型书写顺序的实际影响没有对照数据，不作为效果保证。

### 3.3 第三层：校验错误瘦身

改动点在 `build-assistant-entry.ts:126-149` 的 tool-error 分支。新增纯函数 `formatToolInputValidation({ toolName, error, input })`，建议放在 `services/agents/utils/format-tool-input-error.ts`。

渲染规则：
1. 首行 `Invalid input for tool <toolName>.`
2. 问题行，每个问题一行。`invalid_type` 且实收为 undefined 写 `Missing required: <字段> (<期望>)`；其它 `invalid_type` 写 `<字段>: expected <期望>, received <实收类型>`；`too_big` 写 `<字段>: must be ≤ <上限>`；枚举值错误写 `<字段>: expected one of a, b, c`；无法识别的问题码退回 `<字段>: <message>`。另加一张小静态提示表，让 `add_task.title` 显示为 `string, max 50 chars`，与 issue 的示例一致。
3. 实收行 `Received:` 后只列键名、类型与字符串长度（`description (string, 1191 chars)`、`priority ("high")`、`multiStage (false)`），不列内容。实参无法解析时写 `Received: unparseable argument text (N chars)`。
4. 修复行。add_task 缺 title 时与 issue 示例逐字一致：`Fix: resend with title as the FIRST key; the description can be reused from your previous call.` 其它情况写通用的「补齐上面列出的字段后重新调用，其余实参可复用」。
5. 错误形态无法识别时退回两行通用文本，不带任何实参。

输入来源与识别：
- 实收摘要取 `part.input`。tool-error part 自带该字段（`ai/dist/index.d.ts:746`、:759）。【实测】
- 问题明细：`part.error` 是 `InvalidToolInputError` 实例时取 `error.cause.issues`（`index.mjs:154` 保存 cause）【实测】；是字符串时按前缀 `Invalid input for tool <toolName>`（默认 message 格式 `index.mjs:152`）识别并解析其后的问题数组，解析失败走第 5 条兜底。
- 只对输入校验错误启用。execute 抛出异常形成的 tool-error（`index.mjs:2929-2938`）保持现有文本路径。
- `clampToolOutput`（:141）与 `isError / status / errorType`（:143-145）不变。
- 影响范围与 issue 一致：只影响落盘记录及其后的各轮。同一轮内 SDK 自己拼的重试消息仍是原文，只存活一步。

实施第一步必须先做的事：取一条真实落盘样本，确认整段实参的回显位于 tool-error 的结果文本里，并固定 `part.error` 的实际形态。本轮只确认了 SDK 默认 message 本身不含实参（`index.mjs:152`），没有定位到回显拼接点。SDK 在多处把 error 先转成字符串再放进 tool-error（`index.mjs:4752-4758`、:6576-6586），实现要同时兼容实例与字符串。【实测 + 推断】

## 4. 关于派生路线

不采用「title 改 optional、execute 内派生」。issue 约束写明 title 保持必填，由 controller 撰写。对应关系：schema 不改只改 describe 文本；execute 内派生 → 修复函数内的小模型生成 + 失败时启发式兜底，execute 不变；成功结果回显 → 追加「本次 title 为自动补全，下次自己写」。

## 5. 改动清单

| # | 文件 | 改动 |
|---|---|---|
| 1 | `services/agents/base-agent.ts` | `StreamLoopOptions` 增加 `repairToolCall`（:87 之后）；`streamText` 处透传 `experimental_repairToolCall`（:266 之后）；引入类型 |
| 2 | `services/agents/controller-agent/tool-call-repair.ts`（新增） | `createAddTaskTitleRepair`、`deriveTitleFromDescription`、`cleanTitle`、`TitleRepairTracker`、小模型调用封装与超时常量 |
| 3 | `services/agents/controller-agent/turn-run.ts` | `_run` 内每轮构造修复函数，传入 :87 的 `streamLoop` |
| 4 | `services/agents/controller-agent/agent-base.ts` | 构造函数增加可选的标记表参数并保存为字段（仿 `recorder`，:68、:80） |
| 5 | `services/agents/controller-agent.ts` | `create()` 内创建标记表（:86 之前），传给 `createControllerTools` 与 :149 的构造调用 |
| 6 | `services/tools/index.ts` | `ControllerToolDeps` 增加 `isTitleAutoCompleted`；:171-186 透传 |
| 7 | `services/tools/add-task.ts` | `AddTaskToolDeps`（:18）增加查询函数；:404、:405 的 describe；execute 入口计算说明；:512、:523、:529 追加说明 |
| 8 | `services/agents/prompts/controller-prompt.ts` | :61 段落内增加实参顺序小节 |
| 9 | `services/agents/utils/build-assistant-entry.ts`（+ 新增 `format-tool-input-error.ts`） | :126-149 的 tool-error 分支改用结构化文本 |

合流方式：属 core 改动，按 AGENTS.md 先落 main（`feat/xxx` 向 main 开 PR，正文写 `Fixes #133`），合入后桌面线 `git rebase main` 同步。纳入版本时把 issue 同步写进对应 CHANGELOG 段落的规划。

## 6. 测试清单

单测：
1. `tool-call-repair`（新增 `controller-agent/__tests__/tool-call-repair.test.ts`）：缺 title 时补全且返回值能被真实 add_task schema 解析、标记表有记录；已有 title 返回 null；非 add_task 返回 null；非 `InvalidToolInputError` 返回 null；补全后仍不合法返回 null（description 也缺失、priority 非法各一例）；小模型失败/超时/空串三种情况退化为首行；任何内部错误返回 null 不抛出；输出 JSON 首键是 `title`；补充：input 非法 JSON、数组、原始值返回 null；description 空白/只有围栏行或空行返回 null；多级 Markdown 前缀与围栏行清洗；含 emoji 与扩展区汉字的码点安全截断。
2. `TitleRepairTracker`：登记、查询即删除、容量上限。
3. `base-agent`（新增 `agents/__tests__/base-agent-tool-repair.test.ts`，现有 `base-agent.test.ts` 在 :7-23 把 `ai` 整体 mock 掉，端到端用例放独立文件）：用 `ai/test` 的 `MockLanguageModelV3` 与 `simulateReadableStream` 构造「缺 title 的 add_task 调用」模型，断言钩子被调用、execute 被执行；不传 `repairToolCall` 时 `streamText` 入参不含该键；钩子返回 null 时仍产生 invalid tool-error。
4. `add-task`（新增 `tools/__tests__/add-task-title-auto-completed.test.ts`）：自动补全时三种成功结果都带说明；controller 自己写 title 时结果逐字节不变；依赖未注入或没有 `toolCallId` 时结果不变；schema 里 title 仍必填。
5. `build-assistant-entry`（新增 `agents/utils/__tests__/build-assistant-entry.test.ts`，现有目录无同名测试文件【实测】）：add_task 缺 title 的结构化报错内容与长度；worker `edit_file` 漏 `path`；实参为无法解析的字符串；execute 抛出的非校验错误文本不变；截断仍生效。

门槛：`pnpm run lint`、`pnpm exec vitest run`、`pnpm run build`。

## 7. 验收映射

| issue #133 验收项 | 验证方式 |
|---|---|
| 缺 title 的调用不再产生校验错误，任务直接创建成功，title ≤ 50 字符 | 单测 1、3；联跑一轮 dogfooding，核对任务已创建与标题长度 |
| controller 显式写了 title 时行为不变 | 单测 1（已有 title 返回 null）、4（结果逐字节不变） |
| title 在 schema 里仍是必填 | 单测 4（缺 title 的 `safeParse` 失败）；schema 类型未改 |
| 其它工具的校验失败行为不变：仍然报错、仍然可重试 | 单测 1（非 add_task 返回 null）、3（返回 null 仍产生 tool-error）、5（`edit_file` 漏 `path`） |
| 落盘的校验错误不再包含整段实参 | 单测 5；联跑时抽查落盘的 tool-error 结果 |
| 同一批 controller 场景下校验失败数降到 0，日志里能看到自动补全次数 | 见度量口径 |
| 门槛全绿 | 实施后跑三条命令并记录结果 |

度量口径：
- 失败数：会话落盘里 `toolName === 'add_task'` 且 `errorType === 'ToolInputValidationError'` 的结果条数（`build-assistant-entry.ts:136-146`）。修复前后同一口径。
- 总调用数：`add_task` 的调用记录条数，与 issue 的 154 同口径。
- 自动补全数：warn 日志 `add_task title auto-completed` 的条数，按 `source` 分列。
- 对比方式：同一组 dogfooding 任务集各跑一轮，报告失败数、总调用数、自动补全数。「降到 0」按「title 缺失类失败为 0」判定，其它类型失败单独列出。
- 不能从 `ToolCallRecorder` 取失败数：它只登记运行过的 execute（`tool-call-recorder.ts:110`），校验失败的调用没有记录。备忘录 B2 的接入点以此为结论。【实测】
- 修复前基线直接引用 issue 的 48 / 154。【引用】

## 8. 未核实项

1. 整段实参回显的精确拼接点，以及 `onStepFinish` 里 `part.error` 是实例还是字符串（见 3.3 末尾）。
2. zod `.max(50)` 的计数单位（码点还是 UTF-16 码元）。
3. SDK 对同一步内多个 invalid 调用是串行还是并发调用修复函数。
4. `base-agent` 空闲 watchdog 在钩子执行期间是否暂停。
5. `this.model` 的可见性（决定是否要加访问器）。
6. `AbortSignal.any` 在运行环境里是否可用。
7. `ai/test` 在仓库现有测试里是否有使用先例；controller-agent 现有测试的目录约定。
8. 提示词与 describe 对模型键顺序的实际影响（issue 已注明无对照数据）。
9. issue 的 31% 及各项分布数据未复算。

---

更正一处笔误：3.1.1 第二条的示例应直接写作 `...(opts.repairToolCall && { experimental_repairToolCall: opts.repairToolCall })`；改动清单第 7 行的文件路径是 `services/tools/add-task.ts`。
