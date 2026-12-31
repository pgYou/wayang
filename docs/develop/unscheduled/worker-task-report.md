# Worker 结构化任务总结

[Issue #173](https://github.com/pgYou/wayang/issues/173) · 实施中 · 待排期

## 两个入口，共用一份报告

从 Worker 开始执行起，用户可以在桌面端查看实时报告，Controller 可以用 `get_task_detail({ taskId })` 查询同一时刻的快照。任务结束后，两边读取保存在 Task 上的最终报告。报告更新不触发 Controller 推理，也不改变现有进度信号的发送策略。

### 实现与限制

- `packages/core/src/services/task-report.ts` 以工具调用 ID 合并临时事件与已提交步骤，统计时不读取其他阶段。单次最多补读 2000 条，超过时将覆盖范围标为部分。任务历史中的 `executionReport` 随任务保存，`reportSource` 提供崩溃恢复所需的执行标识和起点。
- `task-execute-engine/live-report.ts` 复用现有 activeWorkers 状态通路，按 150 毫秒窗口合并变化，页面无需额外轮询或单独建连接。该通路按会话同步，未打开侧边页时也会收到活跃 Worker 的有限明细。Controller 查询直接取最新快照，不等待推送。
- 在 `get_task_detail` 返回的命令或异常中找到 callId 后，可调用 `read_worker_conversation({ workerId, taskId, toolCallId })` 回查已提交结果。会校验 Worker、任务范围、条目 UUID 和 turn。没有可靠定位信息时回到普通分页。
- 仅展示记录中可归属的用量。外部 Worker 的会话累计费用不计入单次任务。Shell 脚本内部的文件写入无法逐项确认，文件列表只反映可观察到的操作。
- 桌面端点击文件复制路径。当前没有复用的本地文件打开接口，未为报告新增任意路径打开权限。回查高亮所在步骤，同一步含多次调用时可在该步骤内查看。

## Controller 会看到什么

Worker 完成任务时，保留它自己写的结论，另附程序从本次任务记录中统计的事实。Controller 可以直接判断失败的工具是否值得追查，无需先翻整段对话。举例来说，Worker 修好文件后重跑测试成功，先前失败的测试仍然可查。

> **Worker 自述**　已修复配置解析，重跑测试通过。
>
> **执行记录**　完成 · 6 个记录步骤 · 18.4 秒 · 4 次工具调用，1 次失败
>
> read_file × 1，edit_file × 1，bash × 2（1 次失败，末次退出码 0）
>
> 已确认修改 src/config.ts。两次 Bash 调用的文件影响未知。

信号只携带短摘要。调用 `get_task_detail` 可查看按路径归并的操作、失败调用的错误和记录位置。任务失败时优先显示任务失败原因及最后一条活动。工具失败与任务失败分别统计，程序不能凭末次退出码推断测试是否通过。

## 运行中增量统计

每个会话维护一张按 taskId 索引的内存表。派发任务时创建 TaskReportCollector，接收适配器的工具事件和已提交的对话条目。统计函数只处理标准化事件，页面和 Controller 不各自解析 transcript。

| 输入 | 更新内容 |
| --- | --- |
| 工具开始 | 登记调用 ID、工具名和开始时间。命令先脱敏再截短。并行工具同时保留 |
| 工具返回 | 更新同一次调用的状态、耗时、退出码、失败预览及已确认文件操作，从当前活动中移除 |
| 步骤落盘 | 按条目位置计一次步骤，补齐工具结果和定位信息，更新有来源的模型用量 |
| 读取快照 | 返回当前版本及采样时间，按采样时间计算运行耗时。查询不消费事件、不增加版本 |
| 任务结束 | 合并尚未处理的正式条目，冻结快照，随 Task 写入历史。历史可读后释放 Collector |

Puppet 接入工具执行回调，Claude Code 接入 worker-stream，ACP 接入 tool_call 和 tool_call_update。只有步骤落盘后才能观察到的工具，在该时点补记，不伪造开始时间。页面标明“更新至最近已记录步骤”。`chat_worker` 纠偏后仍归原任务，新的派发才创建新报告。

同一执行内用调用 ID 合并开始、结束和落盘记录。先收到结果再收到开始时不回退状态，重复结果不重复累加。以正式记录补正临时值，保留不可恢复数据的缺失标记。用每个任务已处理的连续位置做水位，终态只补读水位之后的记录。迟到事件按派发时绑定的任务和执行标识路由，不能写进复用该 Worker 的下一个任务。

## 采集范围

以 `taskId` 为统计单位。一个 Worker 可以连续执行多个任务，一个任务也可能经历多次模型请求或中途纠偏。按 Worker 整份对话统计会把前一阶段的操作带进来。

在 `packages/core/src/services/task-execute-engine/worker-dispatch.ts` 的新建和复用路径，绑定 Worker 后、写入本次输入前，记录其 conversation 的 `count()` 为 start。将 start 和本次执行的 turn ID 随运行中任务保存为独立的报告来源字段。沿用 `workerTranscriptId` 定位文件。不能用调度用的 `workerSessionId` 查目录，也不能用 Controller 的 `task.turnId` 划分 Worker 记录。当前 `executionTurnId` 只在派发副本上存在。

在 `task-lifecycle.ts` 的 `moveToHistory` 读取 end。正式条目位置从 1 开始，按 `readRange(start + 1, end)` 取闭区间，起止相等时直接返回空集。用执行 turn 校验归属，排除显式属于其他任务的条目。缺少 turn 标记时仅在同一实例串行独占、边界可靠时采用区间。记录缺失、边界越界或归属冲突要注明原因，禁止回退到整份历史。

| 终态路径 | 取数时点与行为 |
| --- | --- |
| 正常完成、多阶段转 idle、返回失败 | 适配器刷完待提交步骤后冻结区间，在释放实例或复用前固化当前报告 |
| 创建异常、执行抛错 | 保留原始任务错误。没有 transcript 时明确标为不可用 |
| 运行中取消 | 现有 cancel 会立刻入历史。保留已观察到的事实，未返回的调用转为未决，注明尾部可能未落盘。迟到的结果不改终态、不再发信号 |
| 排队取消 | 走独立的 pending 分支，标记未启动，调用数为零，不计算执行耗时 |
| 崩溃恢复 | 用持久化的起点和可读尾部生成部分报告。旧任务缺起点时保留原展示 |

补读和恢复只读已有记录，不发起模型请求、不执行 Git 命令。按小段读取，限制终态同步处理的条目数，超出时优先取尾部并标为部分统计。读取或解析异常不得阻止任务入历史、权限清理、信号交付或下一任务调度。

## 统一数据契约

在 `packages/protocol/src/types/task.ts` 给 TaskDetail 加可选的 `executionReport`。运行中由 Collector 提供同型快照，不随每次事件重写 tasks.running。以下为拟议结构。旧会话无此字段时不补算。

```ts
interface ExecutionReport {
  version: 1;
  phase: 'live' | 'final';
  revision: number;
  asOf: number;
  executionTurnId?: string;
  finishReason?: string;
  current: Array<{ callId: string; tool: string; startedAt?: number; preview?: string }>;
  commands: Array<{
    callId: string; position?: number; preview: string;
    status: 'running' | 'succeeded' | 'failed' | 'cancelled' | 'unresolved';
    exitCode?: number; durationMs?: number; resultPreview?: string;
  }>;
  usage?: Array<{
    model?: string; input?: number; output?: number; cacheRead?: number;
    cost?: { amount: number; currency: string };
  }>;
  coverage: 'recorded' | 'partial' | 'unavailable' | 'not_started';
  reasons: string[];
  range?: { startExclusive: number; endInclusive: number };
  steps?: number;
  durationMs?: number;
  totals: { calls: number; failed: number; files: number };
  tools: Array<{ name: string; calls: number; failed: number; running: number; succeeded: number; unresolved: number; cancelled: number; lastExitCode?: number; durationMs?: number }>;
  failures: Array<{ name: string; callId: string; position?: number; errorPreview: string }>;
  files: Array<{ path: string; operations: Array<'create' | 'modify' | 'delete'> }>;
  unknownFileEffects: number;
  lastActivity?: { position?: number; tool?: string; outcome?: string };
  omitted?: { files: number; failures: number; tools: number; commands: number };
}
```

任务状态、失败原因和 Worker 自述分别沿用 status、error、result。coverage 描述记录范围，文件证据单独用 unknownFileEffects 表达。不可用时界面显示“无记录”，不把空数组渲染成“未执行”。部分统计的数字标明“已观察到”。

### 从记录生成事实

- **步骤与耗时**。统计本任务正式的 AssistantEntry 数。ACP 会合并或拆分流事件，所以该值只表示记录步骤，不能当作跨供应商的模型请求数。运行中用 asOf，终态用 completedAt，分别减去 startedAt，排除排队时间。工具有完整起止时间才算耗时，并行调用的耗时不能相加代替任务耗时。
- **工具**。Claude Code 的 worker-stream 和 ACP 的 acp-turn-writer 都会组装 toolCalls 与 toolResults。按执行范围内的 toolCallId 配对，一次调用只计一次，重试的新 ID 单独计数。重复更新取最终状态。有开始事件且仍在执行的标记 running，结束时缺结果标记 unresolved，孤立结果标记记录不全。解析不可信参数时逐条隔离异常。
- **命令与资源**。从 Bash、run_process 或适配器明确标识的执行事件提取命令摘要、退出码、耗时和关键结果。后台启动成功不能推断进程退出成功。按模型归集输入、输出和缓存读取量。同一来源选择步骤增量或任务累计值之一，重复快照覆盖，不能叠加。只展示供应商明确提供且能归属于本任务的费用和币种。没有数据时省略，不填零。
- **错误**。优先使用结果的 isError、status 和 errorType。对内置工具另识别 safeExecute 的错误前缀和 Bash 的非零退出、超时、取消格式，不在普通正文里搜索 error。明确取消与执行失败分开。失败任务的 lastActivity 取最后可定位的工具结果、未完成调用或助手步骤，不复制推理文本。无记录时只展示任务错误。
- **原始错误**。按 workerTranscriptId、position 和 callId 定位已保存的 output.value。详情按需返回原记录中的错误文本，沿用现有读取权限、脱敏和输出上限，标注截断。快照只存脱敏预览，信号不复制原始参数、错误堆栈或文件内容。上游已截断的内容无法恢复。

### 文件变更的证据

| 来源 | 可确认的操作 | 证据不足时 |
| --- | --- | --- |
| Puppet | write_file 拒绝覆盖已有文件，成功时记创建。edit_file 成功时记修改 | 失败或无结果不记成功写入 |
| Claude Code | 适配器能从成功结果确认操作类型和路径时记录 | Write 单凭参数无法区分创建与覆盖，计未知 |
| ACP / CodeBuddy / OpenCode | 在 event-mapper 将 diff 压成文本前保留结构化路径与操作，关联调用成功结果后采纳 | 预览、权限请求、仅有 diff 路径都不证明已写入 |
| Bash、MCP 和其他工具 | 有明确执行回执的操作可计入，包括删除 | 不解析命令猜测影响。可能写入且缺少回执的调用每次计一个未知 |

建议给 ToolResultRecord 添加可选 fileOperations，由适配器在信息丢失前填充。统一复用工具解析路径的规则，工作区内展示相对路径，获准的外部路径避免与同名工作区文件合并。按路径保留去重后的操作序列，例如同一路径先创建再删除，两种操作都展示。这里记录任务执行过的操作，不宣称是最终净差异。共享工作区的 Git diff 可能包含用户和其他 Worker 的修改，不能用于归因。

## Controller 的渐进式披露

### 第一层 · 终态信号自动携带概要

从已固化的报告生成可选 `executionBrief`，附在 completed、failed 或 task_cancelled 的 payload，并同步更新 Controller 实际读取的信号文本。保留 summary、error、completionSource、finishReason 的既有语义。统计概要目标为 100～200 tokens 以内，另设 600 字符上限，Worker 自述独立限长。优先保留异常、覆盖范围和 taskId。默认不列路径、命令清单、错误堆栈或用量。

```text
[COMPLETED] task-123 修复配置解析
Worker 自述：已修复，重跑测试通过。
执行记录：18.4 秒 · 6 步 · 4 次调用，1 次失败 · 确认修改 1 个文件
按需查询 get_task_detail(taskId="task-123")
```

失败时将失败原因和最后活动提前，取消时注明已执行范围。Controller 提示词明确要求根据概要判断是否需要核实成果、调查失败或规划后续工作，避免逐任务例行查详情或轮询运行中报告。

### 第二层 · get_task_detail 主动取快照

复用 `services/tools/get-task-detail.ts`。先按会话和 taskId 找任务，再根据状态选取报告。即使还没有正式对话条目，也能显示正在执行的工具。正常查询不调用 readAll。示例为前述任务重跑测试时的快照。

```text
task-123 · 运行中 · 临时快照 · 已运行 14 秒 · 5 个记录步骤
当前活动：Bash · pnpm test · 已运行 3 秒
已确认修改：src/config.ts
调用：read_file × 1，edit_file × 1，bash × 2（失败 1，运行中 1）
命令：pnpm test · exit 1 · call-3；pnpm test · 运行中 · call-4
异常：call-3 · 配置断言失败 · 第 4 条记录
```

- 排队时只返回任务信息。运行时展示采样时间、当前活动和已观察到的事实。终态展示自述、完整统计、文件、命令、异常定位和可用用量。部分报告明确注明原因。
- 有报告时默认省略原始对话，运行中也遵循这一规则。显式传 `includeConversation: true` 可追加对话。未指定该开关时，旧调用显式传 offset、limit、maxChars 或 full 仍按原语义处理。无报告的旧任务沿用默认最近 10 条。显式 false 始终省略对话。
- 详情目标 500～2000 tokens，优先当前活动、失败与成果。建议快照保留 50 个路径、20 种工具、20 条最近命令和 10 条失败预览，保留总计和省略数。先为分页元数据预留空间，再扣除实际报告长度，余量分给对话。对话分页不改变报告统计。

### 第三层 · read_worker_conversation 回查证据

需要完整上下文时按报告中的记录位置和调用 ID 回查。现有工具支持分页，对报告列出的命令和失败调用也可按 callId 定位。定位限定在本任务的 transcript 区间，校验会话和权限。记录未落盘、已不可读或上游截断时明确提示。所有入口将工具输出视为外部数据，禁止将原始密钥、环境变量或长命令参数带入概要。

## Desktop 页面交互

主聊天页在现有任务结束行旁显示“18.4 秒 · 6 步 · 4 次调用 · 1 个文件 · 查看执行报告”。点击携带 taskId 打开 Worker 侧边页，直接选中报告。沿用 Worker 标签页，同一 Worker 有多个阶段时提供任务切换，按 taskId 选择详情和报告，不能只按 workerId 取第一条匹配记录。

在 WorkerSidePage 保留顶部可折叠的 TaskDetailCard，下方并列“执行过程”和“执行报告”。报告占用原对话区域，独立滚动，避免挤进限高的任务详情卡。

```text
修复配置解析                    任务详情 ›
执行过程   [执行报告]
运行中 · 已运行 14 秒           更新于 10:32:07
当前活动  ⟳ pnpm test · 3 秒
5 个记录步骤    4 次工具调用    1 个确认变更文件
▾ 文件变更   M src/config.ts
▾ 命令执行   ✗ pnpm test · exit 1   查看调用 ›
             ⟳ pnpm test · 运行中
▸ 工具统计   4
▸ 异常记录   1
▸ 资源消耗
```

| 状态 | 打开时的行为 |
| --- | --- |
| 排队 | 只显示等待执行和任务信息 |
| 运行中 | 默认执行过程，可随时切到报告。并行活动显示数量并可展开 |
| 已完成 | 从历史打开默认报告，Worker 自述与执行事实分区展示 |
| 失败 | 默认报告，置顶任务错误和最后活动，展开异常记录 |
| 取消 | 显示已记录成果和未决调用。未启动时只显示排队取消 |
| 旧任务无报告 | 保留原有任务详情和对话，不展示虚假的零统计 |

- 点击命令或异常切到执行过程，按条目位置加载对应页并高亮调用。未落盘时禁用跳转并说明原因。返回报告保留滚动位置与展开状态。点击文件复制相应路径。
- 页面按 taskId 从已有的活跃 Worker 状态流选择快照。服务端合并高频事件，重连沿用会话快照恢复。页面本地刷新耗时，切换任务后只渲染选中阶段。
- 终态以 tasks.history 中的报告为准，停止增量采集和计时，忽略迟到的运行中快照。用户正在查看执行过程时保持原视图，不强制跳转。桌面端订阅不经过 Controller 信号队列。

## 验收

| 场景 | 必须验证 |
| --- | --- |
| 工具已启动但步骤尚未落盘 | 两入口同版本显示相同当前活动。结果先到、重复事件及随后落盘均只计一次 |
| 渐进式披露 | 运行中更新不新增推理，终态只发一次概要。详情默认无对话，显式请求、旧分页及无报告任务兼容 |
| 页面交互 | 入口定位正确阶段，命令跳转与返回可用，重连后恢复最新数据，完成时不抢焦点，迟到快照不覆盖终态 |
| 命令和用量 | 重试保留两次结果，敏感参数不外泄，累计用量不重复计费，缺失值不显示为零 |
| 只读查询 / 写入被拒 | 工具计数正确，均不产生已确认写入。拒绝原因可定位 |
| 创建、修改、删除及失败后重试 | 路径和操作与成功回执一致，失败保留，任务仍可成功 |
| 同目录并发 / 同一 Worker 连续两阶段 | 各任务只包含自己的操作，第二阶段不累计第一阶段。纠偏继续执行时不丢前半段 |
| Claude 工具结果延迟 / ACP 重复更新或只有 diff 预览 | 同一调用计一次，无成功证据不写入文件清单 |
| 异常、主动取消、排队取消、崩溃恢复 | 任务终态和信号次数不变，错误和最后活动可查，缺失数据明确标注 |
| 长记录、错误含敏感值、损坏条目 | 限长和脱敏生效，分页元数据完整，汇总失败不阻塞调度 |
| 重启、旧会话、Worker 已释放 | 新任务摘要与历史一致，旧任务正常读取，无需活 Worker |

用固定 transcript 样本验证统计函数，再用任务引擎测试贯穿派发、历史、信号和详情。对同一任务比较四处数据，分别覆盖 Puppet、Claude Code、ACP 的真实记录形态。性能验收对比短任务与超长历史复用任务的终态耗时，确认工作量受本次读取上限约束。
