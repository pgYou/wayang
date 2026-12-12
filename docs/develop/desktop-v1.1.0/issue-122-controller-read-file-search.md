# issue #122 方案：controller 支持读文件与查内容

> 状态：正式方案，待实施（未改代码）。行号基线 release/desktop/1.1.0 @ c3d64ec。
> 路径约定：core 的路径省略 `packages/core/src/` 前缀，`services/tools/` 下的文件只写文件名；desktop 的路径省略 `apps/desktop/src/` 前缀。

## 0. 方案

- 问题：controller 的 18 个工具里只有 `search_files` 能碰文件系统，而且只返回文件名。worker 做完了，它只能看 worker 的汇报，要核实就得再派一个 worker 去查。
- 做法：给 `read_file`、`search_content` 两个工厂各加一个 controller 形态，与 `search_files` 的双形态同一做法：传入 `userHome` 就在工具内走策略门。工具名、参数面都不变。
- 提示词写的是什么时候验证、怎么把验证做小做快，不是鼓励多用这些工具。每轮读取预算在工具层硬拦：一轮之内三个读类工具合计超过上限，之后的调用直接返回错误，不执行，并提示把剩下的检查交给 worker（2.5）。上限不写在 core 里：core 暴露参数并给默认值 5，desktop 显式传 5，CLI 不传。
- 可读范围沿用 `search_files` 的口径：home 之内、敏感列表之外（`services/tools/permission-rules/file-access.ts:23-24` 写明 controller 的读范围就是 home）。controller 的工具没有审批通道，策略判为 `ask` 的一律拒绝，并返回明确的错误。
- controller 形态的默认值比 worker 形态严：输出按传输硬上限 8000 字符收紧，`read_file` 默认脱敏，`search_content` 必须显式给目录。
- 改动面：core（三个工具工厂、注册表、一个共用的读门、每轮读取预算及其参数、提示词）；desktop 在入口传读取上限，另改一行测试清单；CLI 不用改。
- 合流方式：core 改动，随 `release/desktop/1.1.0` 合流，合入 main 后不发 CLI 版本。合入 commit 引 `Fixes #122`。

## 1. 现状

### 1.1 controller 的文件类工具

- `createControllerTools`（`services/tools/index.ts:170-241`）里只有 `search_files`（`:227`）读文件系统。它按文件名 glob，结果没有条数上限（`search-files.ts:69-70`），默认根是 controller 的 cwd。
- 桌面端 controller 的 cwd 是 home（`shared/platform-config.ts:169`）。所以不带 `path` 的 `search_files` 搜的是整个 home。
- 一轮 controller 运行最多 50 个工具步（`services/agents/controller-agent/turn-run.ts:96`），读类调用没有任何次数限制。工具集在 `services/agents/controller-agent/agent-base.ts:81` 统一包了一层执行记录，这层包装每轮开始时随 `recorder.beginTurn()` 复位（`turn-run.ts:70`）。

### 1.2 worker 版的两个工厂

| | `read_file`（`read-file.ts:41`） | `search_content`（`search-content.ts:13`） |
| --- | --- | --- |
| 门禁 | 没有，靠 worker 的 permission middleware：读 home 内、工作区外的路径要审批（`permission-rules/file-access.ts:23-29`） | 同左 |
| 输出 | 默认 500 行（`:8`）；先脱敏后截断（`:63-65`）；`maxChars` 的上限是 8000 | 没有上限 |
| 其他 | 整文件读入再切片（`:62`），没有体积保护 | 默认目录是 cwd；路径只做 `resolve`（`:34`）；同步 `execSync`，15 秒超时、1 MB 缓冲（`:38-42`）；超时和缓冲超限都落进同一个 catch（`:44-50`），报成 `Exit code 1` |

- 传输层对任何工具结果在 8000 字符处硬截断，只补一句 `...(truncated)`（`common.ts:9`、`:17-20`、`:45`）。
- worker 与 controller 在同一个进程里（`services/task-execute-engine/worker-dispatch.ts:127-150`）。worker 的 `search_content` 现在就会让整个进程停住，最长 15 秒。

### 1.3 controller 的门禁先例

- `search_files` 的 controller 形态在工具内调 `decideAccess`（`search-files.ts:41-61`）：敏感位置、home 之外各返回一种 `[ERROR]`，回显的是调用方给的路径。它不传配置里的 `sensitiveDirs`，只认内置列表。
- wayang 自己的路径自 0.8.3 起不在敏感列表里（`infra/permission/policy.ts:41-48`、`:203-208`），`~/.wayang` 和 `~/.wayang.config.json` 都按普通路径处理。worker 读它们会落到「读 home 内要审批」；controller 没有这一层，home 之内直接放行。桌面端的配置文件是 `<dataDir>/config.json`（`shared/platform-config.ts:166-167`），里面是各个 provider 的密钥。
- `SAFE_WAYANG_MCP_TOOLS`（`services/agents/acp/permission-bridge.ts:150-153`）只管 ACP worker 经 MCP 桥调用的工具，和 controller 自己的工具无关。

### 1.4 提示词与渲染

- `controller-prompt.ts` 的 Planning tools 一节按工具分小节（`:114-226`）。`## Exploring the codebase (search_files)` 在 `:132-143`，末条是「用结果写任务描述，不是替 worker 干活」。Hard constraints 已经写了不执行命令、不写文件（`:352-357`）。文件现在 459 行，硬上限 500。
- desktop 的工具行注册表按工具名查找，不分通道（`renderer/main-window/pages/chat/rows/tool-renderers/index.ts`）。`read_file`（`renderers/read-file.ts`）和 `search_content`（`renderers/worker-tools.ts`）都已有条目。工具清单在测试里手抄：`__tests__/registry.test.ts:22-25`。
- CLI 的工具行对没有单独处理的工具名走通用的 `ToolCallRow`（`apps/cli/src/tui/components/chat-area/assistant-step-row.tsx:81-82`）。

## 2. 规格

### 2.1 共用的读门

三个 controller 读工具走同一个门。它从 `search-files.ts:41-61` 抽出来，依次判定：

1. `expandHome`，再 `normalizePath(…, { base: cwd })`，符号链接在这一步解析。
2. `decideAccess({ access: 'read', userHome, cwd, path, extraSensitiveDirs })`。`extraSensitiveDirs` 取配置的 `permission.sensitiveDirs`，所以 `search_files` 从只认内置列表变为同时认配置里的目录。
3. 路径落在会话落盘目录 `<dataDir>/sessions` 之下：拒绝。controller 有专门的 transcript 工具，不需要直接读这些文件。
4. 其余放行，读规范化之后的路径。

- 拒绝返回 `[ERROR] <工具名>: refusing to … "<调用方给的路径>" — <原因>`。三种原因三种措辞：敏感位置、home 之外、wayang 的会话目录。不回显规范化后的真实路径。
- `search_content` 的门分两层：搜索目录先过门；命中的每个文件再过一次门，被拒的文件不出现在结果里。只挡目录挡不住允许目录里的敏感文件，而内容检索会把文件内容带出来。

### 2.2 `read_file` 的 controller 形态

| 项 | worker 形态 | controller 形态 |
| --- | --- | --- |
| 默认行数 | 500 | 200 |
| 默认总长 | 不设，由传输层截断 | 正文 6000 字符，超出带 `[Truncated]` 说明 |
| 默认单行上限 | 不设 | 1000 字符 |
| 默认脱敏 | 关 | 开 |
| 文件体积 | 整文件读入 | 超过 16 MB 拒绝读取 |
| 参数 | `path`、`offset`、`limit`、`maxChars`、`maxLineChars`、`redact` | 相同 |

- 6000 是正文上限：正文加上末尾的截断说明要留在 8000 以内，说明才不会被传输层切掉。
- 默认脱敏针对的是 1.3 的第二条：home 之内、敏感列表之外，有 wayang 自己的配置文件和其他工具放在 home 里的凭据文件。显式传 `redact: false` 可以关掉。
- 工具描述按 controller 形态生效的默认值生成。

### 2.3 `search_content` 的 controller 形态

- `path` 必填。桌面端 controller 的 cwd 是 home，缺省等于对整个 home 做内容检索。
- 改成异步：`execFile('grep', [参数数组])`，不拼 shell 字符串。两个形态一起改，因为它们在同一个进程里跑，worker 形态的同步 grep 同样会停住 controller。输出格式不变。
- controller 形态默认排除 `node_modules` 和 `.git`（`--exclude-dir`），与 `search_files` 一致。
- 结果上限：200 行或 6000 字符，先到为准，超出附一句说明。
- 超时（15 秒）和输出超过缓冲各返回一句明确的 `[ERROR]`；退出码 1 仍是 `No matches found`。两个形态都改。
- `query` 仍按 grep 默认的正则方言解释，描述里写明。

### 2.4 `search_files` 的 controller 形态

- 结果上限 200 条，超出附一句说明。它的默认根在桌面端是整个 home，不设上限的结果会直接占满传输上限。
- 默认根不动。

### 2.5 每轮读取预算

- `search_files`、`read_file`、`search_content` 三个工具共用一个计数。一轮 controller 运行之内最多调用 N 次，超出的调用直接返回：

  ```
  [ERROR] <工具名>: file-read limit for this turn reached (<N>). This limit is per turn: one turn lasts from the moment you are woken until this reply ends, and the count starts over the next time you are woken. Stop reading files yourself: hand the remaining checks to a worker (add_task), or report what you have verified so far.
  ```

- 被拦的调用不执行，不碰文件系统。它照常作为一次失败的工具调用进 transcript，时间线上看得到。
- 计数在调用时扣，被读门拒绝的调用也算，换路径试探同样消耗次数。
- 一轮是 `ControllerLoop` 的一次唤醒（`services/controller-loop.ts:88-107`）：取走当时全部未读信号，跑一次 `run()`。`run()` 在模型不再调工具、调了 `skip_reply`、到 50 步或被用户中断时返回，然后循环回到等待，不轮询。worker 运行期间空闲满 60 秒会有一次心跳唤醒（`:137-147`），同样算一轮。
- 按轮计数，不按时间窗：连续调用只发生在一轮之内；跨轮的读取要有信号把 controller 叫醒，每轮最多 N 次。
- 上限由 core 暴露参数、app 定值。`controllerReadLimit?: { perTurn: number | null }` 加在 `serverMain` 的入参上，一路传到 controller 的装配处。不传用 core 的默认值 5；`perTurn` 为 `null` 不限；给数字就是每轮上限，不是正整数在 `serverMain` 入口报错。不进用户配置。
- CLI 不传这个参数，用默认值。desktop 显式传 `{ perTurn: 5 }`：在 utility 入口传值（`utility/server-host.ts:57-73`），常量放 `utility/server-options.ts`。
- 实现是包在工具执行外面的一层，写法与执行记录那层相同：在 `agent-base.ts:81` 先包读取预算，再包 `recordToolCalls`，所以被拦的调用也有执行记录。计数器每轮开始时在 `turn-run.ts:70` 复位。三个工具的工厂不感知预算；上限为 `null` 时不包这一层。

### 2.6 提示词

在 `## Exploring the codebase (search_files)` 之后加一小节，写法与相邻小节一致：

```
## Verifying worker output (read_file, search_content)

A worker's report is its own account. When a task delivers files, check the key change yourself instead of judging by the report alone — small and fast: one search to locate, one short read to confirm.

When to verify:
- A worker reports a file change as done, and the change matters to what the user asked for.
- The report is vague or contradicts an earlier result.

When not to verify:
- Routine or low-risk steps, and results the user can see directly.

Guidelines:
- Locate first (search_content with a narrow path, or search_files), then read only the lines you need (offset / limit). Every result stays in your context for the rest of the session.
- A few reads per deliverable. A check that needs many reads, a build or a test run is a worker task — dispatch it.
- Refusals are final: a read refused by policy or by the per-turn read limit is not retried with another path.
```

- 不执行命令、不写文件由工具集保证，controller 没有这两类工具。读取次数由 2.5 保证。这一节管的是什么时候该验证。
- 写进内置默认提示词。#120 的注入机制落地时以它为基线。

## 3. 改动清单

### 3.1 core

- 新增 `services/tools/controller-read-gate.ts`：2.1 的门。`search-files.ts:41-61` 改为调用它。
- 新增 `services/agents/utils/turn-read-budget.ts`：2.5 的参数类型 `ControllerReadLimit`、默认值、计数器与包装函数。
- `services/server/main.ts:54-79`、`:112-121`：`ServerMainOptions` 加 `controllerReadLimit`，校验后转给 `runWayangServer`。
- `server/wayang-server.ts:21-47`、`:62-71`：`WayangServerOptions` 加 `controllerReadLimit`，转给 Supervisor。
- `services/supervisor.ts:15-54`、`:190-197`：`SupervisorOptions` 加 `controllerReadLimit`，转给 `ControllerAgent.create`。
- `services/agents/controller-agent.ts:36-43`：`create` 的入参加读取上限，没传时取 core 的默认值。
- `services/agents/controller-agent/agent-base.ts:81`：`recordToolCalls` 里面先包一层读取预算。
- `services/agents/controller-agent/turn-run.ts:70`：每轮开始时复位计数器。
- `read-file.ts`：工厂加 `userHome`、`defaultMaxLines`、`defaultMaxChars`、`defaultMaxLineChars`、`defaultRedact`、`maxFileBytes`。门和体积检查都在读取之前。
- `search-content.ts`：工厂加 `userHome`、`requirePath`、`excludeDirs`、`maxResultLines`、`maxResultChars`；`execSync` 改 `execFile`；超时和缓冲超限的报错分开。
- `search-files.ts`：controller 形态加结果上限。
- `services/tools/index.ts`：`ControllerToolDeps` 加 `sessionsDir`（会话落盘目录）；`createControllerTools` 在 `:227` 之后加 `read_file`、`search_content` 两行。`createWorkerTools` 的两处调用（`:247`、`:252`）不传新参数，行为不变。
- `services/agents/controller-agent.ts:86-113`：装配时传 `sessionsDir`，取自 `ctx.storagePaths.dataDir`。
- `services/agents/prompts/controller-prompt.ts`：`:143` 之后加 2.6 的小节。
- 不动：`permission-bridge.ts`、`infra/permission/policy.ts`。

### 3.2 desktop 与 CLI

- 读取上限：desktop 在 utility 入口传值（`utility/server-host.ts:57-73`），常量放 `utility/server-options.ts`。CLI 不传，用 core 的默认值，不用改。
- desktop：`renderer/main-window/pages/chat/rows/tool-renderers/__tests__/registry.test.ts:22-25` 的 `CONTROLLER_TOOLS` 加 `read_file`、`search_content`。渲染条目已经有了，不用新增。

### 3.3 测试

| 测试 | 内容 |
| --- | --- |
| `services/agents/utils/__tests__/turn-read-budget.test.ts`（新建） | 默认 5：前 5 次放行，第 6 次起拦截，原工具不执行，结果以 `[ERROR]` 开头、写明是本轮的上限并含 `add_task`；三个工具共用计数；复位后恢复；不在名单里的工具不计数；`null` 时不拦；不是正整数被拒 |
| `server/__tests__/storage-forwarding.test.ts` | `controllerReadLimit` 从 `serverMain` 原样传到 Supervisor；不传时 Supervisor 收到的也是未传，由装配处取默认值 |
| desktop `utility/__tests__/server-host.test.ts` | `server-options.ts` 导出的上限是 `{ perTurn: 5 }` |
| `services/tools/__tests__/search-files.test.ts` | 门抽出后原有的拒绝用例不变；配置的 `sensitiveDirs` 被拒；会话目录被拒；controller 形态超过 200 条时带截断说明 |
| `services/tools/__tests__/read-file.test.ts` | controller 形态放行时与 worker 形态输出逐字一致；默认 200 行、6000 字符、单行 1000 各自生效并带说明；默认脱敏，显式关闭后不脱敏；三类拒绝；符号链接祖先指向敏感位置时被拒；超过体积上限被拒 |
| `services/tools/__tests__/search-content.test.ts` | controller 形态不给 `path` 时被参数校验拦下；目录门禁与命中文件的后过滤；排除目录；两种上限；超时和缓冲超限各自的报错；worker 形态原有用例不变 |
| `services/agents/__tests__/` 新增一个提示词测试 | 提示词含这一节：两个工具名、「何时验证」「何时不验证」两组要点、读取上限那句 |
| desktop `registry.test.ts` | 清单同步后全绿 |

门槛：core 与 desktop 各自跑 `pnpm exec vitest run`、`pnpm run lint`、`pnpm run build`。

### 3.4 提交拆分

1. 读门与 `search_files` 的结果上限：门的代码是纯搬移，再加两条拒绝规则。
2. 每轮读取预算：core 的参数、默认值与包装层，desktop 传值。先于新工具落地，`search_files` 从一开始就受限。
3. `read_file`、`search_content` 的 controller 形态与注册。
4. 提示词。

## 4. 验收

issue #122 的五条：

| 验收点 | 对应 |
| --- | --- |
| 可读取指定文件（支持行范围）并按 pattern 检索内容，结果格式与 worker 版一致 | 2.2、2.3：同一个工厂，放行场景的输出一致 |
| permission 有效，拒绝时返回明确的错误 | 2.1；3.3 的拒绝用例。验收里的「默认需审批或按配置放行」落为：没有审批通道，策略判 `ask` 即拒绝；配置的 `sensitiveDirs` 生效 |
| 提示词含「简单验证 / 信息收集」的指引 | 2.6 |
| worker 会话与 transcript 不受影响，工具枚举同步 | worker 的调用点不传新参数；枚举清单在 desktop `registry.test.ts:22-25` |
| ACP 桥不受影响 | `SAFE_WAYANG_MCP_TOOLS` 不动 |

每轮读取预算（2.5）不在 issue 的五条验收里，它把「简单验证」从提示词约束变成硬约束，由 3.3 的预算用例覆盖。
