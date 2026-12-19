# issue #124 方案：对话改成活满会话的持久化对象，state 只留运行时状态

> 状态：已实施。第 1–5 章的验收结果见第 5 章，第 6 章（追加项：压缩摘要存到标记上）的见 6.7。基线 release/desktop/1.1.0 @ aff0cdc。
> 路径约定：省略 `apps/desktop/src/`、`apps/cli/src/`、`packages/core/src/`、`packages/protocol/src/` 前缀；desktop 的 `renderer/main-window/pages/chat/` 写作 `chat/`。

## 0. 方案

![一份对话一个 AppendOnlyList，活满整个会话](assets/issue-124/store-overview.png)

六个词，后文一直用：

- **对话**：一个 agent 从头到尾产生的所有记录，按发生顺序排好。controller 有一份，每个 worker 实例各有一份。
- **AppendOnlyList**：只能往后追加的列表，是一种持久化对象。一份对话就是一个 `AppendOnlyList`。
- **待转正的一条**：模型正在生成的那条回复。页面上已经看得到，但还没写进文件；生成完就在原地变成正式的一条。
- **游标**：读到哪儿的记号。列表返回一页时给一个字符串，下次原样带回来，它就知道从哪一条接着读。
- **`ctx.persistence`**：一个普通对象。每份要落盘的数据是它上面的一个属性，按业务含义命名。它跟会话走。
- **state**：agent 的运行时状态，跟着 agent 走。改完后只放不落盘的东西。

### 问题

`conversation` 这份数据现在没有主人。谁要用，谁从 state 里拿一份、按自己的逻辑处理：

- LLM 为了装进模型的上下文，把内存数组裁成一段：重启恢复时裁一次，压缩失败时再截掉一半。页面直接拿这段数组当数据源，所以窗口之前的历史看不到，worker 页在截半时还会变短。
- controller 页靠订阅「整个数组」，每次变更整份推过来。worker 页靠每秒轮询，worker 活着读内存、结束了读文件，两套来源。
- 模型每生成完一步，core 先把这一条追加进数组，再清掉「正在输出」的那一行。这是两次变更，客户端要按 uuid 去重；worker 页要等下一次轮询才看得到。
- 同样的逻辑在好几个地方各写了一遍（1.4）。
- state 的生命周期跟着 agent，持久化数据却不是。worker 一结束，它的 state 就没了，两个文件还在。之后要读，只能绕开 state 直接读文件。
- 持久化只有一个接口 `IPersistenceHelper`，硬套着两种其实不一样的存储（1.5）。

### 做法

按生命周期拆成两种对象，对话是其中活得更久的那一种。

1. **持久化对象跟会话走，运行时状态跟 agent 走。** 持久化数据要不要读，和 agent 在不在没有关系。worker 结束以后，它的对话照常能读，不用再绕路。
2. **持久化按数据的形状分两种接口。** 只能往后追加的叫 `AppendOnlyList`，整体替换的叫 `MutableObject`。现有的两个 helper 改名去实现它们。
3. **`ctx.persistence` 是一个普通对象。** 每份要落盘的数据是它上面的一个属性，按业务含义命名：`controllerConversation`、`controllerRuntime`、`tasks` 这些。只有 worker 是动态的，多一层 `workers[sessionId]`。全 core 只有这里创建实现，换存储只换它。
4. **一份对话就是一个 `AppendOnlyList`。** 内存里只留最近 500 条的正文，全部记录有一份轻量索引。读到更早的，按位置从文件补进来，上层感觉不到。
5. **待转正的一条也在 list 上。** 它在尾部，同一个位置原位更新。生成完只做一次「转正」，这条记录原地变成正式的。
6. **state 只留运行时状态，外面加一层对话的上层方法。** agent 经 state 写：先说当前是哪一轮，之后的追加自动盖上轮次信息；一步的开始、更新、转正也在 state 上调。各场景重复的写法在这里收成方法（2.8）。
7. **订阅只在 state 上。** list 只管数据，不发事件。state 每次调完 list，用自己的订阅机制发一条增量。对话的订阅和 `busy`、`pendingInquiry` 的订阅是同一套（2.10）。
8. **LLM 上下文只是 list 上的一段。** ContextManager 记着一个起点，要的是「起点到最后一条正式记录」。压缩、截半都只挪起点，不删记录。
9. **读法只有一种：按游标取一段。** 页面首屏取尾部一页，往上翻再取更早的。订阅时先给尾部一页，之后只推增量，不再推整个数组。
10. **worker 的对话一样。** worker 活着、结束以后，读法都一样。worker 页不再轮询。
11. **快照类的字段这次只做到「用 `ctx.persistence` 上的属性」。** `runtime-state`、`meta`、`tasks`、信号快照改用 `MutableObject`，state 按字段名声明。`IPersistenceHelper` 不留，state 的发布订阅不变（2.11）。

### 改动范围与合流

core、protocol、desktop、CLI 的 TUI 一起改，分五步走（3.6），每步门槛全绿。改动大，走 PR 合入 `release/desktop/1.1.0`；合入 main 后不发 CLI 版本。合入 commit 引 `Fixes #124`、`Refs #121`。

## 1. 现状

![conversation 管理：旧架构和新架构](assets/issue-124/old-vs-new.png)

左旧右新，上下是同样的层次：使用者、state、内存、持久化、文件。

### 1.1 `conversation` 谁在写、谁在读

| 角色 | 位置 | 怎么做 |
| --- | --- | --- |
| 写入 | `state.append('conversation', …)`，约 20 处：controller 的 `turn-run.ts`、`controller-agent.ts`、`context-manager.ts`，三类 worker 的 `worker-agent.ts`、`claude-code-worker/*`、`acp/*` | 推进内存数组，同时同步追加写文件 |
| LLM 上下文 | `services/agents/context-manager.ts` 的 `getMessages()` | 读内存数组；压缩过就 `slice(compactStartIdx)` |
| 重启恢复 | `services/agents/controller-state.ts`、`worker-state.ts`，两边各写了一遍 | 整读文件，从最后一次压缩标记往前扣 token 预算，把数组裁成 `slice(cutIdx)` |
| 截半 | `context-manager.ts` 的 `truncateHistory()` | `state.set('conversation', slice(-keep))`，直接换掉数组 |
| controller 页 | 订阅 `controllerAgent:conversation` 和 `dynamicState.streamingEntries` 两个切片 | 每次变更推整个数组；正在输出的那一行在另一个切片里 |
| worker 页 | RPC `worker_conversation`，每秒一次 | worker 活着读内存数组，结束后整读文件；按条目下标取增量 |
| controller 读 worker 的工具 | `services/tools/read-worker-conversation.ts`、`get-worker-status.ts` | worker 活着读内存，否则整读文件，或按字节从文件尾取一段（`services/worker-transcript/windowed-read.ts`） |
| 轮次索引 | `services/conversation/conversation-index.ts` | 恢复时整读文件建索引，之后每次 append 增量喂 |

### 1.2 一步输出怎么到页面

`turn-run.ts`：流式输出期间，每来一块文本就 `set('dynamicState.streamingEntries', [entry])`。一步结束时 `append('conversation', entry)`，沿用正在输出那条的 uuid，然后 `set('dynamicState.streamingEntries', [])`。先追加、后清空，靠的是两次通知的先后顺序。TUI 和桌面都按 uuid 把正在输出的那条和正式那条去重（`apps/cli/src/tui/pages/controller-page.tsx:78-87`、`apps/desktop/src/renderer/shared/lib/store.ts:315-321`）。

worker 没有流式条目，一步结束直接追加。worker 页靠轮询，从追加到看见最多差一秒（#121）。

### 1.3 数据规模

本机 21 个会话共 1559 条，最大的一个 239 条、0.4 MB。恢复时本来就是整读文件。

### 1.4 同样的逻辑写了好几遍

| 逻辑 | 写在哪 |
| --- | --- |
| 追加前给记录盖上轮次信息，再 `append` | 16 处 `applyTurnEnvelope`：`turn-run.ts`、`controller-agent.ts`、`worker-agent.ts`、`claude-code-worker/*`、`acp/*` |
| 找最后一次模型上报的用量 | `controller-agent/agent-base.ts`、`worker-agent.ts` 各一遍 |
| 按 `workerId` 找到它的对话（依次试三个候选 id） | `read-worker-conversation.ts`、`get-worker-status.ts`、`server/wayang-server.ts` 各一遍 |
| 中断之后迟到的「一步结束」不能再写 | `turnInterruptRecorded` 布尔开关：`agent-base.ts`、`turn-run.ts` |

### 1.5 state 现在怎么落盘、怎么发布订阅

state 一直是两种职责混在一起：一棵可订阅的内存树，加上一份「哪些字段落盘」的声明。六类 state 里五类管文件，但每一类都混着只在内存的字段：

| state 类 | 跟着谁活 | 落盘的字段 → 文件 | 只在内存的字段 |
| --- | --- | --- | --- |
| `SessionState` | `SessionManager`，整个会话 | `meta` → `meta.json` | 无 |
| `ControllerAgentState` | `ControllerAgent`，整个会话 | `runtimeState` → `runtime-state.json`；`conversation` → `conversation.jsonl` | `compactSummary`、`dynamicState`（busy、currentTurn、streamingEntries、compacting、contextUsage） |
| `WorkerState` | 某个 worker agent，一次运行 | `runtimeState`、`conversation`，各在 `workers/<id>/` 下 | `inbox`、`contextUsage` |
| `SignalState` | `SignalQueue`，整个会话 | `signals` → `signals.json`；历史 → `signals.jsonl` | 窗口相关的运行时字段 |
| `TaskPoolState` | TaskPool，整个会话 | `tasks` → `tasks.json` | 无 |
| engine 的 `RuntimeState` | `TaskExecuteEngine`，整个会话 | 不落盘 | `tasks.*` 的镜像、`activeWorkers` |

- **落盘走 `PersistMapping { path, helper }`。** 每个类在构造函数里自己 `new JSONFileHelper(路径)`、`new JSONLFileHelper(路径)`，存储技术和文件路径都写死在 state 类里。
- **`IPersistenceHelper` 用 `mode` 和 `write(change)` 把两种存储包成同一个样子。** 但两者的行为本来就不一样：快照每次整体替换，追加只认新增的那一条。
- **生命周期错位只发生在 worker 身上。** 其余四类的持有者都活满整个会话，和文件一样长。只有 `WorkerState` 跟着一次运行走，agent 一结束它就没了，文件还在。三处绕开 state 直接读文件都是这个原因：worker 页在 worker 结束后、controller 的两个工具、轮次索引在恢复时。
- **发布订阅也在 state 里。** `on(路径, 回调)` 登记，每次变更发 `{ type, path, data, prev }`，`data` 是订阅路径上的整个值。
- 另有几处没走 state：`infra/session-helpers.ts` 用原生 fs 读 `meta.json`；信号历史是 `SignalState` 自己拿 helper 当字段用的。

## 2. 设计

### 2.1 三样东西各管什么

| | 管 | 不管 |
| --- | --- | --- |
| `AppendOnlyList`、`MutableObject`（持久化对象） | 怎么落盘、内存里留什么、按位置读、meta、追加列表上的待转正 | 条目的含义；发订阅事件 |
| `ctx.persistence` | 每份落盘的数据一个属性；创建实例、对应到哪个文件 | 读写内容 |
| state（运行时状态） | 所有的订阅；busy、当前是哪一轮、contextUsage；对话的上层方法 | 文件在哪、怎么落盘 |

- 持久化的代码在 `infra/persistence/`。对话相关的纯函数在 `services/conversation/`。没有新的模块。
- 信号历史、`meta.json`、`tasks.json` 不是对话，但用的持久化接口这次一起理顺。

### 2.2 两种生命周期

| | 持久化对象 | 运行时状态 |
| --- | --- | --- |
| 活多久 | 跟会话，和文件一样长 | 跟 agent |
| 是什么 | `AppendOnlyList`、`MutableObject` | 现有的 state 类 |
| 放什么 | 对话、runtime-state、meta、tasks、信号快照、信号历史 | busy、currentTurn、compacting、contextUsage、inbox、tasks 镜像、activeWorkers |
| 谁创建持久化对象 | 创建 agent 的那一层，经 `ctx.persistence`：`Supervisor` 建 controller 的，引擎建 worker 的 | 各个 agent |
| 读它要不要有 agent | 不要 | 要 |

六类 state 改完后各自留下什么：

| state 类 | 留下的运行时字段 | 拿着的持久化对象 |
| --- | --- | --- |
| `ControllerAgentState`、`WorkerState`（共一个基类，2.8） | `dynamicState`、`inbox`、当前是哪一轮 | 对话的 `AppendOnlyList`，runtime-state 的 `MutableObject` |
| `SessionState`、`TaskPoolState` | 无 | meta、tasks 的 `MutableObject` |
| `SignalState` | 窗口相关的运行时字段 | 信号快照的 `MutableObject`，信号历史的 `AppendOnlyList` |
| engine 的 `RuntimeState` | 全部不变 | 无 |

`conversation` 不再是 state 里的一个字段，state 拿着的是 list 的引用。

### 2.3 `ctx.persistence`：一个普通对象，属性按业务含义命名

```ts
ctx.persistence = {
  controllerRuntime:      MutableObject,   // runtime-state.json
  controllerConversation: AppendOnlyList,   // conversation.jsonl
  sessionMeta:            MutableObject,   // meta.json
  tasks:                  MutableObject,   // tasks.json
  signals:                MutableObject,   // signals.json
  signalHistory:          AppendOnlyList,  // signals.jsonl
  workers: {
    [sessionId]: { runtime: MutableObject, conversation: AppendOnlyList },  // workers/<sessionId>/
  },
};
```

- 除了 worker，要落盘的数据就这几份，固定的，一个属性对一份。名字按业务含义起。
- worker 是唯一动态的部分，所以多一层：`workers[sessionId]`。`sessionId` 是 worker 实例的 id，也就是它在 `workers/` 下的目录名。
- **谁创建 agent，谁先建好它的持久化，再交给 agent。** controller 的那一组由 `Supervisor` 建：它构造 `SystemContext` 时，`FilePersistenceManager` 把固定的属性一次建齐，然后才创建 `ControllerAgent`。worker 的那一组由引擎在派任务时建，然后注入给 worker：

  ```ts
  // 引擎派任务（worker-dispatch.ts）
  const sessionId = generateId('w');                              // worker 实例的 id，改在这里生成
  const own = ctx.persistence.addWorker(sessionId);               // 建出 { runtime, conversation }，不碰磁盘
  const worker = this.createWorker(workerType, task, own);        // 注入给 worker
  ```

- 建对象只是记下文件路径，不碰磁盘。文件到第一次读写才打开：controller 的在 `restore()` 里第一次打开；worker 的在 worker 的 state 恢复或第一次写入时。
- `addWorker` 来过一次就记住，同一个 id 再调返回同一组。之后 `workers[sessionId]` 是普通读取：worker 走了这一组留着；读一个没建过的 id 得到 undefined，RPC 回 `found: false`。
- worker 实例的 id 就是引擎的 workerId，一个 worker 一个 id：`workers/<workerId>/`。旧会话里实例 id 和引擎 workerId 不是一个，任务上记着（`workerTranscriptId`），引擎按它找回去。
- 属性只负责给出实例，不读写内容。创建只发生在一个地方：接口叫 `PersistenceManager`，现在的实现叫 `FilePersistenceManager`，由它把每个属性对应到上面注释里的文件。全 core 只有这里创建 `JsonlAppendOnlyList`、`JsonMutableObject`。
- 换存储（比如 SQLite）就是再写一个 `PersistenceManager` 的实现，挂到 `ctx.persistence` 上，其余不动。
- 命名：属性名、接口名、方法名不带存储技术，只说数据的形状和用途。只有实现类和实现文件带技术名，用来和以后的 Sqlite 版区分：列表和对象的实现是 `JsonlAppendOnlyList`、`JsonMutableObject`；`persistence` 本身管的是两种文件，所以叫 `FilePersistenceManager`。
- 一个会话一个，跟着 `ctx`。worker 的 agent 结束了，`workers[sessionId]` 还在，实例和内存缓存都还在。

### 2.4 `AppendOnlyList`

接口只有通用的能力，不含任何对话的概念：

| 类别 | 方法 |
| --- | --- |
| meta | `name`、`count()`、`exists()`、`sizeBytes()`、`first()`、`last()` |
| 写 | `append(entry)`、`appendAll([entry…])` |
| 读 | `readPage({ before?, from?, limit? })`、`readFrom(位置)`、`readRange(起, 止)`、`readAll()` |
| 定位 | `locate({ id })`、`cursorAt(位置)`。id 怎么取由创建时的 `idOf` 决定，对话传的是 uuid |
| 待转正 | `beginPending(entry)` 返回句柄，句柄上 `.patch`、`.commit`、`.drop`；`pending()` |

约定：

- 位置从 1 起，只增不改，中间不空号。`append` 返回时这条已经落盘。写进去的记录不再变。
- 同一时间最多一条待转正的，它只在内存里。
- list 不发事件。它只管数据；谁改了它，谁负责发订阅事件，这份工作归 state（2.10）。

内存里留什么（`JsonlAppendOnlyList` 的实现）：

- 第一次用到时把文件整读一遍，记下每条在文件里的偏移。这一遍和今天的恢复代价相同。
- 正文只留最近 500 条。文件不满 500 条就全留。500 是估出来的：页面首屏 200 条，再留一屏多往上翻的余量；压缩后恢复时 LLM 要的那一段最多 2 万 token，通常几十到几百条。本机 55 个对话文件都在 500 条以内，等于全放。平均一条 2 KB，一份对话约 1 MB。
- 读到内存范围里的，直接返回。读到更早的，按偏移把那一段读出来，补进内存，再返回。补进来的先不丢：内存里原是第 1500 到 2000 条，读第 1300 到 1600 条，之后内存里是第 1300 到 2000 条。
- 内存里的范围在一个进程里只增不减。本机最大的文件 0.4 MB，离需要回收还远。以后要回收，规则是超过上限就从最早的一头丢，ContextManager 用 `keepFrom` 声明过的不丢（2.9）。
- 写入顺序：先写文件，成功后才进内存、才通知。内存里有的，文件里一定有。现在是先改内存再写盘，写盘失败时内存里会多出一条。
- 列表留下的是落盘那一行的只读副本（冻结），调用方手里的对象随它自己处置。待转正的那条可以改，但只能通过它的句柄；发给订阅者的是快照。
- 追加前检查文件末尾有没有换行。现在没有这一步：上次崩溃留下半行的话，下一次追加会粘在它后面，两条都坏。

### 2.5 读

| 读法 | 入参 | 返回 |
| --- | --- | --- |
| 取一页 | `before?`、`from?`、`limit?`。`before` 不含游标那一条，`from` 含 | `entries`（旧到新）、`before`（这页第一条的游标，顶到第 1 条为 null）、`after`（这页最后一条之后那一条的游标，到底为 null） |
| 从某条到最后 | 一个位置 | 从这条到最后一条正式记录，整段给 |
| 取一段 | 起、止 | 这一段，含两端 |
| 定位 | `id` | 那一条的游标；没有就 null。反过来 `cursorAt(位置)` 给第几条的游标 |

- `before` 和 `from` 不同时给。`limit` 默认 200，上限 1000。一页最多 1 MB，超了就停；单条再大也整条返回。这两个上限只管按页取。
- 游标里带着位置和那一条的 id。对不上就按 `INVALID_PARAMS` 拒绝，客户端重新取尾部。
- 读的只有正式记录。待转正的那条单独给（2.6），LLM 读不到它。

### 2.6 写和待转正的一条

表里的操作都是 state 调的（2.8）。list 做完，state 再发右边那一列的事件。

| 操作 | 含义 | state 随后发的 |
| --- | --- | --- |
| `append(entry)` | 追加一条正式记录 | `appended` |
| `appendAll([entry…])` | 追加多条，一次写完 | 一条 `appended` |
| `beginPending(entry)` | 尾部放一条待转正的，返回这一条的句柄 | `pending` |
| 句柄 `.patch(变更)` | 待转正的那条原位更新，每来一块文本一次 | `pending` |
| 句柄 `.commit(entry)` | 转正：落盘，变成正式的，位置不变 | `committed` |
| 句柄 `.drop()` | 作废待转正的那条 | `pending: null` |

- 同一时间最多只有一条待转正。上一条没结束就 `beginPending`，报错。
- 只有当前这一条的句柄写得进去。这一条结束后句柄作废，迟到的 `.commit`、`.patch` 被拒绝。中断之后才姗姗来迟的「一步结束」就是这样挡住的，不再靠布尔开关。
- 转正沿用待转正那条的 uuid。客户端按 uuid 原位替换，不用去重。
- 一步在开始时就占住位置，但页面要等它第一次更新才看得到。没有输出就结束的那一步，页面上从头到尾不出现，转正时按普通的新增发一条 `appended`。
- 进程崩溃时待转正的那条丢失，和现在一样。

### 2.7 多个对象同时操作同一份对话，会不会冲突

不会。先说为什么，再说真会出事的三处是怎么挡的。

- **写是原子的，而且只追加。** 每个写操作从开始到结束是同步的一段：先写文件，再更新内存，最后通知，中间插不进别的操作。位置只在尾部增长，已有的记录不动，所以一个对象手里的游标不会被别的对象的写入弄失效。
- **读不改数据。** 读只会把更早的记录补进内存，内存范围只增不减，两个对象同时读更早的也不会互相踩。所有订阅者收到事件的顺序都一样。

| 可能出的事 | 怎么挡 |
| --- | --- |
| 一条已经结束（比如被中断），它的「结束」又迟到了一次，把过时的内容写进去 | 句柄。这一条结束后句柄作废，迟到的写入被拒绝（2.6） |
| 同一时间开了两条待转正 | 上一条没结束时 `beginPending` 直接报错（2.6） |
| 一个对象拿到记录后改了它的内容，别人读到的跟着变 | 正式记录一进内存就冻结。待转正的那条对外只给快照（2.4） |

- 两个 agent 往同一份对话里写，业务上不存在：一份对话只有一个 agent 产生。不为它加锁。
- 监听回调是在写操作的最后同步调用的，这时数据已经一致。回调里不要再写。
- 跨进程的并发归会话锁管：同一个会话目录只有一个 server。这次不动。

### 2.8 state：运行时状态，加一层对话的上层方法

`ControllerAgentState` 和 `WorkerState` 现在各写了一遍恢复逻辑。这次让它们共出一个基类，对话相关的上层方法放在基类上。

基类的持久化由创建它的人注入，共两样：对话的 `AppendOnlyList`、runtime-state 的 `MutableObject`。controller 由 `Supervisor` 注入 `controllerConversation`、`controllerRuntime`；worker 由引擎经 worker 的构造函数注入 `workers[sessionId]` 里的两个。基类自己只拿着「当前是哪一轮」。它提供的写方法。每个方法调完 list，都由 state 发一条订阅事件（2.10）：

| 方法 | 做什么 | 替掉什么 |
| --- | --- | --- |
| `beginTurn(轮次信息)` | 记下当前这一轮。之后的追加自动盖上 turnId、actor | 16 处手写的 `applyTurnEnvelope` |
| `appendEntry(记录)` | 盖上 `v`、`parentId` 和轮次信息，交给 list 追加 | `state.append('conversation', …)` 和基类里的特判 |
| `beginStep(记录)` | 盖上轮次信息，交给 list 放一条待转正的，返回句柄 | `set('dynamicState.streamingEntries', …)` 和 `turnInterruptRecorded` |

读的快捷方法不放在 state 上。原因：worker 结束后没有 state，但这些读法还要用。所以写成接收 `AppendOnlyList` 的函数，放在 `services/conversation/list-read.ts`，活着的和结束的 worker 都走它们：

| 函数 | 给谁用 |
| --- | --- |
| `lastStepUsage(list, { since? })` | 状态栏的用量。替掉两处重复的 `findLastStepUsage` |
| `recent(list, { type?, limit, maxChars })`、`lastReply(list)` | controller 读 worker 的两个工具 |
| `conversationStats(list)` | 总条数、首尾两条的时间、有没有待转正的、写没写过 |
| `readTurn(list, turnId)`、`locateTurn(list, turnId)` | 页面按轮次定位 |

轮次怎么划分是对话的事，list 不知道。`TurnIndex` 按 list 建一份轻量的（只有位置和 turnId），打开时读一遍得到，之后追加时喂。同一份 list 只建一份。

按 `workerId` 找到它的对话（依次试任务里记的实例 id、活着的实例 id、原样）这段逻辑，从两个工具和 RPC 里收成引擎里的一个函数，返回 list。

### 2.9 LLM 上下文

ContextManager 不持有记录，只记一个起点。被 LLM 消费的那一段不是另一份列表，是同一份列表上的一个范围：「起点 → 最后一条正式记录」。

| 东西 | 在哪维护 |
| --- | --- |
| 记录本身 | 只在 list 里。context 不复制，每次 `getMessages()` 用 `readFrom(起点)` 现取现转 |
| 起点 | ContextManager 自己的状态。只有它挪，别人看不到也动不了 |
| 这一段在不在内存里 | list 保证：`readFrom(起点)` 读过一次，从起点到最后一条就一直在内存里。追加都在尾部，自然在内 |

起点怎么挪：

| 时机 | 起点怎么定 |
| --- | --- |
| 新对话 | 1 |
| 恢复 | state 恢复时算一次：找到最后一次压缩标记，从它往前扣预算，规则和现在相同。这段计算从两个 state 类里抽成一个纯函数，controller 和 worker 共用。标记留在那一段里，它的正文就是摘要，发请求时由转换器拼到最前面（第 6 章） |
| 压缩 | 对「窗口的最后」做摘要（窗口的起点是恢复算出的那个，压缩不挪它；截半会把它挪到新的起点），追加标记一条记录，正文就是摘要（第 6 章），起点挪到保留的第一条 |
| 截半 | 起点挪到倒数第 `keep` 条。不再换掉数组 |

- `getMessages()` 取 `readFrom(起点)`。每次都是现读，不留缓存：读的动作是内存里的一次数组切片，拿到的是那一刻的一个引用数组，不碰文件，也不复制记录。现在 `getMessages()` 读 state 里的数组再 `slice`，代价相同。
- 恢复时起点比内存范围更早（内存里一开始只有最近 500 条），第一次读会把缺的那一段补进来，之后都在内存里。
- 以后加内存回收时，ContextManager 挪起点时调一次 `keepFrom(起点)`，回收不丢这之后的。现在不回收，这个方法先不加。

### 2.10 订阅

订阅能力只在 state 上，和现在一样是 `on(路径, 回调)`、`notify`、RPC 的 `SUBSCRIBE` 和 `STATE_EVENT`。list 不参与。

state 上因此有两种字段，走同一套订阅，只是给的东西不同：

| | 快照字段（现有） | list 字段（新） |
| --- | --- | --- |
| 例子 | `runtimeState.pendingInquiry`、`tasks.running`、`signals` | `conversation` |
| 内存里的值在哪 | state 的 `data` 里 | list 里。state 只拿着引用，`data` 里没有它 |
| 订阅时先给 | 这个路径上的值 | 尾部一页（默认 200 条），加待转正的那条 |
| 之后每次推 | 这个路径上的新值 | 只推变了的部分：`{ appended?, pending?, committed? }` |

- `conversation` 是 state 上唯一新增的 list 字段。对它调 `get` 没有意义，`set` 直接报错；读走 list，订阅走 state。
- 事件顺序不变：state 的写方法调完 list 才发事件，所有订阅者收到的顺序一样。一步转正只产生一条 `committed`。每块文本推送的数据量和今天的 `streamingEntries` 相同：都是把正在输出的那一条整条推一次。
- 订阅 list 字段时，`on(路径, 回调, { limit })` 先同步给尾部一页（`limit` 条，默认 200）和待转正的那条，再开始收事件，两步之间不会漏。
- 快照字段的订阅一行不改：`runtimeState.pendingInquiry`、`busy`、`signals`、`tasks.*` 照旧带整个值。
- worker 结束后它的 state 就没了，而对话不再变，所以不需要订阅：读用 2.12 的 `list_read`。结束的那一刻由 server 收尾（2.12）：引擎在丢掉 worker 实例时发一个 `worker:removed` 的生命周期钩子，server 收到后收尾。

### 2.11 快照：`MutableObject` 和 state 的声明

`MutableObject` 只有 `read()`、`write(值)`，加 meta：`exists()`、`sizeBytes()`。整体替换，原子写，和今天的 `JSONFileHelper` 一样。

state 落盘快照改成按字段名声明，写明用哪个对象：

```ts
super(initialData, {
  objects: { runtimeState: ctx.persistence.controllerRuntime }
});
```

- key 就是顶层字段名，可以约束成 `keyof Data`，拼错编译不过。和现在一样按顶层字段声明，改了嵌套字段就是把整个顶层值写回去。
- 落盘的内容和字段不一样时，声明里带一个 `project`。信号快照就是这种：state 里只有 `signals`，盘上要写 `{ signals, idHighWaterMark }`。
- 删掉的：`IPersistenceHelper`、`PersistMapping`、helper 里按 `op` 分支的 `write(change)`，以及 `SignalSnapshotHelper`（换成一行 `project`）。
- `MutableObject` 和 `AppendOnlyList` 一样不发事件。快照字段的内存在 state 里，所以 state 既落盘又发订阅，和今天完全一样。

发布订阅不变。每次变更还是三步：改内存、落盘、通知。

- `on(路径, 回调)` 登记订阅，返回取消函数。
- 每次变更发一个事件 `{ type, path, data, prev }`，`data` 是订阅路径上的整个值，不是增量。
- 订阅的是祖先或后代路径时也收到，`data` 同样是自己路径上的值。

`append` 和 `remove` 留着，给只在内存里的数组用：`activeWorkers`、`tasks.*`、`inbox`、`signals`。它们照常通知，不落盘。

### 2.12 RPC

| 方法 | 入参 | 返回 |
| --- | --- | --- |
| `list_read` | `list`、`before?`、`from?`、`limit?`、`type?` | 一页，加 `pending`、`found` |
| `list_locate` | `list`、`id?`、`turnId?`（二选一） | `{ cursor, found }`；按 `turnId` 是这一轮第一条的游标 |
| `SUBSCRIBE`（现有方法） | `target`、`path`、`workerId?`、`limit?` | 快照字段：这个路径上的值。list 字段：尾部一页、`pending`（这一页是请求的响应，不占事件）。都有 `subscriptionId`，之后推 `STATE_EVENT` |
| `UNSUBSCRIBE` | `subscriptionId` | 现有方法 |

- 订阅 controller 的对话：`{ target: 'controllerAgent', path: 'conversation', limit? }`。订阅一个活着的 worker 的对话：`{ target: 'worker', workerId, path: 'conversation', limit? }`。`worker` 是新加的目标，由引擎指到那个 worker 的 state。
- 订阅的是 list 字段时，`STATE_EVENT.data` 是增量对象；是快照字段时照旧是整个值。是哪一种，订阅的时候就知道。
- **worker 结束那一刻。** 引擎移除 worker 时通知 server，server 对它的每个对话订阅做一次收尾：把尾部一页整份推给客户端，然后结束这个订阅并退订。客户端收到的永远是两种东西之一：一份尾部快照（开头和收尾），或者一条增量。
- `list_read`、`list_locate` 不需要 agent 在：`list` 是 `'controller'` 或者 `{ worker: workerId, taskId? }`，server 按身份取属性：controller 是 `ctx.persistence.controllerConversation`，worker 是 `ctx.persistence.workers[sessionId].conversation`。打开一个已经结束的 worker 的页面，读一次就够。
- `found` 为 false 表示这个 worker 从没写过东西。
- `list_read` 的 `type` 只筛掉不要的记录，不改页的范围：`before` / `after` 还是描述整个窗口。
- 收尾的那一页带 `closed: true`，客户端用它替换手里的列表，然后不再有事件。
- 按 #145 的阶段划分，这几个都是会话阶段的方法。
- `worker_conversation`、`controllerAgent:conversation` 和 `dynamicState.streamingEntries` 两个切片，在第 5 步删掉。

### 2.13 页面

controller 页和 worker 页用同一套逻辑。

- 首屏取尾部 200 条。
- 列表顶部一行「加载更早」，还有更早的记录时出现。进入视口或点击时用游标取上一页，取回来接在上面，视口位置不动。
- 取回来的记录照常按轮次分组，轮次导航里能选到。
- 轮次导航按已加载的记录算，往上翻取回来的页照常能选到。`list_locate` 给了按轮次定位的游标；「跳到还没加载的轮次」的接线这次没有做。
- 换会话、懒新会话、server 重连之后，清空并重新取尾部。
- 正在输出的那一行来自 `pending`，转正时按 uuid 原位替换。
- worker 页在 worker 结束时收到一份尾部快照，用它替换自己手里的列表，然后不再有事件（2.12）。
- worker 页开头那一页读失败（比如 server 正忙、调用 15 秒超时）时，显示当前 worker 的失败提示，不留在上一个 worker 的内容上；订阅还活着，开头那一页晚些经推送到了，条目照常接上。
- 压缩摘要不作为用户消息出现。摘要在记录里是一条 `user` 记录（带 `actor.id = 'compaction'`，模型要在消息流里读到它），显示时整份记录一起转：摘要挂到它的压缩标记上，自己不占行，也不算一轮提问。CLI TUI 只显示压缩标识那一行。
- 桌面端的压缩标记是一行标签「上下文已压缩 · N tokens」，悬停浮出一块面板看摘要，摘要过长在面板里滚动。它是压缩留下的唯一一行，两侧的背景行各成一组，不把它折进去。
- 居中的系统气泡（`SystemRow` 的胶囊形态）一律单行：最宽占列表宽度的 60%，超出显示省略号。被截断的纯文字悬停浮出全文（tooltip）；压缩标记悬停浮出摘要面板——面板 384px 宽，表头一行，正文限高 224px、在里面滚动（是一块预览，不是整篇摘要铺开）。worker 页的收尾条目（任务结果、出错）仍是左对齐的一块，不在此列。

## 3. 改动清单

### 3.1 core

**持久化**

- 新增 `infra/persistence/`：`append-only-list.ts`、`mutable-object.ts`（两个接口），`jsonl-append-only-list.ts`、`json-mutable-object.ts`（两个实现），`persistence-manager.ts`（接口 `PersistenceManager`）、`file-persistence-manager.ts`（实现 `FilePersistenceManager`）。
- `infra/state/persistence/` 下的 `jsonl-file.ts`、`json-file.ts`、`types.ts`：内容搬进上面的新文件后删掉。
- `infra/system-context.ts`：加 `ctx.persistence`。
- `infra/state/base-state.ts`：持久化声明改成 `objects`（2.11）。去掉 `PersistMapping`、`persist` 里按 `op` 的分支、`append` 里对 `conversation` 的特判。发布订阅不动。
- `services/session/session-state.ts`、`services/task/task-pool-state.ts`、`services/signal/signal-state.ts`：改成从 `ctx.persistence` 拿对象，按字段名声明。`SignalSnapshotHelper` 删掉，换成 `project`。信号历史用 `AppendOnlyList`。

**对话**

- 新增 `services/agents/agent-state.ts`：两个 agent state 的基类（2.8）。`controller-state.ts`、`worker-state.ts` 改为继承它，去掉各自的恢复裁剪。`readFullConversation()` 没有调用方，删掉。
- 新增 `services/conversation/resolve-context-start.ts`：恢复时算起点的纯函数。
- 新增 `services/conversation/list-read.ts`、`turn-index.ts`（2.8）。`conversation-index.ts` 改成从这里取轮次的划分，`getTurn` 要的正文按位置取。
- `services/agents/context-manager.ts`：只记起点，用 `readFrom` 和 `appendAll`。`truncateHistory` 只挪起点。
- `services/task-execute-engine/worker-dispatch.ts`：worker 实例的 id 改在这里生成。现在三类 worker 各自在构造函数里生成（`worker-agent.ts`、`claude-code-worker/worker-base.ts`、`acp/base-acp-worker.ts`）。生成后调 `ctx.persistence.addWorker(sessionId)`，把这一组传给 worker 的构造函数。
- `worker-agent.ts`、`claude-code-worker/worker-base.ts`、`acp/base-acp-worker.ts`：构造函数收注入的 `{ runtime, conversation }`，不再自己生成 id。
- `worker-state.ts`：改收 `ctx` 和注入的这一组（现在收的是 `sessionDir`，不合「领域对象都收 ctx」的约定）。
- `persistence-manager.ts`：接口加 `addWorker(sessionId)`。
- `services/agents/controller-agent.ts`、`worker-agent.ts`、`claude-code-worker/*`、`acp/base-acp-worker.ts`：追加改走 `state.appendEntry`，开头调一次 `beginTurn`。
- `services/agents/controller-agent/turn-run.ts`、`controller-agent.ts`：流式那一段换成 `beginStep` 和句柄上的 `.patch`、`.commit`、`.drop`（2.6）。`turnInterruptRecorded` 删掉。
- `services/agents/utils/entry-envelope.ts` 的 `applyTurnEnvelope`：调用点全部删掉，函数本身删掉。
- `services/agents/controller-agent/agent-base.ts`、`services/agents/worker-agent.ts`：`findLastStepUsage`、`lastUsageSinceCompaction` 换成 `lastStepUsage`。
- `services/task-execute-engine/worker-tracking.ts`：按 `workerId` 找对话的逻辑收到这里，成 `resolveWorkerConversation`，返回 list。两个工具和 RPC 都用它。`getWorkerActivity` 从 list 的尾部读。
- `services/lifecycle-hooks.ts`：加 `worker:removed`，引擎丢掉 worker 实例时发。
- `services/tools/read-worker-conversation.ts`、`get-worker-status.ts`：用 `recent`、`lastReply`。按字节从文件尾取一段的读法（`services/worker-transcript/windowed-read.ts`）和整读文件的 `transcript-file.ts` 删掉。

**出口**

- `server/wayang-server.ts`、`client/remote-supervisor.ts`：2.12 的两个新方法；`SUBSCRIBE` 支持 list 字段和新目标 `worker`；worker 被引擎移除时的订阅收尾。

### 3.2 protocol

- `rpc/protocol.ts`：`LIST_READ`、`LIST_LOCATE` 两个方法常量；`RpcTarget` 加 `worker`；`SUBSCRIBE` 的入参加 `workerId`、`limit`。删 `WORKER_CONVERSATION`。没有新的通知，对话的增量走现有的 `STATE_EVENT`。
- `types/conversation.ts`：加 `ConversationListRef`、`ListReadRequest`、`ListLocateRequest`、`ListLocation`、`ListPage`、`ListChange`。删 `WorkerConversationPage`。
- `types/subscribable.ts`：`subscribe` 加第三个参数 `SubscribeOptions { limit? }`。

### 3.3 desktop

- `shared/ipc-contract.ts`：加 `readList`、`locateList`，和 worker 对话的订阅 `subscribeWorkerConversation` / `unsubscribeWorkerConversation`。`conversation` 这个切片的事件改成增量，不再整份替换；订阅的转发走现有的 state 订阅通道。去掉 `SLICE.streaming` 和 `readWorkerConversation`。
- `packages/shared/conversation-stream.ts`（新）：一份对话在客户端的状态，和应用事件的三条规则。桌面和 CLI TUI 共用这一份。
- `main/server-process-host.ts`、`main/session-service.ts`、`preload/index.ts`、`renderer/shared/lib/wayang-api.ts`：转发和订阅管理。
- 新增 `chat/use-conversation-stream.ts`：controller 对话的 `useConversationStream`（已加载的记录、往上翻、待转正的那条）和 worker 对话的 `useWorkerConversation`（挂上时经主进程订阅，取回尾部一页）。
- `chat/chat-area.tsx`、`chat/workers/worker-conversation.tsx`：列表改用它们，顶部放「加载更早」一行。正在输出的那一行来自 `pending`。
- 新增 `chat/use-prepend-anchor.ts`：往上插入内容后视口不动；顶部露出来时自动取上一页。
- `chat/workers/use-worker-conversation.ts`：删掉，逻辑并进上面那个文件。不再轮询。
- `main/server-process-host.ts`、`main/session-service.ts`、`preload/index.ts`、`renderer/shared/lib/wayang-api.ts`：四个新调用的转发；worker 对话的订阅在主进程按 workerId 记一份，多个订阅者共用。
- `chat/workers/worker-panel.tsx`：进展从已加载的记录里算。
- `renderer/shared/lib/store.ts`：删 `conversation`、`streaming` 两个切片的「整份替换」选择器。对话的状态由上面那个 hook 持有。
- `packages/shared/display.ts`：压缩摘要（`actor.id = 'compaction'` 的 `user` 记录）不再映射成用户消息；新增 `entriesToDisplayItems`，整份记录一起转，把摘要挂到它的标记上（`compactSummary`）。CLI TUI 和桌面共用，CLI 不用改就只剩压缩标识那一行。
- `chat/rows/system-row.tsx`：胶囊单行、最宽 60%、省略号；截断时悬停 tooltip，压缩标记悬停摘要面板。新增 `components/ui/tooltip.tsx`（仓库没有装 radix tooltip，自己定位的轻量提示）。`chat/signal-groups.ts`：压缩标记是分组锚点。

### 3.4 CLI

- 新增 `tui/hooks/use-conversation-stream.ts`；`tui/pages/controller-page.tsx` 用它：订阅尾部 200 条和增量事件，正在输出的那一行来自 `pending`。删按 uuid 去重。TUI 不往上翻。

### 3.5 测试

| 测试 | 内容 |
| --- | --- |
| `infra/persistence/jsonl-append-only-list`（新建，一部分从 `jsonl-file` 的用例搬来） | 追加后 `count` 加一，`readAll` 读得到；`readRange` 含两端；`appendAll`；追加前文件末尾没有换行时先补一个；坏行、末尾残行跳过；旧文件原样读 |
| 同上，内存缓存 | 第一次用到时整读一遍；正文只留最近 500 条；读内存范围里的不碰文件；读更早的一页按位置取回来，之后内存范围变大，内容和存进去的一致；`first`、`last` 不在内存里也答得出来 |
| 同上，待转正 | `begin`、`patch`、`commit`、`drop` 之后列表里是什么：`commit` 后位置和 uuid 不变、正式记录多一条、只写了一行；`drop` 什么都不留；上一条没结束时 `beginPending` 报错；结束后句柄的 `.commit`、`.patch` 被拒（返回 null / false）；待转正的不出现在任何读的结果里、不进文件 |
| 同上，游标 | `before`、`from` 两个方向取页，到头为 null；`locate`、`cursorAt`；游标对不上被拒；条数和字节的上限；存储写失败时内存里不多出这一条；改列表里的记录会抛错 |
| `infra/persistence/json-mutable-object`、`file-persistence-manager` | 快照的用例从 `json-file` 搬过来，内容不变。每个属性对应到今天的哪个文件；`addWorker` 对同一个 id 两次返回同一组；没建过的 id 读到 undefined；建对象时不碰磁盘 |
| `infra/state/base-state`（现有，改） | 声明成 `objects` 的字段，`set`、`update`、`remove` 之后落盘的是整个值；带 `project` 的落盘的是投影结果；发布订阅的用例不变 |
| `services/signal/signal-state`、`session-state`、`task-pool-state`（现有，改） | 行为不变，只是换了个拿对象的地方 |
| `services/conversation/list-read`（新建） | `lastStepUsage`、`recent`、`lastReply`、`conversationStats`；`readTurn`、`locateTurn` 对活着的 worker 的 list 和 `workers[sessionId].conversation` 结果相同 |
| `services/agents/agent-state`（新建） | `beginTurn` 之后追加的记录带上轮次信息，已带的不覆盖；订阅先给尾部一页，之后只推增量：`appended` 接到尾部（多条只发一条）、`pending`、一步转正只发一条 `committed`；没有输出就结束的那一步发的是 `appended`；句柄失效后迟到的写入被拒、什么都不发；对 `conversation` 调 `get` / `set` 报错；恢复后起点和改之前一致 |
| `context-manager` | 恢复、压缩、截半之后 `getMessages()` 和改动前逐条相同；截半前后 list 长度不变 |
| agent | 一步结束时只收到一条 `committed`；中断后迟到的 `.commit` 被拒；中断的两种落盘结果不变 |
| `server`（`wayang-server-list`，新建） | 两个新方法的参数校验；游标格式不对、来自别的会话都按 `INVALID_PARAMS` 拒绝；订阅 list 字段先回尾部再推增量；快照字段的订阅行为不变；`worker` 目标按 workerId 订阅；worker 被移除时推一次带 `closed` 的尾部然后退订；worker 结束前后读同一段结果相同；没写过的 worker `found: false` |
| shared `conversation-stream`（新建） | 三条应用规则；`appended` 按 uuid 去重；空的一页意味着换了一份对话；往上翻的顺序；收尾的页面结束订阅 |
| shared `display`（补充） | 压缩摘要不产生显示行；整份转时摘要挂到标记上、去掉开头的标记行；摘要没加载、指向的不是摘要、旧格式标记各自的行为；顺序与隐藏条目的空位不变 |
| desktop `system-row`（新建）、`compaction-rows`（新建） | 胶囊单行、最宽 60%；没截断不打扰，截断后悬停出全文、离开即收；压缩标记是短标签，悬停面板带摘要且正文限高滚动；摘要不是消息行也不是一轮提问；标记两侧背景各成一组 |
| CLI TUI `use-conversation-stream`（新建） | 尾部条数有上限；转正时那一行不消失、不重复；卸载时退订 |
| desktop `use-conversation-stream`（新建）、worker 侧边页 | 三条应用规则接到 store；往上翻按游标取、接在最前面；同一时刻只取一页；游标失效时什么都不接；懒新会话重置；worker 页不轮询、只读一次、增量直接到；转正时那一行不消失；收尾快照；关掉侧边页就退订 |

门槛：四个包各自跑 `pnpm exec vitest run`、`pnpm run lint`、`pnpm run build`，仓库根跑 `pnpm run lint`。

### 3.6 分步

| 步 | 做什么 | 做完时的状态 |
| --- | --- | --- |
| 1 | 持久化改名归位：两个接口、两个实现、`ctx.persistence`，state 按字段名声明快照。纯搬移和改名 | 行为不变，磁盘布局不变 |
| 2 | `JsonlAppendOnlyList` 补齐能力：内存缓存、按位置读、meta、待转正、事件。还没有人用新能力 | 行为不变 |
| 3 | 对话改走 list：两个 agent state 共出基类，agent 的写入走 state 的方法，LLM 只记起点，轮次索引和工具读走 list。旧的三个出口（两个切片、`worker_conversation`）改由 list 供数 | LLM 行为不变。桌面和 TUI 不改就能跑；controller 切片变成完整历史（没压缩过的会话今天就是全量） |
| 4 | protocol 和 core 加 2.12 的方法和通知；desktop、CLI TUI 切过去 | 页面分页、增量推送、待转正的一条；worker 页不再轮询 |
| 5 | 删旧出口和旧读法 | 下面四个 grep 在 core 里结果为 0：`state.get('conversation')`、`append('conversation'`、`streamingEntries`、`readWorkerTranscript`。`IPersistenceHelper`、`JSONLFileHelper`、`JSONFileHelper` 也为 0。`conversation.jsonl` 这个文件名只出现在持久化模块里 |

每步单独提交，门槛全绿再进下一步。五步走一个 PR。五步都已做完。

## 4. 验收

| 验收点 | 对应 |
| --- | --- |
| 重启后 controller 页能读到压缩前的全部历史，内容与 `conversation.jsonl` 一致 | 2.4、2.5；list 的读用例，desktop 的 hook 用例 |
| 截半时页面列表不缩短，worker 结束前后没有跳变 | 2.9；`context-manager` 用例「截半前后 list 长度不变」 |
| 长会话首屏只取尾部一页，往上翻按页取；推送只带新增 | 2.5、2.10、2.13；desktop 和 TUI 用例 |
| 一步结束时只收到一条转正，那一行不会消失再出现；worker 页不再轮询 | 2.6、2.13；agent 用例，desktop hook 用例 |
| 多个对象同时操作同一份对话不互相影响：迟到的写入被拒，记录改不动，各处收到的事件顺序一致 | 2.7；句柄、冻结的用例 |
| 读持久化数据不需要 agent 在：worker 结束后，工具和 RPC 读到的是同一个 list 对象 | 2.2、2.3；`server`、`list-read` 用例 |
| state 的那层有实际内容：1.4 的四处重复逻辑在改完后 grep 为 0 | 2.8；`agent-state` 用例 |
| 内存里只有最近一段正文，读到更早的能按位置取回来，上层无感 | 2.4；list 的缓存用例 |
| 持久化只有两个按形状分的接口，实现只在一处创建；旧会话原样读写 | 2.3、2.11；持久化的用例 |
| state 的发布订阅行为不变 | 2.11；`base-state` 的用例 |
| 订阅只有 state 一处：对话的增量和快照字段走同一个 `SUBSCRIBE`、`STATE_EVENT`、`unsubscribe`；list 上没有订阅 | 2.10；`server` 用例 |
| core 里对对话的读写只有一条路 | 3.6 第 5 步的 grep 结果 |
| 现有测试全绿 | 3.5 的门槛 |

## 5. 实施结果

五步都已实施，分支 `feat/124-conversation-store`。

| 包 | vitest | lint | build |
| --- | --- | --- | --- |
| protocol | 107 通过 | 0 error | 通过 |
| shared | 58 通过 | 0 error | 通过 |
| core | 2660 通过 | 0 error | 通过 |
| cli | 615 通过 | 0 error | 通过 |
| desktop | 794 通过 | 0 error | 通过 |

仓库根 `pnpm run lint` 0 error（core 原有 5 条 warning 不变），e2e 23 个通过。第 3.6 节第 5 步的 grep 在 core 里都是 0。

### 5.1 真机验证

2026-12-19，用 debug 包（`pnpm run dist:dir`）和隔离的数据目录验证，不碰真实数据。数据是一份旧会话的拷贝：6607 条对话、134 个 worker，外加验证时新建的几个小会话。「点击」指在桌面端界面上实际操作；「RPC」指起一个 `wayang server`、用和桌面端相同的 RPC 直接对话。

| 验证点 | 做法 | 结果 |
| --- | --- | --- |
| 往上翻取页、视口不动 | 点击：从尾部一路滚到第 1 条 | 34 页全部取回，游标每页往前 200 条，不重不漏；每接一页，滚动位置的补偿量等于新接上的高度；到第 1 条后「加载更早」消失 |
| 流式输出不闪 | 点击：在已加载 6600 多条的会话里发消息，页面内逐帧记录 | 转正那一帧条数加一、uuid 不变，行高不变（722 → 722），字数只多 1 个字符，没有出现空行 |
| 中断 | 点击：输出到一半按「停止」 | 半截回复原地保留并带「已中断」；文件里是带 `interrupted` 的回复加一条中断记录 |
| 重启后历史完整 | 退出再启动，经调试端口读页面状态 | 读到第 6420–6619 这 200 条；文件与重启前逐字节一致 |
| 换会话 | 点击：「历史会话」弹框在两个会话之间来回切 | 按 40 毫秒采样，页面要么是旧内容、要么是目标会话自己的记录，没有拼接 |
| 懒新会话 | 点击：会话菜单「新会话」，再发第一条消息 | 点「新会话」只清本地，磁盘上没有新会话；第一条消息发出时才建 |
| worker 侧边页 | 点击：并行两个慢任务，运行时打开各自的 tab 来回切 | 进度上报、思考、执行中的命令逐行出现；两个 tab 的内容各自对应；结束后圆点消失、出现完成横幅，对话完整保留 |
| 旧会话的 worker | 点击：让 controller 调三个读工具 | 会话内 `w-` 开头的 id 解析到 `agent-` 开头的目录，三个工具都成功；工具行详情里是「最近活动 …（来源 conversation）」「返回 5 条 / 共 7 条（已截断）」 |
| 压缩 | 点击：上下文圆环里的「压缩上下文」；RPC 上另验一次 | 第 6 章实施前：页面上的条数 127 → 129，首条 uuid 不变；上下文占用 41k → 6k tokens；文件末尾是标记和摘要两条，原记录都在。第 6 章实施后只追加标记一条，见 6.7 |
| 截半 | RPC：换成无效 key 再触发 | 摘要失败三次后退化为截半：零条事件，列表长度不变 |
| worker 对话的生命周期 | RPC：新会话并行派两个 puppet 任务，订阅各自的对话 | 开头一页只有任务说明，之后每步一条增量，结束时一页带 `closed` 的收尾页，此后没有事件；目录名就是 worker id；worker 走了以后仍能按页读 |
| 长会话取页与定位 | RPC：`wayang server` 恢复同一份拷贝 | 34 页 6619 条取到头，定位返回正确的位置，乱写的游标报 `INVALID_PARAMS`，文件未动 |
| CLI TUI | 在 tmux 里启动，每 0.25 秒抓一次屏 | 流式那一行原位长高，转正后只出现一次 |
| 压缩标记与居中系统气泡 | 在带压缩记录的会话上看：桌面端经调试端口读页面布局并抓页面图，CLI TUI 在 tmux 里抓屏 | 摘要不占行，列表里没有摘要文本；长错误单行、以省略号收尾，宽度在列表的 60% 以内（列表 1000px 时 542px）；短句不打扰；CLI 改前摘要是一块 75 行的灰底用户消息，改后只剩压缩标识一行 |

悬停浮出的两样里，压缩摘要面板在第 6 章的真机验证里补上了（经调试端口发真实指针事件，见 6.7）；截断文字的 tooltip 当时验证的会话里没有被截断的居中气泡，仍只有单元测试覆盖。

真机验证里发现并改掉的一处：worker 侧边页开头那一页读取失败时，失败被吞掉（判断条件写反了），页面一直停在上一个 worker 的内容上。现在失败时显示当前 worker 的失败提示；订阅还活着，开头那一页晚些经推送到了，条目照常接上（2.13）。这条路径在真机上复现并确认过。

观察到的三点：

- 尾部一页折起来不满一屏时，页面会自动补页到满一屏。这份拷贝的尾部几百条几乎全是折叠起来的权限审批信号，补到第 5 页才停；补几页由内容决定。
- 每轮转正或中断之后的一两帧里，尾部的进行中圆点会再闪一下，约 0.2–0.4 秒。这段判断（`showBusy`）本次没有改。
- `bash` 工具用 `execSync` 同步执行命令，超时 30 秒。命令跑多久，server 就停多久：这期间所有 RPC 都没有应答，超过 30 秒的命令会被杀掉。改动前的代码（release 线）一样，不在本次范围；上面那条失败提示就是它暴露出来的。

### 5.2 PR 的 CI 失败过一次：e2e 夹具的问题

PR 开出后 CI 的 `test` 挂在 e2e 的长会话压缩用例上，单测全过。现象是「等 controller 的最后一条回复」超时（30 秒）。本机上负载低时过、负载高时挂。

原因在夹具，应用代码没有问题，也没有改。每来一块文本，server 把正在输出的那一条整条推给订阅者，改动前就是这样（2.10）。e2e 的假模型把两条 10.9 万字符的回复按 8 个字符一块、一瞬间全流出来，夹具又订阅着这条对话，于是一个用例里推了 26,410 条 `pending` 事件、1.34 GB，全走 server 的标准输出。本机快，13.7 秒跑完；CI 的 runner 慢，30 秒内到不了最后那条 `committed`。真实模型不会这么快吐出这么多 token；改动前夹具不订阅流式那一层，所以没暴露。

修的是夹具：假模型流式输出每次回复最多切 400 块（短的照旧 8 个字符一块），长文本只是给 token 预算凑数的填充，不是在测流式。同一个用例现在 4 秒跑完，e2e 整体从 15 秒降到 6.6 秒。

应用这边每块文本推一整条的做法原样保留。「并行 worker 时 core 卡顿」（#121）查瓶颈时可以把这一条算进去。

## 6. 追加：压缩摘要存到标记上

> 状态：已实施，验收结果见 6.7。随 #124 一起做，不另开 issue。

### 6.1 问题

#95 为了让请求过网关，把摘要写成一条 `user` 记录追加在标记后面（`actor.id = 'compaction'`，正文以 `[Conversation Summary]` 开头）。网关约束的是请求的形状，结果落到了存储上：对话里多了一条没有人说过的「用户消息」。带出五件事：

- 页面要靠特判把它藏起来（2.13）。
- 再次压缩时，上一份摘要进摘要器输入走的是「一条 `user` 记录」这条路，被按单条正文的上限截到 600 字以内（3023 字的摘要进去，出来是 610 个字符的一行）。#95 之前摘要整份带上。
- controller 用 `read_worker_conversation` 读 worker 的对话时，它显示成一行用户消息。
- 标记和摘要是两条记录，往上翻页时页边可能正好落在两者之间，标记先到、摘要要等下一页才有。
- 自动压缩在本轮信号写进对话之后才做，压缩后的第一个请求里摘要正好是最后一条，模型会去「回复」它（6.3）。

### 6.2 网关规则

2026-12-19 拿各家在用的 key 直连 `/chat/completions`，按消息形状逐个试。消息照 `@ai-sdk/openai-compatible` 的线上格式手写；每个请求带两个工具、`max_tokens` 64，其中 7 个形状另试了不带工具和流式。

| 网关 | 模型 | 结果 |
| --- | --- | --- |
| 智谱 coding 端点 `open.bigmodel.cn/api/coding/paas/v4`（桌面端在用） | glm-5.3-flash、glm-5.3、glm-5.4 | 一条 `user` 都没有 → 400 `{"error":{"code":"1214","message":"messages 参数非法。请检查文档。"}}`；有 `user` 就 200，位置不限 |
| 智谱通用端点 `open.bigmodel.cn/api/paas/v4` | glm-5.3-flash | 同上 |
| DeepSeek 官方 `api.deepseek.com` | deepseek-flash | 不要求 `user`。thinking 模式下每条 assistant 必须带 `reasoning_content`，`tool` 消息必须跟在对应的 `tool_calls` 后面，否则 400 |
| z.ai `z.ai/api/coding/paas/v4`（CLI 配置里的 glm5.3、lite） | GLM-5.3 | 这个地址返回 404 网页，不是 API；`.env.local` 的 key 换到 `api.z.ai` 是 401。没测到 |
| 腾讯 tokenhub `tokenhub.tencentmaas.com/plan/v3`（CLI 配置里的 controller） | deepseek-v4.1-flash-1017 | 403「套餐包被禁用或无调用权限」。没测到 |

智谱两个端点上试过的形状，三个模型结论一致：

| 形状 | 结果 |
| --- | --- |
| 全程没有 `user`：顶层 system + assistant + tool + 信号；只有 assistant 文本 + 信号；只有居中的 system；assistant 带 `reasoning_content` + 信号 | 400 |
| `user` 在最后，前面是居中的 system、assistant、或 assistant(tool_calls) + tool | 200 |
| `user` 在中间：保留区打头，标记后面才是摘要 | 200 |
| 摘要作为 `user` 打头 | 200 |
| 带不带工具、流式还是非流式 | 结论相同 |
| 其余：两条连续 `user`、两条连续 assistant、结尾是 system 或 tool、居中的 system 夹在中间、`user` 正文是空串、assistant 不带 `reasoning_content`、`tool` 前面没有对应的 `tool_calls`、assistant 的 content 是 null | 都 200 |

规则只有一条：**请求里至少有一条 `user` 消息**。顶层 system 不算，`user` 排第几无所谓。#95 时写的「第一条必须是 `user`」（`ensureUserTurn`、worker 的种子）比任何一家量到的规则都严。

#90 记的 400 出自 `wayang.chat` 网关，那个请求一条 `user` 都没有，和上表第一行对得上。这个地址现在不在任何一份配置里。

### 6.3 摘要放在请求的哪里

在桌面端在用的 glm-5.3-flash 上比了三种形状，上下文一千多 token。三个场景：最新信号只是心跳（该静默跳过）、worker 申请在 staging 跑迁移而「冻结到周五」这条规则只写在摘要里（该拒绝）、任务完成（该向用户汇报）。

| 形状 | 心跳时静默跳过 | 拒绝迁移并引用规则 | 汇报完成、不重派 |
| --- | --- | --- | --- |
| 摘要在最前，标 `user` | 29 / 30 | 10 / 10 | 10 / 10 |
| 摘要在最后，标 `user`（#95 的线上形状） | 14 / 30 | 10 / 10 | 10 / 10 |
| 摘要在最后，标 `system` | 18 / 30 | 10 / 10 | 10 / 10 |

- 该干的活三种形状都干对了，没有一次把摘要里做过的事再做一遍。
- 差别只在「回复摘要」：摘要是最后一条的时候，心跳信号本该静默，模型有一半左右主动发了一段状态汇报。换成 `system` 角色也一样，说明和角色无关，是位置。
- 摘要不改成 `user` 的那一版（全程没有 `user`）在智谱网关上 30 次全被拒（6.2 的规则）。

结论：角色用 `user`，位置放在最前面。这么短的上下文量不出「长上下文里中间内容被忽略」的情况；位置另有一条理由：摘要在最前，时间顺序是正的，先读背景再读最近的历史，保留区和新记录连成一段，不再被标记和摘要从中间切开。

Codex 的压缩也是把摘要编码成 `user` 消息（`codex-rs/core/src/compact.rs`：「Compaction summaries are encoded as user messages」），开头一段说明它是什么。

### 6.4 做法

1. **压缩只追加一条记录**：`system` 标记，摘要就是标记的正文（`content`）。`compactMeta` 里不再有 `summaryEntryUuid`。这是 0.9.9 之前的存法。
2. **发请求时把摘要拼在最前面**：转换器先找这一段里最后一个标记，把它的摘要拼成第一条 `user` 消息。开头一句说明：这是之前对话的摘要，是背景不是新要求；后面的历史比它新，不一致以后面的为准；别重跑已经做过的操作。这条消息只存在于请求里，不落盘。
3. **只认最后一个标记**：这一段里有几个标记都一样，只取最后一个的摘要；其余的标记、0.9.9 格式的摘要记录，都不出消息。新摘要生成时已经带上了上一份，再出就是重复。
4. **两种格式，旧会话不迁移**：

| 会话是哪个版本压缩的 | 摘要在哪 |
| --- | --- |
| 0.9.9 之前、现在 | 标记的正文 |
| 0.9.9 – 1.0.1 | 标记的 `compactMeta.summaryEntryUuid`，指向后面那条 `user` 记录 |

   两种都拼在最前面。指针格式的摘要取那条记录的正文，去掉开头的 `[Conversation Summary]`。已发布的版本（桌面 1.0.1、CLI 1.0.0）读新会话走的是它自己认的那条路（标记的正文进系统提示词），对得上，不会读坏。
5. **系统提示词里不再放摘要**：`restoreCompact`、`getSystemPrompt` 里的摘要节、state 上的 `compactSummary`、恢复时的 `legacySummary` 一起删掉。0.9.9 之前的会话也改成拼在最前面。
6. **种子只在一条 `user` 都没有时才加**：截半之后那一段没有 `user` 的时候。压缩之后摘要在最前，不再加。controller（`ensureUserTurn`）和 worker（`rebuiltStep`）同一个条件、同一个常量；种子文案不再提「摘要是下面那条 user 消息」——它出现的时候请求里没有摘要。
7. **再次压缩时上一份摘要整份带上**：从窗口里最后一个标记上取，放进摘要器输入的 `[Previous Summary]`；指针格式对应的那条记录不重复进。
8. **上下文占用里摘要算「压缩摘要」一组**：请求里那条摘要的 token 记到 `compactSummary`，不再记到「用户」。
9. 页面和 CLI TUI 的逻辑不用改：摘要不是消息行、标记悬停看摘要（2.13）已经做了，「正文即摘要」的分支现在就有。摘要跟着标记走，不再受分页影响。悬停面板按「一块预览」收小：宽 384px，正文限高 224px。

线上的形状：

```
存储（只追加）：… │ 保留的最近几条 │ 标记（摘要1）│ 又聊了几轮 │ 标记（摘要2）│ 之后的新记录
                  ↑ 起点

请求（发出时拼）：系统提示词 → user：摘要2 → 保留的最近几条 → 又聊了几轮 → 之后的新记录
```

### 6.5 改动清单

protocol

- `types/conversation.ts`：`compactMeta` 的注释改成两种格式；加 `isCompactionSummary(entry)`（认 0.9.9 格式那条摘要记录），shared 的显示和 core 的转换共用。

core

- 新增 `services/agents/utils/compaction-summary.ts`：从一段记录里取最后一个标记的摘要（两种格式）、请求里那条 `user` 消息的开头说明。
- `services/agents/utils/conversation-to-sdk-messages.ts`：摘要拼在最前；标记和摘要记录不出消息；`ensureUserTurn` 改成「有 `user` 就不加」；种子换文案。
- `services/agents/context-manager.ts`：`compact()` 只追加标记，正文是摘要；`COMPACT_MARKER_TEXT`、`restoreCompact`、`getSystemPrompt` 的摘要节删掉；`lastSummary()` 认两种格式；`getContextBreakdown()` 把摘要记到 `compactSummary`。
- `services/agents/context/compaction.ts`：上一份摘要整份放进 `[Previous Summary]`，指针格式那条记录不重复进。
- `services/agents/worker-agent.ts`：`rebuiltStep()` 的种子条件同上；拷贝的种子常量删掉，改成导入。
- `services/conversation/resolve-context-start.ts`、`services/agents/agent-state.ts`、`controller-state.ts`、`controller-agent/agent-base.ts`：去掉 `legacySummary` 和恢复时回填摘要那一步。

shared

- `display.ts`：`isCompactionSummary` 改成从 protocol 导入再转出，其余不动（正文即摘要的分支原来就有）。

e2e

- `e2e/harness.ts`：对话订阅的事件从「整个数组」变成「尾部一页加增量」是第 2 章改的，夹具没跟着改，一直按数组读。现在用两端共用的 `applyConversationEvent` 折成已加载的记录。

文档

- `docs/guides/configuration.md`「上下文压缩」：加一条「摘要存在哪、怎么进请求」；跳过条件、摘要调用两条改写；去掉「背靠背压缩回放两份摘要」那句。
- `apps/desktop/CHANGELOG.md` 的 #124 条目。

### 6.6 测试

| 测试 | 内容 |
| --- | --- |
| core `context-manager` | 压缩只追加一条，摘要在标记正文，没有 `user` 记录；`getMessages()` 第一条是摘要、后面是保留区、标记不出消息；`lastSummary()` 两种格式、只认最后一个；保留区预算的用例不变；`getContextBreakdown` 把摘要记到 `compactSummary`；截半前后的条数 |
| core `utils` | 新格式标记 → 第一条是摘要；0.9.9 的指针对 → 取那条记录、不重复回放；只认最后一个标记；指针那条记录不在这一段里时照旧回放；指针找不到时不编摘要；`ensureUserTurn`：有 `user`（任何位置）原样返回，没有才加种子，空列表也加；压缩后的请求不带种子 |
| core `controller-agent` | 恢复出来的标记：摘要在第一条、系统提示词里没有、只出现一次；恢复后第一轮不加种子；压缩后的请求以摘要打头、没有种子，存储只多一条；0.9.9 会话：摘要在第一条，再次压缩时整份进 `[Previous Summary]`、只出现一次；连续两次压缩带整份上一份 |
| core `worker-compaction` | 压缩后的请求：`[Current task]`、摘要、保留的两步，标记不出消息；复用的 worker 第二阶段压缩后任务说明是最后一条、只有一份摘要、上一份摘要整份进了摘要器输入 |
| core `controller-state`、`agent-state`、`list-read`（`resolveContextStart`） | 恢复两种格式的会话：起点正确、标记和它的记录都在那一段里、state 上不再有 `compactSummary` |
| shared `display` | 正文即摘要的标记（0.9.9 之前和现在）挂上摘要；带标记行时去掉 |
| desktop `compaction-rows` | 新格式的标记：同样的标签、不出现消息行、悬停出摘要正文 |
| e2e `resume` | 长会话压缩后只多一条记录，正文是摘要，没有摘要 `user` 记录；压缩后继续对话，请求里摘要是系统提示词后的第一条、只出现一次、没有种子 |

门槛同 3.5，另跑 e2e（23 个）。

### 6.7 验收结果

| 验收点 | 结果 |
| --- | --- |
| 压缩后文件里只多一条记录，摘要文本在标记上 | 通过。e2e 和下面的真实网关验证：条数 4 → 5，标记正文是摘要，`summaryEntryUuid` 没有，摘要 `user` 记录 0 条 |
| 压缩后的请求：系统提示词 → 摘要 → 保留区 → 新消息，摘要一次，没有种子 | 通过。真实网关上从日志里取压缩后的那次调用：角色序列 `user, user, assistant, user`，`[Conversation Summary]` 出现 1 次，没有 `[Context reduced]` |
| 压缩后继续对话正常，摘要里的信息用得上 | 通过。两条备忘（ORION-17 被压进摘要，VEGA-23 留在保留区）压缩后提问，答「ORION-17，负责人林舟，截止日 3 月 14 日；VEGA-23，负责人周淇，截止日 5 月 9 日」。两轮结果一致 |
| 上下文占用里摘要单独成组 | 通过。压缩后的占用：系统提示词 4661、用户 12463、压缩摘要 515 |
| 0.9.9 之前、0.9.9–1.0.1 压缩过的旧会话，恢复后请求正确 | 通过。`controller-state`、`agent-state`、`controller-agent`、`utils` 的用例 |
| 连续两次压缩，第二份摘要有第一份的内容，不再被截到 600 字 | 通过。2200 字的上一份摘要进摘要器输入是整份、只出现一次 |
| 背靠背压缩，一段里两个标记 | 通过。请求里只有最后一个的摘要（`context-manager`、`utils`、`worker-compaction` 的用例） |
| 桌面端新格式的标记 | 通过。`compaction-rows`：标签、不出消息行、悬停出摘要正文 |
| 桌面端真机（debug 包、隔离数据、真实网关） | 通过。发两条备忘后压缩：文件 4 → 5 条，页面只多一行「上下文已压缩 · 12.2k tokens」，悬停前列表里没有摘要正文；指针移到标记上浮出摘要面板（表头 + 渲染好的摘要，正文限高内滚动）；上下文占用里压缩摘要 512 tokens 单独成组；压缩后继续提问，页面上的回答是「ORION-17：负责人 林舟，截止日 3 月 14 日；VEGA-23：负责人 周淇，截止日 5 月 9 日」 |
| 门槛 | protocol 107、shared 58、core 2660、cli 615、desktop 794 全过；e2e 23 个全过；五个包 lint 0 error（core 原有 5 条 warning 不变）；根 `pnpm run lint` 8 个任务通过 |
