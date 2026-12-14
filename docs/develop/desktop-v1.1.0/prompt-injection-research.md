# issue #120 方案：系统提示词分层——core 内置通用提示词，宿主与配置可追加、可覆盖

> 状态：已实施，分支 `feat/120-prompt-injection`。行号基线 release/desktop/1.1.0 @ 21cfb62，是改动前的行号：第 1 节「现状」和两份分册的对照表都按这个基线读。
> 路径约定：core 的路径省略 `packages/core/src/` 前缀，`prompts/` 指 `services/agents/prompts/`，`tools/` 指 `services/tools/`；desktop 的路径省略 `apps/desktop/src/` 前缀；`config.ts` 指 `packages/protocol/src/types/config.ts`。
> 正文在两份分册里，已定稿，实施时逐字照抄：[分册一 controller](./prompt-injection-controller-prompt.md)、[分册二 内置 worker 与第三方前缀](./prompt-injection-worker-prompt.md)。

## 0. 方案

- 目的：core 收敛为编排内核。提示词里公共的、系统通用的留在 core，并精简一遍；只属于某个宿主的由宿主注入；用户可以按角色、按 worker 追加或覆盖。
- 内置正文（分册一、二）：现有提示词逐段过一遍。只属于宿主的一条（Markdown／纯文本）移出；与工具 description 重复的、提示词内部重复的、套话、只对特定开发场景成立的，删或移出；派发相关的工作原则并入 Task delegation。controller 正文 339 行降到 247 行，内置 worker 158 行降到 136 行。
- 宿主注入：`serverMain({ prompts })`，每个角色一份 `{ override, prepend, append }`。CLI 注入终端的纯文本要求，桌面注入自己的版本（2.4）。
- 配置：`WayangConfig.prompts` 是角色级调优，`workers.<id>.prompt` 只对一个第三方 worker 生效（2.3）。
- 叠加：内置 → 用户角色级 → worker 行 → 宿主，从里往外一层套一层，用同一个合并函数；运行时上下文始终追加（2.2）。
- 配置页：不另开分组，都在「Agent」分页里。Agent 分页收成 Controller、Puppet 两张卡：各自的卡里放模型和提示词，Puppet 的默认参数也在它那张卡里。提示词是一个文本域加一个放大编辑按钮，只做追加。第三方 worker 的提示词在它的表单里，用同一个控件（2.7）。
- 不做热更，保存后重启生效。
- 合流方式：跨产品改动，随 `release/desktop/1.1.0` 合流，合入 main 后不发 CLI 版本。合入 commit 引 `Fixes #120`。

## 1. 现状

### 1.1 提示词全在 core，没有注入入口

| 文件（行数） | 导出 | 内容 |
| --- | --- | --- |
| `controller-prompt.ts`（484） | `buildControllerSystemPrompt(ctx, skills, opts?)`（`:464`） | `assemble()` 拼 11 段（`:469-483`）：Identity、Response style、Task delegation、Planning tools、Handling signals、Working principles、Hard constraints、worker 列表、Skills、Environment、AGENTS.md 规则 |
| `worker-prompt.ts`（206） | `buildWorkerSystemPrompt(ctx, skills, workspaceDir?)`（`:182`） | 拼 13 段（`:188-205`）：Identity、Language、Tool usage、Execution strategy、Project conventions、项目规则、Quality rules、Work discipline、Hard constraints、Controller communication、Progress reporting、Skills、Environment |
| `third-party-prompt.ts`（39） | `buildThirdPartyPrompt(skills)`（`:33`） | `<Rules>` 块（11 行，`:12-22`）+ Skills 目录说明 + `---`，作为首条消息的前缀 |
| `work-discipline.ts`（59） | `WORK_DISCIPLINE_SECTION`、`WORK_DISCIPLINE_RULES` | 纪律条目：worker 用段落版（`:23-50`），第三方用逐条版（`:53-59`） |
| `prompt-utils.ts`（102） | `assemble`、`section`、`buildEnvironment`、`buildSkillCatalog` | 拼接工具与两个动态段 |
| `controller-rules.ts`（149）、`project-rules.ts`（97） | `loadControllerRules`、`findProjectRules` | 规则文件读取 |

- 9 个文件 1167 行，其余是摘要器提示词 `summarizer.ts` 与桶文件 `index.ts`。`controller-prompt.ts` 的 484 行已经贴着 500 行的硬上限。
- 现有正文里有三种冗余，分册的对照表逐条列了行号：
  - 与工具 description 重复。`get_task_detail`（`tools/get-task-detail.ts:42`）、`read_worker_conversation`（`:69`）、`get_worker_status`（`tools/get-worker-status.ts:242`）、`chat_worker`（`tools/chat-worker.ts:11`）、`ask_user_question`（`tools/ask-user-question.ts:33`）、`skip_reply`（`tools/skip-reply.ts:12`）的分页、字段、投递时机、终止规则，工具描述里已经写全，提示词里又写了一遍。
  - 提示词内部重复。skip_reply 的规则三处，「不要轮询」三处，内置 worker 的 Hard constraints 8 条里 6 条是前文复述。
  - 只属于宿主或只属于特定场景的。Markdown／纯文本一句，三个角色各一处；Working principles 里有七条只对特定开发场景成立。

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
- `controllerReadLimit`（#122，`main.ts:84`）是本方案参数的直接先例：入口校验（`main.ts:125-127`）→ `SupervisorOptions`（`supervisor.ts:60`）→ `ControllerAgent.create`（`:206`）→ 构造函数。desktop 在 `utility/server-host.ts:69` 传值，CLI 两处 `serverMain`（`apps/cli/src/cli.ts:122`、`apps/cli/src/server-entry.ts:82`）不传。
- worker 侧的落点：`TaskExecuteEngineOptions`（`services/task-execute-engine/types.ts:7-33`）→ `engine-base.ts:108-124` → `worker-dispatch.ts` 的 `createWorker`。第三方 worker 的基类构造函数在 `claude-code-worker/worker-base.ts:194` 与 `acp/base-acp-worker.ts:260`，`ClaudeCodeWorker` 与三个 ACP worker 这四个具体类都没有自己的构造函数。

### 1.4 桌面配置通路

- 保存：`pages/settings/use-config-commit.ts` 的 `commit(next)` → `main/session-service.ts:249-263` 的 `saveConfig` → `ConfigStore` 原子写 `<userData>/config.json`（信封 `{ schemaVersion, waylangConfig, desktop }`）。
- 到 core：`main/server-process-host.ts:333-347` fork 时把已校验的 `WayangConfig` 整个经 `CONFIG_OBJECT_ENV` 交给 utility 进程，配置里新增的键不需要新的传输名单。
- 重启判定：`shared/config-update-plan.ts:195-205` 把热更白名单之外的字段记进 `restartRequired`，保存后由 `restartServer()`（`session-service.ts:323`）停服、恢复当前会话、重启。`workers` 整段已经在其中（`:196`）。
- 第三方 worker 的行字段在 Agent 分组的 worker 表单里编辑：`components/settings/worker-form.tsx:74` 的 `WorkerForm`，表单值读写走 `worker-form-values.ts` 的 `workerForm()`（`:49`）与 `applyWorkerForm()`（`:113`）。

## 2. 规格

### 2.1 四个来源

| 来源 | 放哪 | 谁给 | 管什么 |
| --- | --- | --- | --- |
| core 内置 | `prompts/*.ts` | core | 公共的、系统通用的正文（分册） |
| 宿主注入 | `serverMain({ prompts })` | 宿主代码 | 只属于这个宿主的要求，如纯文本输出 |
| 用户角色级 | `WayangConfig.prompts` | 配置页、配置文件 | 按角色追加或替换 |
| worker 行 | `workers.<id>.prompt` | worker 表单、配置文件 | 只对一个第三方 worker 的追加 |

CLI 和桌面不需要对齐：core 里只放两边都成立的，谁有自己的要求谁注入。

### 2.2 注入契约与叠加

```ts
// packages/protocol/src/types/prompts.ts
export type PromptRole = 'controller' | 'puppet' | 'thirdParty';
/** 一个角色的提示词注入。空串、纯空白按未设置处理。 */
export interface PromptInjection {
  /** 整段替换：不使用传入的正文，只用这段文本。设置后 prepend / append 不生效。 */
  override?: string;
  /** 拼在正文之前。 */
  prepend?: string;
  /** 拼在正文之后。 */
  append?: string;
}
/** 每个角色至多一份。既是 serverMain 的参数类型，也是 WayangConfig.prompts 的类型。 */
export type PromptInjections = Partial<Record<PromptRole, PromptInjection>>;
```

合并规则（`applyPromptInjection(builtIn, injection)`，protocol 的纯函数）：

```
injection 不存在，或三个字段规范化后全空 → 原样返回 builtIn（不 trim、不重排）
o / p / a = override / prepend / append
            （非字符串视为未设置；trim 后为空视为未设置；非空值去掉首尾空白）
o 非空 → 返回 o
否则  → [p, builtIn, a] 去空后用 "\n\n" 连接
```

叠加顺序，从里往外：

```
内置正文
 → 用户角色级    WayangConfig.prompts[role]          prepend / append / override
 → worker 行     workers.<id>.prompt（只有第三方）    只追加
 → 宿主注入      serverMain({ prompts })[role]       prepend / append / override
运行时上下文      始终追加
```

- 每一层都套用同一个 `applyPromptInjection`，上一层的结果是这一层的 builtIn（`applyPromptLayers`，见 2.6）。追加的内容因此从里到外依次排开；`override` 顶掉的是它里面各层，顶不掉外面各层。
- 例：claude-code 的首条消息前缀依次是内置 `<Rules>` 块、`prompts.thirdParty` 的追加、这个 worker 的 `prompt`、桌面注入的纯文本一行、Skills 说明、`---`。
- 作用范围是正文。运行时上下文（controller 与内置 worker 的 Available workers、Skills、Environment、规则文件；第三方的 Skills 说明与 `---`）不参与替换：这些是只有 core 在运行时知道的事实。
- 校验 `validatePromptInjections` 一套规则两处调用：`validateConfig` 校验配置里的 `prompts`，`serverMain` 入口校验参数（`main.ts:125-127` 的做法）。角色键只允许三个；字段只允许 `override` / `prepend` / `append`，且必须是字符串。
- 长度按 UTF-8 字节：`override` ≤ 32KB，`prepend`、`append`、`workers.<id>.prompt` 各 ≤ 8KB，超限报错，不静默截断。
- 日志：有注入生效时，每个角色构建时打一条 debug「prompt layers applied」（角色、三层各自是否生效、正文字符数）。没有任何注入生效时不打；DEBUG 关闭时先查级别，不做负载也不调用（#52 的零开销规则）。

### 2.3 配置结构

```jsonc
{
  // providers / models / controller / worker 都不变

  // 新增：角色级调优
  "prompts": {
    "controller": { "append": "汇报先给结论，再给细节。" },
    "puppet":     { "append": "改完跑一遍相关测试再 done。" }
  },

  // 第三方 worker 行新增 prompt 字段
  "workers": {
    "claude-code": {
      "type": "claude-code",
      "description": "…",
      "prompt": "提交前先跑 lint。"
    }
  }
}
```

| 字段 | 形态 | 生效范围 |
| --- | --- | --- |
| `prompts.controller` | `{ override?, prepend?, append? }` | controller |
| `prompts.puppet` | 同上 | 内置 worker |
| `prompts.thirdParty` | 同上 | 全部第三方 worker |
| `workers.<id>.prompt` | 字符串 | 这一个第三方 worker |

- 这两个配置都由 core 直接读，与读 `worker.maxTurns`、`workers.<id>.maxTurns` 是同一回事。宿主只经参数传自己的那部分。
- `prompts.thirdParty` 配置页不提供，手写有效：调全部第三方 worker 用它，调某一个用 worker 行的 `prompt`。
- 配置页只改 `append`；`override`、`prepend` 只能在配置文件里手写。
- 校验落在两处：`validateConfig`（`config.ts:528`）加 `prompts` 一节，写法同 `mcp` 那一节（`:424-430`）；`validateWorkerEntry`（`:366`）加一条 `prompt` 必须是字符串。

### 2.4 宿主注入

CLI，`apps/cli/src/host-prompts.ts`，三个角色都用 `append`：

- controller：`Output plain text only. Do NOT use Markdown formatting (no bold, no code blocks, no headings, no tables). Your output renders in a terminal that does not support Markdown rendering.`
- 内置 worker：`Output plain text only. Do NOT use Markdown formatting (no bold, no code blocks, no headings, no tables). Your output renders in a terminal.`
- 第三方：`Output plain text only. No Markdown formatting.`

桌面，`utility/host-prompts.ts`，三个角色都用 `append`：

- controller：`Output plain text only. Do NOT use Markdown formatting (no bold, no code blocks, no headings, no tables). Your output is shown as plain text and is not rendered as Markdown.`
- 内置 worker：`Output plain text only. Do NOT use Markdown formatting (no bold, no code blocks, no headings, no tables). Your output is shown as plain text.`
- 第三方：与 CLI 相同。

- 六句都是分册里移出 core 的那一句。CLI 原样搬。桌面把「终端」那半句换成「按纯文本显示」，行为不变：桌面现在就是按纯文本渲染的，renderer 里没有 Markdown 渲染器。以后桌面要放宽，只改这一个文件。
- 第三方的那一行落在 `<Rules>` 块之后、Skills 说明之前。

### 2.5 内置正文

- 正文以分册为准，实施时逐字照抄，不在实施时改措辞。
- controller 顶层七段的顺序不变，各段内部去重、收紧；派发相关的工作原则并入 Task delegation，权限审批并入 Handling signals。内置 worker 取消 Hard constraints 一节，两条独有内容并入 File operations 和 Shell commands。第三方前缀只少了纯文本一行。
- 每份分册带一张去留对照表（原小节的行号、去向、处理），分册一另列了移出内置的七条，需要时可以原样放进自己的 `prompts.controller.append`。
- 内置 worker 的规则文件挪到正文之后。它原来夹在正文中间，而规则文件是运行时上下文、不参与叠加：留在中间的话，替换正文会连它一起丢（分册二第 1 节）。

### 2.6 读取与参数通路

`ServerMainOptions.prompts`（`server/main.ts:55-89`）→ `WayangServerOptions`（`server/wayang-server.ts:22-54`）→ `SupervisorOptions`（`services/supervisor.ts:16-61`）。各角色的四层在哪读、在哪套：

| 角色 | 用户角色级 | worker 行 | 宿主注入 | 套用位置 |
| --- | --- | --- | --- | --- |
| controller | `config.prompts.controller` | — | `prompts.controller` | `ControllerAgent.create` → `agent-base.ts:122` |
| 内置 worker | `config.prompts.puppet` | — | `prompts.puppet` | `worker-dispatch.ts:147` → `worker-agent.ts:152` |
| 第三方 | `config.prompts.thirdParty` | `this.config.prompt` | `prompts.thirdParty` | `claude-code-worker/worker-run.ts:267-268`、`acp/acp-worker-run.ts:261` |

- 新增 `prompts/prompt-layers.ts`：`applyPromptLayers(builtIn, layers)`，从里往外依次调 `applyPromptInjection`。三个构建函数各加一个 `layers` 参数，并把内置正文与运行时上下文分开拼，保持纯函数、显式入参。
- controller：`ControllerAgent.create`（`services/agents/controller-agent.ts:39-52`）新增可选项 `promptInjection`，与 `opts.config.prompts?.controller` 组成 layers → 构造函数末尾加一个可选参数。
- worker：`new TaskExecuteEngine(ctx, signalQueue, skills, { onTaskWorkspace, prompts })`（`supervisor.ts:192-196`）→ `worker-dispatch.ts` 在 `:147` 把宿主的 `prompts.puppet` 传给 `WorkerAgent`，在 `:165`、`:171-177` 把宿主的 `prompts.thirdParty` 传给四个第三方 worker。两个基类的构造函数各加一个可选参数。
- 第三方的行级 `prompt` 不用改构造函数：基类已经存了 `this.config`。

### 2.7 配置页

不另开分组。提示词是 agent 的提示词，设置都放在现有的「Agent」分页里（`pages/settings/settings-page.tsx:48` 挂的 `AgentGroup`）。页面只做追加：不提供替换，也不做「当前生效」预览。

布局。原来同时放 Controller 模型和 Worker 模型的「模型绑定」卡（`components/settings/agent-group.tsx:53-87`）拆成 Controller、Puppet 两张卡，「Puppet 默认参数」那张卡（`:93-163`）并进 Puppet 卡。Agent 分页从上到下是：

| 顺序 | 卡片 | 内容 |
| --- | --- | --- |
| 1 | Controller | 模型；提示词 |
| 2 | Puppet | 模型；默认参数（最大并发、Max turns、Tool choice）；提示词 |
| 3 | 第三方 Worker | 不动，各 worker 的表单里加一行「提示词」 |

- 两个「模型」还是原来的两个下拉（`ModelBindingSelect`），选了即生效，行为不变，标签仍是「Controller 模型」「Worker 模型」。
- 默认参数原样搬进 Puppet 卡：三行还是只读，卡片标题右边的「编辑」按钮和弹窗都不变。变的只有三处：标题从「Puppet 默认参数」改成「Puppet」，最上面多一行模型，最下面多一行提示词。
- 两个「提示词」各是一行，做法同 `DraftRow`（`pages/settings/parts/draft-row.tsx`）：`useDraftSection` 加 `FieldLabel`、`SaveCancelBar`，标签带重启徽标，写的是 `prompts.controller.append` 和 `prompts.puppet.append`。没有直接用 `DraftRow`，是因为放大弹窗里的「保存」要提交这一行，而 `DraftRow` 不把保存交给 children。
- 两张卡的锚点是 `agent-controller` 和 `agent-puppet`，替掉原来的 `agent-bindings` 和 `agent-puppet-defaults`。「提示词」行的锚点是 `agent-prompt-<role>`，控件是 `prompt-<role>`（第三方 worker 用 `worker-prompt`），放大按钮加 `-zoom`、弹窗加 `-dialog`、字节数加 `-bytes`。
- onboard 向导的「Agent」一步也是 `AgentGroup`（`pages/onboard/onboard-wizard.tsx:86`、`pages/onboard/wizard-steps.tsx:45`），那里摆模型和默认参数，不摆「提示词」行。做法与 `thirdPartyWorkers` 相同：加一个 `showPrompts` 选项，默认开，向导传 false。

「提示词」控件（新增 `components/settings/prompt-field.tsx`，Controller、Puppet、第三方 worker 三处共用）：

- 一个文本域，固定四行高，内容超出后在框内滚动。
- 文本域右上角一个「放大编辑」按钮。点开一个大弹窗编辑同一段文字：宽度放到最大一档（给 `FormDialog` 传 `className`，约 `max-w-4xl`），文本域占弹窗主体，高度约为视口的六成。弹窗里的「保存」提交并关闭，「取消」把文字恢复成打开弹窗时的样子并关闭。
- 右下角显示字节数，上限 8KB（与 protocol 的 `PROMPT_APPEND_MAX_BYTES` 是同一个值）。超限时保存不可点，原因显示在行内。
- 占位文字：「可选。追加在内置提示词之后。清空即恢复默认。」
- 保存走设置页对输入类字段的既有做法：有改动才出现「保存 / 取消」，点保存才提交。清空后保存就是恢复默认。
- 页面只改 `append`，不碰配置文件里手写的 `override`、`prepend`。某个角色手写了 `override` 时追加不生效，这一行下方提示一句。
- 保存会去掉首尾空白，草稿在保存成功后对齐到已提交值，保存条随之消失。

第三方 worker：同一个控件放在各 worker 表单的「描述」（`components/settings/worker-form.tsx:57`）下面，占两列。值进 `WorkerFormValues.prompt`，随卡片自己的「保存」一起提交（`components/settings/worker-card.tsx:57-58`）。

- 卡片收起时，有 `prompt` 的 worker 标一个「含提示词」的小标记。
- 表单值读写走 `workerForm()`（`worker-form-values.ts:49`）与 `applyWorkerForm()`（`:113`）。

保存与生效：

- `renderer/shared/lib/config-draft.ts` 加 `setPromptAppend(config, role, text)`：`text` 去掉首尾空白后为空就删掉 `append`，该角色没有别的字段时连角色一起删。
- `prompts` 加进 restart-only（`shared/config-update-plan.ts:195-205`），`workers` 整段已经是。保存后提示需重启，重启走现有的恢复会话流程。
- CLI 没有页面，手改配置文件效果相同，`override`、`prepend` 也只能手写。

### 2.8 生效时机

- controller 的提示词在进程内构建一次，会话内不变；内置 worker 每个 worker 实例构建一次；第三方前缀每次 run 重算，各层都不变所以文本稳定。
- 不做热更：`prompts`、`workers.<id>.prompt` 都是重启生效。同一会话前后用同一份提示词，行为可归因，provider 的 prompt cache 不失效。

## 3. 改动清单

### 3.1 protocol

- 新增 `types/prompts.ts`：`PromptRole`、`PromptInjection`、`PromptInjections`、`applyPromptInjection`、`validatePromptInjections`。
- `types/config.ts`：`WayangConfig.prompts?`（`:296` 起）、`WorkerConfig.prompt?`（`:129` 起）；`validateConfig` 与 `validateWorkerEntry` 各加一段。

### 3.2 core

- `prompts/controller-prompt.ts`、`worker-prompt.ts`、`third-party-prompt.ts`：正文换成分册的正文；拆成内置正文与运行时上下文；加 `layers` 参数。`work-discipline.ts` 不动。
- 新增 `prompts/prompt-layers.ts`；`prompts/index.ts` 更新导出。
- `server/main.ts`、`server/wayang-server.ts`：`prompts` 参数、入口校验、转发。
- `services/supervisor.ts`：`SupervisorOptions.prompts`，分给 `ControllerAgent.create` 与 `TaskExecuteEngine`。
- `services/agents/controller-agent.ts`、`controller-agent/agent-base.ts`：组 layers，传给构建函数。
- `services/task-execute-engine/types.ts`、`engine-base.ts`、`worker-dispatch.ts`：`TaskExecuteEngineOptions.prompts`，传给三类 worker。
- `services/agents/worker-agent.ts`、`claude-code-worker/worker-base.ts`、`acp/base-acp-worker.ts`：构造函数各加一个可选参数。

### 3.3 cli

- 新增 `apps/cli/src/host-prompts.ts`；`apps/cli/src/cli.ts:122`、`server-entry.ts:82` 各加一行 `prompts: HOST_PROMPTS`。

### 3.4 desktop

- 新增 `utility/host-prompts.ts`；`utility/server-host.ts:57-73` 加一行 `prompts: HOST_PROMPTS`。
- `shared/config-update-plan.ts`：restart-only 加 `prompts`。
- `components/settings/agent-group.tsx`：「模型绑定」拆成 Controller、Puppet 两张卡，「Puppet 默认参数」并进 Puppet 卡，两张卡各挂一行「提示词」；加 `showPrompts` 选项。导航和 `settings-page.tsx` 不用改。
- 新增 `components/settings/prompt-field.tsx`：文本域、放大编辑按钮、大弹窗。
- `components/settings/worker-form.tsx`、`worker-form-values.ts`、`worker-card.tsx`：worker 表单的「提示词」一行与「含提示词」标记。
- `renderer/shared/lib/config-draft.ts`：`setPromptAppend`。

## 4. 测试

- protocol：`applyPromptInjection`——未设置返回原值、空对象与全空白按未设置、`prepend`、`append`、两者同时、`override` 只剩替换文本、`override` 加 `append` 仍是 `override`。`validateConfig`——`prompts` 的未知角色、未知字段、非字符串、超长各报对应错误；`workers.<id>.prompt` 非字符串或超长报错。
- core：
  - 叠加：三层从里往外依次套用；追加的先后顺序；`override` 只顶掉内层；`override` 之后运行时上下文仍在；第三方整段只有一个 `<Rules>`、结尾仍是 `---\n\n`。
  - 读取：`config.prompts` 的三个角色、`workers.<id>.prompt`、宿主参数各自到达对应角色的构建函数；`serverMain` 收到非法 `prompts` 时抛 `ServerBootError`。
  - 三个内置正文的快照基线（`toMatchSnapshot`）。Environment 含当天日期与本机路径（`prompts/prompt-utils.ts:57-75`），用 `vi.setSystemTime`、固定 `TZ`、`createMockCtx`（`__tests__/helpers`）与空的 `SkillRegistry` 固定输入。
  - 现有断言随正文调整：`__tests__/worker-prompt.test.ts`（进度上报的几条限制改由 `update_progress` 的描述承担：用例改为只断言留下的两句，另加一条钉住工具描述）、`__tests__/prompt-workspace.test.ts`（通用工作区路径与中间产物换了位置，用例按新的小节边界切片）。
- 一次性核对（已做，三个角色都逐字一致）：脚本把分册的各段按「`# 标题` + 正文」拼起来，与三个构建函数在不注入时的输出比对。三个提示词源文件的正文是从分册的代码块生成的；核对时抓到并改掉一处生成错误——第三方规则块里有一条纪律行重复。
- desktop，新增用例：`pages/settings/__tests__/settings-page.test.tsx` 覆盖 Agent 分页的两张卡——各有模型和提示词，Puppet 卡里有三行默认参数、编辑弹窗照旧；输入后出现保存，保存写进 `prompts.<role>.append`，清空后保存则删掉；放大弹窗的保存与取消；超过 8KB 时保存不可点；onboard 向导不摆「提示词」行。worker 表单的「提示词」往返用例；`main/__tests__/config-store.test.ts` 增加 `prompts` 与 `workers.<id>.prompt` 的往返；`config-update-plan` 的测试覆盖 `prompts` 触发 restart-required。
- desktop，现有用例改锚点：按 `agent-bindings`、`agent-puppet-defaults` 写的断言改成 `agent-controller`、`agent-puppet`，在 `settings-page.test.tsx:251-337`、`pages/onboard/__tests__/onboard-wizard.test.tsx:219`、`:307-375`、`pages/onboard/__tests__/onboard-flow.test.tsx:189`、`:216-217`。

## 5. 验收

| issue 验收标准 | 对应 |
| --- | --- |
| 可为 controller 或 worker 注入自定义提示词并在运行时生效 | 2.2–2.6。`WAYANG_LOG_PROMPTS=1` 下 controller 的 `LLM call start` 转储可见最终 system prompt（`agent-base.ts:127-137`）；内置 worker 与第三方由构建时的 debug 日志确认。「运行时」指不改源码、不重新构建，重启后生效 |
| 配置页可编辑、保存后持久化、一键恢复默认 | 2.7。页面只做追加，清空后保存即恢复默认；桌面测试，加手动重启复查 |
| 未配置任何覆盖时与现状一致 | 一致的对象改为分册正文：内置输出与分册逐字一致（4 的一次性核对），之后由快照基线守住 |
| 单测覆盖合并逻辑 | 4 的 protocol 与 core 用例 |

- 行为走查：三个角色各跑一次真实会话。controller：派发、信号到来时 `skip_reply`、权限审批、完成后汇报。内置 worker：以 `done` / `fail` 收尾，按节点上报进度。第三方：首条消息带完整前缀，最后一条消息是交付摘要。

### 验收结果

- 门槛：`pnpm run build` 5 个任务全过；`pnpm run lint` 8 个任务全过，边界检查通过；`pnpm test` protocol 110、shared 31、cli 611、core 2567、desktop 706。
- 注入生效：真实进程的 debug 日志里，controller、内置 worker、第三方各有一条 `prompt layers applied`，`host: true`。
- 配置页：桌面测试通过。离屏窗口里加载构建产物核对过布局（三张卡的顺序、文本域四行高、放大按钮在右上角、弹窗约 60vh）。没有在真实应用里手动点一遍，也没有做「保存后重启」的手动复查。
- 行为走查，用隔离的数据目录跑了两次真实会话：
  - controller + 内置 worker：`add_task` 派发；启动信号上 `skip_reply`；worker `write_file`、`read_file` 回读、`done` 收尾；controller 用 `read_file` 核实后用纯文本汇报。
  - controller + claude-code：`add_task` 派发；启动与进度信号上 `skip_reply`；worker 的 shell 命令触发权限请求，controller 用 `respond_permission` 批准；worker 用了 `update_progress`，最后一条消息是交付摘要；controller 核实后汇报。
- 走查时配置默认绑定的 controller provider 返回 403（套餐包无调用权限），是经运行时热更接口把 controller 和 worker 改绑到配置里的另一个 provider 后跑的。
- 走查里的两点观察，都不算失败：两次会话里 controller 在 `add_task` 之后都多发了一句「任务已派发，等待执行结果」；内置 worker 那次任务很短，没有调用 `update_progress`，「按节点上报进度」在内置 worker 上没有被走到。
- 没有做的：ACP 类第三方 worker（opencode）的真实会话；带 `workers.<id>.prompt` 的真实会话，这一层只有单测。

## 6. 提交拆分

0. 文档：本方案与两份分册。
1. protocol：注入类型、合并函数、两个配置键与校验。
2. core：参数与读取通路、`applyPromptLayers`、三个构建函数拆成正文与上下文（内置正文不动：controller 与第三方的输出逐字不变，内置 worker 只挪了规则文件的位置）。
3. cli + desktop + core：宿主注入落地，同时内置正文换成分册的正文。Markdown 那一句离开 core、进入两个宿主，在同一提交里完成。
4. desktop：配置页。
