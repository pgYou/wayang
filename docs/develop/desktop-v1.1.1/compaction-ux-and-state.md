# 上下文压缩 UX 与状态同步修复方案（desktop v1.1.1）

- 来源：主仓草稿 `.agents/tmp/report-compaction-investigation.md` 正式化落盘；本文不新增草稿之外的技术主张，file:line 原样保留。
- 调查基线：main @ `d4db1a8`（desktop 1.1.0 已发布），只读调查，未改任何代码。
- 调查样本：会话 `~/Library/Application Support/Wayang/sessions/20261205-110426-k0hu`（controller 模型 GLM-5.3-flash，`contextWindowTokens=1048576`）。
- 日志来源：`~/Library/Logs/Wayang/main.log`（桌面 main/renderer）、`~/Library/Logs/Wayang/wayang.log`（core server）。
- 标注约定：**[已验证]** = 代码/数据直接读到；**[推断]** = 由已验证事实推出但无直接日志；**待验证** = 本机证据无法判定。
- 与 issue #101 的关系见 §3（composer 注释引用来自 #101 引入的文案）。

---

## 1. 症状

| # | 症状 | 根因（一句话） | 置信度 |
|---|---|---|---|
| 1a | 压缩中对话列表无 loadingDots / 无「压缩中」标识 | 对话列表的进行中指示只接 `busy`，`compacting` 根本没传进 `ChatArea`；UI 对 `compacting` 的消费只在 Composer 状态行和悬浮面板按钮文字上 | 高 [已验证] |
| 1b | 压缩中新消息不被阻塞，照样触发 loop | core 的 controller loop 只在 `needsCompaction()`（阈值 0.6×窗口）为真时才 `await performCompaction()`；按钮触发的压缩在 33% 时远低于阈值，loop 不等在途压缩直接 `run()`；发送路径（renderer→IPC→signalQueue→loop）没有任何一处检查 `compacting`/`compactionInFlight` | 高 [已验证，日志+JSONL 对上] |
| 2a | 压缩完成后 Context 面板停在旧值 33% | 1b 的直接后果：并发的「？」这一步用旧上下文跑完（inputTokens=343153），在该步结束时把 `dynamicState.contextUsage` 又写回 33%，覆盖了压缩刚写的新估算 | 高 [已验证机制；1 秒内的翻转时刻为推断] |
| 2b | 重启后 Context 仍显示 33% | 重启 `restore()` 用「最后一次 compact 标记之后的最近一步用量」做种子；那一步（idx 6626）落在标记**之后**（startedAt 在标记前、endedAt 在标记后），于是把压缩前的 343K 当成压缩后用量 | 高 [已验证] |

附带的真缺陷（不在四个症状里，但同一链路上）：

- 按钮发出的 `performCompaction` IPC 有 **120 s** 超时保护，而压缩最坏要跑 3×60 s；本次 172 s，渲染进程在 14:37:40 左右必然收到「IPC invoke timed out」→ 弹「压缩上下文失败」toast，而 server 端压缩仍在继续并最终成功（[推断]，代码路径确定，日志不记录 renderer toast）。
- 压缩开始没有日志行（只有超时/完成的 WARN/INFO），排查时只能反推。

---

## 2. 根因

### 2.1 症状 1a：`compacting` 从未传入 ChatArea

**产生端** [已验证]：`agent-base.ts:238` / `:274`，`state.set('dynamicState.compacting', …)` → `base-state.ts:75-80 set()` → `notify()` → core server 订阅回调 `wayang-server.ts:209-212` → `NOTIFY.STATE_EVENT` → desktop main `server-process-host.ts:286/352/485/497` 按 `STATE_SLICE_PATHS` 全表订阅（含 `['controllerAgent','dynamicState.compacting']`，`ipc-contract.ts:59`）→ `session-service.ts:372-374 sendState` → renderer `store.ts:95-105 applyState`（非会话键直接 `slices.set(key, update.data)`）→ `store.ts:260-262 useCompacting()`。

这条管道与 `busy` **完全同路**（同为 `controllerAgent:dynamicState.*`，`ipc-contract.ts:56/59`）。`busy` 正常工作，所以 `compacting` 到达 renderer 这一点可以认为成立。

**消费端** [已验证]：

- ✅ `chat-page.tsx:35` 取 `useCompacting()`，`:86` 传给 `Composer`，`:90` 把 `contextUsage` 传给 Composer → `ContextRing`
- ✅ `composer.tsx:100` `working = busy || compacting`（状态点闪烁），`:105` 文案 `busy ? '思考中' : compacting ? '压缩中' : …`；`:87-88` 占位符「controller 正忙，Enter 发送的消息会先排进待处理区…」
- ✅ `context-ring.tsx:183` `compactingNow = compacting || requesting`，`:255` 按钮禁用，`:258` 文案「压缩中…」
- ❌ **对话列表**：`chat-page.tsx:78` `<ChatArea busy={busy} />` 只传 `busy`；`chat-area.tsx:226` `showBusy = busy && !liveHasOutput`；`:296-299` `{showBusy && <LoadingDots/>}`。`compacting` 从未进入 `ChatArea`，列表不可能出现 loadingDots。

> 所以「对话列表不出现 loadingDots 或任何压缩中标识」对**列表**而言是代码使然（设计上只给了 Composer 状态行 + 按钮文字两处弱提示）。Composer 状态行那一句「压缩中」本次是否真的显示出来，本机无 renderer 日志可证——**待验证**（见 §6）。

### 2.2 症状 1b：发送路径不感知 `compacting`，loop 只看阈值

压缩触发链路（按钮 → core）：

| 层 | 位置 | 做了什么 |
|---|---|---|
| renderer 按钮 | `apps/desktop/src/renderer/main-window/pages/chat/parts/context-ring.tsx:168-182` | `setRequesting(true)` → `await wayang.performCompaction()` → `skipped` 弹提示，异常弹失败 toast，`finally` 清 `requesting` |
| renderer API | `apps/desktop/src/renderer/shared/lib/wayang-api.ts:75` | 转发 `bridge().performCompaction()` |
| preload | `apps/desktop/src/preload/index.ts:124` | `typedInvoke(IPC.performCompaction)`；超时守卫在 `:29-45` |
| IPC 超时 | `apps/desktop/src/shared/ipc-contract.ts:521` | `[IPC.performCompaction]: 120_000` |
| main | `apps/desktop/src/main/session-service.ts:435` | `typedHandle(IPC.performCompaction, …, () => requireSupervisor().controllerAgent.performCompaction())` |
| main→core RPC | `packages/core/src/client/remote-supervisor.ts:80-81` | `rpc.request(METHOD.PERFORM_COMPACTION)`；`RpcClient`（`packages/protocol/src/rpc/rpc-client.ts`）**无请求级超时** |
| core server | `packages/core/src/server/wayang-server.ts:307-308` | `rpc.register(METHOD.PERFORM_COMPACTION, async () => supervisor.controllerAgent.performCompaction())` |
| core agent | `packages/core/src/services/agents/controller-agent/agent-base.ts:225-277` | `performCompaction()` 可重入（`compactionInFlight`）；`runCompaction()` `:238` 置 `dynamicState.compacting=true`，`:274` finally 置回 false，`:263` 完成后 `updateContextUsage()` |
| 压缩本体 | `packages/core/src/services/agents/context/compaction.ts:73-162` | `SUMMARIZER_TIMEOUT_MS=60_000`（`:39`），`COMPACT_MAX_RETRIES=2`（`context-manager.ts:79`）→ 最多 3 次尝试 |

发送路径是否感知 `compacting`——不感知：

| 层 | 位置 | 事实 |
|---|---|---|
| renderer | `composer.tsx:92-98` `submit` → `onSubmit(text)` 无任何门控；`chat-page.tsx:91` `onSubmit={(text) => void submitInput(text)}` | 不检查 `compacting` |
| 注释声明 | `composer.tsx:35-38` | 写的是「It is not `busy`: input stays open and **is queued until the compaction ends**」——**core 里不存在这个排队**（见下；与 #101 的关系见 §3） |
| main | `session-service.ts:388-390` | `signalQueue.enqueue({source:'user', type:'input', …})` |
| core loop | `controller-loop.ts:81-116` | 唤醒后**唯一**的压缩门是 `:88 if (controllerAgent.needsCompaction())` → `:94 await performCompaction()`；然后 `:97 dequeueUnread()` → `:110 controllerAgent.run(signals)`。没有检查 `compactionInFlight`/`dynamicState.compacting` |
| 阈值 | `context-manager.ts:16` `COMPACT_THRESHOLD_RATIO = 0.6`；`:232-237 isFull()` = `max(估算, lastReportedTokens) > 0.6×窗口` | 窗口 1,048,576 → 阈值 629,146；本次 lastReported=343,153 → **不触发** |

全仓 `grep -i compact` 在 core 非测试代码里只有 `agent-base.ts` 与 `controller-loop.ts:88-94` 涉及门控，没有任何排队/等待逻辑 [已验证]。

**机制**：按钮触发 → RPC handler 在 loop 之外直接跑 `runCompaction()`；用户此时发消息 → signal 入队 → loop 醒来 → `needsCompaction()` 为 false → 不等在途压缩 → `controllerAgent.run()` 用压缩前的上下文发 LLM 请求。`performCompaction()` 的可重入保护（`agent-base.ts:226`）只对「另一个 compress 调用」有效，对「一轮正常 turn」无效。

### 2.3 症状 2a/2b：并发 step 把压缩前的用量写进压缩后的位置

Context 面板百分比 = `context-ring.tsx:101 contextPercent(usage)`，`usage` 来自 `SLICE.contextUsage` = `controllerAgent:dynamicState.contextUsage`（`ipc-contract.ts:61/78`，`store.ts:270`）。`dynamicState.contextUsage` 的写点只有三个：

1. **每个 LLM step 结束**：`turn-run.ts:136 this.updateContextUsage({ inputTokens: event.usage?.inputTokens })` → `agent-base.ts:173-196`，有真实用量时 `usedTokens = reported`（`:177-182`），并 `reportRealUsage()`（`:180`）
2. **压缩结束**：`agent-base.ts:263 this.updateContextUsage()`（无参）→ 用 `getEstimatedTokens()`（`context-manager.ts:249-251`，系统提示 + 当前 LLM zone 估算）
3. **重启恢复**：`agent-base.ts:159-162`，`seeded = lastStepUsage(conversation, {since:'lastCompaction'})` → `updateContextUsage({inputTokens: seeded.inputTokens})`

本次数据证据（`conversation.jsonl` 第 6624-6628 行，`timestamp` 为本地时间）：

| idx | 类型 | startedAt | endedAt | inputTokens | 说明 |
|---|---|---|---|---|---|
| 6624 | user | 14:38:10.194 | 14:38:10.307 | — | 用户发的「？」 |
| 6625 | **system/compact** | 14:38:32.268 | 14:38:32.268 | — | 压缩标记，`compactMeta.summarizedTokenCount=233748`，model glm-5.3-flash，from `s-1796959668721-vtgh` to `s-1797780252191-djlb`，content 即摘要 |
| 6626 | assistant | **14:38:10.000** | 14:38:33.279 | **343153** | 「？」那一轮的 LLM step：**在标记前开始、在标记后结束**，用量是压缩前的旧上下文 |
| 6627 | user | 14:43:18 | — | — | 下一条用户消息 |
| 6628 | assistant | — | 14:43:46 | **38275** | 重启后的下一轮，已是压缩后上下文（≈3.6%） |

**2a（完成后停旧值）** [高]：`runCompaction()` 在 14:38:32.269 完成 → `updateContextUsage()` 写入新估算；约 1 秒后（14:38:33.279）「？」那一步结束 → `turn-run.ts:136` 用 `inputTokens=343153` 再写一次 → 343153/1048576 = 32.7% → 显示 33%。同时 `reportRealUsage(343153)` 把 `lastReportedTokens` 又抬回 343K（`agent-base.ts:180`，而 `compact()` 在 `context-manager.ts:392` 刚把它清空）。用户看到的「一直不更新」就是这个覆盖。

**2b（重启后仍 33%）** [高]：`main.log` 显示 app 在 14:39:06 退出、14:39:08 重新 ready、14:39:09.7 server ready——夹在 idx 6626（14:38:33）与 idx 6628（14:43:46）之间。重启 `restore()` → `lastStepUsage(..., {since:'lastCompaction'})`（`list-read.ts:57-73`：从尾向前，遇到 compact 标记就停，否则取第一条有 usage 的 assistant）→ 标记是 6625，它之后最近的 assistant 是 6626（usage 343153）→ 种子 = 343153 → 33%。该函数只看「条目位置在标记之后」，不看「这一步是否在标记之前就开始」。

> 若不重启，到 14:43:46 那一步结束才会回到 ≈4%。所以 2b 的本质是 2a 的持久化版本，二者同根：**一轮与压缩并发的 turn 把压缩前的用量写进了压缩后的位置**。

**「重启后压缩行才出现」的代码事实**：

- 持久化：标记通过 `contextManager.compact()` → `this.source.appendEntries([marker])` 落盘（`context-manager.ts:394-421`），仅此一条记录，append-only。
- 加载时推导：renderer 从会话尾页读条目 → `display.ts` `entryToDisplayItem` / `attachCompactionSummaries` → `system-row.tsx:68-92 CompactMarker`（`item.compactMeta` 存在即渲染 `data-testid="compact-marker"`）；`signal-groups.ts:34` 把 `system` 条目里 `compactMeta !== undefined` 的归为可显示信号。
- live 路径：标记 append → `controllerAgent:conversation` 列表切片 → `conversation-stream.ts:59-64` 按 uuid 去重后追加——**通用路径，没有过滤 compact 条目**。因此代码上 14:38:32 就应 live 出现。
- 本机事实：renderer 在 14:38:48 重新 hydrate（`main.log`「onboard state checked」+「store hydrated」，与启动序列同形，即一次 renderer reload），距压缩完成仅 16 秒；随后 14:39:06 整体重启。**压缩完成到 reload 之间这 16 秒里压缩行是否已出现，日志无法证明**——待验证。前次调查「完成后未推 live 事件」的说法没有代码支持（审查见 §7）。

---

## 3. 与 issue #101 的关系

`composer.tsx:35-38` 的注释（「input stays open and is queued until the compaction ends」）与 `:87-88` 占位文案（「Enter 发送的消息会先排进待处理区…」）是 **#101 引入的承诺**：#101 把冷启动自动压缩挪进 controller 循环的第一轮，压缩期间输入以信号形式排队、循环醒来后先压缩再处理，对那条路径「queued until the compaction ends」成立（e2e `cold-start` 用例即验证此行为，见 `docs/develop/desktop-v1.1.0/issue-101-cold-start-compaction-blocks-ready.md`）。

本次调查发现：**按钮手动触发的压缩在 loop 之外直接跑**，loop 醒来只看 `needsCompaction()` 阈值、不等在途压缩（§2.2），同一句承诺对手动压缩不成立——这正是症状 1b。因此修复方向 ① 包含「把该注释/占位文案改回与真实行为一致，或在 core 真正实现排队」；实施时不得再让文案承诺不存在的行为。

---

## 4. 日志时间线摘要

| 时间 | 来源 | 事件 |
|---|---|---|
| 14:35:24.514 | main.log | app ready，version 1.1.0 |
| 14:35:26.077 | main.log | server ready（session k0hu）；14:35:26.498 renderer store hydrated |
| ≈14:35:40.3 | 推断 | 用户点「压缩上下文」；`runCompaction()` 置 `compacting=true`，summarizer 第 1 次尝试开始（由 attempt 1 超时时刻减 60 s 反推；**压缩开始无日志行**） |
| 14:36:40.348 | wayang.log:9 | `WARN Compaction summarizer timed out {attempt:1, timeoutMs:60000}` |
| 14:37:40.358 | wayang.log:11 | `WARN Compaction summarizer timed out {attempt:2, timeoutMs:60000}` |
| ≈14:37:40.3 | 推断 | renderer `typedInvoke` 120 s 守卫到点（`preload/index.ts:35`）→ `performCompaction()` reject → `context-ring.tsx:178` 弹「压缩上下文失败」toast，`requesting=false`；server 端压缩继续（main→core RPC 无超时） |
| 14:38:10.307 | jsonl 6624 | 用户发「？」→ signalQueue → loop 醒来 → `needsCompaction()`=false（343K < 629K）→ `run()` 用旧上下文发请求（`s-1797921490315-cl8i` startedAt 14:38:10.000） |
| 14:38:32.268 | jsonl 6625 | 第 3 次尝试成功（≈52 s）→ compact 标记落盘 |
| 14:38:32.269 | wayang.log:14 | `INFO Compaction done {model: glm-5.3-flash, summarizedEntries: 2329, retainedEntries: 56}` → `updateContextUsage()` 写新估算；`compacting=false` |
| 14:38:33.279 | jsonl 6626 | 「？」step 结束，usage inputTokens=343153 → `turn-run.ts:136` 覆盖 contextUsage → 33% |
| 14:38:48.477 | main.log | renderer reload（onboard state checked / store hydrated） |
| 14:39:06.689 → 14:39:08.301 | main.log | quitting → app ready（整体重启） |
| 14:39:09.711 / 14:39:10.028 | main.log | server ready / renderer hydrated → `restore()` 种子 = 6626 的 343153 → 33% |
| 14:43:18 / 14:43:46 | jsonl 6627/6628 | 下一条用户消息；该步 inputTokens=38275（≈3.6%） |

两次 60 s 超时是什么、是否影响正确性：

- 它们是 **summarizer 单次尝试的超时**（`compaction.ts:39 SUMMARIZER_TIMEOUT_MS`，`:111-133` 每次尝试一个 `AbortController`），不是 RPC/IPC 超时。`COMPACT_MAX_RETRIES=2` → 第 3 次成功，`outcome='summarized'`。
- **压缩结果正确**：标记带摘要与 `compactMeta`（summarized 233748 tokens、保留 56 条），没有走 `truncateHistoryHalf` 降级（若降级日志会是 `Compaction failed, falling back to half-truncation` + `History truncated (half)`，本次均无）。
- 超时的**真实代价**是时间（172 s）> IPC 守卫（120 s）→ 误导性的失败 toast；以及用户在等待中发了「？」，把 1b 的并发缺陷触发出来。摘要模型 glm-5.3-flash 两次各跑满 60 s 才被掐断，说明 233K tokens 的输入对 60 s 预算偏紧（是否稳定复现待验证）。
- 并发对压缩数据本身的影响：`compact()` 在调 summarizer **之前**就固定了 `windowStart`/`fromEntryId`/`toEntryId`（`context-manager.ts:379-386`，注释明言「摘要要跑一会儿，期间列表可能还在长」），所以 6624「？」落在保留区内、不丢；6626 的回复在标记之后也完整保留。**没有数据丢失**，只是用量/百分比被污染。

---

## 5. 修复方向（①–⑤）

按「一处根治 + 几处防御」排：

1. **根治 1b（core，优先）**：让 loop 在有在途压缩时无条件等待，而不是只看阈值。
   - 最小改法：`controller-loop.ts:88` 改为 `if (controllerAgent.needsCompaction() || controllerAgent.hasCompactionInFlight())` → `await performCompaction()`（`agent-base.ts:225` 已是可重入等待，加一个只读 getter 即可）。
   - 或在 `runCompaction()` 期间把 controller 视作 busy（置 `dynamicState.busy=true`），这样 CLI `/compact` 与桌面按钮同一路径都受保护，且 renderer 现有的 busy 门控（Composer 停用、按钮禁用）自然生效。
   - 同时把 `composer.tsx:35-38` 注释与 `:87-88` 占位文案改成与真实行为一致（或在 core 真正实现排队）；见 §3 与 #101 的关系。
2. **修 1a（renderer）**：`chat-page.tsx:78` 把 `compacting` 传入 `ChatArea`；`chat-area.tsx:226` `showBusy = (busy || compacting) && !liveHasOutput`，或单独给一个带「压缩中」文案的行（同 TUI 的 spinner 位置）。
3. **防御 2a/2b（core）**：忽略「在最后一次压缩标记之前开始」的 step 的用量——`updateContextUsage()`（`agent-base.ts:173`）与 `lastStepUsage({since:'lastCompaction'})`（`list-read.ts:57`）两处，比较 assistant 条目的 `startedAt` 与标记 `createdAt`（本次 6626 的 startedAt=14:38:10.000 < 标记 14:38:32.268，可区分）。做了第 ① 条后这是保险。
4. **IPC 超时与误导 toast**：`ipc-contract.ts:521` 的 120 s 小于最坏 3×60 s + 开销；要么抬高到 ≈200 s，要么按钮改为 fire-and-forget——依赖 `compacting` 切片显示进度、由列表新出现的压缩行作为完成提示，不再用 invoke 返回值判断成败。
5. **可观测性**：`runCompaction()` 入口加一条 INFO（attempt/估算 tokens/窗口），`compaction.ts` 超时 WARN 里带上输入字符数；并考虑 summarizer 预算按输入大小自适应（本次 233K tokens 两次跑满 60 s）。

---

## 6. 待验证清单

- Composer 状态行那一句「压缩中」本次是否真的显示出来——本机无 renderer 日志可证（§2.1）。
- 233K tokens 输入对 60 s summarizer 预算偏紧是否稳定复现（§4）。
- 压缩完成到 renderer reload 的 16 秒里压缩行是否已 live 出现——日志无法证明；live 路径无过滤，代码上应实时出现（§2.3）。
- 120 s IPC 守卫触发与失败 toast——代码路径确定、日志不记录 renderer toast，维持 [推断]（§1 附带缺陷）。

---

## 7. 附：对前次 puppet 调查线索的审查

| puppet 线索 | 审查结果 |
|---|---|
| 链路 按钮→IPC→RPC→core runCompaction，`compacting` 有置位、订阅表含该路径 | ✅ 正确（§2.2） |
| 「UI 似乎未消费」 | ❌ 不准：Composer 状态行（`composer.tsx:100,105`）与按钮（`context-ring.tsx:183,255,258`）有消费；**未消费的只是对话列表的 LoadingDots** |
| 14:35:40 开始 → 两次 60 s 超时 → 14:38:10「？」用旧 343K 触发 loop → 14:38:32 完成落盘 | ✅ 全部与 wayang.log / jsonl 对上 |
| 「？」之后 conversation.jsonl **无** compaction 条目 | ❌ 错误：标记在 idx 6625（14:38:32.268），紧跟「？」(6624) 之后、「？」的回复 (6626) 之前；条目完整带 compactMeta |
| 重启后压缩行才出现 ⇒ 完成时未推 live 事件 | ⚠️ 无代码支持（live append 为通用路径，§2.3）；更像观察窗口太短 |
