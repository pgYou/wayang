# issue #101：会话恢复冷启动压缩阻塞 NOTIFY.READY — 现状调研与方案

> 基线 `main @ 7b4ae8a`｜只读读码，未运行、未计时｜2026-12-10
> 证据约定：未标注的 `file:line` 均为本次读码实证；「推断」= 由已读逻辑推出、未读到实现行；「未测量」= 耗时类结论，无实测数据。

## 0. 结论速览

1. **根因成立，且比 issue 描述更刚性**：RPC 通道本身（transport + `RpcServer`）在 `supervisor.start()` 之后才创建，`NOTIFY.READY` 是启动流程的最后一步。冷启动压缩是 READY 之前唯一的 LLM 调用，单个 attempt 硬上限 60s、最多 3 个 attempt，而客户端只等 30s——压缩只要触发就必然被杀。
2. **「死循环」的本质是零持久进展**：压缩只在 summarizer 成功返回后才落盘；进程在 LLM 调用途中被杀，磁盘没有任何变化，下次启动读到同一份超阈值历史，再次触发压缩。CLI 没有自动重试（靠用户重跑），桌面端首次启动失败直接 fatal、自愈重试有上限——所以是「确定性重复失败」，不是代码层面的无限循环。
3. **推荐 B + C-lite**：把 `supervisor.start()` 里的 `await performCompaction()` 移出 READY 路径，交给 controller loop 每轮迭代顶部**已有的同款检查**在 READY 之后执行。核心改动约 4 行 + 1 个重入 guard；CLI 的 `compacting…` 展示已存在，客户端零改动即满足 issue 验收前两条。A（restore 也异步化）不建议现在做，等 restore 耗时实测与 #124 结论再定。

## 1. 现状机制

### 1.1 启动序列（READY 之前的同步路径）

`packages/core/src/server/wayang-server.ts`：

| 步骤 | 位置 | 内容 |
|---|---|---|
| ① | :73 | `await supervisor.restore()` |
| ② | :74 | `await supervisor.start()`（内含冷启动压缩） |
| ③ | :76-77 | 此时才创建 transport 与 `RpcServer` |
| ④ | :95-250 | 注册 `SUBSCRIBE` / `SUBMIT_INPUT` / `PERFORM_COMPACTION` 等 handler |
| ⑤ | :288-292 | `rpc.notify(NOTIFY.READY, { sessionId, sessionDir, workspaceDir })` |

要点：③ 之前不存在任何客户端通道，所以现状下「READY 前上报进度」没有载体（直接否决纯 C 里的「进度上报」部分）。

### 1.2 restore 做了什么

`packages/core/src/services/supervisor.ts`：

- :227 `await this.sessionManager.restore()`（注释自述为单次同步文件读，:223-226）。
- :238-242 `Promise.all([controllerAgent.restore(), engine.restore(), signalQueue.restore()])`。
- :247-263 向 signalQueue 入队 `previous_session_tasks` 系统信号（早于 loop 启动）。

`controllerAgent.restore()` → `state.restore(window)`（`controller-agent/agent-base.ts:116-120`，同时把 `compactionsSinceRestore` 清零）→ `ControllerAgentState.restore`（`controller-state.ts:121-157`）：

- :123 读 runtime JSON；:134 `jsonlFile.read()` **整读**会话。
- :138 `findLastIndex(isCompactMarker)`；无 marker 则全量载入（:140-143）。
- :148-156 从 marker 往回按 token 预算扣减，预算 = `clamp(窗口 × 25%, 4k, 20k)`（`context-manager.ts:83-85`）；:157 `slice(cutIdx)` 得内存窗口。

`jsonl-file.ts:44-61`：`readFileSync` 整文件（:46）→ `split('\n')`（:50）→ 逐行 `JSON.parse`（:53）。整段是同步 IO + CPU，无 LLM 调用。

### 1.3 冷启动压缩确实在 READY 之前的同步路径上（确认）

`supervisor.ts:268-290` `start()`：

```
initSession()                                   // :270-273
if (controllerAgent.needsCompaction()) {        // :279
  await controllerAgent.performCompaction();    // :281  ← 同步等待，LLM 调用
}
controllerLoop.start().catch(...)               // :285  fire-and-forget，不计入
```

`needsCompaction()` = `contextManager.isFull()`（`agent-base.ts:219-221`），阈值为窗口的 60%（`context-manager.ts:15` `COMPACT_THRESHOLD_RATIO = 0.6`、:223-228，取估算值与上次真实用量的较大者）。

`performCompaction()`（`agent-base.ts:237-280`）→ `compactContext`（`context/compaction.ts:75`）→ summarizer 回调（`compaction.ts:87-133`）：

- `for (attempt = 0; attempt <= COMPACT_MAX_RETRIES; …)`（:104），`COMPACT_MAX_RETRIES = 2`（`context-manager.ts:88`）→ **最多 3 次 `generateText`**。
- 每个 attempt 一个 60s 的 abort 定时器（:107-108），`SUMMARIZER_TIMEOUT_MS = 60_000`（`compaction.ts:37`）。
- 会话级预算 `MAX_COMPACTIONS_PER_RUN = 5`（`compaction.ts:28`），超限降级为截半（`agent-base.ts:243-252`）。
- 压缩后仍超阈值只打 warn（`agent-base.ts:268-276`）。

结论：确认。`await supervisor.start()`（wayang-server.ts:74）返回前，READY（:288）不可能发出。

### 1.4 耗时构成

| 段 | 位置 | 性质 | 量级 |
|---|---|---|---|
| 进程拉起 / Node 启动 / 配置反序列化 | 未剖析 | — | 未知 |
| runtime JSON + session 元数据读 | supervisor.ts:227、controller-state.ts:123 | 同步小文件读 | 可忽略（估计） |
| conversation.jsonl 整读 + 逐行解析 | jsonl-file.ts:44-61 | 同步 IO + CPU，O(字节数) | 几 MB 约亚秒~数秒（**未测量**，估计） |
| marker 查找 + 预算回扫 + 切片 | controller-state.ts:138-157 | 纯内存，O(条目数) | 可忽略（估计） |
| **冷启动压缩（summarizer）** | supervisor.ts:281 → compaction.ts:104-131 | **LLM 调用，1~3 次** | 单次上限 60s，最坏 3 × 60s ≈ 180s+ |
| `engine.restore` / `signalQueue.restore` | supervisor.ts:240-241 | 未剖析 | 未知 |

说明：issue 报告「单次 40s ~ 90s」超过单 attempt 的 60s 硬上限，按代码推断该数字是跨 attempt 的累计观感。**READY 延迟的主导项是压缩，不是整读**；整读的实际占比需要测量（见 §7）。

### 1.5 冷启动为什么 `needsCompaction()` 为真（推断）

restore 已把窗口切到 ≤20k tokens（marker 之前），所以只有以下情形会在启动时超阈值：

- (a) 会话从未留下 compact marker，全量载入后估算超过窗口 60%；
- (b) 最后一个 marker 之后的条目本身已超阈值——例如上次运行靠**截半回退**压下去（截半只改内存不落盘，`agent-base.ts:248`），或压缩进行到一半进程被杀；
- (c) 恢复时换了上下文窗口更小的模型，阈值随之变小。

(b) 正是死循环的高发场景：越是被杀过的会话，越容易再次触发。

### 1.6 客户端 30s 超时的定义处

CLI（`apps/cli/src/client/connect.ts`）：

- :45 `DEFAULT_READY_TIMEOUT_MS = 30_000`。
- :36 预留了 `readyTimeoutMs` 选项、:90 使用，但 `apps/cli/src` 内**没有任何调用方传值**（grep 仅命中 connect.ts:36/90）。
- `waitForReady`（:132-163）：定时器到点 `child.kill('SIGKILL')`（:149-150）并 reject（:151）；:153 监听 `NOTIFY.READY`。

桌面（`apps/desktop/src/main/server-process-host.ts`）：

- :45 `READY_TIMEOUT_MS = 30_000`（模块常量，不可配置）。
- 等待逻辑 :538-568：到点 `child.kill()`（:549，未传信号）并 reject（:553-556）；:558-564 收到 READY 后记录 `sessionId/sessionDir`。
- 渲染层状态：`connecting / reconnecting / ready / crashed`（:98），文案见 `renderer/main-window/pages/chat/parts/composer.tsx:39/43`，崩溃提示 `chat-page.tsx:64`。

### 1.7 重试与死循环机制

- **每次重连是否重新完整 restore：是。** restore 在 server 进程入口（wayang-server.ts:73），每个新进程都从磁盘重新整读、重新切片、重新判定；压缩没有 checkpoint。
- **CLI**：`connectToServer`（`apps/cli/src/bootstrap.ts:72-81`）只做会话锁冲突的文案转换，不重试；错误冒泡到 `cli.ts:102` 打印 `Fatal:` 后退出。「下次重试」= 用户重新执行命令，`apps/cli/src` 内无自动重启逻辑（grep 无 restart/relaunch/retry 命中）。
- **桌面**：状态机 `starting → ready → degraded → restarting → fatal`（:8-17 文件头注释）。首次启动未 ready 即失败 → 直接 fatal，不做盲目重试；已 ready 的 server 意外退出 → backoff 后以 `resume:<sessionId>` 重新 fork（:486-488），连续失败达 `maxAttempts` 转 fatal（:467）。即桌面自动重试**有界**。（自愈实现未逐行读，依据注释与 grep 命中。）
- **循环闭合的原因（推断）**：SIGKILL 落在 `await generateText` 期间（compaction.ts:110），marker/摘要尚未追加到 JSONL → 磁盘零进展 → 下次启动输入完全相同 → 必然再次超时。30s < 单次 summarizer 耗时，成功率恒为 0。

## 2. 方案选项对比

| 选项 | 核心改动 | 改动面 | READY 前剩余工作 | READY 后不可用窗口 | 评价 |
|---|---|---|---|---|---|
| **A. READY 先行 + restore 异步化** | READY 提前到 restore 之前；conversation 先给空窗口/磁盘兜底，restore 完成后推送 | `wayang-server.ts`、`supervisor.ts`、`controller-loop.ts`、`agent-base.ts`，可能波及 `controller-state.ts`；客户端要处理「READY 但数据未就绪」 | 仅进程启动 | restore（整读）+ 压缩 | 改动最大、时序风险最高，而它额外解决的「整读耗时」目前没有测量证据 |
| **B. 延迟压缩** | 删掉 `start()` 里 `await performCompaction()`，由 loop 顶部既有检查在 READY 后执行 | `supervisor.ts`（4 行）+ `agent-base.ts`（重入 guard）+ 测试 | restore（整读，未测量） | 一次压缩（最坏 3 × 60s） | **最小改动直接命中根因**，且 loop 的检查逻辑无需新写 |
| **C. 超时放宽 + 进度上报** | 超时可配置；上报 restore 进度 | `connect.ts`、`bootstrap.ts`/`cli.ts`、`server-process-host.ts`；进度上报需先建通道 | 不变（restore + 压缩） | 无 | 治标。最坏 180s+ 放宽到多少都只是推远；READY 前无通道，上报实质滑向 A |
| **D. B + A** | 两项都做 | A ∪ B | 仅进程启动 | restore + 压缩 | 过度设计，除非实测证明整读本身逼近阈值 |

逐项补充：

**A**
- READY 后影响：首屏 conversation 为空、任务列表为空，直到 restore 完成；`previous_session_tasks` 入队时机、`SUBMIT_INPUT`/`LIST_TASKS`/`WORKER_CONVERSATION` 在 restore 未完成时到达都需要门控。
- 与 #124 的关系：#124 若落地分页/磁盘读口，restore 的整读可以退化成「只读尾部窗口」——那才是 A 的合理形态。**A 应与 #124 合并评估，不应为 #101 单独做。**
- 关于「依赖桌面已有按 head 重读」：读码确认该机制只属于 **worker 页的轮询通路**（`use-worker-conversation.ts:67-86`，head 变化 → offset 0 整份重读，:74-78；对应 `WORKER_CONVERSATION` RPC，wayang-server.ts:232-250）。controller 页走订阅，`applyState` 直接整片替换（`renderer/shared/lib/store.ts:89-93`），**不依赖 head**。所以压缩完成后 conversation 的变化靠订阅推送即可覆盖，A 的这条依赖前提不成立、也不需要。

**B**
- loop 顶部现成逻辑（`controller-loop.ts:80-88`）：每轮迭代先 `needsCompaction()` → `await performCompaction()`，**然后才** `dequeueUnread()`。冷启动压缩搬到这里后，天然满足「压缩期间信号只入队不派发」。
- 与现状对比：现状是 `start()` 压缩一次 + loop 首轮可能再压一次；改后 loop 首轮压一次——首个信号被处理前的压缩次数不增反减。
- 客户端：`dynamicState.compacting` 标志已存在（`agent-base.ts:241/278`）；CLI 状态栏已有 `compacting…`（`tui/components/status-bar.tsx:247`，订阅 :292-293），ESC 已是 no-op（`tui/utils/escape-action.ts:24`、`tui/pages/controller-page.tsx:62-63/99`）。客户端零改动。

**C**
- `readyTimeoutMs` 已预留无人用（connect.ts:36），做成 flag/env 成本很低；桌面常量（server-process-host.ts:45）改可配置成本也低。适合作为 B 之上的**兜底**，不能单独作为修复。

## 3. 推荐方案：B + C-lite（A 条件触发）

### 3.1 改动点

1. `packages/core/src/services/supervisor.ts:275-282`：移除 `await this.controllerAgent.performCompaction()`，改为一条日志说明「冷启动压缩交由 controller loop 首轮迭代在 READY 之后执行」。`start()` 在 `controllerLoop.start()` 后即返回。
2. `packages/core/src/services/agents/controller-agent/agent-base.ts:237` `performCompaction()`：增加 **in-flight 重入 guard**（并发调用共享同一个 Promise）。理由：READY 先行后，`PERFORM_COMPACTION` RPC（wayang-server.ts:179-182）与 TUI `/compact`（controller-page.tsx:142）都可能与 loop 的后台压缩并发，而现有实现无任何 guard，会导致重复 summarizer 调用与交叉追加。
3. `packages/core/src/services/controller-loop.ts:83-86`：逻辑不变；建议给冷启动那一轮加一条可检索的日志（如 `Cold-start compaction`），便于排查。
4. C-lite：`apps/cli` 增加 ready 超时的 flag/env 透传到 `readyTimeoutMs`；`apps/desktop` 的 `READY_TIMEOUT_MS` 改为可配置（默认仍 30s）。
5. 测试（见 §4）。

### 3.2 改后时序

```
server 进程: restore(整读+切片) → start()[loop 启动，同步段执行到首个 await]
          → 注册 RPC handler → NOTIFY.READY ────────────────┐
loop:      needsCompaction()=true → compacting=true          │ 订阅快照即为 compacting=true
           → generateText … (后台，不占事件循环)              │ RPC 可响应；输入入队不派发
           → marker+摘要落盘 → compacting=false ─────────────┘ UI 收到 conversation 更新
           → dequeueUnread() 恢复常态调度
```

注：`compacting=true` 在 `performCompaction` 的同步段设置（agent-base.ts:241），早于 READY；客户端 `SUBSCRIBE` 走 snapshot-then-subscribe（wayang-server.ts:98-105），首个快照即可看到压缩状态，不存在「错过事件」。

### 3.3 两个待决点（需产品/维护者确认，不阻塞方案）

- **冷启动压缩是否有界**：现状压缩后仍超阈值只 warn（agent-base.ts:268-276），之后每轮迭代会再压，直到 5 次预算用尽转截半。READY 先行后用户会**看到**反复的 `compacting…`。可选策略：冷启动只给一次 summarizer 机会，不成即截半。代价是上下文质量，建议先只加可观测性，不擅自改策略。
- **「不接受」还是「入队不派发」**：现实现是接受并入队、压缩后派发，满足 issue 的「阻塞信号派发」语义。若产品要求明确拒绝输入，需在 `SUBMIT_INPUT` 加门控（wayang-server.ts:117-122）。

## 4. 验收映射

| issue 验收 | 本方案如何满足 | 需要的证据 |
|---|---|---|
| **AC1** 需要 cold-start compaction 的会话 resume 时，Server 30s 内发出 `NOTIFY.READY`，CLI/TUI 正常挂接 | READY 不再依赖任何 LLM 调用；剩余前序工作只有 restore（同步读盘） | ① `supervisor.start()` 单测：`needsCompaction()` 为真且 `performCompaction` 永不 resolve 时，`start()` 仍 resolve；② 启动时序集成测试：stub model 让 summarizer 挂起，断言 READY 已发出；③ **大 JSONL restore 耗时基线测试**（生成数 MB 假数据，记录耗时并设阈值），这是 AC1 唯一没有被 ①② 覆盖的剩余风险 |
| **AC2** 压缩过程中 TUI 正确显示压缩状态，不接受/阻塞信号派发；完成后无缝恢复 | `compacting` 标志 + loop「先压缩后 dequeue」的既有顺序；CLI 展示已存在 | ④ loop 单测：压缩期间 `dequeueUnread` 未被调用、信号在压缩后被消费、`compacting` true→false；⑤ 失败路径：summarizer 超时/失败 → 截半回退 → `compacting` 复位且 READY 不受影响；⑥ 桌面端是否有压缩提示**待核实**（见 §7），没有则需补 |
| **AC3** 补充单测与启动时序覆盖 | 即 ①~⑤ | 同上 |
| issue 修复方向 2（超时防御） | C-lite | ⑦ `readyTimeoutMs` 透传的单测 |

另建议补一条回归测试：`performCompaction` 并发调用只产生一次 summarizer 调用（对应 §3.1 第 2 点）。

## 5. 风险与兜底

| 风险 | 说明 | 兜底 |
|---|---|---|
| READY 后「可用性空窗」 | 会话历史可见、可输入，但 controller 在压缩完成前不响应；最坏 3 × 60s | UI 明确显示「正在压缩历史会话…」；输入入队不丢；C-lite 放宽超时作为第二道防线 |
| 首屏数据空窗 | **本方案不存在**：restore 仍在 READY 之前，conversation 以磁盘窗口就绪。只有做 A 才会引入空窗 | 不做 A 即无此风险 |
| 后台压缩失败 | summarizer 三次全败 → 截半回退（只改内存，agent-base.ts:248） | `finally` 保证 `compacting` 复位（:277-279）；截半后 controller 可继续工作 |
| 截半回退被用户看见 | 与 #124 成因二叠加：READY 先行后，内存数组被换成后半段 → 页面当众缩短 | 属 #124 的修复范围（其方案 E/A）；#101 文档需显式标注该交叉影响 |
| 并发压缩 | 无重入 guard，RPC `/compact` 与 loop 压缩可能并发 | §3.1 第 2 点的 in-flight guard |
| 压缩途中再次被杀（用户退出） | 仍零持久进展，下次启动重来 | 与现状一致；30s 压力消除后概率大幅下降 |
| 多 MB 文件 restore 本身超 30s | 未测量，理论可能 | §4 的基线测试守护；触发时升级为 A（与 #124 的尾部读合并做） |
| SIGKILL 留下会话锁 | CLI 强杀后锁未释放，下次启动可能先撞锁 | 未核实，见 §7 |

## 6. 与 #124 / #121 的关系

**#124（桌面会话页随 compaction 丢可见历史）**
- 共用代码、诉求不同：#101 要「READY 不等压缩」，#124 要「UI 看磁盘全量、LLM 看窗口」。两者不冲突，可独立推进。
- restore 的整读（controller-state.ts:134）正是 #124 要消灭的场景之一。#124 落地分页/磁盘读口后，`restore` 可退化为只读尾部窗口——**那才是 A 方案的正确形态**，因此 A 建议并入 #124 评估，而非为 #101 单独做。
- 约束：#124 若选其方案 C（服务端 snapshot 推全量），全量读必须留在 READY 之后。`SUBSCRIBE` 的 `getSnapshot`（wayang-server.ts:100）只在 READY 后被调用，天然满足，但不要把全量读或索引构建提前到启动路径。
- 交叉风险：截半回退在 READY 先行后变得可见（§5）。

**#121（并行 worker 卡顿、消息延迟）**
- restore 的 `readFileSync + JSON.parse`（jsonl-file.ts:44-61）与 #121 怀疑的 worker transcript 整读是同一类同步 IO，区别是 restore 只在启动发生一次。
- READY 先行后压缩在后台跑，`generateText` 是异步的、不占事件循环，RPC 仍可响应——这是「进度可见」成立的前提，对 #121 是正向的。
- #121 要求的压测脚本应把「启动 restore 耗时」纳入指标，可直接作为 #101 AC1 的数据来源。

## 7. 未核实项与后续测量

1. **所有耗时数字**：summarizer 40~90s 来自 issue；JSONL 整读耗时为估计。需要：大文件 restore 基准 + 一次真实大历史会话的启动打点。
2. **桌面端是否有「压缩中」提示**：只核实了 CLI 的 `compacting…`，桌面未查。
3. **SIGKILL 后会话锁的过期行为**：仅见注释「signalled server 不会把锁留到过期」（wayang-server.ts:294-296），未读到 TTL 实现。
4. **压缩失败的回退分支实现**：依据注释（agent-base.ts:226-227、compaction.ts:72），`compaction.ts:150-165` 与 `context-manager.ts:360-446` 未读；「marker 仅在成功后追加」据此为推断。
5. **`engine.restore` / `signalQueue.restore` 耗时**：未剖析。
6. **桌面 controller 页订阅到渲染的完整链路**：仅实证 `store.ts:89-93` 的整片替换。
7. **桌面自愈循环的 `maxAttempts` 默认值与 `child.kill()` 实际信号**：未读到。

## 8. 落地路径备注

`packages/core` 属于 CLI 版本组；本方案核心改动在 core，若同时补桌面提示则为跨产品变更，按 AGENTS.md 应走 feat → main。
