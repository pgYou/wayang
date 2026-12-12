# 提示词调优、core 注入与配置页（issue #120）现状调研与方案

> 状态：调研与方案草案，未实施。基线：main @ 7b4ae8a。
> 范围：`prompts/` 现状盘点、三层能力设计、方案对比与分期、风险、验收映射。
> 证据口径：`文件:行` 均为基线上的读码结果；`config.ts` 指 `packages/protocol/src/types/config.ts`，其余路径省略 `packages/core/src/services/` 前缀时按首次出现的全路径理解。标「未核实」的是本次没有逐行确认的点。

## 0. 结论摘要

- 现状：提示词硬编码在 `packages/core/src/services/agents/prompts/`（9 个文件、1141 行），由 3 个角色构建函数在 agent 构造或 run 开始时求值一次。controller / puppet 的结果是 system prompt；claude-code / ACP 的结果是拼在首条用户消息前的「任务前缀」。没有任何外部配置入口。
- 第三方通道没有 system prompt 通路：ACP 的 `session/new` 只带 `cwd` 与 `mcpServers`；claude-code 的 SDK 支持 `systemPrompt` 但 core 没用。这两个角色只能注入任务前缀。
- 方案：新增顶层配置段 `prompts`，四个角色 `controller` / `puppet` / `claudeCode` / `acp` 各支持 `override`（整段替换）与 `prepend` / `append`（片段追加）。优先级为「内置默认 < 片段追加 < 整段替换」，未配置时原字符串原样返回。首期不做运行中热更，重启后生效。
- 分期：P1 落注入层（protocol + core，手编配置即可用），以 #122 的 controller 提示词指引作为首个调优消费者；P2 落桌面「提示词」配置页。

## 1. 现状调研

### 1.1 prompts/ 目录全量盘点

| 文件（行数） | 导出 | 拼接方式 | 被谁引用 |
|---|---|---|---|
| `controller-prompt.ts`（458） | `buildControllerSystemPrompt(ctx, skills, opts?)`、`ControllerPromptOptions`、`ControllerDynamicContext`（`:423-442`） | `assemble()` 以空行拼 11 段（`:443-457`）：IDENTITY、RESPONSE_STYLE、TOOL_USAGE、PLANNING_TOOLS、SIGNAL_HANDLING、Working principles、HARD_CONSTRAINTS、worker 列表（读 `ctx.config.workers`）、Skills 目录、Environment、AGENTS.md 规则段（排最后） | `agents/controller-agent/agent-base.ts:92` |
| `worker-prompt.ts`（206） | `buildWorkerSystemPrompt(ctx, skills, workspaceDir?)`（`:182`） | `assemble()` 拼 13 段（`:188-205`）：IDENTITY、LANGUAGE_RULES、TOOL_USAGE、EXECUTION_STRATEGY、PROJECT_CONVENTIONS、项目规则（AGENTS.md / CLAUDE.md）、QUALITY_RULES、WORK_DISCIPLINE_SECTION、HARD_CONSTRAINTS、CONTROLLER_COMMUNICATION、PROGRESS_REPORTING、Skills 目录、Environment | `agents/worker-agent.ts:135` |
| `third-party-prompt.ts`（39） | `buildThirdPartyPrompt(skills)`（`:33`） | 模块级常量 `RULES`（`<Rules>` 包裹，`:12-22`）+ Skills 目录（带路径）+ `---`，用 `\n\n` 连接并补尾部空行（`:38`）；返回可直接拼在任务描述前的前缀 | `agents/claude-code-worker/worker-run.ts:266-267`、`agents/acp/acp-worker-run.ts:261` |
| `work-discipline.ts`（59） | `WORK_DISCIPLINE_SECTION`（`:23`）、`WORK_DISCIPLINE_RULES`（`:53`） | 片段：worker 用段落版，第三方用逐条数组版 | `worker-prompt.ts:12`、`third-party-prompt.ts:10` |
| `controller-rules.ts`（149） | `loadControllerRules`、`CONTROLLER_RULES_FILENAME`、`CONTROLLER_RULES_MAX_BYTES`（32KB，`:41`） | 启动时读 home 与 cwd 的 AGENTS.md，渲染成 `# Project rules` 段，超限截断 | `agents/controller-agent.ts:81-84` |
| `project-rules.ts`（97） | `findProjectRules`、`buildProjectRulesSection`、`PROJECT_RULES_MAX_LENGTH`（8000，`:29`） | 从任务 workspace 向上找 AGENTS.md / CLAUDE.md | `worker-prompt.ts:197` |
| `prompt-utils.ts`（102） | `assemble`、`section`、`kvBlock`、`buildEnvironment`、`buildSkillCatalog` | 原子工具；`assemble()` 以 `\n\n` 连接非空段（`:13-17`）；Environment 含日期、OS、Shell、Home、Workspace（`:57-75`） | 三个角色构建函数 |
| `summarizer.ts`（17） | `SUMMARIZER_SYSTEM_PROMPT`、`buildSummarizerPrompt` | 压缩摘要调用的 system prompt，独立小调用 | `agents/context/compaction.ts:112-113` |
| `index.ts`（14） | 桶文件 | 无 | `agent-base.ts:19`、`worker-agent.ts:23`、`controller-agent.ts:20`、`worker-run.ts:16`、`acp-worker-run.ts:29`、`compaction.ts:15` |

共同点：三个角色构建函数都是「静态常量段 + 动态段 → `assemble()` 拼接」。动态段包括 Environment（含当天日期，`prompt-utils.ts:58`）、Skills 目录、worker 列表、规则文件，所以「默认提示词」不是一份固定文本，而是随环境变化的。

现有测试没有快照基线：`agents/__tests__/worker-prompt.test.ts`、`controller-prompt-workers.test.ts`、`prompt-workspace.test.ts` 都是 `toContain` 式断言，三个文件里 `toMatchSnapshot*` 匹配数为 0。

### 1.2 注入点：提示词在 agent 构造链上怎么被拿到

| 角色 | 构造链与求值时机 | 持有与生命周期 |
|---|---|---|
| controller | `controller-agent.ts:81-84` 求 AGENTS.md 规则段 → `:149` `new ControllerAgent(...)` → `agent-base.ts:90-95` 把 `buildControllerSystemPrompt(ctx, skills, { rules })` 的结果传给 `new ContextManager(...)` | 会话内固定。`controller-prompt.ts:429-432` 与 `controller-rules.ts:15-17` 的注释写明规则只在构造时读一次，提示词对整个会话保持稳定 |
| puppet | `task-execute-engine/worker-dispatch.ts:132` `new WorkerAgent(...)` → `worker-agent.ts:133-137` 构造函数内 `buildWorkerSystemPrompt(ctx, skills, workspaceDir)` → ContextManager | 每个 worker 实例一次；多阶段复用同一实例时不变（`worker-agent.ts:143-145`） |
| claude-code | `worker-dispatch.ts:150` → `worker-run.ts:266-267`：首条 SDK 消息 = `buildThirdPartyPrompt(this.skills)` + 任务描述（+ 排队的 controller 消息），`role: 'user'`（`:270-271`） | 每次 run 重算；前缀只在首条消息里 |
| acp | `worker-dispatch.ts:159` → `acp-worker-run.ts:261` `promptText = buildThirdPartyPrompt(this.skills) + task.description` → `:276` 经 `session/prompt` 的 text block 发出 | 每次 run 重算；后续轮次只发 controller 消息（`:326-329`），这些消息以 `promptText` 写入 worker 会话记录（`:332`）；首轮的会话条目只存任务描述（`:109-118`） |

补充：`compaction.ts:112-113` 的摘要器提示词不属于 agent 角色。`task-execute-engine/worker-wiring.ts`（`WorkerWiringEngine`，`:80`）只做进度上报等接线，不参与提示词构造。ACP 侧另有拒绝重发用的 `buildReissuePrompt`（调用点 `acp-worker-run.ts:326`，定义位置未核实），同样是发给 agent 的文本但不属于角色提示词。以上都不纳入本方案。

### 1.3 第三方通道：system prompt 能不能传

- ACP：`packages/core/src/services/acp/client.ts:201-208` 的 `sessionNew` 只发送 `{ cwd, mcpServers }`，提示词经 `session/prompt` 下发（`acp-worker-run.ts:276`）。协议使用面上没有 system prompt 参数。
- claude-code：SDK 的 `Options.systemPrompt` 支持 `string` 或 `{ type: 'preset', preset: 'claude_code', append?, excludeDynamicSections? }`（`packages/core/node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts:1460-1465`；依赖 `^0.2.98`，`packages/core/package.json:9`）。能力上可传，但 core 构造的 `options`（`worker-run.ts:102-116`）没有设置它，所以 Claude Code CLI 自带的 system prompt 生效，Wayang 规则以 user 消息前缀下发。该会话不开 `settingSources`（`worker-run.ts:90-96`）。
- 结论：本期对 claude-code / acp 两个角色，「提示词」指任务前缀，`override` / `prepend` / `append` 都作用在前缀上。把 `append` 映射到 SDK 的 `systemPrompt.append` 列为实验项，不进本期（见 4.3）。

### 1.4 配置管线先例与桌面到 core 的配置通路

`mcp.fallbackMs` 的路径（行级配置，校验后由 worker 在 run 时读取）：

1. 类型：`WorkerConfig.mcp`（`config.ts:198-206`）。
2. 校验：`config.ts:417-432` 检查对象形状、未知键、`enabled` 为布尔、`fallbackMs` 为正数。
3. 读取：`agents/acp/base-acp-worker.ts:476-478` 的 `acpUserConfig()` 把 worker 行断言成 `AcpWorkerUserConfig`（类型在 `:89-97`），`acp-worker-run.ts:96` 在每次 run 时取 `this.acpUserConfig().mcp?.fallbackMs`。

提示词配置与它的差别：不属于某一类 worker 行，controller、puppet、第三方都要读，所以应放在顶层配置段。

桌面端配置从编辑到 core 的完整通路（现状，均可复用）：

1. 渲染层：`apps/desktop/src/renderer/main-window/pages/settings/use-config-commit.ts:47-56` 的 `commit(next)` → `wayang.saveConfig(next, desktop)`（`renderer/shared/lib/wayang-api.ts:61-62`）→ IPC `wayang:saveConfig`（`apps/desktop/src/shared/ipc-contract.ts:118`）。
2. 主进程：`apps/desktop/src/main/session-service.ts:249-299` 的 `saveConfig`：`assertCanonicalConfig` + `validateOrReject` + `checkCoreCompleteness`（`:252-254`）→ `ConfigStore.save(makeEnvelope(config, prefs))` 原子写 `<userData>/config.json`（`:263`；`main/config-store.ts:44-60`；路径来自 `shared/platform-config.ts:165`）。
3. 到 core（启动）：`main/server-process-host.ts` fork server 时传 `--config <configPath>`（`:333`）和 `CONFIG_OBJECT_ENV`（已校验配置的 JSON，`:347`）；core 侧 `SystemContext.config` 持有 `WayangConfig`（`packages/core/src/infra/system-context.ts:39,52`），agent 构造处通过 `this.ctx.config` 读取。
4. 到 core（运行中）：`saveConfig` 对运行中的 server 走热更。`apps/desktop/src/shared/config-update-plan.ts:29-41` 把 diff 映射成 8 个 RPC 方法（protocol `config-update.ts:212`；core `server/wayang-server.ts:271-284` → `ConfigUpdateService` 原地改 live 配置，`services/config/config-update.ts:123-147`）。不在白名单里的字段写进 `restartRequired`（`config-update-plan.ts:195-205`；第三方 `workers` 行就是这样处理的，`:196`），再由 `restartServer()`（`session-service.ts:323-343`）停服、重读 envelope、`resume:<sessionId>` 重启。

### 1.5 与任务描述的出入、未核实项

- `acp-turn-prompt.ts` 不存在；prompts 目录是 1.1 表里的 9 个文件。
- agent 的实际构造点是 `worker-dispatch.ts:132/150/159` 与 `controller-agent.ts:149`，不是 `worker-wiring.ts`。
- 未核实：protocol 的 `validateConfig` 是否拒绝顶层未知键；server 进程的配置入口是否就是 CLI 的 `loadConfig`（`apps/cli/src/config-loader.ts:262,328`）；`beforeLLM` 钩子收到的 `messages` 是否包含 system 消息；第三方通道首轮前缀在 wayang 侧是否另有落盘；默认提示词的字符量没有测量。

## 2. 三层能力设计

### 2.1 第一层：内置默认

`prompts/` 目录仍是默认值的唯一来源，模块拆分与 3 个角色构建函数（外加摘要器）的默认输出都不动。随版本调优的做法不变：改源码、更新快照、发版。

### 2.2 第二层：core 注入层

配置键（新增顶层 `prompts` 段，挂在 `WayangConfig`，`config.ts:296-344`）：

```json
{
  "prompts": {
    "controller": { "append": "…" },
    "puppet": { "prepend": "…", "append": "…" },
    "claudeCode": { "override": "…" },
    "acp": { "append": "…" }
  }
}
```

类型（放 protocol，core 与桌面共用）：

```ts
export interface PromptInjection {
  /** 整段替换，优先级最高：非空时最终提示词就是这段文本，prepend / append 不再生效。 */
  override?: string;
  /** 片段追加（前缀）：非空时拼在内置默认之前。 */
  prepend?: string;
  /** 片段追加（后缀）：非空时拼在内置默认之后。 */
  append?: string;
}

export interface PromptsConfig {
  /** controller 的 system prompt。 */
  controller?: PromptInjection;
  /** 内置 puppet worker 的 system prompt（对应 `worker.*` 那一组默认值）。 */
  puppet?: PromptInjection;
  /** type 为 claude-code 的 worker 行：任务前缀。 */
  claudeCode?: PromptInjection;
  /** type 为 acp / codebuddy / opencode 的 worker 行：任务前缀。 */
  acp?: PromptInjection;
}
```

角色名用 `puppet` 而不是 `worker`，避免和第三方行 `workers.<id>` 混淆。`acp` 一个角色覆盖三种 ACP 行；按单个 worker 行覆盖（`workers.<id>.prompt`）本期不做。

合并规则（纯函数，建议放 protocol，P2 的渲染层预览直接复用同一实现）：

```
apply(builtIn, injection):
  injection 不存在 → 原样返回 builtIn（不 trim、不重排）
  o / p / a = override / prepend / append 规范化后的值
             （非字符串视为未设置；trim 后为空视为未设置）
  o 非空 → 返回 o
  否则 → [p, builtIn, a] 去空后用 "\n\n" 连接
```

- 优先级：内置默认 < 片段追加 < 整段替换。`override` 是终止性的：设了它，`prepend` / `append` 不生效，所见即所得。
- 同层多次配置按后加载者生效：P1 只有「用户配置」一层，JSON 键不会重复，这条暂时没有触发面。类型注释里写明：将来引入第二个来源（worker 行、CLI 参数）时按字段合并，后加载层的非空字段替换前层的同名字段，不做字符串拼接。
- `append` 落在整段末尾。对 controller 是在 AGENTS.md 规则段之后（规则段原本是最后一段，`controller-prompt.ts:454-456`），对 worker 是在 Environment 之后。`prepend` 落在最前。
- 第三方角色的 `override` 替换的是「规则块 + Skills 说明」；结尾的 `---` 分隔符属于传输胶水，始终保留：最终首条消息 = 注入后的前缀 + `\n\n---\n\n` + 任务描述。

校验与上限（`validateConfig`，风格同 `config.ts:417-432` 的 `mcp` 规则）：

- `prompts` 必须是对象；角色键只允许四个，未知键报 `prompts.<key> is not a known role`。
- 每个角色的值必须是对象；字段只允许 `override` / `prepend` / `append`，且必须是字符串。
- 长度上限按 UTF-8 字节：`override` ≤ 32KB（对齐 `CONTROLLER_RULES_MAX_BYTES`），`prepend`、`append` 各 ≤ 8KB。超限直接报错，不做静默截断。四项全配满约 192KB，对配置文件和热更时的 `structuredClone` + 重新校验（`config-update.ts:139-143`）都可接受。
- 空串和纯空白合法，按未设置处理。

注入点（4 处，读 `ctx.config.prompts`）：

| 角色 | 位置 | 做法 |
|---|---|---|
| controller | `agent-base.ts:92` | `applyPromptInjection(buildControllerSystemPrompt(...), resolve(ctx.config, 'controller'))` |
| puppet | `worker-agent.ts:135` | 同上，角色 `puppet` |
| claude-code | `worker-run.ts:266-267` | `buildThirdPartyPrompt` 增加可选的 `injection` 参数，在函数内对规则块应用注入，分隔符逻辑不变 |
| acp | `acp-worker-run.ts:261` | 同上，角色 `acp` |

构建函数保持纯函数、显式入参，沿用 `ControllerPromptOptions.rules` 的既有风格（`controller-prompt.ts:427-435`），不在构建函数里偷读配置。

生效时机与热更取舍：建议首期不做热更，保存后重启生效。

| 选项 | 生效时机 | 代价 |
|---|---|---|
| 不支持热更（推荐） | 重启 server 后。桌面端 `restartServer()` 会恢复当前会话，新建的 agent 读到新提示词 | 每次调优多一次重启（秒级） |
| 仅 worker 侧热更 | 新增 `update_prompts` RPC 原地改 live 配置；puppet 下次 spawn、第三方下次 run 生效；controller 仍要重启 | protocol 白名单、core 服务、server 路由、桌面 diff 计划四处都要改；同一会话内 controller 与 worker 的提示词版本不一致 |
| 全量热更 | 再加 ContextManager 运行中替换 system prompt | 破坏「会话内提示词稳定」这个既有不变量；provider 的 prompt cache 失效；同一会话前后行为无法归因到同一份提示词 |

理由：提示词调优是低频动作，「逐字一致、可归因」比省一次重启重要。将来确有需要，按第二档做，controller 仍不运行中替换。

桌面端同步：在 `planConfigUpdates` 的 restart-only 段（`config-update-plan.ts:195-205`）加一行 `prompts`。保存后由既有的 `notifyConfigSaved(result)` 反馈（`use-config-commit.ts:53`；`SaveConfigResult` 带 `restartRequired`，`session-service.ts:299`）。

可观测性：四个角色统一加一条 debug 日志「prompt injection applied」（角色、模式 default / prepend / append / override、最终字符数）；当 `WAYANG_LOG_PROMPTS=1` 时附带经 `sanitizeTextForLog` 处理的最终提示词全文，作为验收 1 的日志验证通道。现状只有 controller 有 `LLM call start` 转储（`agent-base.ts:104`、`agents/utils/llm-call-logging.ts:40-55`），puppet 与第三方通道没有等价日志，且该转储的 `messages` 是否含 system 消息未核实。

### 2.3 第三层：桌面配置页

入口：设置页左栏新增「提示词」分组（`pages/settings/settings-nav.tsx:5-14` 的 `SettingsGroup` 与 `GROUP_ITEMS`），`settings-page.tsx:45-52` 挂一个新的 `PromptsGroup`。

信息架构（每个角色一张卡，用 `SettingsSection` 的 `restart` 标记，参照 `parts/advanced-group.tsx:55`）：

1. 角色与说明：Controller、内置 Worker、Claude Code、ACP。后两张卡注明「这是随首条消息下发的任务前缀，不是 system prompt」。
2. 状态与「内置默认」只读预览（折叠、等宽、可复制）。
3. 编辑区：模式二选一。追加模式给前缀、后缀两个文本框；替换模式给一个大文本框并置灰另外两个。带字节计数。
4. 「保存后的结果」预览：把草稿应用到内置默认上，用与 core 相同的合并函数计算。
5. 「恢复默认」：二次确认后删除 `prompts.<role>` 并提交。

交互沿用设置页既有策略：输入类字段走草稿加显式保存（`components/settings/draft-section.ts:26`），`renderer/shared/lib/config-draft.ts` 增加对应的 setter。

「当前生效」的数据来源：默认提示词含动态段（日期、Skills、worker 列表、AGENTS.md），渲染层自己拼不出来。建议新增只读 RPC `get_prompt_preview`，由 server 用真实的 ctx 和 skills 返回每个角色的 `default`、`effective`、`injection`，再经 `RemoteSupervisor`、主进程 IPC 到渲染层。server 没起来时预览区显示「启动后可预览」。

持久化：写进 `wayangConfig.prompts`，由 `ConfigStore` 以 envelope 形式原子写到 `<userData>/config.json`。不放 envelope 的 `desktop` 段（那是宿主偏好，core 不读），也不用 localStorage。

同步时机：保存即落盘；运行中的 server 重启后生效（见 2.2）。恢复默认同理。

## 3. 方案对比与分期

| 维度 | A：最小配置键注入 | B：A + 桌面配置页 |
|---|---|---|
| 改动面 | protocol（类型、校验、合并函数）、core（4 处注入点、日志） | A + desktop（导航、分组组件、草稿 setter、restart-required 一行）+ 预览 RPC 全链路 |
| 用户入口 | 手编配置：桌面的 `<userData>/config.json` 里 `wayangConfig.prompts`（envelope 结构见 `shared/config-envelope.ts:107`），或 CLI 配置文件 | 设置页「提示词」分组 |
| 覆盖 issue 期望行为 | 1、2 | 1、2、3 |
| 覆盖验收标准 | 1、3、4 | 1 到 4 |
| 主要风险 | 手编 JSON 易错，有校验兜底；看不到合并结果 | UI 与预览 RPC 的工作量；预览 RPC 是跨产品改动 |
| 相对工作量 | 小 | 中，粗估为 A 的两到三倍 |

第三档（A + B + 热更 + SDK systemPrompt 映射）不建议本期做。

推荐与分期：

- P1 = 方案 A，走 CLI release 线（只动 protocol 与 core）。落地后即可手编配置调优。#122 的 controller「简单验证 / 信息收集」指引作为首个消费者：先用 `prompts.controller.append` 在真实会话里试措辞，稳定后写回 `prompts/` 的内置默认并更新快照，再清掉注入。注入层是调优通道，内置默认仍是唯一来源。
- P2 = 方案 B，走桌面 release 线。预览 RPC 会动到 protocol 和 core，属于跨产品变更；按 AGENTS.md 要么与 P1 同线带上，要么先落 main 再同步，建议在 P1 评审时一并决定。

## 4. 风险与对策

### 4.1 提示词注入的安全边界

- 提示词不等于权限。工具集和权限由代码控制：controller 的工具白名单、worker 的工具注册表、权限桥接、敏感路径表（`config.ts:218-220` 注明敏感表优先于所有放行规则）。注入的文本只能改变模型「想做什么」，不能放宽系统「允许做什么」。
- 例外是 agent 自管权限的通道：`permissionMode: 'agent'`（`config.ts:183-189`）和 opencode 关掉 `gatePermissions`（`config.ts:116-125`）时，提示词几乎是唯一的约束，配置页要对这两种行给出更强的警示。
- 配置来源限定为用户配置。不从 workspace 或仓库读取提示词覆盖，避免不可信仓库通过提示词操纵 agent。
- P1 不做模板、变量、文件引用，只有字面文本，没有展开类漏洞。
- 整段替换的误用：去掉 done/fail 终止规则会让 puppet run 被判失败（`worker-prompt.test.ts:4-8` 记录了这个背景）；去掉 Skills 目录和 Environment 会让 agent 拿不到技能与工作目录信息。对策是配置页的警示文案、结果预览和一键恢复默认。
- 密钥提示：提示词会发给模型提供商；`WAYANG_LOG_PROMPTS=1` 时进入日志（有脱敏，`llm-call-logging.ts:57-61`）；第三方通道的前缀还会进入第三方 agent 自己的会话历史（wayang 侧首轮条目只存任务描述，`acp-worker-run.ts:109-118`，前缀是否另行落盘未核实）。配置页提示「不要在提示词里写密钥」。
- 第三方通道里前缀是 user 角色文本，第三方 agent 自带的 system prompt 在冲突时优先。本期不传自定义 `systemPrompt` 字符串，所以注入文本替换不掉对方的安全提示。

### 4.2 长度失控

- system prompt 每一步 LLM 调用都要付费，且计入上下文预算（`agents/context-manager.ts:270`），过长的替换会挤占可用上下文、提前触发压缩。
- 第三方通道的前缀在每次 run 都会重发（`acp-worker-run.ts:261` 在 `run()` 内），多阶段 worker 的同一会话里会累积多份。
- 对策：2.2 的字节上限加配置页计数器；替换模式下页头提示从内置默认复制后修改。

### 4.3 第三方通道能注入到什么程度

- 只能注入任务前缀（1.3）。ACP 在协议使用面上无法传 system prompt。
- claude-code 可选实验：`append` 映射到 SDK `systemPrompt.append`。不进本期的原因：下发位置从 user 变成 system，与 ACP 通道不对等；`override` 若走自定义 `systemPrompt` 字符串会整体替换 Claude Code 的编码 agent 提示词，风险不可控。

### 4.4 提示词稳定性

- 不做热更，保证同一会话内提示词固定、行为可归因（2.2）。
- 未配置路径必须是恒等变换：`apply(builtIn, undefined)` 返回原值，实现里不得对默认文本做 trim 或重排。

## 5. 验收映射

| issue 验收标准 | 对应设计 | 验证方式 |
|---|---|---|
| 1. 为 controller 或 worker 注入自定义提示词并在运行时生效 | 2.2 的配置键与 4 处注入点；重启后新会话生效（「运行时」理解为不改源码、不重新构建） | 日志：`WAYANG_LOG_PROMPTS=1` + debug 级别下的「prompt injection applied」全文（新增）；或观察首轮行为。手动走查 |
| 2. 配置页可编辑、保存后持久化、一键恢复默认 | 2.3；`ConfigStore` 原子写 | `pages/settings/__tests__/settings-page.test.tsx` 增加编辑、保存、恢复默认的用例；`main/__tests__/config-store.test.ts` 增加 `prompts` 段往返；手动重启应用复查 |
| 3. 未配置时与现状逐字一致 | 2.2 的恒等变换 | 新增文件快照测试：先在改动前用固定输入生成 controller、puppet、third-party 三份快照基线，改完后快照零 diff；另加 `apply(x, undefined) === x` |
| 4. 单测覆盖合并逻辑 | 2.2 的合并函数与校验 | 见下方用例清单 |

AC4 用例清单（合并函数单测 + protocol 校验单测）：

- 合并函数：未配置返回原值；空对象、三字段全空、全空白按未配置处理；`append`；`prepend`；`prepend` + `append` 三段叠加；`override` 只剩替换文本；`override` + `append` 仍是 `override`；四个角色互不串扰；第三方替换后仍以 `\n\n---\n\n` 结尾。
- 校验：合法样例通过；`prompts` 不是对象、未知角色、未知字段、字段非字符串、超长各报对应错误。

快照测试注意：Environment 含当天日期和本机路径（`prompt-utils.ts:57-75`），需要冻结时间、固定 TZ，并用 `createMockCtx`（`worker-prompt.test.ts:17,32` 的用法）和空的 `SkillRegistry` 固定其余输入。

## 6. 实施清单

P1（protocol + core）：

1. `config.ts`：`PromptInjection`、`PromptsConfig`、`WayangConfig.prompts?`，以及 `validateConfig` 规则和单测。
2. protocol：`resolvePromptInjection(config, role)` 与 `applyPromptInjection(builtIn, injection)` 两个纯函数。
3. core：2.2 表里的 4 处注入点；`third-party-prompt.ts` 增加可选 `injection` 参数。
4. core：三份快照基线（先于第 3 步提交）与合并函数单测。
5. core：注入生效的 debug 日志。
6. 门槛：`pnpm run lint`、`pnpm exec vitest run`、`pnpm run build`。

P2（desktop）：

1. `settings-nav.tsx`、`settings-page.tsx` 接入「提示词」分组；新增 `pages/settings/parts/prompts-group.tsx`；`config-draft.ts` 增加 setter。
2. `config-update-plan.ts` 增加 `prompts` 的 restart-required 提示。
3. `get_prompt_preview` RPC 及其在 `RemoteSupervisor`、IPC 契约、preload 上的透传。
4. 测试：`settings-page.test.tsx`、`config-store.test.ts`。

## 7. 待确认事项

1. `override` 与 `append` 同时配置时，本方案取「override 终止、append 不生效」，与 issue 文字「高优先级覆盖低优先级」一致；如果希望 append 仍包裹在替换文本外侧，合并函数改一行即可，需要在 P1 评审时定。
2. 角色粒度：`acp` 覆盖三种 ACP 行，是否需要按 worker 行覆盖。
3. 长度上限取值（32KB / 8KB / 8KB）。
4. 预览 RPC 放 P2 还是随 P1 的线带上（跨产品变更）。
5. 验收 1 的「运行时生效」是否接受「重启后新会话生效」。
