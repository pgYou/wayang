# #180 Controller 同一步收尾

[Issue #180](https://github.com/pgYou/wayang/issues/180) · 待排期 · [实现 PR #202](https://github.com/pgYou/wayang/pull/202) · 待评审

## 目标与决策

当前 Controller 经常用一次推理批量审批，再用一次推理单独调用 `skip_reply()`。第二次请求会重新提交上下文。目标是让 Controller 在已经确定无需查看结果或回复用户时，把 `finish_turn()` 与业务工具放在同一步，成功后省去专门收尾的请求。只结束本轮 Controller 推理，Worker、任务和会话继续运行。

讨论后将原 issue 的纯审批场景扩展为通用机制。**默认允许，异常否决**。不设工具白名单，也不限制用户输入或混合信号。Controller 判断是否需要回复、解释或继续分析，Runtime 校验执行结果和本轮阻塞请求。即使全部操作成功，模型未请求收尾时也不自动静默结束。正常正文结束沿用现有路径。

| 同一步调用 | 预期 |
| --- | --- |
| 三个 `respond_permission` 和一次 `finish_turn`，三项均已交付 | 一次推理结束，包括已交付的拒绝决定 |
| 用户要求转告 Worker，`chat_worker` 得到 `queued`，同时请求收尾 | 允许静默结束。仅确认系统接收消息，不承诺 Worker 已阅读或执行 |
| `respond_inquiry` 和 `update_notebook` 都成功，同时请求收尾 | 允许结束。若笔记工具明确要求处理警告，继续推理 |
| 单独调用 `finish_turn` | 无未处理阻塞请求时静默结束 |
| 收到 A、B 两个审批，只响应 A 就请求收尾 | 下一步提示处理 B，保留 A 的结果，禁止自动重放 A |

## 执行结果契约

下文 core 路径相对 `packages/core/src/services/`。当前 `tools/common.ts` 的 `safeExecute` 把异常转成文本，`update_task` 的失败也可能是普通字符串。Promise 正常返回、没有错误前缀都无法证明业务成功。

```ts
interface ToolExecutionOutcome {
  success: boolean
  allowTurnFinish?: boolean // 仅在 success 为 true 时默认允许
}
```

工具在业务结果确定处产生上述状态和原有模型可读文本。扩展 Controller 工具包装层，在返回文本时按当前 Turn、Step 和 SDK 的 toolCallId 记录状态。文本继续走既有截断、记录、显示和回放链路。状态只在内存中用于本次判断，取消、异常、换轮时清理，不写入历史协议。使用每轮独立的记录对象，拒收上轮迟到的回调。

- 所有注册的 Controller 工具都要审计成功与失败分支，包括只读工具。正常空查询也可以是成功。未适配的纯文本结果视为未知，不能隐式推断成功。新增工具应使用 controllerExecute，其回调必须返回明确业务结果。绕过包装层的调用缺少结果，Runtime 会否决收尾。
- `respond_permission` 只有 `resolved` 成功，`respond_inquiry` 只有 `answered` 成功。`chat_worker` 的 `queued` 和 `delivered` 均成功，目标已退出或未运行则失败。
- `update_task` 必须提供实际更新参数且底层返回 true。`update_notebook` 在状态更新成功后确认。若未来接入 #178，需模型立即处理的警告可显式设 `allowTurnFinish: false`。
- 抛错、参数校验失败、SDK tool-error、缺失或无法唯一匹配的结果均否决。成功且未设置可选字段时允许。调用失败不能用显式 true 覆盖。

## 每轮如何判定

1. 在 `agents/controller-agent/turn-run.ts` 从本轮实际接收的 signals 建立待响应集合，分别按审批 requestId 和问答 inquiryId 跟踪。新入队信号归下一轮。每个 Step 都更新集合，即使该步没有请求收尾。
2. `finish_turn()` 无参数，只记录请求。工具自身不停止循环，也不提前宣告已结束。等同一步全部调用完成后按 ID 核对结果，调用顺序不影响结论。
3. 在 `agents/base-agent.ts` 给现有停止条件增加可选的自定义判断。Controller 不把新工具放进只看调用名称的 stopTools。复用 SDK 的 stopWhen，保留原步骤上限、取消、异常处理以及 Worker 的 done/fail 语义。
4. 仅当本步有有效的收尾请求、全部业务结果明确成功且无否决、本轮待响应集合为空时接受。执行结果只检查当前 Step，待响应集合跨 Step 累计。用真实请求状态区分仍在等待和已过期、已处理、Worker 已退出等终态。终态异常否决本步，但移除已无等待方的义务，下一步告知模型无需重试。
5. 否决时保留业务结果，通过现有 prepareStep 向下一次模型请求补充一次简短原因和仍待处理的 ID，不注入用户消息，不重放整批操作。下一步重新判断，不能让历史失败永久阻止收尾。
6. SDK 在本地工具调用数与输出数不匹配时可能跳过 stopWhen。循环退出时核对是否真正接受了收尾。结果不完整且无法沿有效消息链继续时，走既有异常路径并记录相关 ID，不伪造成功或盲目重试。覆盖取消和超限与收尾同时发生的情况。

## 提示词与旧会话

- 在 `tools/index.ts` 注册新工具，更新 `agents/prompts/controller-prompt.ts`。当结果会影响后续判断时，先等工具结果。需要向用户解释时正常回复。模型自行决定是否静默，任务完成或用户输入均不构成硬性禁令。
- 新推理只暴露 `finish_turn`。在 `packages/shared/src/tool-names.ts` 统一识别新旧标记，检查 shared 展示、桌面端 signal-groups 和 tool-renderers、core 的 conversation-to-sdk-messages、summarizer-input 与 context-manager。
- 仅过滤收尾调用及其配对结果。保留同一步正文、业务工具调用、结果、顺序和 ID。旧会话无需迁移。异常混合输出时已展示正文不撤回、不重复发送。

## 验收与收益验证

- 用可控模型回放相同的单条和多条纯审批样本，对比现有两次请求与改造后一次请求。计入完整 Turn，记录请求数、输入 token、缓存读取量和耗时。真实模型另测主动调用比例，注明模型和样本量，不承诺固定节省比例。
- 覆盖上表、逆序及并行工具返回、显式否决、失败文本、工具结果缺失、跨步补答、过期无需重试、同轮用户输入、下一轮信号隔离。断言每项副作用只发生一次。
- 回放旧 skip_reply、新 finish_turn 和混合正文历史，验证桌面端、摘要与下一轮模型上下文均保留业务记录且没有孤立工具结果。
- 集成时与 #198 核对共享提示词、工具注册处改动，与 #196 核对消息交付状态。待排期阶段不调整版本号或 CHANGELOG。

## 实施记录

- `tools/controller-result.ts` 保持工具文本协议，在本次调用的 options 上附加私有状态。TurnFinish 和 ToolCallRecorder 共享业务结果。业务失败、未知结果和显式否决均阻止同一步收尾。旧工具名仅用于历史兼容。
- `agents/controller-agent/turn-finish.ts` 每轮创建一次。每步完成后替换结果表，未响应的审批和问答跨步保留。否决原因只追加到下一次请求的系统提示词，基础提示词保持不变。
- `agents/__tests__/turn-finish.test.ts` 使用真实 AI SDK 流式循环与可控模型。1 条及 3 条审批均对比了单独收尾和同一步收尾，模型请求数均由 2 降到 1。测试另从 ControllerAgent.run 入口验证用户输入与 queued 消息的静默收尾和落盘记录。
- 模拟模型每次请求固定报告 100 个输入 token，仅验证用量累加，不能据此估算生产节省比例。未对外部模型实测主动调用率、缓存命中和时延。
