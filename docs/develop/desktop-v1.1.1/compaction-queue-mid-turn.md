# 手动压缩改为「排队到本轮结束后执行」方案（desktop v1.1.1）

- 来源：维护者对 1.1.1 已合压缩修复（[compaction-ux-and-state.md](./compaction-ux-and-state.md)，合并 fd1a059）的代码审查结论；本文按维护者规格（1–8 条）逐条落实，规格映射见 §6。
- 基线：`release/desktop/1.1.1` @ `5e1bc41`；实现分支 `feat/compaction-queue-mid-turn`。
- 行文口径：core 行为随桌面包内联生效（CLI 同一 RPC，见 §4）；file:line 以本分支为准。
- 与自动压缩的边界：自动压缩（loop 顶部闸门，`needsCompaction()`）本就阻塞执行，**不动**；本文只改「用户手动触发」这一条路径。

---

## 1. 背景：防御按 step 判，但一轮 messages 在轮首固定

fd1a059 的修复靠 `predatesLastCompaction`（`packages/core/src/services/conversation/list-read.ts:83`）按 **step.startedAt** 丢弃压缩前用量，并让 loop 顶部等待在途压缩。审查发现一个洞：

- 一轮（turn）的 messages 在轮首固定。跨过压缩标记的一轮里，**标记之后才开的 step** 携带的仍是压缩前上下文，但它的 `startedAt` 晚于标记，**能通过防御**；
- 后果链：压缩前用量写回 Context% → 抬高 `lastReportedTokens` → 轮次结束时可能二次压缩。
- 什么情况会撞上：桌面按钮在 busy 时禁用，碰不到；**CLI `/compact`（`controller-page.tsx:136`）没有门控**，一轮进行中就能打出。
- 根因：手动压缩从 loop 外直接调 `performCompaction()`，不经过 loop 顶部的闸门，于是一轮进行中也能起压缩。

结论：手动压缩改为「排队到本轮结束后执行」，桌面与 CLI 一致；既有按 step 的防御保留作兜底。

## 2. 机制

### 2.1 core：`requestCompaction()` —— 用户侧唯一入口

`packages/core/src/services/agents/controller-agent/agent-base.ts:273`，三分支（按序判定）：

| 状态 | 行为 | 返回的 Promise |
|---|---|---|
| 已有压缩在途 | 并入在途那次（`compactionInFlight`） | 与在途同一个 Promise |
| 一轮进行中（`turnInFlight`） | **只记标记**：`dynamicState.compactionQueued = true`，压一个 waiter；不起压缩、不置 `compacting` | 等压缩真正跑完再 resolve（带 outcome） |
| 空闲 | 立刻 `performCompaction()`，行为同现在 | 压缩跑完 resolve |

- `turnInFlight`（`turn-run.ts:42/46`）在 `run()` 入口置 true、finally 置 false，与 `busy` 同生共死但独立于状态树，判定不依赖 UI 推送时序。
- `performCompaction()` 本身不变（仍可重入）；RPC `perform_compaction`（`wayang-server.ts:312`）改调 `requestCompaction()`。
- **shutdown / 切会话**：构造时在 `ctx.abortController.signal` 上挂 abort 监听（`agent-base.ts:163`）→ `failQueuedCompaction(Error('Compaction request dropped: the session is shutting down'))`：清标记、reject 所有 waiter。桌面切会话 = SHUTDOWN 本 server 再起下一个，core 侧只有这一条路径。

### 2.2 core：loop 顶部闸门改三条件

`packages/core/src/services/controller-loop.ts:98-120`：**在途压缩 ∥ `needsCompaction()` ∥ 有人排队** 任一成立即 `await performCompaction()`。

- 一次压缩同时满足自动与手动：排队标记在压缩**结束之后**才由 `settleQueuedCompaction(result)` 清掉（`:116`），waiter 拿到这次压缩的 outcome；
- 压缩结束才 `dequeueUnread()`：排队期间用户发的消息在压缩之后处理（顺序 `compact → dequeue`）；
- 压缩抛错 → `failQueuedCompaction(err)`（`:118`）再抛给 loop 原有的 catch（仍 `reportError` 写错误行），waiter 不会悬挂；
- **轮次结束后不回睡**（`:146`）：`hasCompactionQueued()` 为真时直接 `continue` 回闸门，不等下一个信号。无竞态：请求只会在一轮进行中被排队，而此时 `run()` 已返回。

日志：排队触发为 `Compaction queued during the last turn, running it now`；自动触发仍是 `Context full, triggering compaction` / `Cold-start: …`；仅等待在途仍是 `Compaction in flight, …`。

### 2.3 skipped / 失败的提示改由 server 写进对话

桌面不再拿 invoke 返回值判断成败（§4），所以 server 侧补齐「用户看得到」的两种结局：

- **skipped**（请求了但没东西可压）：写一条 `ESystemSubtype.Notice`（新增，`'notice'`）系统行「上下文还不需要压缩：…」（`agent-base.ts:318`），空闲路径与排队路径一样写。`notice` 不进主模型上下文（`conversation-to-sdk-messages.ts` 只回放 `interrupted`）、不计入轮次状态；但会进下一次压缩的 summarizer 输入（`summarizer-input.ts:80-84`，与 error 行同待遇）。
- **失败**：排队路径走 loop catch 的 `reportError`（错误行，与现状同）；空闲路径在 `requestCompaction` 里 catch → `reportError` → 仍向上抛（`:273`）。`reportError` 从 facade 下沉到 `agent-base.ts:334`，纯移动。
- 成功：列表里的压缩行（现状不变）。

### 2.4 `lastUsage` 同源防御（规格 6，小修）

`agent-base.ts:222`：`lastStepUsage(conversation, { since: 'lastCompaction' })`，兜底的 `normalizeStepUsage(stepUsage)` 也套 `predatesCompaction`。原先 `usedTokens` 有防御而 `lastUsage` 没有，同一 step 可从后门把压缩前用量带进 `contextUsage.lastUsage`。

## 3. 桌面按钮三态（`context-ring.tsx`）

| 态 | 触发 | 按钮 | 来源 |
|---|---|---|---|
| 可点 | 空闲 | 「压缩上下文」，enabled | — |
| 排队中 | 一轮进行中点了 | 「本轮结束后压缩」，disabled，不可重复点 | `dynamicState.compactionQueued`（新切片，`ipc-contract.ts:61/79`） |
| 压缩中 | server 真正在压缩（自动或手动） | 「压缩中…」，disabled | `dynamicState.compacting`（现状） |

- **不再因 busy 禁用**：`busy` prop 整个拿掉（`composer.tsx:143` 不再传）。
- `compacting` 只在真正压缩时为 true（`runCompaction` 内置/清，未改）；排队期间它为 false，composer 状态条不显示「压缩中」。
- 本地 `requesting` 态拿掉：三态全由 server 推送决定；连点无害（在途并入、排队只记一次标记）。
- 管道：`chat-page.tsx:37` `useCompactionQueued()` → `Composer`（`:89`）→ `ContextRing`（`composer.tsx:143`）；store 新增 `useCompactionQueued` / `selectCompactionQueued`（`store.ts:270/329`）。
- `notice` 系统行在时间线里不进「中间过程」分组（`signal-groups.ts:34` 把它加为锚点），否则会被折进折叠组里看不见。

## 4. IPC 策略

### 4.1 决策：RPC 形状不变，桌面 IPC 结果改 `void`

- **core RPC `perform_compaction`：名字、参数、返回 `{ outcome }` 都不变**，只是现在可能等一轮结束才 resolve。理由：CLI `/compact` 要靠 outcome 做 overlay（规格 5「沿用现有 overlay」），而 CLI 的 RPC 客户端无请求级超时，等得起；「另加方法」没有收益——同一语义（请求压缩），差异只在「调用方等不等」。
- **桌面 IPC `wayang:performCompaction`：结果 `void`，发出即返回**（`ipc-contract.ts` 契约；`session-service.ts:435` 只 `void` 掉 RPC 的 Promise，reject 仅记日志——只剩「请求没送到 server」一种失败）。200 s 守卫 override 一并删除（排到本轮结束后的等待无上界，守卫只会误报超时；现走 15 s 默认守卫，覆盖「送到 server」这段）。
- 桌面成败提示：成功 = 列表压缩行；skipped / 失败 = server 写的系统提示行 / 错误行（§2.3）；按钮三态 = 状态切片（§3）。

### 4.2 CLI（`controller-page.tsx:143`）

`/compact` 仍走 `performCompaction()` 并等 Promise：一轮进行中（`busy ∥ compactionQueued`）先显示 overlay「本轮结束后压缩」，之后沿用现有 overlay——skipped → `Nothing to compact…`，失败 → `Compaction failed`。副作用：skipped / 失败时 CLI 同时会多一条系统行（与桌面同源），overlay 可 esc 关闭、系统行留档。

## 5. 测试

| 层 | 用例 | 文件 |
|---|---|---|
| core agent | 空闲立刻执行；轮中只置标记不起压缩、Promise 等待；轮末 `performCompaction` + `settleQueuedCompaction` 后两个 waiter 都拿到 outcome；并入在途；shutdown（abort）清标记并 reject；`failQueuedCompaction` reject waiter；skipped 空闲/排队都写 notice 行；空闲路径失败写错误行并仍 reject | `packages/core/src/services/agents/__tests__/controller-agent.test.ts`（`requestCompaction` / `queued` / `requested compaction` 系列） |
| core agent | 跨压缩标记的 step 用量不进 `lastUsage`（规格 6） | 同上 `should drop the usage of a step that began before the last compaction marker` |
| core loop | 排队 → `compact → dequeue` 顺序、waiter 拿 outcome；自动 ∥ 排队一次压缩；轮末排队不回睡；闸门压缩抛错 → `failQueuedCompaction` + `reportError`、不 dequeue | `packages/core/src/services/__tests__/controller-loop.test.ts` |
| 桌面按钮 | 可点 / 排队中 / 压缩中三态、compacting 优先于 queued、三态随 server 翻转、发出即返回不弹 toast、请求没送到才报错 | `apps/desktop/src/renderer/main-window/pages/chat/parts/__tests__/context-ring.test.tsx` |
| 桌面 IPC | `performCompaction` 在 server 未答复前即返回 `{ ok: true, data: undefined }`；走默认守卫、无 200 s override | `apps/desktop/src/main/__tests__/session-service.test.ts`、`apps/desktop/src/shared/__tests__/ipc-contract.test.ts` |
| 桌面 store | `compactionQueued` 切片 seed/live 跟随 | `apps/desktop/src/renderer/shared/lib/__tests__/store.test.ts` |

## 6. 规格映射

| 规格 | 落实 |
|---|---|
| 1 core 请求压缩入口（空闲即跑 / 轮中记标记 / 并入在途 / shutdown 清标记） | §2.1 |
| 2 loop 三条件闸门、一次压缩两满足、压缩后才 dequeue | §2.2 |
| 3 桌面按钮三态、不再 busy 禁用、`compactionQueued` 切片 | §3 |
| 4 桌面 IPC 发出即返回、不再用返回值判成败 | §4.1 |
| 5 CLI `/compact` 轮中「本轮结束后压缩」、沿用 overlay | §4.2 |
| 6 `predicatesLastCompaction` 保留；`lastUsage` 同谓词 | §2.4 |
| 7 测试 | §5 |
| 8 CHANGELOG / 本文 / PR 正文 | `apps/desktop/CHANGELOG.md` v1.1.1 第 1、2 条；PR #157 正文第 1、2 条 |

## 7. 顺带小修（已批准）

- `use-conversation-stream.ts:13` 注释「2000 = 首屏 + 9 批」→「1000 = 首屏 200 + 4×200」。
- 「中间过程」历时：CHANGELOG 第 2 条与 PR 正文第 2 条的「结束定格」改为实际口径——停表后回到「末行−首行」，数字可能小幅回跳（`elapsed-timer-realtime.md` §3.5；代码与测试不改）。
- `chat-area.tsx`：`useTasks()` 改布尔订阅 `useTasksInFlight()`；`liveGroupId` 抽成 `use-live-group-id.ts`；`useAtBottom` 模块级状态抽成 `use-at-bottom.ts`（为逼近 ≤300 行的纯移动）。

## 8. 生命周期临时行（ephemeral 层）

对话列表尾部多一行只在压缩进行期间存在的信号行：等待压缩 → 压缩中（走表）→ 标记行落位即退场。
它不进 `conversation`，不落盘；完成态仍由持久层的 compact 标记行承载。

### 8.1 状态映射（`use-compaction-lifecycle.ts`）

| `compactionQueued` | `compacting` | 尾部标记行 | 行 | 说明 |
|---|---|---|---|---|
| true | false | — | 「等待压缩 · 本轮结束后执行」 | 一轮进行中点了压缩 / `/compact`（§2.1） |
| true / false | true | 未落位 | 「压缩中…」· 历时（500ms 一拍） | 自动或手动压缩真正在跑；`compacting` 优先于 `queued`（一次压缩两满足，§2.2） |
| * | true | 已落位 | **无** | 标记行接管——同一拍退场，不与标记行并存 |
| true | false | 已落位 | **无** | 排队标记在压缩结束之后才清（`settleQueuedCompaction`），这一拍不回「等待压缩」（`Track.ran`） |
| false | false | — | 无 | 空闲；切会话 / 重启切片归零也落在这里 |
| false | true→false | 无标记 | 无 | skipped（server 写 Notice 行）/ 失败（Error 行）路径已有，不另造行 |

走表起点是本地记的「`compacting` 翻 true 那一刻」（server 不报开始时间；冷启动压缩已在进行中时列表挂载即为起点）。行有显示时进行中圆点（`busy-indicator`）不画——同一件事不画两遍。

### 8.2 为什么放 ephemeral 层

- 行的内容全由切片派生，没有可持久化的实体：排队、压缩中都是过程态，写进 `conversation` 就得再写「删掉」的语义（core/protocol 不碰）。
- 挂载位置与流式行、待处理段同一层（`chat-area.tsx` blocks 之外）：`buildSignalGroups` 只作用于已提交会话，ephemeral 行永远不会被折进「中间过程」组。
- 派生方式沿用 `use-live-group-id.ts`（切片 → 布尔），只多一份「上一拍」的记忆（起点、基线、`ran`），用 React 渲染期派生 state 的写法，当次提交即生效。

### 8.3 标记行接管：衔接时序

实测（core，只读核对）：`runCompaction` 里 `compactContext` 先 `appendEntries([marker])`（`context-manager.ts`），`finally` 才置 `dynamicState.compacting=false`（`agent-base.ts`）；两条 `STATE_EVENT` 由 server 同步顺序发出（`wayang-server.ts` SUBSCRIBE 回调），store 逐条同步应用。因此渲染侧会先看到「标记已在、`compacting` 仍为 true」的一拍——行必须在这一拍就退场，否则与标记行同帧并存。测试 `compaction-lifecycle.test.tsx` 按此顺序锁定：标记落位的那次提交里行已不在；`compacting` 翻 false、`queued` 仍 true 的一拍不回「等待压缩」。

反向顺序（`compacting` 先翻 false、标记后到）未在 core 观察到；若出现，行先退场、标记后到，中间空一拍、不会并存（测试同样覆盖）。skipped / 截断回退（`truncateHistoryHalf`）不写标记，行在 `compacting` 翻 false 时直接退场。

### 8.4 标记行样式（`system-row.tsx` `CompactMarker`）

完成态带图标（`FoldVerticalIcon`）+ 标题「已压缩上下文 · N tokens」；悬停面板表头同步改「已压缩上下文」。样式归一：压缩三态（等待压缩 / 压缩中 / 已压缩上下文）不单独搞一套，统一用 system single 行的基础样式（`wayang-system-row` 外层 + `Pill` 胶囊，`bg-muted`）+ 一个图标——`CompactMarker` 撤掉此前的 `bg-primary/10` / foreground 胶囊强化，`CompactionLifecycleRow` 改为复用同一套 class（维护者 12-22 指令）。既有断言（`system-row.test.tsx`、`compaction-rows.test.tsx`、`compaction-lifecycle.test.tsx`）按文案与基础样式校准。
