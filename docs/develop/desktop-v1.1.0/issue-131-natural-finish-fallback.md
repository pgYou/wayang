# issue #131 实施方案：puppet 自然收尾兜底判 completed

结论先行：#131 可按 issue 给定的方向直接细化落地，判定点就在 WorkerAgent.run() 现有的「无 done/fail 一律 failed」分支（worker-agent.ts:328-348）。唯一的硬约束是 collectLoop 的返回值只有整轮聚合字段、没有「最后一步」粒度，所以必须在 onStep 里就地记下最后一步的 finishReason / 文本 / 工具调用数。#131 是 #94 方向选项 B 的可实施化（替代关系），与 #96、压缩 verbatim zone 无直接冲突，但有两处要对齐（见 5.4、5.5）。

一、基线与取证说明

- 基线：主检出 release/desktop/1.1.0，HEAD 597a6b3（docs: add_task title 漏填问题调研备忘录），工作区干净。【实测】
- issue #131 全文已读（OPEN，0 评论）；#94 只读到 2026-11-25「按 stopReason + 尾文本输出分类收敛」这条评论，正文与方向 A/C 的内容未读。【未核实】
- 标注约定：【实测】= 本次读到的代码或命令输出；【推断】= 依据 AI SDK 语义或 issue 旁证，未逐行核实；【未核实】= 实现前必须先读。

二、现状机制

2.1 run 循环退出条件：退出由 stopWhen 决定，finishReason 不参与。maxTurns 有限时挂 stepCountIs(maxTurns)（worker-agent.ts:250、272；base-agent.ts:229-230），再挂 hasToolCall('done') 与 hasToolCall('fail')（worker-agent.ts:273；base-agent.ts:231-234、264）。退出形态五种：(a) 触达步数上限；(b) 调了 done 或 fail；(c) 模型自然停止最后一步无工具调用；(d) 外部 abort（worker-agent.ts:266）；(e) 流错误或空流提前返回（base-agent.ts:287、311、329 返回 { text:'', toolResults:[], usage: undefined }，触发条件未读）。【实测 + 未核实】

2.2 collectLoop 返回值粒度（关键约束）：StreamLoopResult 只有整轮聚合字段：text、toolResults、finishReason、steps（base-agent.ts:19-25）；返回直接取 stream.text / stream.toolResults / stream.finishReason / steps?.length（:335-346、372-382）。text 是整轮所有步骤文本拼接（issue 1,818 对 2,742 差异的旁证）；finishReason 是最后一步的；toolResults 是整轮的；steps 是步数，提前返回时 undefined。【推断：AI SDK streamText 聚合语义，未对照类型声明】worker-agent.ts:333 的 lastTools 取自 result.toolResults，变量名是 last 但数据源是整轮聚合。【实测数据源 + 推断语义】已装 v5 系 API：finishReason 在有工具调用的步取 'tool-calls' 而非 'stop'，issue 的两个条件通常等价但都要查。【实测导入 + 推断取值】

2.3 done/fail 判定点：循环停由 hasToolCall('done'/'fail')；结果写由工具回调写 _terminalResult（done 见 worker-agent.ts:541 注释；fail 在 548-551 写 { status:'failed', error }）。读取顺序：collectLoop 返回后先查 _terminalResult（318-321），其次 abort（323-326，'Aborted'），最后兜底（328-348）。_terminalResult 在 run 起始重置（48、171）并作未决门禁（365-368）。done() 方法体与 WorkerResult 类型定义位置未读到。【未核实】

2.4 现状兜底：一刀切 failed。worker-agent.ts:328-330 注释「never a completion」，343-348 返回 failed，文案两条：「Reached step limit N without done/fail (finishReason=…)」（capped）与「Worker loop ended without done/fail (steps=N, finishReason=…)」。capped 算法在 334。与 issue 引文一致。【实测】

2.5 最后一步文本现状：没被当结果用。onStep（278-311）把 event.text 经 buildAssistantEntry 写 assistant entry 并 append conversation（288）；event.finishReason 与 entry.toolCalls 只进 debug 日志（296-304）；event.text 另作 idle progress fallback 候选（308-310），tracker 在 collectLoop finally 停掉（312-316）。result.text 只截前 200 字进 warn（341）。【实测】

2.6 ACP 同类判定对照：turn-attribution.ts:59 MIN_RESIDUE_TURN_TEXT_CHARS = 8；classifyTurnEnd（72-84）：cancel fact 优先；end_turn 且 trim 后文本 >= 8 判 'completed'，否则 'agent_ended_unexpectedly'。【实测】

三、设计（按 issue 做法细化）

3.1 兜底判 completed 触发条件（五条同时满足，任一不满足仍 failed）：
- C1：done/fail 都没调（能走到兜底分支的运行天然满足；abort 分支仍在兜底之前）。
- C2：最后一步 finishReason === 'stop'。
- C3：最后一步没有工具调用（entry.toolCalls 空或 undefined）。
- C4：capped 为 false（沿用 334 行现有算法；maxTurns 未配置时恒 false）。
- C5：最后一步文本 trim 后长度 >= MIN_RESIDUE_TURN_TEXT_CHARS（8，复用 acp/turn-attribution.ts:59，同口径不新增魔法数）。

3.2 「最后一步」三元组来源：推荐在 WorkerAgent 新增运行级字段 _lastStep: { finishReason, text, toolCallCount } | null，onStep 里 entry append 之后记录（278-311 数据都在手边），与 _terminalResult 一起在 run 起始重置（171 附近）。理由：StreamLoopResult 无最后一步粒度；onStep 是原始事实。备选（不推荐）：扩展 StreamLoopResult 带 stream.steps 每步信息——更通用但要动 controller 与 worker 共用底座。_lastStep 为 null（一步都没完成）一律 failed。

3.3 结果取值规则：result 取 _lastStep.text 原文（不 trim 返回、不加前后缀、不拼工具结果、不拼前面步骤文本）；判定用 trim 长度、返回保留原文，满足「task.result 等于最后一步文本」的字面验收。不取 result.text（整轮拼接混入旁白）。不含 reasoning（streamLoop 分开产出，event.text 只含正文，推断）。边界：空/纯空白/trim 后 < 8 → failed；正好 8 → completed；纯标点但 >= 8 → completed（与 #94 评论「纯标点归 fail」不一致，以 #131 定义为准，靠标注与人工复核兜底）；混合输出（文本+工具调用）→ failed（C3）；finishReason 'tool-calls'/'length'/'other'/'error'/'unknown'/undefined → failed（C2，流错误路径自然 failed）；done 被调但校验没过回调没写 _terminalResult → 最后一步带工具调用仍 failed，与现状一致。

3.4 优先级：done/fail 显式（318-321）> abort（323-326）> 兜底分类（替换 328-348 一刀切）。显式行为不变；不改重试语义。

3.5 标注「自然收尾」来源：WorkerResult 增可选元数据 completionSource: 'done' | 'natural' 与 finishReason: string，可带 finalTextChars 与 steps。标注不写进 result 文本（避免污染交付物与上下文）。日志：335-342 的 warn 拆两条——completed 记「Worker finished without done — classified completed」保留 steps/finishReason/lastToolCount/capped/前 200 字；failed 保留 warn 带不满足的条件因子。引擎侧 worker_completed 信号与 task 元数据透传标注（TaskExecuteEngine 的通路未核实，grep 'worker_completed' 字面量非测试文件零命中）。#94 要求的「尾文本指针」：标注带 finishReason + 最后 entry 的 uuid（entry 是否有 uuid 未核实）。不建议往 conversation 追加说明条目（会进后续上下文）。

3.6 与 #94 关系：#131 自述「落地后即覆盖 #94 方向选项 B」，替代关系。【实测 issue 引文】覆盖「done 没来时的收敛判定」：#94 四条设计要点对照——阈值 8 满足、length 归 fail 满足、空白/过短归 fail 满足、纯标点归 fail 不满足（3.3）、stopReason+尾文本指针部分满足（3.5）、不改重试语义满足。不覆盖「促 done」与复发根因。#94 能否关闭取决于其验收标准。【未核实】落点：#94 评论写「TaskExecuteEngine 的 worker 收尾路径」，实际一刀切判定在 WorkerAgent.run()。推荐落 WorkerAgent.run()（尾文本/finishReason/工具数在手边，走同一 WorkerResult 通路，与 ACP agent 层分类对称）；引擎侧要再解析转录。

3.7 与 ACP 口径一致：同阈值同 trim 口径；ACP cancelFact 优先对应 puppet abort 检查，都在分类之前。

四、改动清单

1. worker-agent.ts：新增 _lastStep 字段与类型、run() 起始重置；onStep 记录三元组；328-348 改分类（先算 capped，再按 C1-C5 判；满足返回 { status:'completed', result: 最后一步文本, 标注 }，否则沿用两条 failed 文案，因子放日志不进文案）；更新 328-330 注释。
2. WorkerResult 类型定义（位置未核实）：新增可选标注字段。
3. 引擎侧消费（TaskExecuteEngine，位置未核实）：现有通路原样透传则零改动，否则接标注。
4. 提示词不改：worker-agent.ts:106 注释表明仍要求 done/fail 收尾，兜底是安全网；不建议告诉模型存在兜底（避免拉低 done 调用率）。
5. base-agent.ts 不改。
6. 测试：worker-agent.test.ts 新增与修改（见五）。
7. 范围提示：落点在 packages/core，属 CLI 线（release/cli/x.y.z）；文档归档在 desktop-v1.1.0 目录，实施分支需维护者确认。【推断，依据 AGENTS.md 分组】

五、测试清单

新增（worker-agent.test.ts，mock 手法复用：mockStreamResponse 31-37、onStepFinish 523/602-606）：
- T1 自然结束+有效文本（stop、无工具、未触顶、>=8）→ completed，result=最后一步文本，带标注。
- T2 多步骤只取最后一步（步骤1 文本+工具，步骤2 仅文本）→ result 只含步骤 2 文本，断言不等于整轮拼接（1,818 对 2,742）。
- T3 文本边界：空串/纯空白/trim 7 字符 → failed；正好 8 → completed。
- T4 最后一步带工具调用而结束 → failed；abort 路径仍 'Aborted'。
- T5 finishReason 'length'/'other'/'unknown'/undefined → failed。
- T6 触顶：steps >= maxTurns 即使 stop 且文本有效 → failed，文案不变。
- T7 显式 done 结果与现状一致且无标注；显式 fail 不变。
- T8 一步都没完成（_lastStep null、steps undefined）→ failed。
- T9 引擎层集成：task.result 与 worker_completed 信号带结果与标注（位置实现时定位）。
需复核现有用例：测试文件多处 mock finishReason 'stop' + 尾文本 + 空工具结果收尾（约 229-236、269-276、354-364、602-606），新规则会翻转判定，逐个核对断言（内容未读）。门槛：全量 vitest + lint + build。

六、风险

R1 假 completed：真没做完自然停（尾文本是提问/中途汇报）。issue 样本 4/4 自然收尾均完成、9/9 打断均失败（13/13 吻合）但来自单会话。后果不对称：现状假 failed 导致重派重复副作用（已删 6 个 worktree）；新规则假 completed 让未完成工作被当完成。缓解：可辨识标注 + 日志统计 + 提示词不放松；不加「疑问句」启发式。R2 凑数文本：纯标点 >= 8 判 completed。R3 触顶边界：最后允许步给出完整报告仍 failed（保守，可后放宽）。R4 与 #96 交互：交集在共享 streamLoop/onStepFinish 事件形状——若 #96 在 buildAssistantEntry 前改写 toolCalls/text 会影响 C3 计数，保证读到过滤后的最终 entry.toolCalls；skip_reply 类工具若进 worker 工具集且可作收尾步，C3 判 failed，需对齐。【推断】R5 与压缩 verbatim zone：无直接交互（compaction/truncation 只重建请求消息 383-397/400-424/446-477，onStep 的 event.text 不经过；摘要独立 generateText 不计步数不影响 capped）。注意不从 getMessages() verbatim zone 取尾文本；truncateHistoryHalf 是否改 conversation 未核实，用 onStep 记录可规避。R6 与 idle progress fallback：tracker 在 finally 停掉（312-316），不重复上报。R7 结果体积：尾文本可达 17,525 字符（issue 实证），进 controller 上下文通路与 done 相同但均值可能更大。R8 现有测试翻转（见五）。R9 finishReason 取值的 provider 差异：落地前抽样会话日志确认。【未核实】

七、验收映射（issue #131 逐条）

自然收尾且有有效文本：completed + result 等于最后一步文本 + worker_completed 携带并带标注 → 3.1-3.5、T1/T2/T9。最后一步有工具调用而结束：仍 failed → C3、T4。finishReason length/other 或触顶：仍 failed → C2/C4、T5/T6。文本空/空白/不足 8：仍 failed → C5、T3。多步骤结果只含最后一步文本（1,818 对 2,742 单测）→ 3.3、T2。显式 done/fail 不变 → 3.4、T7。各分支单测 + 全量 vitest → 五。

八、实现前待核实

1. TaskExecuteEngine 写 task.result 与 worker_completed 信号的位置与 payload 形状。2. WorkerResult 类型定义与 done() 方法体。3. base-agent.ts:287/311/329 三条提前返回的触发条件与聚合语义对照已装 AI SDK 版本。4. worker-agent.test.ts 中 'stop' 相关用例断言内容。5. #94 正文与方向 A/C；#96 方案全文（skip_reply 是否进 worker 工具集）。6. truncateHistoryHalf 是否改 conversation；assistant entry 是否有 uuid。
