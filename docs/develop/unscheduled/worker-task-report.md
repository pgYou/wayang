# Worker 结构化任务总结

[Issue #173](https://github.com/pgYou/wayang/issues/173) · 草案 · 待排期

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

## 采集范围

以 `taskId` 为统计单位。一个 Worker 可以连续执行多个任务，一个任务也可能经历多次模型请求或中途纠偏。按 Worker 整份对话统计会把前一阶段的操作带进来。

在 `packages/core/src/services/task-execute-engine/worker-dispatch.ts` 的新建和复用路径，绑定 Worker 后、写入本次输入前，记录其 conversation 的 `count()` 为 start。将 start 和本次执行的 turn ID 随运行中任务保存为独立的报告来源字段。沿用 `workerTranscriptId` 定位文件。不能用调度用的 `workerSessionId` 查目录，也不能用 Controller 的 `task.turnId` 划分 Worker 记录。当前 `executionTurnId` 只在派发副本上存在。

在 `task-lifecycle.ts` 的 `moveToHistory` 读取 end。正式条目位置从 1 开始，按 `readRange(start + 1, end)` 取闭区间，起止相等时直接返回空集。用执行 turn 校验归属，排除显式属于其他任务的条目。缺少 turn 标记时仅在同一实例串行独占、边界可靠时采用区间。记录缺失、边界越界或归属冲突要注明原因，禁止回退到整份历史。

| 终态路径 | 取数时点与行为 |
| --- | --- |
| 正常完成、多阶段转 idle、返回失败 | 适配器刷完待提交步骤后冻结区间，在释放实例或复用前生成一次报告 |
| 创建异常、执行抛错 | 保留原始任务错误。没有 transcript 时明确标为不可用 |
| 运行中取消 | 现有 cancel 会立刻入历史。只统计取消时已落盘的条目，注明可能缺尾部。迟到的结果不改终态、不再发信号 |
| 排队取消 | 走独立的 pending 分支，标记未启动，调用数为零，不计算执行耗时 |
| 崩溃恢复 | 用持久化的起点和可读尾部生成部分报告。旧任务缺起点时保留原展示 |

汇总只读已有记录，不发起模型请求、不执行 Git 命令。按小段读取，限制终态同步处理的条目数，超出时优先取尾部并标为部分统计。读取或解析异常不得阻止任务入历史、权限清理、信号交付或下一任务调度。

## 统一数据契约

在 `packages/protocol/src/types/task.ts` 给 TaskDetail 加可选的 `executionReport`。以下为拟议的历史快照结构。旧会话无此字段时不补算。

```ts
interface ExecutionReport {
  version: 1;
  coverage: 'recorded' | 'partial' | 'unavailable' | 'not_started';
  reasons: string[];
  range?: { startExclusive: number; endInclusive: number };
  steps?: number;
  durationMs?: number;
  totals: { calls: number; failed: number; files: number };
  tools: Array<{ name: string; calls: number; failed: number; unresolved: number; cancelled: number; lastExitCode?: number; durationMs?: number }>;
  failures: Array<{ name: string; callId: string; position: number; errorPreview: string }>;
  files: Array<{ path: string; operations: Array<'create' | 'modify' | 'delete'> }>;
  unknownFileEffects: number;
  lastActivity?: { position: number; tool?: string; outcome?: string };
  omitted?: { files: number; failures: number; tools: number };
}
```

任务状态、失败原因和 Worker 自述分别沿用 status、error、result。coverage 描述记录范围，文件证据单独用 unknownFileEffects 表达。不可用时界面显示“无记录”，不把空数组渲染成“未执行”。部分统计的数字标明“已观察到”。

### 从记录生成事实

- **步骤与耗时**。统计本任务正式的 AssistantEntry 数。ACP 会合并或拆分流事件，所以该值只表示记录步骤，不能当作跨供应商的模型请求数。耗时取 completedAt 减 startedAt，排除排队时间。工具有完整起止时间才算耗时，并行调用的耗时不能相加代替任务耗时。
- **工具**。Claude Code 的 worker-stream 和 ACP 的 acp-turn-writer 都会组装 toolCalls 与 toolResults。按执行范围内的 toolCallId 配对，一次调用只计一次，重试的新 ID 单独计数。重复更新取最终状态。缺结果标记 unresolved，孤立结果标记记录不全。解析不可信参数时逐条隔离异常。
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

## 传递与展示

1. 让终态转换返回已写入历史的快照。普通完成、复用完成、返回失败、异常失败及取消都从该快照生成同一份短摘要。保留原有 summary、error、completionSource 和 finishReason，旧消费者可忽略新增字段。
2. 在 completed、failed、task_cancelled 的 payload 上添加可选 executionBrief，并同步修改 Controller 实际读取的信号文本格式化逻辑。建议摘要最多 600 字符，先保留失败与覆盖范围，再列最常用工具和文件，超限显示省略数量与任务 ID。显示层把外部输出当数据处理。
3. 在 `services/tools/get-task-detail.ts` 的空对话提前返回之前展示报告。报告不随 conversation 的 offset、limit 变化。先扣除报告实际占用的字符，再给对话分配预算，确保末尾 conversation-meta 不被截掉。历史快照建议最多保留 50 个路径、20 种工具、10 条失败预览，保留总计和省略数。需要完整清单时按冻结区间分页读取，不扩大信号。
4. 本次先交付协议、Controller 信号和任务详情。桌面端可消费相同字段，独立可视化面板留待后续规划。

## 验收

| 场景 | 必须验证 |
| --- | --- |
| 只读查询 / 写入被拒 | 工具计数正确，均不产生已确认写入。拒绝原因可定位 |
| 创建、修改、删除及失败后重试 | 路径和操作与成功回执一致，失败保留，任务仍可成功 |
| 同目录并发 / 同一 Worker 连续两阶段 | 各任务只包含自己的操作，第二阶段不累计第一阶段。纠偏继续执行时不丢前半段 |
| Claude 工具结果延迟 / ACP 重复更新或只有 diff 预览 | 同一调用计一次，无成功证据不写入文件清单 |
| 异常、主动取消、排队取消、崩溃恢复 | 任务终态和信号次数不变，错误和最后活动可查，缺失数据明确标注 |
| 长记录、错误含敏感值、损坏条目 | 限长和脱敏生效，分页元数据完整，汇总失败不阻塞调度 |
| 重启、旧会话、Worker 已释放 | 新任务摘要与历史一致，旧任务正常读取，无需活 Worker |

用固定 transcript 样本验证统计函数，再用任务引擎测试贯穿派发、历史、信号和详情。对同一任务比较四处数据，分别覆盖 Puppet、Claude Code、ACP 的真实记录形态。性能验收对比短任务与超长历史复用任务的终态耗时，确认工作量受本次读取上限约束。
