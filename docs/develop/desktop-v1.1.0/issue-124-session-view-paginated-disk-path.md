# issue #124 方案：会话页按磁盘分页读取全量历史

> 状态：正式方案，待实施（未改代码）。行号基线 release/desktop/1.1.0 @ c3d64ec。
> 路径约定：省略 `apps/desktop/src/`、`packages/core/src/`、`packages/protocol/src/` 前缀；desktop 的 `renderer/main-window/pages/chat/` 写作 `chat/`。

## 0. 方案

- 问题：两页的列表都拿内存里的 `conversation` 数组当数据源，而这个数组是磁盘的一个窗口。重启时 restore 按压缩标记裁一次，运行中截半回退再裁一次。窗口之前的历史在 `conversation.jsonl` 里完好，页面上看不到；worker 页在截半的瞬间还会缩短再弹回。
- 做法：历史从磁盘按页读，内存数组只提供实时尾部。
  - controller 页的列表由「磁盘读来的更早条目」和「当前窗口里已渲染的部分」拼成。首屏只渲染窗口尾部 200 条，向上翻页先翻窗口里没渲染的部分，翻完了再按游标读磁盘。
  - worker 页只读磁盘。所有 worker 的条目都经 `state.append` 同步追加落盘（`infra/state/base-state.ts:63-80`、`infra/state/persistence/jsonl-file.ts:39-42`），磁盘与内存在同一个调用里更新，没有「还没落盘」的尾部。
- 实时尾部不发请求补拉。每步提交时 core 先追加条目、再清流式行（`services/agents/controller-agent/turn-run.ts:126-128`），推送的窗口数组里已经带上这一条。改成收到通知再拉，这一行会消失一个 RPC 往返。推送链路（`server/wayang-server.ts:95-106`、`main/server-process-host.ts:424-428`、`renderer/shared/lib/store.ts:89-93`）不动。
- 翻页的依据是条目序号，不是存储位置。落盘条目现在只有 `uuid`（创建时间加随机串，不是追加顺序）和 `parentId`（压缩边界处断链），没有表示追加顺序的 id，一条记录的位置只由行序决定。本次给每条落盘条目加一个会话文件内单调递增的 `seq`。游标是不透明字符串，protocol、desktop 契约、renderer 里都不出现存储坐标。换存储、拆文件只改 core 里「序号 → 位置」这一层（2.1）。
- worker 页的增量读取从「条目下标」换成游标，每次只读新增的部分。#121 把定时轮询换成推送触发时沿用它。
- 改动面：protocol（一个方法常量、两个类型、条目上的一个可选字段）、core（条目序号、一个读取模块、两个 RPC 处理器及其转调）、desktop（主进程转发、preload、契约、两个页面的列表逻辑）。
- 合流方式：跨产品改动（core、protocol、desktop），随 `release/desktop/1.1.0` 合流，合入 main 后不发 CLI 版本。合入 commit 引 `Fixes #124`。

## 1. 现状

### 1.1 两个截断源

| 截断源 | 位置 | 对磁盘的影响 |
| --- | --- | --- |
| 重启时的 restore 窗口 | `services/agents/controller-state.ts:134-157`：从最后一个压缩标记往回按 token 预算（`services/agents/context-manager.ts:83-85`）定起点，内存取 `allEntries.slice(cutIdx)`。worker 同一套（`services/agents/worker-state.ts:102-137`） | 无 |
| 运行中截半回退 | `truncateHistory` 直接 `state.set('conversation', slice(-keep))`（`context-manager.ts:211-220`）。触发点在 `services/agents/controller-agent/agent-base.ts:243-252`、`services/agents/worker-agent.ts:446-455` | 无。append 模式的持久化只认 append 操作（`infra/state/persistence/jsonl-file.ts:29-36`） |

### 1.2 页面怎么拿到数据

| 页面 | 通路 | 位置 |
| --- | --- | --- |
| controller | 订阅 `controllerAgent:conversation`，`STATE_EVENT` 的 `data` 是整个窗口数组，整份替换 | `server/wayang-server.ts:95-106` → `main/server-process-host.ts:424-428` → `renderer/shared/lib/store.ts:89-93` → `chat/chat-area.tsx:90` |
| worker | 每秒轮询 `WORKER_CONVERSATION`，带条目下标 `offset`。worker 被跟踪时读内存，否则整读 transcript 再 `slice(offset)` | `server/wayang-server.ts:232-250`、`chat/workers/use-worker-conversation.ts:59-61`、`:67-86` |

- controller 页把窗口整份渲染。没压缩过的会话窗口就是全部历史，首屏没有上限。
- worker 页靠「第一条的 uuid」判断服务端的数组被换过，换了就整份重读（`use-worker-conversation.ts:74-78`）。截半回退触发的正是这个信号，所以列表会缩短再恢复。
- `conversation` 切片还有第二个消费方：`chat/workers/worker-panel.tsx:56-62` 整份扫进度信号。

### 1.3 落盘记录的标识与读取口

- 落盘条目的标识只有 `uuid`（`utils/id.ts:5-7`：前缀、毫秒时间戳、4 位随机，不是追加顺序）和 `parentId`（上一条的 `uuid`，压缩边界处为 null）。没有表示追加顺序的 id。signal 历史的记录带单调递增的 `seq`（`services/signal/signal-state.ts:48-50`），会话条目没有对应字段。
- `JSONLFileHelper.read()` 整文件读（`infra/state/persistence/jsonl-file.ts:44-61`），没有区间能力。`ControllerAgentState.readFullConversation()`（`controller-state.ts:99-102`）是它的转调，没有调用方。
- `readWorkerTranscriptWindow`（`services/worker-transcript/windowed-read.ts:82-128`）是尾部字节窗口，服务 LLM 工具，不按游标翻页。
- RPC 方法常量在 `rpc/protocol.ts:70-110`；入参校验在处理器里就地写（`server/wayang-server.ts:307-334`）。

## 2. 规格

### 2.1 条目序号与游标

- `seq`：条目在它所属会话文件里的序号，从 1 起单调递增，随条目写盘。加在 envelope 上（`types/conversation.ts:113` 的 `ConversationEntryEnvelope`，字段都是可选、只增的），append 时由 envelope 模块盖（`infra/state/conversation-envelope.ts`，与 `v`、`parentId` 同一处），已有的不覆盖。
- 计数器属于 state 对象，不从内存数组推：截半回退能把数组裁空（`services/agents/context-manager.ts:216`），restore 窗口会裁掉开头。新建的 state 从 1 起；restore 读完磁盘全量后取「下一个个序号」。signal 历史已经是这个做法（`services/signal/signal-state.ts:169-188`、`:264-269`）。
- 旧文件没有 `seq`：旧记录不回写，读取时也不补算。restore 按记录数把计数器接上，新条目接着往下编。
- 游标是不透明字符串，由存储模块签发，客户端原样回传、不解析。
- 换存储或拆文件时只改「序号 → 位置」这一层，RPC 与页面不变：

| 存储 | 序号 → 位置 |
| --- | --- |
| 单文件 JSONL（现在） | 游标带这条记录的 `seq`（旧记录没有则省略）和所在行的字节偏移，读取无状态。文件只追加（`clear()` 只用于 signal 状态，`signal-state.ts:106`），偏移在追加下不变 |
| sqlite | `seq` 作主键，按序号区间查 |
| 大文件拆分 | 按 `seq` 分段，游标带段号 |

- 游标只在当前会话、当前 server 进程内有效。游标作废（该处读不出记录，或记录自带的 `seq` 与游标不符）时按 `INVALID_PARAMS` 拒绝，客户端复位重新加载。

### 2.2 读取

新增无状态的读取模块，对任意 JSONL 文件按游标读。

| 读法 | 入参 | 行为 |
| --- | --- | --- |
| 尾页 / 向前 | `before?`、`limit?` | 读到 `before` 所指记录之前（不含它）为止的最后 `limit` 条完整行，旧 → 新 |
| 向后 | `from` | 从 `from` 所指位置到文件末尾的全部完整行 |

- `before` 缺省时读尾页。
- 预算：行数默认 200、上限 1000，字节 1 MB。两种预算都按完整行计，超了就停；单行不拆，一行超预算也整行返回。
- 向前读的实现：先读这段末尾的 64 KB，完整行不够 `limit` 且没到文件头，窗口翻倍再来。窗口到 1 MB 仍没有一条完整行时继续翻倍，直到读到一条或到文件头。
- 返回三样：`entries`；`before`，本页第一条记录的游标，已到文件头为 null；`after`，本页最后一条完整行之后的游标。
- 解析失败的行（撕裂、损坏）跳过不返回，仍计入行数预算。文件末尾没有换行符的残段不算完整行。
- 文件不存在或为空：`entries` 为空，`before` 为 null，`after` 是文件起点的游标。

### 2.3 RPC

| 方法 | 入参 | 返回 |
| --- | --- | --- |
| `conversation_page`（新增） | `before?`、`limit?` | `{ entries, before, after }` |
| `worker_conversation`（改） | `workerId`、`taskId?`、`before?`、`from?`、`limit?` | 同上，加 `found` |

- `worker_conversation` 一律读磁盘。transcript 路径按 `taskId` 对应的 `workerTranscriptId` 定位，取不到用 `workerId`（现有逻辑，`wayang-server.ts:241-243`）。`offset` 入参、`head` 与 `total` 字段、「被跟踪时读内存」的分支都删除。
- 两个方法都不给 `before`、`from` 时读尾页。`before` 与 `from` 同时给按 `INVALID_PARAMS` 拒绝。
- 校验：`before`、`from` 是非空字符串；`limit` 是 1 到 1000 的整数，缺省 200。

### 2.4 controller 页的列表

渲染的是 `history` 接 `window.slice(anchorIndex)`。`window` 是订阅推送的窗口数组。

| 状态 | 含义 |
| --- | --- |
| `hidden` | 已加载、未渲染的条目，旧 → 新：磁盘页读来的，以及被挤出窗口时原本就没渲染的 |
| `history` | 已渲染、排在当前窗口之前的条目 |
| `anchorIndex` | 窗口里第一条已渲染条目的下标 |
| `hasOlder`、`nextBefore` | 磁盘上更早还有没有；下一页请求的 `before` |

| 动作 | 规则 |
| --- | --- |
| 开始 | 三段清空，`anchorIndex` 取窗口条数，展开 200 条，请求尾页。尾页请求带 `limit` = 窗口条数 + 200（上限 1000），让页的起点落在窗口第一条或更早，游标正好接在窗口前面 |
| 展开 n 条 | 先把 `anchorIndex` 往前移，最多 n；额度有剩，再把 `hidden` 末尾的条目接到 `history` 头部 |
| 磁盘页到达 | 尾页只取窗口第一条之前的部分，页里没有窗口第一条就没有可取的；前一页整页都要。按 uuid 去掉三段里已有的条目，其余接到 `hidden` 头部。`hasOlder`、`nextBefore` 取页的返回。尾页到达后已渲染不足 200 条时，补展开到 200 条 |
| 窗口推送，第一条没变 | 纯追加，不动 |
| 窗口推送，新第一条在旧窗口的第 i 条 | 截半。旧窗口 `[0, min(i, anchorIndex))` 接到 `hidden` 尾部，`[anchorIndex, i)` 接到 `history` 头部，`anchorIndex` 减 i（不为负）。渲染结果逐条不变 |
| 窗口推送，认不出新第一条 | 换了会话，按「开始」处理 |
| 请求被拒（游标作废） | 按「开始」处理 |
| 向上翻页 | 展开 200 条。一条都没展开出且 `hasOlder` 为真时，以 `nextBefore` 请求前一页 |

- 前一页到达后一条新条目都没有、`hasOlder` 仍为真时，接着请求下一页。这时读到的条目都在列表里了：窗口超过 800 条、或尾页触到字节预算时，页的起点落在窗口里面；截半也会把比游标更早的窗口条目挤进列表。去重保证不重复，续读保证不卡住。
- 「开始」的时机：`connection.sessionId` 变化；连接状态离开 `ready` 之后回到 `ready`（server 重启后 restore 会重新裁窗口）。
- 轮次导航只列已渲染的轮次，随向上翻页增多。
- 向上翻页后重新分组：与新增内容相邻的 signal 组向前延展，组 id 取组内第一条，延展后的组按新组处理，默认收起。

### 2.5 worker 页的列表

| 读法 | 时机 | 处理 |
| --- | --- | --- |
| 尾页 | 打开一个 worker | 整页作为列表，记下 `before`、`after` |
| 向后，`from` 取 `after` | worker 运行中每秒一次，运行结束时一次 | 结果接在尾部，更新 `after`。没有新条目不触发渲染 |
| 向前，`before` | 列表顶部进入视口或点击 | 结果接在头部，更新 `before` |

- 列表只有一个数据源。截半回退、运行结束都不改变已有条目。
- 请求被拒（游标作废）时重新读尾页。

### 2.6 顶部加载与滚动锚定

- 列表顶部一行「加载更早的消息」，还有可加载的内容时出现。进入视口自动触发，也可以点击；请求在途时不重复触发；失败时这一行显示原因，再点一次重试。
- 向前插入内容后视口不动：插入前记下列表容器最前面 5 个子元素各自在内容坐标里的 `top`，提交后取其中第一个还在 DOM 里的元素，量出新的 `top`，差值加到 `scrollTop`。按「还在的元素」找而不只认第一个：边界上的 signal 组会重新成组，第一个子元素的节点会被换掉。
- 滚动容器设 `overflow-anchor: none`，锚定只由上面这段做一次。
- 加载行放在列表容器外面，不进被量的那 5 个子元素。
- 两页共用一个 hook。

## 3. 改动清单

### 3.1 protocol

- `types/conversation.ts:113` 的 `ConversationEntryEnvelope` 加 `seq?: number`。
- `rpc/protocol.ts`：`METHOD` 加 `CONVERSATION_PAGE: 'conversation_page'`（`:90` 之后）；`:91` 的 `WORKER_CONVERSATION` 注释改为按游标读磁盘。
- `types/conversation.ts`：`ConversationIndex`（`:421`）之后加 `ConversationPage`，即 `{ entries, before, after }`，两个游标是字符串、`before` 到头时为 null；在 `types/index.ts:39-49` 导出。
- `types/worker.ts:46-67`：`WorkerConversationPage` 改为继承 `ConversationPage`，加 `found: boolean`。

### 3.2 core

- `infra/state/conversation-envelope.ts`：盖 `seq`，已有的不覆盖。加 `nextSequenceAfter(entries)`：没有 `seq` 的记录按位次补算，返回下一个个序号。
- `infra/state/base-state.ts:63-80`：`append` 把序号交给 envelope。计数器是 state 对象上的字段。
- `services/agents/controller-state.ts:134`、`services/agents/worker-state.ts:112`：restore 读完全量后设置计数器。
- 新增 `infra/state/persistence/jsonl-page.ts`：`readJsonlPage(path, { before, limit })`、`readJsonlFrom(path, from)` 与预算常量，签发和校验游标，行为按 2.1、2.2。
- `services/agents/controller-state.ts`：`readFullConversation()`（`:99-102`）没有调用方，删掉，原位置加 `readConversationPage(opts)`，用 `this.jsonlFile.path` 调 `readJsonlPage`。
- `services/agents/controller-agent.ts:187-194`：加 `readConversationPage` 转调。
- `server/wayang-server.ts`：`CONVERSATION_GET_TURN`（`:217-227`）之后注册 `CONVERSATION_PAGE`；`WORKER_CONVERSATION`（`:232-250`）按 2.3 重写，去掉对 `readWorkerTranscript` 的引用（`:16`、`:243`）。
- `client/remote-supervisor.ts`：`controllerAgent`（`:66-73`）加 `readConversationPage`；`engine.readWorkerConversation`（`:49-53`、`:92-93`）的入参改为整个请求对象。
- 不动：`jsonl-file.ts`、`windowed-read.ts`、`conversation-index.ts`、`TurnView`。

### 3.3 desktop 通路

- `shared/ipc-contract.ts`：
  - `IPC` 加 `readConversationPage: 'wayang:readConversationPage'`（`:98` 之后）。
  - 新增 `ConversationPageRequest { before?, limit? }`；`ReadWorkerConversationRequest`（`:232-236`）改为 `{ workerId, taskId?, before?, from?, limit? }`。`before`、`from` 是字符串。
  - `IpcInvokeContract` 在 `:275` 之后加新通道一行；`IPC_ARG_VALIDATORS`（`:359-369`）改 worker 的入参校验，加新通道的。
- `main/session-service.ts:387-389`：worker 的请求对象整个转给 `engine.readWorkerConversation`。其后注册 `readConversationPage`，转给 `controllerAgent.readConversationPage`。
- `preload/index.ts:76-77` 之后加 `readConversationPage`；`renderer/shared/lib/wayang-api.ts:51-52` 同步。
- `main/__tests__/helpers/loopback-server.ts:89-92`：实现 `CONVERSATION_PAGE`，按新入参实现 `WORKER_CONVERSATION`。
- 不动：`renderer/shared/lib/store.ts`、`chat/workers/worker-panel.tsx`。

### 3.4 controller 页

- 新增 `chat/conversation-history.ts`：2.4 的状态与归约函数。纯函数，不依赖 React。
- 新增 `chat/use-conversation-history.ts`：订阅窗口切片与连接状态，把推送和两页的结果转成归约输入；提供 `entries`、`canLoadOlder`、`loadingOlder`、`loadOlder`、`error`。
- 新增 `chat/use-prepend-anchor.ts`：2.6 的锚定。
- `chat/chat-area.tsx`：`:90` 的切片读取换成 hook 的 `entries`，`:100-107` 的两个派生以它为源；列表容器（`:247`）上方放加载行；滚动容器（`:229`）加 `overflow-anchor: none`；接锚定。
- 状态挂在 `ChatArea` 上。离开聊天页时页面被卸载（`renderer/main-window/App.tsx:83-102`），滚动位置本来就不保留。

### 3.5 worker 页

- `chat/workers/use-worker-conversation.ts`：`WorkerConversationLoader`（`:36-96`）按 2.5 改成三种读，删 head 判定；`WorkerConversationState`（`:12-20`）加 `hasOlder`、`loadingOlder`；hook（`:98-131`）另外返回 `loadOlder`。
- `chat/workers/worker-conversation.tsx`：列表（`:140-149`）上方放加载行，接锚定。
- `chat/workers/worker-side-page.tsx:71`、`:161-168`：把新增的字段与方法传给会话组件。

### 3.6 测试

| 测试 | 内容 |
| --- | --- |
| `infra/state/__tests__/conversation-envelope.test.ts`、`base-state.test.ts` | 盖 `seq`，不覆盖已有的；写盘的条目带 `seq`；`nextSequenceAfter` 对没有 `seq` 的旧记录、新旧混合的序列 |
| `services/agents/__tests__/controller-state.test.ts`、`worker-state.test.ts` | restore 后新条目接着旧记录往下编；截半把数组裁空后序号不回退 |
| `infra/state/persistence/__tests__/jsonl-page.test.ts`（新建） | 尾页够数即停、不够时翻倍、到头返回 `before` 为 null；单行超过 64 KB 整行返回；1 MB 后不再加行；多字节字符跨块边界不出坏行；中间损坏行跳过且计入行数；末尾残段不返回；文件不存在与空文件；`readJsonlFrom` 的 `after` 不含残段；用返回的 `before` 连续读到头，条目序列与 `JSONLFileHelper.read()` 一致；定位对不上的游标被拒 |
| `services/agents/__tests__/controller-state.test.ts` | restore 窗口切片后 `readConversationPage` 仍能读到窗口之前的条目；`truncateHistory` 前后结果相同 |
| `server/__tests__/wayang-server-conversation.test.ts` | `conversation_page` 的参数校验；逐页读完整文件 |
| `server/__tests__/wayang-server-worker-conversation.test.ts` | worker 被跟踪时也从磁盘读；截半后条目数不减；`from` 只返回新增；`before` 与 `from` 同时给被拒；文件不存在时 `found` 为 false |
| `chat/__tests__/conversation-history.test.ts`（新建） | 首屏只留尾部 200 条；窗口不足 200 条时用尾页补足；截半后渲染结果逐条不变；向上翻页先展开窗口里的，再展开 `hidden` 里的，最后才请求；前一页全是已有条目时继续请求；磁盘页里已在列表的条目不重复加入；游标作废被拒后复位；换会话复位 |
| `chat/__tests__/use-prepend-anchor.test.tsx`（新建） | 第一个子元素被换掉时取下一个的位移；都在时取第一个；都不在时不动 |
| `chat/__tests__/chat-area.test.tsx` | 列表由归约结果拼出；加载行点击触发加载，在途时不重复 |
| `chat/workers/__tests__/use-worker-conversation.test.tsx`、`worker-side-page.test.tsx`、`chat/__tests__/chat-page.test.tsx` | 夹具按 `before`、`from` 改写，删 head 用例 |
| `chat/workers/__tests__/worker-conversation.test.tsx` | 顶部加载行 |
| `shared/__tests__/ipc-contract.test.ts`、`main/__tests__/session-service.test.ts` | 新通道的校验与转发；worker 的请求对象整个透传 |

门槛：core 与 desktop 各自跑 `pnpm exec vitest run`、`pnpm run lint`、`pnpm run build`；仓库根跑 `pnpm run lint`。

### 3.7 提交拆分

1. 条目序号：protocol 的字段，core 的盖章、计数器与两处 restore。
2. 读取模块、`worker_conversation` 改造、worker 页：protocol、core、desktop 通路、worker 页。入参变了，从 server 到 loader 一次改完。
3. `conversation_page` 与 controller 页：core 的处理器与转调、desktop 通路、controller 页。

## 4. 验收

issue #124 的四条：

| 验收点 | 对应 |
| --- | --- |
| 重启后 controller 页可见或分页可达压缩前的全部历史，内容与 `conversation.jsonl` 一致 | 2.4：窗口之前的部分从磁盘按页读；3.6 的 `controller-state` 与 `jsonl-page` 用例 |
| 运行中截半回退时 worker 页列表不缩短，结束前后无跳变 | 2.3：worker 页只读磁盘，磁盘不受截半影响；3.6 的 `wayang-server-worker-conversation` 用例 |
| 长会话首屏有分页或增量机制，不整文件一次性渲染 | controller 页首屏 200 条（2.4）；worker 页尾页 200 条（2.5）；向上翻页按页读 |
| 现有测试全绿，新增测试覆盖「restore 窗口场景下页面数据完整」与「截半回退不改变页面可见列表」 | 3.6：前一个场景落在 `controller-state` 用例，后一个落在 `conversation-history` 的截半用例与 `wayang-server-worker-conversation` 用例 |
