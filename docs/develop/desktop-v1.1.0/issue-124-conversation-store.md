# issue #124 方案：对话改成活满会话的持久化对象，state 只留运行时状态

> 状态：正式方案，待评审（未改代码）。行号基线 release/desktop/1.1.0 @ aff0cdc。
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
| 定位 | `locate({ id })`。id 怎么取由创建时的 `idOf` 决定，对话传的是 uuid |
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
- 正式记录一进内存就冻结，只读。待转正的那条可以改，但只能通过它的句柄；发给订阅者的是快照。
- 追加前检查文件末尾有没有换行。现在没有这一步：上次崩溃留下半行的话，下一次追加会粘在它后面，两条都坏。

### 2.5 读

| 读法 | 入参 | 返回 |
| --- | --- | --- |
| 取一页 | `before?`、`from?`、`limit?` | `entries`（旧到新）、`before`（这页第一条的游标，到头为 null）、`after`（这页最后一条之后的游标） |
| 从某条到最后 | 一个位置 | 从这条到最后一条正式记录，整段给 |
| 取一段 | 起、止 | 这一段，含两端 |
| 定位 | `id` | 那一条的游标；没有就 null |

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
| 恢复 | state 恢复时算一次：找到最后一次压缩标记，从它往前扣预算，规则和现在相同。这段计算从两个 state 类里抽成一个纯函数，controller 和 worker 共用。旧格式的会话（摘要只在标记里）照旧把摘要交给系统提示词 |
| 压缩 | 对「起点到最后」做摘要，追加标记和摘要两条记录，起点挪到保留的第一条 |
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
- 事件顺序不变：state 的写方法调完 list 才发事件，所有订阅者收到的顺序一样。一步转正只产生一条 `committed`。每块文本推送的数据量和今天的 `streamingEntries` 相同。
- 订阅 list 字段时，`on(路径, 回调, { tail })` 先同步给尾部一页和待转正的那条，再开始收事件，两步之间不会漏。
- 快照字段的订阅一行不改：`runtimeState.pendingInquiry`、`busy`、`signals`、`tasks.*` 照旧带整个值。
- worker 结束后它的 state 就没了，而对话不再变，所以不需要订阅：读用 2.12 的 `list_read`。结束的那一刻由 server 收尾（2.12）。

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
| `list_locate` | `list`、`id?`、`turnId?` | 游标 |
| `SUBSCRIBE`（现有方法） | `target`、`path`、`workerId?`、`limit?` | 快照字段：这个路径上的值。list 字段：尾部一页、`pending`。都有 `subscriptionId`，之后推 `STATE_EVENT` |
| `UNSUBSCRIBE` | `subscriptionId` | 现有方法 |

- 订阅 controller 的对话：`{ target: 'controllerAgent', path: 'conversation', limit? }`。订阅一个活着的 worker 的对话：`{ target: 'worker', workerId, path: 'conversation', limit? }`。`worker` 是新加的目标，由引擎指到那个 worker 的 state。
- 订阅的是 list 字段时，`STATE_EVENT.data` 是增量对象；是快照字段时照旧是整个值。是哪一种，订阅的时候就知道。
- **worker 结束那一刻。** 引擎移除 worker 时通知 server，server 对它的每个对话订阅做一次收尾：把尾部一页整份推给客户端，然后结束这个订阅并退订。客户端收到的永远是两种东西之一：一份尾部快照（开头和收尾），或者一条增量。
- `list_read`、`list_locate` 不需要 agent 在：`list` 是 `'controller'` 或者 `{ worker: workerId, taskId? }`，server 按身份取属性：controller 是 `ctx.persistence.controllerConversation`，worker 是 `ctx.persistence.workers[sessionId].conversation`。打开一个已经结束的 worker 的页面，读一次就够。
- `found` 为 false 表示这个 worker 从没写过东西。
- 按 #145 的阶段划分，这几个都是会话阶段的方法。
- `worker_conversation`、`controllerAgent:conversation` 和 `dynamicState.streamingEntries` 两个切片，在第 5 步删掉。

### 2.13 页面

controller 页和 worker 页用同一套逻辑。

- 首屏取尾部 200 条。
- 列表顶部一行「加载更早」，还有更早的记录时出现。进入视口或点击时用游标取上一页，取回来接在上面，视口位置不动。
- 取回来的记录照常按轮次分组，轮次导航里能选到。
- 要跳到一个还没加载的轮次，先定位，再从那里取。
- 换会话、懒新会话、server 重连之后，清空并重新取尾部。
- 正在输出的那一行来自 `pending`，转正时按 uuid 原位替换。
- worker 页在 worker 结束时收到一份尾部快照，用它替换自己手里的列表，然后不再有事件（2.12）。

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
- `services/task-execute-engine/worker-tracking.ts`：按 `workerId` 找对话的逻辑收到这里，成一个函数，返回 list。两个工具和 RPC 都用它。
- `services/tools/read-worker-conversation.ts`、`get-worker-status.ts`：用 `recent`、`lastReply`。按字节从文件尾取一段的读法（`services/worker-transcript/windowed-read.ts`）和整读文件的 `transcript-file.ts` 删掉。

**出口**

- `server/wayang-server.ts`、`client/remote-supervisor.ts`：2.12 的两个新方法；`SUBSCRIBE` 支持 list 字段和新目标 `worker`；worker 被引擎移除时的订阅收尾。

### 3.2 protocol

- `rpc/protocol.ts`：`LIST_READ`、`LIST_LOCATE` 两个方法常量；`RpcTarget` 加 `worker`；`SUBSCRIBE` 的入参加 `workerId`、`limit`。删 `WORKER_CONVERSATION`。没有新的通知，对话的增量走现有的 `STATE_EVENT`。
- `types/conversation.ts`：加 `ConversationListRef`、`ListReadRequest`、`ListPage`、`ListChange`。删 `WorkerConversationPage`。

### 3.3 desktop

- `shared/ipc-contract.ts`：加 `readList`、`locateList` 两个调用。`conversation` 这个切片的事件改成增量，不再整份替换；订阅的转发走现有的 state 订阅通道。去掉 `SLICE.streaming`。
- `main/server-process-host.ts`、`main/session-service.ts`、`preload/index.ts`、`renderer/shared/lib/wayang-api.ts`：转发和订阅管理。
- 新增 `chat/use-conversation-stream.ts`：一份对话在页面侧的状态——已加载的记录、往上翻（2.13）、待转正的那条。应用事件只有三条规则：`appended` 接到尾部，`pending` 设上或清掉，`committed` 按 uuid 原位替换。
- `chat/chat-area.tsx`、`chat/workers/worker-conversation.tsx`：列表改用它，顶部放「加载更早」一行。正在输出的那一行来自 `pending`。
- 新增 `chat/use-prepend-anchor.ts`：往上插入内容后视口不动。
- `chat/workers/use-worker-conversation.ts`：改成同一个 hook。删轮询和「第一条变了就整份重读」。
- `chat/workers/worker-panel.tsx`：进展从已加载的记录里算。
- `renderer/shared/lib/store.ts`：删 `conversation`、`streaming` 两个切片的「整份替换」选择器。对话的状态由上面那个 hook 持有。

### 3.4 CLI

- `tui/pages/controller-page.tsx`：订阅尾部 200 条和增量事件，正在输出的那一行来自 `pending`。删按 uuid 去重。

### 3.5 测试

| 测试 | 内容 |
| --- | --- |
| `infra/persistence/jsonl-append-only-list`（新建，一部分从 `jsonl-file` 的用例搬来） | 追加后 `count` 加一，`readAll` 读得到；`readRange` 含两端；`appendAll`；追加前文件末尾没有换行时先补一个；坏行、末尾残行跳过；旧文件原样读 |
| 同上，内存缓存 | 第一次用到时整读一遍；正文只留最近 500 条；读内存范围里的不碰文件；读更早的一页按位置取回来，之后内存范围变大，内容和存进去的一致；`first`、`last` 不在内存里也答得出来 |
| 同上，待转正 | `begin`、`patch` 只有 `pending` 事件；`commit` 发一条 `committed`，位置和 uuid 不变，正式记录多一条；`drop` 发 `pending: null`；上一条没结束时 `beginPending` 报错；结束后句柄的 `.commit`、`.patch` 被拒；待转正的不出现在任何读的结果里 |
| 同上，事件和游标 | 追加后位置递增，事件只带新增；`appendAll` 只发一次；`before`、`from` 两个方向取页，到头为 null；游标对不上被拒；`locate`；条数和字节的上限；存储写失败时内存里不多出这一条；改正式记录会抛错 |
| `infra/persistence/json-mutable-object`、`file-persistence-manager` | 快照的用例从 `json-file` 搬过来，内容不变。每个属性对应到今天的哪个文件；`addWorker` 对同一个 id 两次返回同一组；没建过的 id 读到 undefined；建对象时不碰磁盘 |
| `infra/state/base-state`（现有，改） | 声明成 `objects` 的字段，`set`、`update`、`remove` 之后落盘的是整个值；带 `project` 的落盘的是投影结果；发布订阅的用例不变 |
| `services/signal/signal-state`、`session-state`、`task-pool-state`（现有，改） | 行为不变，只是换了个拿对象的地方 |
| `services/conversation/list-read`（新建） | `lastStepUsage`、`recent`、`lastReply`、`conversationStats`；`readTurn`、`locateTurn` 对活着的 worker 的 list 和 `workers[sessionId].conversation` 结果相同 |
| `services/agents/agent-state`（新建） | `beginTurn` 之后追加的记录带上轮次信息；压缩标记和摘要进了 list；恢复后起点和改之前一致 |
| `context-manager` | 恢复、压缩、截半之后 `getMessages()` 和改动前逐条相同；截半前后 list 长度不变 |
| agent | 一步结束时只收到一条 `committed`；中断后迟到的 `.commit` 被拒；中断的两种落盘结果不变 |
| `server` | 两个新方法的参数校验；订阅 list 字段先回尾部再推增量；快照字段的订阅行为不变；worker 被移除时推一次尾部然后退订；worker 结束前后读同一段结果相同；换会话后游标失效 |
| desktop `use-conversation-stream` | 三条应用规则；转正时那一行不消失；往上翻的顺序；懒新会话重置 |
| CLI TUI | 尾部条数有上限；正在输出的那一行和正式记录不重复 |

门槛：四个包各自跑 `pnpm exec vitest run`、`pnpm run lint`、`pnpm run build`，仓库根跑 `pnpm run lint`。

### 3.6 分步

| 步 | 做什么 | 做完时的状态 |
| --- | --- | --- |
| 1 | 持久化改名归位：两个接口、两个实现、`ctx.persistence`，state 按字段名声明快照。纯搬移和改名 | 行为不变，磁盘布局不变 |
| 2 | `JsonlAppendOnlyList` 补齐能力：内存缓存、按位置读、meta、待转正、事件。还没有人用新能力 | 行为不变 |
| 3 | 对话改走 list：两个 agent state 共出基类，agent 的写入走 state 的方法，LLM 只记起点，轮次索引和工具读走 list。旧的三个出口（两个切片、`worker_conversation`）改由 list 供数 | LLM 行为不变。桌面和 TUI 不改就能跑；controller 切片变成完整历史（没压缩过的会话今天就是全量） |
| 4 | protocol 和 core 加 2.12 的方法和通知；desktop、CLI TUI 切过去 | 页面分页、增量推送、待转正的一条；worker 页不再轮询 |
| 5 | 删旧出口和旧读法 | 下面四个 grep 在 core 里结果为 0：`state.get('conversation')`、`append('conversation'`、`streamingEntries`、`readWorkerTranscript`。`IPersistenceHelper`、`JSONLFileHelper`、`JSONFileHelper` 也为 0。`conversation.jsonl` 这个文件名只出现在持久化模块里 |

每步单独提交，门槛全绿再进下一步。五步走一个 PR。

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
