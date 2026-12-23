# 方案设计：#158 发送消息「待处理→转正」闪现 —— STATE_EVENT 扇出合并

- 基线：`main @ b20c5ec`（release/desktop/1.2.0 线）
- issue：#158「desktop 发送消息必现『待处理→转正』闪现：STATE_EVENT 逐条扇出无合并」（OPEN，无评论）
- 性质：只读调查 + 方案设计；未改任何产品文件。所有 file:line 均在基线上核对。
- 硬约束遵守：未做负载实验、未切分支、未 commit。

---

## 0. 结论摘要

1. **成因核实**：发送一条消息，server 在**同一个同步段**（一个宏任务 + 其微任务链）内连续发出 4 条 `STATE_EVENT`：`signals=[unread]` → `signals=[read]` → `busy=true` → `conversation.appended`。三层（server→main→renderer）逐条转发、零合并，renderer 每条 IPC 各自 `applyState`→`notifySlice`→React 同步重渲染，因此「待处理行出现 → 消失 → 正式行出现」确定性跨帧闪现。
2. **推荐方案 A：server 扇出层（`wayang-server.ts` SUBSCRIBE 回调处）做「同一事件循环 turn 内」的 coalescing**：快照字段按 `subscriptionId` last-write-wins，列表字段 delta 只延后、**绝不合并/丢弃**，flush 用 `setImmediate`。一处改动（core），desktop main / renderer / protocol / CLI 零改动。idle 发送时 `unread` 中间态在被发出前就被 `read` 覆盖 → 待处理行**根本不会被渲染**。
3. 改动面预估：core 1 个文件 + 1 个小 helper（约 60–80 行）+ 单测 1 个文件；renderer 0 行。
4. 残余：合并后 renderer 仍可能把同一批 3 条 IPC 分帧处理，中间帧为「无待处理 + busy 圆点」（与 TUI 行为一致，非回归）。彻底单帧需 renderer 侧帧级微批（方案 B），建议与 #146 一并评估，**本期不做**。

---

## 1. 原始诉求（issue #158 摘要）

- 现象：发送任意消息，列表先渲染半透明「待处理」行，随后消失、正式行出现；空闲时必现、肉眼可见。
- 根因（1.1.1 调查）：「待处理」行是 server `signalQueue` 中 unread signal 的投影，不是乐观渲染；入队同一同步点就发出 unread `STATE_EVENT`；read/append 两条要等轮次初始化完成才发；三层逐条转发零合并。
- 建议修法：server 扇出层对同一 `(target, path)` 的 `STATE_EVENT` 按宏任务合并、只发最新快照；忙碌排队语义不变。**不建议**入队即 append user 行（破坏 turn 身份盖章与「一次唤醒=一轮」读预算不变量）；不建议 renderer 乐观回显 + 去重。
- 关联：#146（列表虚拟化/卡顿）互补。

---

## 2. 链路核查（基线 b20c5ec）

### 2.1 发送侧（renderer → main → server）

| 步骤 | 位置 | 说明 |
|---|---|---|
| composer 提交 | `apps/desktop/src/renderer/main-window/pages/chat/parts/composer.tsx:100-105` | `submit` 只做 `clearComposerDraft()` + `onSubmit(text)`；**无乐观回显**，列表完全由 STATE_EVENT 驱动 |
| server 命令入口 | `packages/core/src/server/wayang-server.ts:245-250` | `SUBMIT_INPUT` → `supervisor.signalQueue.enqueue({source:'user', type:'input'})` → `sessionManager.onUserInput(text)`，全同步 |

### 2.2 server 发射点：4 条 STATE_EVENT 在同一同步段连发（已核）

```
SUBMIT_INPUT handler（宏任务）
└ enqueue()                               signal-queue.ts:50-99
   ├ state.append('signals', full)         signal-queue.ts:87  → base-state.ts:106,108 notify('append')
   │                                                        → wayang-server.ts:209-211 rpc.notify  【#1 signals=[…unread]】
   ├ resolveWait()                          signal-queue.ts:92-95   ← 把 loop 的 await 续体排入微任务
   └ hooks.emit('signal:enqueued')          signal-queue.ts:98
（handler 返回；微任务）
loop 续体（无 await 直至 dequeue）           controller-loop.ts:148 → :81 while → :98 compaction gate（同步判断）→ :123
└ dequeueUnread()                          signal-queue.ts:101-119
   ├ sig.status = 'read'                   signal-queue.ts:108-110
   └ state.set('signals', trimWindow(all)) signal-queue.ts:113  → base-state.ts:75-80 notify('set')
                                                          → wayang-server.ts:210 rpc.notify        【#2 signals=[…read]】
└ controllerAgent.run(signals)             controller-loop.ts:136 → turn-run.ts:26-44
   ├ state.set('dynamicState.busy', true)  turn-run.ts:39                                        【#3 busy=true】
   └ _run(): beginTurn → appendEntries     turn-run.ts:64-83 → agent-state.ts:113-125
     └ emitList(CONVERSATION_PATH, {appended}) agent-state.ts:123 → wayang-server.ts:201    【#4 conversation.appended=[user]】
```

关键事实：
- `enqueue` 内 `resolveWait()` 是**同步**调用（`signal-queue.ts:92-95`），loop 的 `await signalQueue.waitForSignal()`（`controller-loop.ts:148`）续体是微任务；从续体到 `dequeueUnread()` 之间没有真实 `await`（`controller-loop.ts:98-123` 只做同步判断，已核）。因此 #1 与 #2/#3/#4 **处于同一宏任务的微任务链内**。
- `dequeueUnread` 的注释明说「Trim and status change land in ONE snapshot write」（`signal-queue.ts:112-113`）——server 内部已把 unread→read 合成一次写，但 unread 那次写（`:87`）已经单独扇出。
- 这 4 条的 payload：#1/#2 目标 `signalQueue:signals`（快照字段，整体覆盖）；#3 `controllerAgent:dynamicState.busy`（快照字段）；#4 `controllerAgent:conversation`（**列表字段，delta**，`{appended:[…]}`）。

### 2.3 扇出三层逐条转发（已核）

| 层 | 位置 | 行为 |
|---|---|---|
| server RPC | `packages/protocol/src/rpc/rpc-server.ts:33-35` → `transport.ts:155-162` | `notify` = 一次 `writable.write(LineCodec.encode(msg))`，每条一行、各自独立写出 |
| main 接收 | `packages/protocol/src/rpc/transport.ts:135-137` | stdout `data` chunk 内按行**同步逐条** `onMessage`（同 chunk 则同 tick，但 chunk 边界不受控，**不能依赖**） |
| main 分发 | `packages/protocol/src/rpc/rpc-client.ts:147-153` | `rpc.on(STATE_EVENT)` → `entry.data = params.data` → 逐 listener 同步回调 |
| main → renderer | `apps/desktop/src/main/server-process-host.ts:485-489`（快照切片）、`:313-319`（worker 会话） → `session-service.ts:372-374` `webContents.send(IPC_SUBSCRIBE.state, payload)` | **每条事件一次 `webContents.send`**，无合并 |
| renderer | `apps/desktop/src/preload/index.ts:54,60-61` → `store.ts:187-190` `bridge.onState → applyState` → `store.ts:95-105` 写 slice + `notifySlice` → `store.ts:218-223` `useSyncExternalStore` | **每条 IPC = 一次 `applyState` = 一次 React 同步重渲染** |

> 与 1.1.1 调查的差异：`store.ts` 已从聚合 `useState` 改为 `useSyncExternalStore` 分片订阅（`store.ts:1-17` 类注释），但「逐条 apply、各自 commit」的语义未变（`:95-105`, `:203-205`）。

### 2.4 renderer 两次渲染的精确成因（已核）

- 待处理行渲染：`store.ts:366-374` `buildUnreadSignalItems` 过滤 `status==='unread'` → `chat-area.tsx:101-103` `useMemo` → `chat-area.tsx:295-304`（`PendingDivider` `:297`、`data-testid="pending-item"` `:299`，`opacity-60`）。
- 正式行渲染：`SLICE.conversation` 的 `appended` 经 `applyConversationEvent`（`packages/shared/src/conversation-stream.ts:59-62`，按 uuid 去重接尾）→ `chat-area.tsx:64-67` `buildConversationItems`。
- 两者订阅**不同 slice**（`signals` vs `conversation`），各自被不同 IPC 触发：收到 #1 → 待处理行出现（帧 n）；收到 #2 → 待处理行消失（帧 n+1）；收到 #4 → 正式行出现（帧 n+2）。#1→#4 之间隔着 2 次 IPC 跳 + 3 条消息各自独立派发，极易跨帧，故「必现」。
- busy 圆点（`chat-area.tsx:215`，`showBusy = (busy || compacting) && !liveHasOutput && !compaction`）在 #3 后出现，不影响闪现分析。

---

## 3. 方案设计

### 3.1 候选方案对比

| 方案 | 位置 | 能否确定性消除闪现 | 改动面 | 主要问题 |
|---|---|---|---|---|
| **A. server 扇出层 coalescing（推荐）** | `wayang-server.ts:196-211, 226-241` + 小 helper | **是**：idle 发送时 unread 在发出前被 read 覆盖 | core 1 文件 + helper ≈60-80 行 + 单测 | 引入 ≤1 个事件循环 turn 的扇出延迟；需保证 flush 不早于 SUBSCRIBE 响应 |
| B. renderer store 帧级微批（rAF 合并 `notifySlice`） | `store.ts:95-105, 203-205` | 部分：能合并同帧内到达的多条 IPC，但 IPC 到达时刻不受 renderer 控制 | renderer 1 文件，但 `store.test.ts`/`store-render.test.tsx` 的同步断言需改 | 所有状态更新（含 streaming）多一帧延迟；不解决「server 本就不该发 unread 中间态」 |
| C. main 侧合并（`RemoteStateStore` listener → `sendState`） | `server-process-host.ts:485-489` | **否**：取决于 4 行是否落在同一 stdout chunk（`transport.ts:135-137`），不可控 | 与 A 相当 | 不确定性，否决 |
| D. 入队即 append user 行 / renderer 乐观回显 | — | 是 | 大 | issue 已否决：破坏 `turn-run.ts:57-83` turn 身份盖章与 `:75-77` 读预算不变量；回显需去重 |

### 3.2 方案 A 详细设计

**合并器 `StateEventFanout`**（建议新文件 `packages/core/src/server/state-event-fanout.ts`，或内联在 `wayang-server.ts`）：

```ts
// 伪代码
type Pending = { subscriptionId: string; payload: Record<string, unknown>; coalescable: boolean };
class StateEventFanout {
  private queue: Pending[] = [];          // 保序列表
  private index = new Map<string, Pending>(); // 仅 coalescable 项入索引
  private scheduled = false;
  constructor(private readonly notify: (p: Record<string, unknown>) => void) {}

  push(subscriptionId: string, payload: Record<string, unknown>, coalescable: boolean): void {
    if (coalescable) {
      const prev = this.index.get(subscriptionId);
      if (prev) { prev.payload = payload; return; }   // last-write-wins，位置保持在首次插入处
    }
    const item = { subscriptionId, payload, coalescable };
    this.queue.push(item);
    if (coalescable) this.index.set(subscriptionId, item);
    if (!this.schedule) { this.scheduled = true; setImmediate(() => this.flush()); }
  }
  private flush(): void {
    this.scheduled = false;
    const batch = this.queue; this.queue = []; this.index.clear();
    for (const item of batch) this.notify(item.payload);
  }
}
```

**接入点（`wayang-server.ts`）**：
- `:196-202` list 订阅回调：`opening` 逻辑不变；后续事件 `fanout.push(subscriptionId, params, /* coalescable */ false)`。
- `:209-211` 快照订阅回调：`fanout.push(subscriptionId, params, /* coalescable */ true)`。
- `:231-239` `worker:removed` closing 事件：`fanout.push(id, params, false)` —— **必须走同一队列**，否则 closing 会抢在尚未 flush 的 delta 之前发出，破坏「closing 在最后」的顺序（`wayang-server.ts:223-225` 注释里的契约）。
- 其它直接 `rpc.notify` 的非 STATE_EVENT 通知不受影响（本方案只处理 STATE_EVENT）。

**为什么 flush 必须是 `setImmediate`（或 `setTimeout(0)`）而不是 `queueMicrotask`**：
- `enqueue` 内 `resolveWait()` 已把 loop 续体排入微任务队列（`signal-queue.ts:92-95`）。若 flush 用微任务，它会在 `enqueue` 返回时立刻执行（早于 loop 续体），此时 #2 还未产生 → 合并失效，unread 照样发出。
- `setImmediate` 在 check 阶段执行，晚于本轮全部微任务 → #1~#4 均已入队，#1 被 #2 覆盖。
- 同时 `setImmediate` **晚于** `rpc-server.handleRequest` 的响应写出（`:36-54`，`await handler` 后在微任务内 `transport.send(response)`），因此 SUBSCRIBE 响应必然先于首批 flush 到达；客户端 `rpc-client.ts:188-193` 收到响应后才建立 `byId` 映射，`:148-149` 对未知 `subscriptionId` 直接丢弃 —— **若 flush 早于响应，事件会被静默丢弃**。这是选 `setImmediate` 的第二个硬理由，必须有用例覆盖。
- server 运行于 Electron `utilityProcess.fork`（`server-process-host.ts:389`，Node 环境）→ `setImmediate` 可用；若将来换运行时，退化为 `setTimeout(0)` 语义等价。

**顺序与幂等保证**：
- 同一 flush 批内按首次入队顺序发出：`[signals=read, busy=true, conversation.appended]`。不同 slice 在 renderer 互相独立 set，跨 slice 顺序不影响终态；但「待处理消失」先于「正式行出现」保证了不会出现「同一消息灰/正常两行并存」的中间帧。
- 快照字段（`signals`/`busy`/`compactionQueued`/`tasks.*`）last-write-wins 后 payload 即当前值 → renderer `this.slices.set(key, update.data)`（`store.ts:102`）幂等。
- 列表字段 delta 一律不合并：`appended`/`committed`/`pending` 保序逐条到达；renderer `applyConversationEvent` 按 uuid 去重（`conversation-stream.ts:59-62`）、`pending` 整体覆盖（`:73`）→ 幂等。
- GET_SNAPSHOT 响应与 flush 的竞态：快照字段 flush 的值恒等于当前值（所有写路径都经队列），响应先到也是同值；列表 delta 依靠 uuid 去重 → 无「旧覆盖新」。

### 3.3 与手动压缩排队、压缩生命周期临时行的交互（已核，不破坏）

- `dynamicState.compactionQueued` 是快照字段（`ipc-contract.ts:59-61`），写入点 `agent-base.ts:283`（排队）/`:319`/`:331`（settle/fail），彼此相隔真实异步（轮次结束）→ 不同 turn，不会被合并；即便同 turn 合并也只是省掉一次中间态。
- 循环门控 `hasCompactionQueued()`（`controller-loop.ts:98,146`）读进程内 state，不经扇出 → 合并不影响「本轮结束后压缩」语义。
- 压缩标记行 `context-manager.ts:421 appendEntries([marker])` → 列表 delta → 不合并、只延后一 tick。
- renderer 的 `useCompactionLifecycle`（`chat-area.tsx:16,135-137`，注释「ephemeral 层的一行：只由切片派生，不进 conversation」）由 `conversation.entries` + `compactionQueued` 切片派生 → 两个来源都在同一批保序到达，生命周期行最多晚一 tick 出现，状态机不变。
- `busy` 的 `finally { set(false) }`（`turn-run.ts:45-48`）与 `set(true)`（`:39`）相隔整轮 → 不同 turn。

---

## 4. 边界情况

| 场景 | 事件序列（合并后） | 结果 |
|---|---|---|
| **空闲发送一条** | turn T：`#1 unread` 入队 → 微任务链产生 `#2 read`、`#3 busy`、`#4 appended` → setImmediate flush 发 `[read, busy, appended]` | 待处理行**不出现**；可能一帧「busy 圆点」后正式行出现（与 TUI 一致） |
| **忙碌时发送**（controller 在跑） | `enqueue` 无 `resolveWait` 可触发（`signal-queue.ts:92` 条件不成立）→ 只 `#1 unread` → flush 发出 | 待处理行**正常显示**（排队语义保留）；轮次结束后 loop 继续 → `read` + `appended` 同 turn 合并 → 转正 |
| **快速连续发送两条** | 若第二条在第一轮进行中到达（两次 IPC = 两个宏任务）：同「忙碌时发送」，正确排队；若极端同宏任务（测试才能构造）：unread 直接被 read 覆盖，直接转正，也不丢消息（`dequeueUnread` 一次取全部 unread，`signal-queue.ts:103`；`appendEntries` 一次写全部，`turn-run.ts:83`） | 无丢失、无重复 |
| **任务取消 / 轮次失败** | `finally busy=false`（`turn-run.ts:45-48`）；loop 捕获错误（`controller-loop.ts:149-158`）。此时 `read` 已发、user 行已 `appended` → 终态一致 | 快照合并不丢任何 delta；abort 后 shutdown 时队列残留可丢弃（客户端已断） |
| **压缩期间发送** | 冷启动/按钮压缩在门控处 `await performCompaction()`（`controller-loop.ts:113`），期间 `enqueue` 只发 `unread` → 待处理行显示（正确：controller 在忙）；压缩结束 `dequeueUnread` → `read` + `appended` 同 turn | 不破坏「压缩期间消息排队」语义 |
| **worker 会话订阅** | `wayang-server.ts:196-202` list 字段 → `coalescable=false`，worker 的 `{pending}` patch（`agent-state.ts:155`）也只是延后一 tick | 行为零变化 |
| **worker 移除** | closing 走队列尾部 → 在该订阅所有 delta 之后发出 | 保序 |
| **SUBSCRIBE 后立刻变更** | 快照在 `subscribe()` 内同步取走（`wayang-server.ts:196-200`），后续事件入队；响应在微任务写出，flush 在 check 阶段 | 响应先于事件，无丢失 |

---

## 5. 风险清单

| # | 风险 | 影响 | 缓解 |
|---|---|---|---|
| R1 | flush 时机选错（微任务）→ 合并失效 **且** 事件早于 SUBSCRIBE 响应被客户端丢弃 | 高 | 强制 `setImmediate`；单测覆盖「SUBSCRIBE 响应先于首个事件」 |
| R2 | 列表 delta 被误合并 | 高：丢消息/丢 committed | `coalescable` 由 `list` 标志决定，代码上不提供合并列表项的路径；单测覆盖「同 tick 内 appended+committed 两条都到达」 |
| R3 | 现有测试假设 notify 同步到达 | 中 | 已核 `wayang-server.test.ts:152` 用 `waitFor` 轮询，容忍一 tick；其余 server 测试实现时逐个跑 |
| R4 | 所有 STATE_EVENT 多 ≤1 个事件循环 turn 延迟（含 streaming 首字） | 低（<1ms 量级） | 不做负载实验（硬约束）；以现有 e2e/手动验收观察 |
| R5 | renderer 仍可能把同批 3 条 IPC 分帧，出现一帧「无待处理 + busy 圆点」 | 低：与 TUI 发送后行为一致，不是「待处理→转正」闪现 | 文档化为预期；彻底单帧属方案 B，与 #146 合并评估 |
| R6 | `index` 在 flush 中途抛异常导致 `scheduled`/`index` 状态不一致 | 低 | flush 先清状态再逐条 notify；单测覆盖 |
| R7 | GET_SNAPSHOT/replay（`server-process-host.ts:496-501`）与 flush 竞态 | 低：快照同值、列表 uuid 去重 | 依赖既有幂等，不额外处理 |
| R8 | `setImmediate` 依赖 Node 运行时 | 低 | server 为 utilityProcess（Node）；helper 内集中封装以便替换 |

---

## 6. 测试计划

> 硬约束：禁止编造极端场景做负载实验；以下仅功能/顺序验证。

**单测（新增 `packages/core/src/server/__tests__/state-event-fanout.test.ts`）**——对 helper 直接测，不依赖真 server：
1. 同一 tick 内同 `subscriptionId` 两条 coalescable → `notify` 只调用 1 次且 payload 为后者。
2. 同一 tick 内不同 `subscriptionId` → 按首次入队顺序各发 1 次。
3. 同一 tick 内同 `subscriptionId` 两条 **非** coalescable（列表 delta）→ 两条都发、保序。
4. coalescable 先入队、其后被覆盖 → 位置仍在首次处（不被挤到列表项之后）。
5. closing（非 coalescable）在同订阅的 delta 之后入队 → 发出顺序在其后。
6. 第一个 `setImmediate` flush 后再入队 → 进入下一批（跨 turn 不合并）。
7. flush 前同步抛错的 listener 不影响下一次 flush（`scheduled` 复位）。

**集成（扩展 `packages/core/src/server/__tests__/wayang-server.test.ts`，复用现有 bootServer/provider 夹具 `:108-160`）**：
8. `SUBSCRIBE signals` + `SUBSCRIBE conversation` → `SUBMIT_INPUT` → 收集 `signalQueue` 通知：idle 发送时序列中**不含** `status:'unread'` 的 user input；最终 `signals` 中该 signal 为 `read`。
9. 同一用例断言 `conversation` 收到 `{appended:[user]}`，且到达顺序不早于 `signals=read`。
10. 回归：现有 `:108` 用例（streams subscription events）与 `wayang-server-list.test.ts`、`rpc-client.test.ts:172-196`（RemoteStateStore）不变通过。

**renderer**：无改动，`store.test.ts` / `store-render.test.tsx` 不动。

**e2e**：仓库内未发现 desktop Playwright 目录（已查 `apps/desktop` 两层），不新增 e2e 框架；用手动验收清单替代：
- 空闲发送一条：无「待处理」灰行；正式行出现。
- busy（上一轮生成中）发送：灰行出现，轮次结束后转正。
- 连续快速发两条：第二条排队，均不丢。
- 压缩中（按钮触发）发送：灰行出现，压缩结束后转正；生命周期行正常。
- 轮次失败/取消：`busy` 复位，user 行留存。

---

## 7. 预估改动面

| 文件 | 改动 |
|---|---|
| `packages/core/src/server/state-event-fanout.ts`（新） | 合并器 ≈40 行 |
| `packages/core/src/server/wayang-server.ts:196-211, 226-241` | 3 处 `rpc.notify` 改走 `fanout.push`；构造处传入 `rpc.notify` ≈10 行 |
| `packages/core/src/server/__tests__/state-event-fanout.test.ts`（新） | ≈80 行 |
| `packages/core/src/server/__tests__/wayang-server.test.ts` | +1 用例 ≈30 行 |
| desktop main / renderer / preload / protocol / CLI / TUI | **0 行**（`apps/cli/src/client/connect.ts` 走同一 RPC，自然受益） |

---

## 8. 与 issue 原始建议的对齐与修正

- issue 建议「对同一 `(target, path)` 的 STATE_EVENT 按宏任务合并、只发最新快照」——**采纳**，但修正两点：(a) 合并键用 `subscriptionId`（已包含 target+path+workerId，`wayang-server.ts:189`），语义等价且更精确；(b) **列表字段（conversation）的 delta 不能合并**，只能延后并保序，否则丢消息；且必须与快照字段共用同一 flush 队列，否则会出现「正式行出现但待处理行仍在」的重复帧。
- issue 提到「按宏任务合并」——实现上等价于「同一事件循环 turn（宏任务 + 其微任务链）」，因为 unread→read 恰好跨越 `resolveWait` 触发的微任务续体；flush 必须用 `setImmediate` 而非微任务，理由见 §3.2。

---

## 9. 建议 CHANGELOG 条目草稿

> **fix(core): 发送消息不再闪现「待处理」占位行** —— server 扇出层对同一事件循环内、同一订阅的快照类 `STATE_EVENT`（signals / busy / compactionQueued 等）做 last-write-wins 合并，`setImmediate` 统一 flush；会话列表 delta 只延后不合并、严格保序。空闲发送时 unread 中间态在发出前即被 read 覆盖，桌面端「待处理→转正」闪现消除；忙碌/压缩期间排队语义不变。desktop/CLI 渲染端零改动。（#158）
