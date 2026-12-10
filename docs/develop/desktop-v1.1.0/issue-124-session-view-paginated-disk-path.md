# issue #124 现状调研与方案设计：桌面会话页独立数据通路（分页读取磁盘全量）

> 基线 main @ 7b4ae8a；只读调研，未改文件。已用 `gh issue view 124 --repo pgYou/wayang` 复核正文与「方案 A 基础设施缺口核查」评论，下文 file:line 均相对仓库根，标注「本次读码确认」的为本次逐一核对的行号。

## 1. 现状机制摘要

- UI 数据源与 LLM context 共用同一份内存 `conversation` 数组，因此继承了两个截断源（详见 issue #124「根因」）：
  - restore 窗口切片：`controller-state.ts:134-157`，`findLastIndex(isCompactMarker)` 后按 `clamp(window×25%, 4k, 20k)` 的 token 预算回退得 `cutIdx`，内存 = `allEntries.slice(cutIdx)`（本次读码确认）。
  - 截半回退：`truncateHistory` 直接 `state.set('conversation', slice(-keep))` 改写内存数组（`context-manager.ts:211-220`，本次读码确认），磁盘不动。
- 订阅推的是这份窗口数组：`wayang-server.ts:95-106` snapshot-then-subscribe，`STATE_EVENT` 的 `data` 即整个窗口值；前端 `store.ts:89-93` 整份替换（issue 引用）。
- worker 页内存优先：`WORKER_CONVERSATION` 先取 `engine.getWorkerConversationByWorkerId`，否则整读 transcript 后 `slice(offset)`（`wayang-server.ts:232-250`，本次读码确认）；前端 head 变化触发整份重读（`use-worker-conversation.ts:67-86`，issue 引用）。
- 磁盘侧本来就是全量：`JSONLFileHelper.read()` 整文件 `split('\n')`，撕裂行 catch-continue 跳过（`jsonl-file.ts:44-61`，本次读码确认）；`readFullConversation()` 零参数死代码（`controller-state.ts:99-102`）；唯一有界读是尾部锚定的 `readWorkerTranscriptWindow`（`windowed-read.ts:82-128`，`parseWindow` 在 47-69，本次读码确认）；turn 索引在 restore 时全量建、append 增量喂（`controller-state.ts:179`、`conversation-index.ts:111-168`），但不记物理行号。
- 结论：方向已定为「UI 单独通路、分页拉取磁盘全量」，与 issue 评论的缺口 a（索引记行号）+ b（区间读方法）完全对应，本文只做细化。

## 2. 方案设计

### 2.1 数据通路

#### 2.1.1 行号模型（先定语义，再谈实现）

- 采用 **0-based 物理行号**：按文件中的 `\n` 切分，空行、撕裂/损坏行都占行号。`totalLines` = 完整 `\n` 段数 +（末尾无换行且非空 ? 1 : 0）。
- **每条可解析条目携带 `{ line, entry }`**；撕裂行不产生条目但占行号——这就是「行号与条目序号错位」的根源，必须以物理行号为准，任何地方不得用 `entries` 数组下标当行号用。
- `read()` 跳过撕裂行（`jsonl-file.ts:54-55`）意味着 `entries.length <= totalLines`，且中间有坏行时两者从坏行之后整体错位。处理方式：
  - restore 不再用 `read()` 的纯条目数组，改用新方法 `readWithLineNumbers()` **一次顺序扫描同时产出条目与行号**，避免二次扫描与两套编号；
  - 索引侧 `ConversationIndexBuilder.onAppend(entry, line?)` 增加可选物理行号，内部维护 `entryLineById: Map<uuid, line>`，`getLineByEntryId(uuid)` 供跳转；`TurnView` 增加 `firstLine` / `lastLine`（取该 turn 所有条目行号的 min/max）。
  - **明确写出限制**：turn 的条目在文件中不保证连续（派发任务的 signal 会晚到并归属旧 turn），因此 `firstLine/lastLine` 只作「跳转锚点」，不得当作连续区间直接整段读取；按 turn 取正文仍需经 `entryIds → entryLineById` 逐条定位或按行分页后再按 uuid 过滤。
  - 实时追加：`JSONLFileHelper.append` 在 `appendFileSync` 后同步维护行数（`appendFileSync` 同步写，返回即落盘），`ControllerAgentState.append`（`controller-state.ts:92-97`）在 `super.append` 之后把新行号（append 前的 `lineCount`）连同 entry 喂给 `convIndex.onAppend`。行号来源唯一，不需持久化索引（`conversation-index.ts` 头注释「never persisted」，重启后 restore 全量重建即可，与 issue 评论一致）。
- 一致性兜底：helper 记录 `statSync` 的 size（必要时加 mtime），访问行索引前校验；不一致（外部写入、`clear()`）则丢弃 offsets 重建，`clear()` 同时重置 `lineCount`。

#### 2.1.2 `JSONLFileHelper` 区间读（issue 评论缺口 b）

- 内部维护 `lineOffsets: number[]`（每行起始字节偏移）+ `lineCount`：首次访问时按固定块（如 1 MB）顺序 `readSync` 扫描 `\n` 构建；之后 `append` O(1) 追加（`Buffer.byteLength(JSON.stringify(entry) + '\n')`）。行长度不定，**不能由条目序号推字节偏移**，必须依赖行偏移表或分块扫描（与 issue 评论 b 的结论一致）。
- 新增 `readLines(opts)`：
  - 入参二选一：`{ fromLine, toLine }`（正向区间，toLine 不含）或 `{ beforeLine, limit }`（反向取 beforeLine 之前、不含 beforeLine 的 limit 行；`beforeLine` 缺省 = `totalLines`，即尾部最新）。
  - 实现：`openSync` + `readSync(position, length)` 只读目标行的字节段，`\n` 切行后逐行 `JSON.parse`；**复用 `parseWindow` 的边界规则**——把 `windowed-read.ts:47-69` 的 `parseWindow` 抽到 infra/persistence 下的共享模块（如 `jsonl-lines.ts`），`windowed-read.ts` 改为 import，LLM 尾部窗口行为保持不变。因偏移精确落在行首，`fromLine > 0` 时不需要丢弃首半行；末行无 `\n` 且 parse 失败 → `incompleteTail`；中间 parse 失败 → 跳过并计入 `skippedLines`。
  - **双预算**：行数 `limit`（默认 200，clamp 1..1000）与字节预算（默认 1 MB，上限与 `MAX_TRANSCRIPT_WINDOW_BYTES` 的 2 MB 对齐），先到为准——单条 tool result 可能极大，纯行数分页会一页读爆内存。
  - 返回：`{ items: Array<{ line, entry }>, totalLines, oldestLine, hasMore, incompleteTail, skippedLines }`，items 恒按 line 升序（旧→新）。
- `read()` / `readFromEnd()` 保持原语义不动（其他调用方不受影响）；`readFullConversation()` 在 P1 顺手删除或改为转调 `readWithLineNumbers()`，避免继续留死代码被误用。

#### 2.1.3 新 RPC：`CONVERSATION_PAGE`（controller 会话）

- 参数：`{ beforeLine?: number, fromLine?: number, limit?: number }`。`fromLine` 给定 → 正向读 `[fromLine, min(fromLine+limit, totalLines))`；否则按 `beforeLine` 反向读。
- 返回：`{ items: [{ line, entry }], totalLines, oldestLine, hasMore, incompleteTail }`。文件不存在 → `totalLines: 0`、`items: []`，不报错。
- **只读磁盘**，完全不经过 `state.get('conversation')`，因此 restore 窗口切片与 `truncateHistory` 对它零影响；这是验收 1/2 的数据层保证。
- 订阅通知保留现有形态（`STATE_EVENT.data` 仍是窗口数组，兼容旧客户端），但桌面只把它当「有新增」信号，收到后用 `fromLine = lastLine + 1` 拉增量，**不再用 notify 的 data 整份替换**。P2+ 若要缩小推送体积，再评估把 notify 降为轻量 `{ appendedLines }`（需改 protocol，本方案不依赖它）。

#### 2.1.4 桌面 chat store 接入

- store 的 conversation 切片从「整份数组」改为分页模型：`{ items（按 line 有序）, oldestLine, lastLine, totalLines, hasMore, loadingOlder }`。
- 动作：
  - `fetchInitial(limit = N)`：`beforeLine = undefined` 取尾部 N 行（首屏只渲染最近历史）；
  - `fetchOlder()`：`beforeLine = oldestLine`，结果 **prepend**；
  - `fetchNewer()`：`fromLine = lastLine + 1`，结果 append（由订阅通知触发）。
- 合并规则：**以物理行号为唯一键去重**（uuid 仅作内容一致性校验）。行号键使 tail 拉取与 prepend 可交换、可并发重入，不会重复不会丢。

#### 2.1.5 worker 页

- worker transcript 是独立文件（`workerTranscriptPath`），没有常驻 state 对象，因此提供无状态的 `readWorkerTranscriptLines(sessionDir, workerId, { beforeLine, limit })`：内部用 `path + mtime + size` 作 key 的进程级小缓存（Map，LRU 上限约 8 个文件）存行偏移表，解析复用同一 `parseWindow`。现有 `readWorkerTranscriptWindow`（尾部窗口、服务 LLM 工具）保持不变。
- `WORKER_CONVERSATION` 扩展为双模式：新增 `beforeLine/limit` 行模式（返回带行号的 items + `totalLines/hasMore`）；保留现有 `offset` 模式兼容旧客户端。live 内存分支仅保留为「尚未落盘尾部的补齐」——`appendFileSync` 是同步写，正常情况磁盘已最新，实现时需确认 worker 写盘路径确实同步（见第 5 节待核实）。
- 前端 `use-worker-conversation.ts` 的 head-uuid 整份重读（67-86）改为：记录 `lastLine`，轮询/推送触发时 `fromLine = lastLine + 1` 增量拉取；向上翻页用 `beforeLine`。

### 2.2 渲染与状态

- **胶囊保留**：compact marker 是带 `compactMeta` 的 system 条目，`display.ts:136-137` 已映射 `compactMeta`，由 `system-row.tsx:20-44` 渲染为胶囊（issue 引用）；摘要条目是 `user` 类型的 `[Conversation Summary]`，按普通行渲染。分页后不做任何过滤或改写，「不重复不缺失」由 line 键去重保证，而不是靠前端识别 marker 补齐（即 issue 方案 D 不做）。
- **向上加载的滚动锚定（防跳动）**：prepend 前在 `useLayoutEffect` 记录容器 `scrollHeight`/`scrollTop`，DOM 提交后 `scrollTop += (newScrollHeight - oldScrollHeight)`；顶部放一行 loader（「加载更早的消息」），用 `IntersectionObserver` + `rootMargin` 提前触发；`loadingOlder` 做在途去重；CSS `overflow-anchor: auto` 作兜底。流式期间新条目只 append 在底部，与顶部 prepend 互不影响。
- 首屏策略：默认取最近 200 行且不超过 1 MB；P1 可先「拉尾部 + 自动续翻至 hasMore=false（设上限，如 2000 行）」保证重启即可见全量，P2 再改为纯滚动驱动。

### 2.3 与 #121 的接口约定

- 本方案只定「数据口」：`CONVERSATION_PAGE` 的 params/result 即 #121 把轮询改成推送后复用的拉取协议；#121 只替换**触发源**（每秒轮询 → subscribe notify / 专用变更通知），不改分页语义与数据形状。
- 约定：任何推送只承载「变化信号 + 最新 line」，正文一律走分页 RPC 拉取，避免 issue 方案 C「snapshot 推全量」的推送体积随历史增长问题；worker 页同理复用 `WORKER_CONVERSATION` 行模式。

## 3. 改动清单（文件级）

- `packages/core/src/infra/state/persistence/jsonl-file.ts`：新增行偏移索引（`lineOffsets`/`lineCount`，lazy 构建 + append O(1) 维护 + clear 重置 + size/mtime 校验重建）；新增 `readWithLineNumbers()` 与 `readLines({fromLine,toLine} | {beforeLine,limit})`（`openSync`/`readSync` 定位读、双预算、撕裂行跳过计数）；`read()`/`readFromEnd()` 原语义不动。
- 新增 `packages/core/src/infra/state/persistence/jsonl-lines.ts`（命名可调）：从 `windowed-read.ts:47-69` 抽出的 `parseWindow` 及行扫描/切分公用逻辑，供 infra 与 worker-transcript 双方复用（避免 infra 反向依赖 services）。
- `packages/core/src/services/worker-transcript/windowed-read.ts`：改为 import 共享 `parseWindow`；新增 `readWorkerTranscriptLines(sessionDir, workerId, { beforeLine, limit })` + 行偏移缓存；`readWorkerTranscriptWindow` 行为不变。
- `packages/core/src/services/conversation/conversation-index.ts`：`onAppend(entry, line?)`（可选参兼容旧调用与测试）；新增 `entryLineById`、`getLineByEntryId`；`TurnView` 填充 `firstLine/lastLine`；构造函数支持带行号输入。
- `packages/protocol`（`TurnView` 定义处，conversation 类型）：新增可选 `firstLine?: number` / `lastLine?: number`，注释写明「跳转锚点，非连续区间」。
- `packages/core/src/services/agents/controller-state.ts`：`restore` 第 134 行改用 `readWithLineNumbers()`，第 179 行建索引时带行号；`append` 覆写（92-97）在 `super.append` 后把行号喂给 `convIndex.onAppend`；第 157 行窗口切片逻辑**保持不动**（LLM 语义不变）；`readFullConversation()` 删除或转调新口。
- `packages/core/src/server/wayang-server.ts`：注册 `CONVERSATION_PAGE`（磁盘行读、返回 `totalLines/hasMore`）；`WORKER_CONVERSATION`（232-250）增加 `beforeLine/limit` 行模式并保留 offset 模式；`SUBSCRIBE`（95-106）不动。
- RPC 方法常量与参数校验定义处（与 `CONVERSATION_LIST_TURNS` 同一注册体系，本次仅核对到 `wayang-server.ts:207` 的注册点，常量文件待定位）：新增 `CONVERSATION_PAGE` 方法名与入参校验（`beforeLine/fromLine/limit` 范围 clamp）。
- `apps/desktop/src/shared/ipc-contract.ts`：新增 `ConversationPageParams` / `ConversationPageResult` 类型（items 带 line）；conversation 快照类型保留，注释标明「仅作变更信号」。
- `apps/desktop/src/renderer/shared/lib/store.ts`：conversation 切片（89-93 的整份替换）改为按 line 合并的分页模型；新增 `fetchInitial/fetchOlder/fetchNewer`；notify 处理改为触发 `fetchNewer`。
- `apps/desktop/src/renderer/main-window/pages/chat/chat-area.tsx`：数据源改分页 store（88-100）；顶部 loader + `IntersectionObserver`；prepend 滚动锚定（delta 计算抽纯函数便于单测）。
- `apps/desktop/src/renderer/main-window/pages/chat/workers/use-worker-conversation.ts`：head-uuid 整份重读（67-86）改为 `lastLine` 增量拉取 + `beforeLine` 向上分页。

## 4. 分期建议

- **P1（最小可用，解决截断）**：core 行号模型 + `readLines` + `CONVERSATION_PAGE` + 桌面 store 按 line 合并；首屏拉尾部并自动续翻（设上限）保证重启后全量可见；notify 降级为信号。worker 页暂不动。验收 1、3（分页机制存在）在此期达成。
- **P2**：向上滚动分页 + loader + 滚动锚定；首屏行数/字节预算调优；纯滚动驱动替代自动续翻。
- **P3**：worker transcript 行模式 + `use-worker-conversation` 增量化；#121 推送改造复用同一分页 RPC。验收 2 在此期完全关闭（若 P1 后 worker 页仍走旧口，需在 issue 里注明）。

## 5. 风险与边界

1. **撕裂行行号错位**（最高优先）：行号一律取物理扫描结果，条目序号绝不充当行号；restore 用同一遍扫描产出条目+行号；append 行号由 helper 分配；中间坏行占号不出条目（`skippedLines` 可观测）；外部写入/clear 用 size/mtime 校验触发重建。必须有用例覆盖「中间撕裂行 + 撕裂尾行 + 空文件 + 跨页边界」。
2. **长会话首屏行数选择**：行数与字节双预算（默认 200 行 / 1 MB，上限 1000 行 / 2 MB），防单条超大 tool result 撑爆一页；首屏 N 做成常量便于调优。
3. **流式期间 head 变化与 prepend 并发**：磁盘只追加，`totalLines` 单调递增，line 键稳定；tail 拉取（append 底部）与 prepend（顶部）互不冲突且可交换；在途请求用「区间集合 + loadingOlder/loadingNewer 标志」去重；compact/truncate 只改内存不改磁盘，不影响已翻页内容；clear 是唯一会让行号归零的操作，靠版本校验兜底。
4. **测试策略（受影响面）**：core 现有 `jsonl-file`、`windowed-read`、`controller-state` restore、`conversation-index`、`wayang-server` RPC 测试需跑齐；desktop 现有 `store`、`chat-area`、`worker-conversation`（`workers/__tests__/worker-conversation.test.tsx`）、`display` 测试需回归。新增：`readLines` 撕裂/边界用例；restore 窗口场景下 `CONVERSATION_PAGE` 全量与 `jsonlFile.read()` 按 uuid 序列一致的用例；`truncateHistory` 前后 page 结果不变；RPC 入参校验；store prepend/append 按 line 去重；滚动锚定 delta 纯函数单测（jsdom 无真实布局，锚定算法必须抽成可测纯函数）；worker 增量拉取用例。
5. **其他边界**：`readFullConversation()` 死代码的去留（建议删除防误用）；desktop 单进程写文件，多进程竞争风险低但保留 size 校验；`CONVERSATION_LIST_TURNS` 的 offset/limit 分页语义不变，本方案不改动它。

## 6. 验收映射（对照 issue #124 验收标准）

1. **重启后 controller 页可见压缩前全部历史，内容与 `conversation.jsonl` 一致** → P1：页面数据源改为 `CONVERSATION_PAGE` 直读磁盘行，与 restore 窗口（`controller-state.ts:157`）彻底解耦。验证：构造含 compact marker 的长会话 → 重启触发窗口切片 → 翻页收集的 items 与 `jsonlFile.read()` 逐条一致；UI 全部可见。
2. **运行中截半回退时 worker 页列表不缩短、结束前后无跳变** → P3（P1 可先让 worker 页继续走旧口并在 issue 注明）：worker 页改磁盘行模式，`truncateHistory` 只改内存数组；验证：run 中触发 truncate，page 的 items 数与 `lastLine` 不变；结束后同一数据源，无整份替换跳变。
3. **长会话首屏有分页/增量机制，不整文件一次性渲染** → P1 行数+字节双预算分页、P2 滚动驱动；验证：1000+ 条会话首屏仅渲染 N 条，DOM 节点有界，向上滚动可达全部历史。
4. **现有测试全绿；新增测试覆盖「restore 窗口场景下页面数据完整性」与「截半回退不改变页面可见列表」** → 见 5.4；两个指定场景分别落 core（restore 后 page 全量一致）与 desktop（truncate 前后列表不变）测试。

## 附：复核证据与待核实项

本次读码确认：`jsonl-file.ts:39-42/44-61/63-71`、`windowed-read.ts:8/47-69/82-128`、`controller-state.ts:92-97/99-102/134-157/176-180`、`context-manager.ts:211-220`、`wayang-server.ts:95-106/207-227/232-250`、`conversation-index.ts:111-177`。经 issue 引用未逐行复核：`store.ts:89-93`、`chat-area.tsx:88-100`、`system-row.tsx:20-44`、`display.ts:136-137`（本次 search 确认 compactMeta 映射存在）、`use-worker-conversation.ts:67-86`。

待实现时核实：(a) worker 写盘是否全程 `appendFileSync` 同步（决定 live 内存分支是否还需补尾）；(b) RPC `METHOD` 常量与入参校验的具体文件位置；(c) `ipc-contract.ts` conversation 快照类型的精确行；(d) #121 正文（本次仅按任务给定的接口定位设计）。
