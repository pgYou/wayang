备忘录：LLM agent 反复漏填工具必填短参数的解法（以 wayang add_task.title 为例）

本次只读代码、未改任何文件。调研方式：读码 + web_search 检索（1 次 fetch failed 换词重试成功）。

一、问题定性

已核对的现状：
- add_task 的 schema 在 packages/core/src/services/tools/add-task.ts:401-409。title: z.string().max(50) 排第一位且必填，description: z.string() 第二位且必填，其后是 priority(.default)、workerType(optional)、multiStage(.default) 等。execute 解构了 9 个入参（:425），其中 runTimeoutMs 已废弃、仅忽略（:428-437）。index.ts:171-186 只是装配入口，没有额外校验。
- 校验发生在 SDK 层，不在工具里：common.ts:56-67 的 defineTool 把 zod schema 直接作为 inputSchema 交给 ai ^6.0.218。校验失败时 execute 根本不运行，safeExecute（common.ts:33-50）的 try/catch 不介入。SDK 的处理是生成 invalid 工具调用并注入 tool-error 给模型（streamText 路径见 vercel/ai #7789）；wayang「打回后重试成功」与此一致。
- execute 内（:424-427、:490-493）直接把 title 写进 TaskDetail，没有任何缺省或派生逻辑。

定性结论：
1. 可以排除低级原因。title 已 required 且排第一，不是「没标必填」或「必填排在后面」。
2. 主因很可能是 title 对模型是派生性冗余字段（假设，未做对照实验）。任务语义全在 description，title 只是不超过 50 字的展示标签。并行发多个 add_task 时，每个调用的注意力被 description 长文本占满，短标签最容易被丢。与三个观测吻合：位置第一仍漏、换场景复发、批量时更严重。
3. 现有兜底有效，真实成本是往返。实测 8 次以上重试全部成功，所以代价不是「失败」，而是每次多一轮延迟和 token，批量时成倍放大。修复目标应是消除这一类校验失败，而不是把重试提示写得更友好。

二、业界方案盘点

1. 内建机制
- OpenAI strict 模式：strict: true 用受约束解码保证实参符合 JSON Schema。约束是每个对象 additionalProperties:false、所有属性都进 required，「可选」用可空类型表达。开启后不会再丢必填字段，只支持 JSON Schema 子集。（来源 1、2、3）
- Anthropic strict tool use：strict: true 把 input_schema 编译成语法做受约束采样。官方明确「非 strict 时模型可能漏必填字段」（来源 4）。限制：strict 下不支持 minLength/maxLength/pattern 等约束（来源 5），即 wayang 的 max(50) 无法表达，仍需应用层截断。
- Vercel AI SDK：没有自动补参数的默认行为，相关内建点三个：(a) inputSchema 校验失败产生 InvalidToolInputError 并回灌模型（来源 6）；(b) repairToolCall 钩子：工具名不存在或输入校验失败时触发，可返回修正后的调用，每个调用只有一次修补机会（来源 7、8）；(c) zod 的 .default() 在校验阶段填默认值，wayang 已用于 priority/multiStage；title 的缺省依赖 description 内容，表达不了。
- LangChain：Python @tool 有 handle_validation_errors，把 Pydantic 校验错误转成文本回给模型（来源 9，凭记忆未复核）。

2. 提示词侧
- 能检索到的都是定性最佳实践，没有「REQUIRED 强调或 few-shot 使遗漏率下降多少」的对照数据（来源 10、11）。
- 参数排列顺序：没有找到「字段位置影响遗漏率」的对照实验。wayang 的 title 已在首位仍被漏，说明排序不是主杠杆。
- 并行调用：BFCL 二手汇总数据显示各模型并行工具调用准确率普遍低于简单工具（GPT-4o 94.3% 对 91.2%）（来源 13，未对照官方数据），方向与「批量时漏得更多」一致。

3. schema 侧：title 改 optional 并派生
兼容性：JSON Schema 层面是放宽，传或不传 title 都兼容；TaskDetail.title 保持非空 string，派生在工具边界完成，下游无感知。
弊端：标题质量下降（首行截断可能丢关键词、断词、首行若是 Markdown 标题或套话则标题为噪声）；optional 滑坡（模型大概率不再写 title）；静默成功取代显式失败（必须回显派生结果）；契约弱化。
其他形态：拆两套工具增加选择错误面，不推荐；完全去掉 title 由展示层派生改动面大，不如在 execute 单点派生。

4. 校验与错误信息
- 现状：错误由 SDK 在 execute 前产生，是通用 zod 错误，不含补救指引。
- 「缺 title，可从 description 首行截取」这类可操作提示没有对照实验；wayang 重试已全部成功，改文案的收益主要在提高首试即对的概率，解决不了复发。
- 实现路径三条：zod 自定义错误信息；把校验挪进 execute 用 safeExecute 返回可操作 [ERROR]；用 repairToolCall 在回灌前直接修正（模型看不到错误）。

三、分层建议

根治（消除这一类校验失败）：
- R1 服务端派生（推荐）：title 改 optional，execute 内派生并回显结果。零重试，代价是标题质量可控的下降。
- R2 repairToolCall 确定性修补：schema 仍 required，校验失败时钩子注入派生 title。需在 controller 的 generateText/streamText 调用点接入（未核对）。与 R1 二选一；若产品坚持 title 必须由 controller 撰写，选 R2。
- R3 provider strict 模式：对 wayang 适用性差（controller 多模型可配、strict 仅部分 provider 支持、max(50) 不被支持）。不建议。

缓解（降低发生率）：
- M1 描述文案：tool description 首句列出必填参数并说明 title 用途；title 的 describe 写明「推荐填写，省略则取 description 首行」并给示例；提醒并行派发时每个调用都要带齐字段。
- M2 schema 瘦身：减少暴露的可选参数（如已废弃的 runTimeoutMs）。
- M3 可操作错误文案：zod 自定义 required 错误，对其他必填项同样有效。

兜底：
- B1 保留 SDK 的 invalid、tool-error、模型重试链路（现状，已验证有效）。
- B2 观测：按工具和字段统计 InvalidToolInputError，作为修复前后对比指标。
- B3 派生失败的保守回退：description 为空或清洗后无有效首行时，返回可操作错误，不创建空标题任务。

四、推荐落地

推荐组合：R1 + M1 + M3 + B2 + B3。R2 作为备选根治路径。R3 不做。

改动点（均在 packages/core/src/services/tools/add-task.ts）：
1. :404 schema 改为 title: z.string().max(50).optional()，describe 写明用途、长度、「推荐填写，省略则取 description 首行」。
2. 新增纯函数 resolveTaskTitle(title, description)：传入 title 空白视为未提供；取 description 首个非空行；去掉 Markdown 前缀（#、-、*、数字点号、>、**）并跳过围栏行；折叠空白；按码点截断到 50；清洗后无有效首行返回 null。
3. :424-427 execute 用派生后的 finalTitle；为 null 时返回可操作错误。
4. :490-493 task.title 用 finalTitle；:511-531 成功结果追加 title 派生标注（derived from description），让 controller 可用 update_task 修正。
5. :402 tool description 按 M1 重写。
6. 可选：description 的 zod 错误自定义文案。
7. B2 观测：tool-call-recorder.ts 已有调用记录基础设施，接入点实施时核对。

验收：
- 单测：缺 title 派生；首行超 50 按码点安全截断；Markdown 前缀与围栏清洗；显式 title 超 50 仍拒绝；空白 title 视为缺失；description 无有效首行报错；显式 title 原样保留。
- 门槛：pnpm run lint、pnpm exec vitest run、pnpm run build。
- 效果：同一批 controller 场景前后对比 invalid add_task 调用数，目标 title 缺失类为 0。

来源：
1. https://www.ai-agentsplus.com/blog/function-calling-llm-best-practices-march-2026
2. https://blog.laozhang.ai/en/posts/structured-outputs-vs-function-calling
3. https://folarin.dev/blog/structured-outputs-and-function-calling
4. https://platform.anthropic.com/docs/en/agents-and-tools/tool-use/strict-tool-use
5. https://hidekazu-konishi.com/tools/anthropic_tool_use_schema_builder_validator_tool.html
6. https://github.com/vercel/ai/pull/7789
7. https://www.barnacle.ai/blog/2026-08-14-what-it-takes-to-run-an-agent-on-a-small-model
8. https://sdk.vercel.ai/docs/reference/ai-sdk-errors/ai-tool-call-repair-error
9. https://python.langchain.com/docs/how_to/tool-error/ （凭记忆）
10. https://ai-tldr.dev/learn/llm-apis/function-calling/tool-calling-best-practices
11. https://gate.ai/blog/best-llms-for-tool-use-in-2026-which-model-is-best-for-function-calling
12. https://arxiv.org/html/2603.00030v1
13. https://deploybase.ai/articles/best-llm-for-function-calling-tool-use-comparison

未核实项：SDK 回灌给模型的确切错误文本；controller 走 generateText 还是 streamText、repairToolCall 接入点；「参数顺序影响遗漏率」「可操作提示提升重试成功率」均无对照实验；strict 在各 provider 的透传方式；LangChain handle_validation_errors 凭记忆。
