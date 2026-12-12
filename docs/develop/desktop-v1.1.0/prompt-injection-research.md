# issue #120 方案：系统提示词分层——core 最小内置、宿主注入、配置页调优

> 状态：正式方案，待实施（未改代码）。行号基线 release/desktop/1.1.0 @ 56fd2b4。
> 路径约定：core 的路径省略 `packages/core/src/` 前缀，`prompts/` 指 `services/agents/prompts/`；desktop 的路径省略 `apps/desktop/src/` 前缀；`config.ts` 指 `packages/protocol/src/types/config.ts`。

## 0. 方案

- 目的：core 收敛为编排内核。「这个产品希望 agent 怎么表现」不属于内核，定义权上移到宿主；core 只内置一份最小的运行契约，上层可以追加，也可以完全不用内置、只用注入的。
- 三层：
  1. core 内置（最小）：运行契约——信号与回合、终止方式、工具的入参与返回语义、代码强制的限制——加运行时上下文（worker 列表、Skills、Environment、规则文件）。
  2. 宿主默认包：身份、风格、判断准则、任务怎么拆怎么写、工作原则、纪律。文本放在 `packages/shared`，两个宿主共用一份，启动时经参数注入。
  3. 用户调优：`WayangConfig.prompts`，按角色追加或整段替换，桌面配置页编辑。
- 注入契约：每个角色一份 `{ override, prepend, append }`。不传只用内置；`prepend` / `append` 拼在内置正文前后；`override` 完全不使用内置正文。三种模式下运行时上下文都由 core 照常追加。
- core 不读提示词配置：默认包与用户调优由宿主合成，core 只收一个参数、只做拼接。
- 搬迁后 controller 的内置正文从约 350 行降到约 215 行，puppet 从约 170 行降到约 80 行。搬走的原句进默认包；段落的顺序会变，正文块集合不变（见 4）。
- 不做热更：提示词在 server 启动时定下来，保存配置后重启生效。
- 分三个阶段、四个提交（见 6）：机制（protocol + core）→ 搬迁（shared + 两个宿主）→ 配置页（desktop）。
- 合流方式：跨产品改动，随 `release/desktop/1.1.0` 合流，合入 main 后不发 CLI 版本。合入 commit 引 `Fixes #120`。

## 1. 现状

### 1.1 提示词全在 core，产品策略与运行契约写在同一段里

| 文件（行数） | 导出 | 内容 |
| --- | --- | --- |
| `controller-prompt.ts`（484） | `buildControllerSystemPrompt(ctx, skills, opts?)`（`:464`） | `assemble()` 拼 11 段（`:469-483`）：Identity、Response style、Task delegation、Planning tools、Handling signals、Working principles、Hard constraints、worker 列表、Skills、Environment、AGENTS.md 规则 |
| `worker-prompt.ts`（206） | `buildWorkerSystemPrompt(ctx, skills, workspaceDir?)`（`:182`） | 拼 13 段（`:188-205`）：Identity、Language、Tool usage、Execution strategy、Project conventions、项目规则、Quality rules、Work discipline、Hard constraints、Controller communication、Progress reporting、Skills、Environment |
| `third-party-prompt.ts`（39） | `buildThirdPartyPrompt(skills)`（`:33`） | `<Rules>` 块（11 行，`:12-22`）+ Skills 目录说明 + `---`，作为首条消息的前缀 |
| `work-discipline.ts`（59） | `WORK_DISCIPLINE_SECTION`、`WORK_DISCIPLINE_RULES` | 纪律条目：worker 用段落版（`:23-50`），第三方用逐条版（`:53-59`） |
| `prompt-utils.ts`（102） | `assemble`、`section`、`buildEnvironment`、`buildSkillCatalog` | 拼接工具与两个动态段 |
| `controller-rules.ts`（149）、`project-rules.ts`（97） | `loadControllerRules`、`findProjectRules` | 规则文件读取 |

- 9 个文件 1167 行，其余是摘要器提示词 `summarizer.ts` 与桶文件 `index.ts`。没有任何外部注入入口。`controller-prompt.ts` 的 484 行已经贴着 500 行的硬上限。
- 两种内容混在一起：
  - Response style 写着「输出渲染在不支持 Markdown 的终端」（`controller-prompt.ts:32`），Quality rules 同样（`worker-prompt.ts:106`）。这是宿主渲染能力的事实。
  - Working principles 整节是派工方法论（`controller-prompt.ts:330-375`）。
  - Task delegation 一节里，「何时建任务、任务描述怎么写」是判断，「`workerType` 取值、`add_task` 键序、multi-stage 生命周期」是机制（`:61-121`）。

### 1.2 消费点

| 角色 | 求值位置 | 时机 |
| --- | --- | --- |
| controller | `services/agents/controller-agent.ts:98-101` 读规则 → `controller-agent/agent-base.ts:122` 构建 → `ContextManager` | 进程内一次，整个会话不变 |
| puppet | `services/task-execute-engine/worker-dispatch.ts:147` → `services/agents/worker-agent.ts:152` | 每个 worker 实例一次 |
| claude-code | `worker-dispatch.ts:165` → `claude-code-worker/worker-run.ts:267-268`，拼在首条 user 消息前 | 每次 run |
| acp | `worker-dispatch.ts:171-177` → `acp/acp-worker-run.ts:261`，经 `session/prompt` 下发 | 每次 run |

- 第三方通道没有 system prompt 通路：ACP 的 `session/new` 只带 `cwd` 与 `mcpServers`；claude-code 的 SDK 有 `systemPrompt` 选项，core 没有设置（`worker-run.ts:103-117`）。这两个角色的「提示词」是任务前缀。
- 现有四个提示词测试都是 `toContain` 式断言，没有快照基线。

### 1.3 宿主到 core 的注入通路

- `serverMain(options)`（`server/main.ts:101`）的 `ServerMainOptions`（`:55-89`）→ `runWayangServer`（`server/wayang-server.ts:69-79`）→ `SupervisorOptions`（`services/supervisor.ts:16-61`）。`config`、`storagePaths`、`workspacePolicy` 都是现成的宿主注入契约。
- `controllerReadLimit`（#122，`main.ts:84`）是本方案参数的直接先例：入口校验（`main.ts:125-127`）→ `SupervisorOptions`（`supervisor.ts:60`）→ `ControllerAgent.create`（`:206`）→ 构造函数。desktop 在 `utility/server-host.ts:69` 传值；CLI 两处 `serverMain`（`apps/cli/src/cli.ts:122`、`apps/cli/src/server-entry.ts:82`）不传。
- worker 侧的落点：`TaskExecuteEngineOptions`（`services/task-execute-engine/types.ts:7-33`）→ `engine-base.ts:108-124` → `worker-dispatch.ts` 的 `createWorker`。第三方 worker 的基类构造函数在 `claude-code-worker/worker-base.ts:194` 与 `acp/base-acp-worker.ts:260`，`ClaudeCodeWorker` 与三个 ACP worker 这四个具体类都没有自己的构造函数。

### 1.4 桌面配置通路

- 保存：`pages/settings/use-config-commit.ts` 的 `commit(next)` → `main/session-service.ts:249-263` 的 `saveConfig` → `ConfigStore` 原子写 `<userData>/config.json`（信封 `{ schemaVersion, wayangConfig, desktop }`）。
- 到 core：`main/server-process-host.ts:333-347` fork 时把已校验的 `WayangConfig` 整个经 `CONFIG_OBJECT_ENV` 交给 utility 进程，配置里新增的键不需要新的传输名单。
- 重启判定：`shared/config-update-plan.ts:195-205` 把热更白名单之外的字段记进 `restartRequired`，保存后由 `restartServer()`（`session-service.ts:323`）停服、恢复当前会话、重启。

## 2. 规格

### 2.1 分层与归属

```
宿主（cli / desktop）
  默认包  packages/shared/src/prompts        产品策略文本
  调优    WayangConfig.prompts                追加 / 整段替换
  resolvePromptInjections(config, { generalWorkspace })  →  每个角色一份 PromptInjection
        │  serverMain({ prompts })
core
  内置正文（运行契约）   ←  prepend / append / override
  运行时上下文           始终追加
```

- 运行契约（core）：描述运行时的行为，换一个产品也成立——信号格式与各类信号的处理、回合怎么结束、工具的入参取值与返回标记、由代码强制的限制（进度 200 字、每轮读取上限、审批）。
- 产品策略（默认包）：这个产品希望 agent 怎么表现——身份、语言与输出风格、何时用哪个工具的判断、任务怎么拆怎么写、工作原则、纪律、质量要求，以及依赖宿主渲染能力的话。
- 搬迁单位是 `##` 小节，没有 `##` 的按整个 `#` 段。一个小节里两种内容都有的，留在 core。正文原句不变，标题随归属改写。

### 2.2 controller

core 保留：

| 小节 | 行 |
| --- | --- |
| Role（新增，两三行：编排系统里负责决策与派发的一方，执行交给 worker） | — |
| Task dispatch：Choosing a worker type、Argument order for add_task、Multi-stage work | `:71-76`、`:78-85`、`:105-121` |
| Tools：Notebook、Inspecting worker execution、Reading a worker's full transcript、Checking whether a worker is alive、Sending messages to workers、Handling permission requests、Clarifying with the user | `:124-139`、`:170-249` |
| Handling signals | `:252-319` |
| Hard constraints | `:377-382` |
| 运行时上下文：Available workers、Skills、Environment、Project rules | `:428-443`、`:477-482` |

默认包：

| 小节 | 行 |
| --- | --- |
| Identity | `:19-21` |
| Response style（整节，含 initiative 与示例） | `:23-59` |
| Task delegation：When to create a task、How to write a good task description、After creating a task | `:62-69`、`:87-99`、`:101-103` |
| Checking work yourself：Exploring the codebase、Verifying worker output | `:141-152`、`:154-168` |
| Working principles（含通用工作区路径，由宿主传入） | `:330-375` |

- 新增 Role 是因为默认包不传时内置正文要自成一体，而现在开头的 Identity 属于默认包。
- 后续同类搬迁（不在本 issue 内）：Tools 一节里各工具的语义（约 100 行）并入工具自己的 description，随工具下发，内置正文随之降到百行左右。

### 2.3 puppet

core 保留：

| 小节 | 行 |
| --- | --- |
| Identity（沿用现文：单任务、工具执行、done/fail 汇报） | `worker-prompt.ts:18-20` |
| Tool usage：Mandatory termination，加 update_progress 的 Limits | `:27-35`、`:141-144` |
| Execution strategy：Tool selection priority、Discovering files、File operations、Shell commands | `:45-74`、`:81-87` |
| Hard constraints | `:108-115` |
| Controller communication | `:117-136` |
| 运行时上下文：Project rules、Skills、Environment | `:197`、`:203-204` |

默认包：

| 小节 | 行 |
| --- | --- |
| Language | `:22-25` |
| Execution approach：Planning、Web search、Error recovery | `:38-43`、`:76-79`、`:89-93` |
| Project conventions | `:95-99` |
| Quality rules | `:101-106` |
| Work discipline（整节） | `work-discipline.ts:23-50` |
| Progress reporting：首句、GOOD / BAD times、Summary quality | `:139`、`:146-165` |

File operations 留在 core：`.agents/tmp/` 那两行（`:71-72`）讲的是路径审批的代价，是运行时的事实。

### 2.4 第三方前缀

| 归属 | 内容 | 行 |
| --- | --- | --- |
| core | update_progress 主通道与 200 字上限、3 分钟兜底、最后一条消息即交付物；Skills 目录说明；`---` | `third-party-prompt.ts:15-17`、`:34-38` |
| 默认包 | 纯文本输出、跟随任务语言、`.agents/tmp/`、5 条纪律 | `:14`、`:18-20`；`work-discipline.ts:53-59` |

- 默认包的几行排在 `<Rules>` 内置各行之前，整块只有一个 `<Rules>`。
- 摘要器（`summarizer.ts`）与 `add_task` 标题补全（`controller-agent/tool-call-repair.ts:33`）是 core 的内部调用，不是 agent 角色，保持原样、不开放注入。

### 2.5 注入契约

```ts
// packages/protocol/src/types/prompts.ts
export type PromptRole = 'controller' | 'puppet' | 'thirdParty';
/** 一个角色的提示词注入。空串、纯空白按未设置处理。 */
export interface PromptInjection {
  /** 整段替换：不使用内置正文，只用这段文本。设置后 prepend / append 不生效。 */
  override?: string;
  /** 拼在内置正文之前。 */
  prepend?: string;
  /** 拼在内置正文之后。 */
  append?: string;
}
/** 每个角色至多一份。既是 serverMain 的参数类型，也是 WayangConfig.prompts 的类型。 */
export type PromptInjections = Partial<Record<PromptRole, PromptInjection>>;
```

合并规则（`applyPromptInjection(builtIn, injection)`，protocol 的纯函数，core 与配置页预览共用）：

```
injection 不存在，或三个字段规范化后全空 → 原样返回 builtIn（不 trim、不重排）
o / p / a = override / prepend / append
            （非字符串视为未设置；trim 后为空视为未设置；非空值去掉首尾空白）
o 非空 → 返回 o
否则  → [p, builtIn, a] 去空后用 "\n\n" 连接
```

- 作用范围是「正文」。运行时上下文（worker 列表、Skills、Environment、规则文件）不参与替换，三种模式下都由 core 追加在正文之后：这些是只有 core 在运行时知道的事实，宿主自己拼不出来。第三方的 Skills 说明同理，`---` 分隔符属于传输胶水，始终保留。
- 构建函数拆成「内置正文」与「上下文」两部分再拼，保持纯函数、显式入参，沿用 `ControllerPromptOptions.rules` 的写法（`controller-prompt.ts:453-461`），不在函数里读配置。
- 校验只有一套规则 `validatePromptInjections`，两处调用：`validateConfig` 校验配置里的 `prompts`（写法同 `config.ts:424-430` 的 `mcp`），`serverMain` 入口校验参数（`main.ts:125-127` 的做法）。角色键只允许三个；字段只允许 `override` / `prepend` / `append`，且必须是字符串；长度按 UTF-8 字节，`override` ≤ 32KB，`prepend`、`append` 各 ≤ 8KB，超限报错，不静默截断。
- 日志：构建时每个角色一条 debug「prompt injection applied」（角色、模式 default / prepend / append / override、正文字符数）。

### 2.6 参数通路

`ServerMainOptions.prompts`（`server/main.ts:55-89`）→ `WayangServerOptions`（`server/wayang-server.ts:22-54`）→ `SupervisorOptions`（`services/supervisor.ts:16-61`），在 Supervisor 分两路：

- controller：`ControllerAgent.create`（`services/agents/controller-agent.ts:39-52`）新增可选项 `promptInjection`，取 `prompts.controller` → 构造函数末尾加一个可选参数 → `agent-base.ts:122` 传给 `buildControllerSystemPrompt`。
- worker：`new TaskExecuteEngine(ctx, signalQueue, skills, { onTaskWorkspace, prompts })`（`supervisor.ts:192-196`）→ `worker-dispatch.ts:147` 把 `prompts.puppet` 传给 `WorkerAgent`；`:165` 与 `:171-177` 把 `prompts.thirdParty` 传给四个第三方 worker。两个基类的构造函数各加一个可选参数，在 `worker-run.ts:267-268`、`acp-worker-run.ts:261` 传给 `buildThirdPartyPrompt`。

三个构建函数各加一个可选的 `injection` 参数。

### 2.7 默认包与宿主合成

`packages/shared/src/prompts/`：

| 文件 | 内容 |
| --- | --- |
| `controller-policy.ts` | `buildControllerPolicy({ generalWorkspace })`：2.2 默认包的各小节 |
| `worker-policy.ts` | `buildWorkerPolicy()`、`buildThirdPartyRules()`：2.3、2.4 默认包；`work-discipline.ts` 的两个形态整体搬到这里 |
| `index.ts` | `resolvePromptInjections(config, { generalWorkspace })` |

合成规则（每个角色）：

```
user = config.prompts?.[role]
user.override 非空 → { override: user.override }
否则               → { prepend: [默认包, user.prepend] 去空后连接, append: user.append }
```

- 默认包放在内置正文之前（`prepend`）：身份、风格、判断准则先读，机制说明、信号、终止规则在后，运行时上下文最后。
- 用户整段替换时默认包一并不用：替换的含义是「最终正文就是这段文本」。
- 优先级：core 内置 < 默认包 < 用户追加 < 用户整段替换。
- 默认包里唯一的动态值是通用工作区路径（Working principles 的【工作区】）。它等于宿主注入的 `workspacePolicy.defaultWorkerWorkspace`（`infra/general-workspace.ts:52-54`），由宿主传入。

| 位置 | 改动 |
| --- | --- |
| desktop `utility/server-host.ts:57-73` | 加一行 `prompts: resolvePromptInjections(config, { generalWorkspace: buildWorkspacePolicy(flags).defaultWorkerWorkspace })` |
| CLI `apps/cli/src/cli.ts:122`、`server-entry.ts:82` | 各加一行；`generalWorkspace` 取 `path.join(dataDir, 'workspace')`。`server-entry.ts` 里已是这个值；`cli.ts` 没有传 `workspacePolicy`，这个值与 Supervisor 的 CLI 缺省（`supervisor.ts:91-94`）相同 |

- core 搬迁后两个宿主都必须传默认包，不传就只有内置的运行契约。这与 #122 的「CLI 不传参」不同：那次 core 自己带默认行为，这次默认行为搬到了宿主侧。
- `scripts/check-boundaries.mjs:49` 的 `OWNED.shared` 加上 `prompts`。core 不 import 默认包，第五条边界规则不变。

### 2.8 用户调优与配置页

```json
{
  "prompts": {
    "controller": { "append": "…" },
    "puppet": { "append": "…" },
    "thirdParty": { "override": "…" }
  }
}
```

- core 不读这个键。它随 `WayangConfig` 交给宿主，宿主按 2.7 并入注入。
- `planConfigUpdates` 的 restart-only 段（`shared/config-update-plan.ts:195-205`）加一行 `prompts`，保存后提示重启。

配置页：设置页左栏新增「提示词」分组（`pages/settings/settings-nav.tsx:5-14`、`settings-page.tsx:47-51`），组件为 `pages/settings/parts/prompts-group.tsx`。

- 每个角色一张卡：Controller、内置 Worker、第三方 Worker。第三张注明「这是随首条消息下发的任务前缀，不是 system prompt」。
- 只读区：当前生效的正文，折叠、可复制。
- 编辑区两选一。追加：一个文本框。替换：一个大文本框，注明「内置运行契约与默认包都不再生效，运行时上下文仍会追加」。带字节计数。
- 「恢复默认」：二次确认后删除 `prompts.<role>` 并提交。
- 输入走设置页既有的草稿加显式保存；`renderer/shared/lib/config-draft.ts` 加 `setPromptInjection` 与 `clearPromptInjection`。
- `prepend` 只供默认包使用，页面不提供输入框；配置文件里手写仍然有效。

当前生效正文的数据来源是新增的只读 RPC `get_prompt_preview`，返回 `{ controller, puppet, thirdParty }`，每项 `{ builtIn, injection, effective }`。controller 由 agent 提供构建时记下的三个值；另两个角色在路由里用 `supervisor.ctx`、`supervisor.skills` 与 Supervisor 持有的注入调构建函数。链路：`server/wayang-server.ts` 注册路由 → `RemoteSupervisor`（`packages/core/src/client/remote-supervisor.ts:26`）→ `shared/ipc-contract.ts` → preload → `renderer/shared/lib/wayang-api.ts`。server 没起来时预览区显示「启动后可预览」。

### 2.9 生效时机

- 参数在 `serverMain` 入口定下。controller 的提示词在进程内构建一次，会话内不变；puppet 每个 worker 实例构建一次；第三方前缀每次 run 重算，注入不变所以文本稳定。
- 不做热更：同一会话前后用同一份提示词，行为可归因，provider 的 prompt cache 不失效。

## 3. 改动清单

### 3.1 protocol

- 新增 `types/prompts.ts`：`PromptRole`、`PromptInjection`、`PromptInjections`、`applyPromptInjection`、`validatePromptInjections`。
- `types/config.ts`：`WayangConfig.prompts?`（`:296-344`）；`validateConfig`（`:528`）调用 `validatePromptInjections`。
- `rpc/protocol.ts:70`：`METHOD.GET_PROMPT_PREVIEW`。

### 3.2 core

- `server/main.ts`、`server/wayang-server.ts`：`ServerMainOptions.prompts` 与 `WayangServerOptions.prompts`，入口校验，逐层转发；`wayang-server.ts` 注册 `get_prompt_preview`。
- `services/supervisor.ts`：`SupervisorOptions.prompts`，分给 `ControllerAgent.create` 与 `TaskExecuteEngine`。
- `services/agents/controller-agent.ts`、`controller-agent/agent-base.ts`：参数落到构建函数；记下预览用的三个值。
- `services/task-execute-engine/types.ts`、`engine-base.ts`、`worker-dispatch.ts`：`TaskExecuteEngineOptions.prompts`，传给三类 worker。
- `services/agents/worker-agent.ts`、`claude-code-worker/worker-base.ts`、`acp/base-acp-worker.ts`：构造函数各加一个可选参数。
- `prompts/controller-prompt.ts`、`worker-prompt.ts`、`third-party-prompt.ts`：拆成内置正文与上下文，加 `injection` 参数；按 2.2–2.4 搬走产品策略小节；controller 新增 Role。`controller-prompt.ts` 从 484 行降到约 340 行。
- `prompts/work-discipline.ts` 整体移出到 shared；`prompts/index.ts` 更新导出。

### 3.3 shared

- 新增 `src/prompts/controller-policy.ts`、`worker-policy.ts`、`index.ts`。
- `scripts/check-boundaries.mjs:49`：`OWNED.shared` 加 `prompts`。

### 3.4 cli

- `apps/cli/src/cli.ts:122`、`server-entry.ts:82`：各加一行传 `prompts`。

### 3.5 desktop

- `utility/server-host.ts`：传 `prompts`。
- `shared/config-update-plan.ts`：restart-only 加 `prompts`。
- `shared/ipc-contract.ts`、`preload/index.ts`、`renderer/shared/lib/wayang-api.ts`：预览 RPC 透传。
- `pages/settings/settings-nav.tsx`、`settings-page.tsx`、`parts/prompts-group.tsx`、`renderer/shared/lib/config-draft.ts`：提示词分组。

### 3.6 文档

- `docs/develop/monorepo-design.md` §3.2：shared 的内容清单加上默认提示词包。

## 4. 测试

- protocol：`applyPromptInjection`——未设置返回原值、空对象与全空白按未设置、`prepend`、`append`、两者同时、`override` 只剩替换文本、`override` 加 `append` 仍是 `override`、三个角色互不串扰。`validateConfig`——合法样例通过；未知角色、未知字段、非字符串、超长各报对应错误。
- core：
  - 三个构建函数的快照基线（`toMatchSnapshot`）。Environment 含当天日期与本机路径（`prompts/prompt-utils.ts:57-75`），用 `vi.setSystemTime`、固定 `TZ`、`createMockCtx`（`__tests__/helpers`）与空的 `SkillRegistry` 固定输入。
  - 注入：三个角色各验 `prepend` / `append` / `override`；`override` 之后上下文仍在；第三方替换后结尾仍是 `---\n\n`，且只有一个 `<Rules>`。
  - 参数透传：`serverMain` 收到非法 `prompts` 时抛 `ServerBootError`；`Supervisor` → `ControllerAgent`、`TaskExecuteEngine` → 三类 worker 各自拿到自己角色的注入。
  - 现有断言随文本迁移：`__tests__/controller-prompt-verify.test.ts`、`__tests__/prompt-workspace.test.ts:45-68`（Working principles）与 `:162-170`（第三方 `.agents/tmp/`）移到 shared。
- shared：默认包各小节存在且保留原句；`generalWorkspace` 插进【工作区】；`resolvePromptInjections`——无调优时只有默认包的 `prepend`、用户 `append` 排在内置之后、用户 `override` 时不带默认包。
- 搬迁等价性（一次性，结果贴进 PR）：固定输入下，把搬迁前（阶段一的快照）与搬迁后（默认包 `prepend` + 内置）的输出按标题切块——每个标题下的正文到下一个标题为止，第三方按行——两边的正文块集合相等，差集只有 core 新增的 Role。
- desktop：`pages/settings/__tests__/settings-page.test.tsx` 增加编辑、保存、恢复默认的用例；`main/__tests__/config-store.test.ts` 增加 `prompts` 往返；`config-update-plan` 的测试覆盖 `prompts` 触发 restart-required。

## 5. 验收

| issue 验收标准 | 对应 |
| --- | --- |
| 可为 controller 或 worker 注入自定义提示词并在运行时生效 | 2.5–2.7。`WAYANG_LOG_PROMPTS=1` 下 controller 的 `LLM call start` 转储可见最终 system prompt（`agent-base.ts:127-137`）；puppet 与第三方由构建时的 debug 日志确认。「运行时」指不改源码、不重新构建，重启后生效 |
| 配置页可编辑、保存后持久化、一键恢复默认 | 2.8；桌面测试，加手动重启复查 |
| 未配置任何覆盖时与现状逐字一致 | 机制阶段：三个角色的快照基线零 diff。搬迁之后保证的是正文块集合相等（4 的等价性检查） |
| 单测覆盖合并逻辑 | 4 的 protocol 用例 |

- 行为走查：搬迁后三个角色各跑一次真实会话。controller：派发、信号到来时 `skip_reply`、完成后汇报。puppet：以 `done` / `fail` 收尾，按节点上报进度。第三方：首条消息带完整前缀，最后一条消息是交付摘要。

## 6. 提交拆分

1. protocol：注入类型、合并函数、配置键与校验。
2. core：参数通路、三个构建函数拆成正文与上下文，加快照基线（默认输出逐字不变）。
3. shared：默认包；core 搬走产品策略小节；两个宿主传默认包。
4. desktop：配置页与预览 RPC。
