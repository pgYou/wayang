# #174 通用侧边页与 Worker 生命周期设计评审稿

依据主仓 `9374789`，对照 Draft #203 的 `e4f0099`。本稿仅供讨论，未实施。之前的草稿按任务列历史，不能作为下文的验收依据。以下路径相对仓库根，桌面端路径以 `apps/desktop/src/` 为起点。

## 1. 要解决的核心问题

同一 Worker 连续执行 A、B 两个任务，A 完成后 idle，随后执行 B，B 完成后再次 idle，最后由 Controller 释放。期待结果如下。

| 时点 | 活跃中 | 已结束 | 详情 |
|---|---|---|---|
| A 执行中 | 一行 A | 空 | 可取消 A |
| A 完成待命 | 一行 A，空闲 | 空 | A 已完成，无取消 |
| B 开始 | 原行标题更新为 B | 空 | 默认跟随 B，仍可查看 A |
| B 完成待命 | 一行 B，空闲 | 空 | 两个任务都已完成 |
| 手动释放 | 空 | 一行 B，手动释放 | 同一页签、两个结果、同一份会话 |

由此得到三个独立身份。Worker 决定列表行、页签与生命周期，Task 决定任务详情和操作目标，Conversation 保留跨阶段上下文。切任务不切会话。任务标题沿用现有 dispatch 逻辑，不引入 Worker 名称。

## 2. 主仓核查与技术取舍

| 现有代码 | 已核实的行为 | 对设计的影响 |
|---|---|---|
| [worker-dispatch.ts](../../../packages/core/src/services/task-execute-engine/worker-dispatch.ts) | 调度先生成 ID、移动任务、加入 activeWorkers，再构造实例。复用直接追加 running，更新 taskId、标题、startedAt | 不能只在首次 spawn 记录任务，不能把当前阶段开始时间当作实例创建时间 |
| [worker-tracking.ts](../../../packages/core/src/services/task-execute-engine/worker-tracking.ts) | idle 仍占并发槽。手动释放和超时都会发 system cancelled。removed 延迟清理时只带 ID | 信号或 removed hook 无法可靠还原结束原因。应由引擎在分支决策点写入 |
| [task-lifecycle.ts](../../../packages/core/src/services/task-execute-engine/task-lifecycle.ts) | 运行中取消先入任务历史，后续回调消费取消标志。排队取消也入历史。恢复时遗留 running 会变 failed | 任务结束与 Worker 释放分开处理，排队取消不创建 Worker |
| [engine-base.ts](../../../packages/core/src/services/task-execute-engine/engine-base.ts) | activeWorkers 存 RuntimeState，仅 tasks.* 走 TaskPoolState | 保留 CLI 和调度依赖的活跃接口。独立持久化生命周期 |
| [base-state.ts](../../../packages/core/src/infra/state/base-state.ts) | set 先写后通知，写失败恢复旧引用。替换父路径会通知全部下级 | 任务和 Worker 同次提交，但避免每次改动都广播整份历史 |
| [server-process-host.ts](../../../apps/desktop/src/main/server-process-host.ts) | 固定切片初始化、重连重订阅。Worker 会话按需订阅、引用计数、另取尾页 | 新增轻量变更通知，避免每个 Worker 一份常驻订阅 |
| [session-lazy.ts](../../../apps/desktop/src/renderer/shared/lib/session-lazy.ts) | 新会话先清本地切片，不变更连接。首条输入才创建和 rehydrate | sessionId 既不能独自识别新空白视图，也不能决定是否清掉刚打开的列表 |

## 3. 持久化与数据归属

**建议独立的 WorkerRecord，和任务共用一次快照提交。** 在 [TasksSnapshot](../../../packages/core/src/infra/persistence/persistence-manager.ts) 增加可选的 workerIndex，含版本和记录数组。内存建 Map。继续通过 [TaskPoolState](../../../packages/core/src/services/task/task-pool-state.ts) 和现有 PersistenceManager 写 tasks.json。文件格式是建议，独立模型是已确认需求。

~~~ts
type EndReason = 'completed' | 'failed' | 'cancelled' | 'disposed'
  | 'idle_timeout' | 'shutdown' | 'interrupted' | 'unknown';

type WorkerRecord = {
  workerId: string;
  workerType: string;       // 配置键，显示标签与其区分
  emoji?: string;
  transcriptId?: string;   // 旧会话的目录 ID 可能不同
  createdAt?: number;      // 旧数据可未知
  latestTaskId: string;
} & (
  | { phase: 'running'; stopRequested?: 'cancelled' | 'disposed' | 'shutdown' }
  | { phase: 'idle'; idleSince: number }
  | { phase: 'ended'; endedAt?: number; reason: EndReason;
      evidence: 'recorded' | 'recovered' | 'legacy' }
);
~~~

- 会话目录天然隔离 Worker ID。任务外键沿用 TaskDetail.workerSessionId。按任务桶建 workerId → 有序 taskId[] 的内存索引，维护反向映射，不重复持久化结果、错误、进度、会话或整份 taskIds。旧数据同时间戳按桶内顺序再按 ID 稳定排序。新记录 latestTaskId 由派发写入。
- 新实例保留引擎 ID 和实际 transcriptId，复用不改 createdAt。UI 标题和已运行时长跟最近阶段，历史列表按释放时间排序。Worker 结束原因与最后任务结果可并列展示。
- 不按目录扫描建历史。空会话、构造失败和旧 ID 均会使目录与 Worker 非一一对应。单独 workers.json 更易独立读取，但任务与 Worker 跨两个原子替换文件会有不一致窗口。日志回放还需幂等、压缩与版本管理，目前无必要。
- 代价是 tasks.json 原本整份同步写入，增加记录后写放大。只在生命周期边界持久化，进度、流式消息及计时不触发。以合并原来多次任务桶写入抵消部分开销，实施时实测。若大历史写入明显拖慢调度，再评估独立存储及恢复协议。
- [JsonMutableObject](../../../packages/core/src/infra/persistence/json-mutable-object.ts) 已用临时文件、fsync 和 rename 原子替换单个快照。它不保证多次写、外部进程和会话 JSONL 具有事务性。对话可能尚未写出，详情必须允许缺记录。

### 提交边界

现有 moveToHistory 先移除 running 再 append history，不能简单再追加第三次落盘。建议在 TaskPoolState 内提供一次提交的转换方法，旧值不可变，计算新桶和 workerIndex，单次持久化成功后才发布新状态、更新派生索引、发出变化。可沿用 set('tasks', next)，通过订阅包装按子桶引用跳过未变项，核对既有事件类型与订阅者。若写失败，不推进运行时投影、不发布成功事件、不继续派工。不能让持久化异常经现有 Promise.catch 再被当成 Worker 执行失败。外部 abort 等不可逆动作先记录请求，再执行。终态提交失败时保留待收尾状态并报告错误，恢复时对账。

### 生命周期写入点

| 入口 | Worker 处理 | Task 处理 |
|---|---|---|
| scheduleNext / spawnWorker | 分配 ID 时登记 running；构造失败归 failed，标注启动失败，无对话也可查 | pending → running 并绑定 ID，失败时正常写错误 |
| assignToExistingWorker | 校验通过才把同一 idle 改为 running，取消旧计时，更新 latestTaskId | 直接追加新阶段到 running，保留旧任务和 transcriptId |
| handleDone 成功 | 多阶段进入 idle，普通阶段结束为 completed | 当前任务 completed |
| 非成功结果、抛错 | 无停止请求时 failed，多阶段也结束 | 按现有逻辑 failed |
| cancel(taskId) | pending 无记录；running 写停止请求，仍在活跃中显示停止中，回调确认释放后 ended/cancelled | 原语义保留，取消动作不重复执行 |
| abortByWorkerId | idle 手动释放为 disposed；running 记录明确释放请求，收尾后 disposed | 保留已有任务结算，不能反推 Worker 原因 |
| disposeIdleWorker | 计时器到期为 idle_timeout，手动为 disposed | 不改已完成结果 |
| Supervisor.shutdown → abortAll | 批量记录 shutdown，覆盖所有尚未结束的 running、idle，已接受的取消意图优先 | 沿用运行任务取消，idle 已完成任务不改 |
| restore | 持久化仍活跃且本次进程无实例的归为 interrupted；已有明确停止意图优先保留，标记 recovered | 现有遗留 running 失败恢复照旧 |

所有终止走同一引擎方法，校验 workerId、当前 taskId、当前阶段与结束标志。先接受的停止意图优先，已结束不可覆盖。过期 idle 回调还要核对本次 idle 的代次，避免复用后又进入 idle 被旧计时器清掉。关闭期间禁止延迟回调重新调度。worker:removed 保持会话收尾通知职责，不承载业务写入。

## 4. 旧会话与恢复

1. 读快照后、原 recoverCrashedTasks 改写前保存遗留 running 身份。新格式先校验版本、唯一性、关联字段与合法 ID。未识别的版本不能按空索引覆盖。旧索引缺项按任务补齐，已记录的真实结束原因优先。
2. 第一遍从有 workerSessionId 的任务建立 transcriptId 别名。第二遍按 engine ID 分组，仅有 transcriptId 时优先走唯一别名，否则用合法的 transcriptId 作为兼容 ID。两者皆无的任务只保留在任务记录。冲突别名不猜测合并，不用标题、目录时间或相同类型关联。
3. 旧任务可确认最后阶段结果，通常不能证明 Worker 终止原因。展示“已结束 · 原因未记录”，另列最后任务状态。缺结束时间按最近任务时间排序并标“最后任务时间”。恢复检测时间不冒充释放时间。旧的多阶段完成任务不能恢复为可操作 idle。
4. 仅查看旧会话不触发批量改盘。除现有崩溃恢复等必要写入外，下次正常提交带上补齐结果。重复恢复按 ID 幂等。旧版写回后也要检查新增任务和索引不一致，优先保留可验证事实。无任务关系的孤立文件不自动展示。
5. [resolveWorkerConversation](../../../packages/core/src/services/task-execute-engine/worker-tracking.ts) 现有顺序是活实例、已注册对象、任务中的实例 ID。建议在任务兜底前加入正式记录的 transcriptId，始终用已有 isValidWorkerId 校验。未知 Worker、已知但空、历史文件缺失、磁盘读取失败分开处理。当前 found 仅表示解析到列表，文件不存在也可能得到空页。若 UI 需要区分空和丢失，必须增加服务端可用性信息，否则统一提示“暂无可读取的会话记录”。

## 5. 查询、推送与性能

保留 engine.activeWorkers 与 tasks.pending/running/history 的现有契约。CLI、Controller 工具和状态栏继续使用它们。建议新增以下窄接口，命名待实现时核对。

| 接口 | 内容与用途 |
|---|---|
| engine.workerHistoryRevision | 普通可订阅标量。历史提交后递增，恢复或重连时重新取基线。面板隐藏不拉历史 |
| list_ended_workers | 参数为 limit、cursor、reason、order，建议默认 50、上限 100。返回精简行、revision、nextCursor。只列 ended |
| get_worker_record | workerId 取单个记录和有序 taskIds。详情直接打开、激活或 Worker 退出时取，不依赖历史页是否加载 |
| list_read / list_locate | 已有接口。按 Worker 读取会话尾页和更早内容，只在需要恢复锚点时考虑 locate |

查询使用排序时间与 workerId 共同构造不透明游标，同时间结果稳定；游标绑定会话、筛选与顺序，校验不符返回明确错误。新终态插入后，列表在顶部刷新首屏，在中部保留当前阅读位置并提示有新记录。重新加载不得拼接失效游标，按 ID 去重。活跃与历史通知可能分两次到达，过渡时活跃优先，同一 ID 不在两个分段同时出现。详情失去 active 行先保留页签、显示正在更新，再查最终记录，禁止回落到其他 Worker。

按 [protocol.ts](../../../packages/protocol/src/rpc/protocol.ts) 增加方法和类型，在 [session-routes.ts](../../../packages/core/src/server/session-routes.ts) 注册并校验，EngineBase 增加 revision 的 getSnapshot/subscribe。桌面端补 [ipc-contract.ts](../../../apps/desktop/src/shared/ipc-contract.ts) 的切片和参数校验，经 ServerProcessHost、SessionService、preload、wayang-api、renderer 查询缓存逐层传递。复用当前 session 绑定，不允许客户端传目录。列表缓存放数据层，UI store 仅存选择、排序、筛选等用户意图。

历史接口只减少新增传输。现有 tasks.history 仍是全量快照，首期复用它按 taskId 取结果，不再传一遍任务正文。若后续取消全量订阅，须先盘点 useTasks、useAllTasks、状态栏等消费者，再补按任务读取。也可先用一个全量精简切片减少 RPC 开发量，但每次结束会重复发送历史，长会话不推荐。

### 体积验证与边界

用 Node 对合成记录做 UTF-8 JSON 序列化。每条含 workerId、workerType、emoji、createdAt、latestTaskId、phase、endedAt、reason，ID 由固定前缀和递增序号组成。未计标题、协议封装、证据字段、结果和实际磁盘延迟。

| 记录数 | 紧凑 JSON 字节 | 两空格缩进字节 |
|---:|---:|---:|
| 100 | 19,381 | 24,782 |
| 1,000 | 195,781 | 249,782 |
| 10,000 | 1,977,781 | 2,517,782 |

前 50 条紧凑 JSON 为 9,681 字节。若每次终止都推全量，累计字节随记录数平方增长。此处是体积估算，不能证明端到端延迟。实施时用相同数据规模对比快照写入、恢复时间、IPC 字节、首屏渲染与多次切换后的堆占用。实际磁盘与进程验证放 e2e，单测用内存持久化与假时间。

## 6. 窗口、会话视图和页签

**状态分层。** 窗口持有 SideLayout，记录 open 和 preferredWidth。当前会话视图持有 SideTabs，记录有序页面描述、selectedKey 和各页轻量状态。Home 是 selectedKey 为空时的兜底，永不入页签。注册表放窗口组合层，通用容器不导入 chat 业务模块。每种页面声明身份键、标题图标、可选 Home 入口、是否依赖真实会话、渲染组件与初始状态。仅存可序列化参数，不在 MobX 中存 React 节点、服务端对象或 DOM。

| 页面 | 身份键 | Home 入口 | 视图状态 |
|---|---|---|---|
| Worker 列表 | workers | 有，按参考图展示“打开”标题、图标、说明和按钮 | 分段、筛选、排序、每段列表锚点 |
| Worker 详情 | worker 加 workerId | 无 | 跟随最近任务或指定 taskId、展开状态、阅读意图 |

### 会话切换

- 统一在 App / SessionViewStore 处理视图身份。现有 pending-outbox 已有本地视图转真实会话的先例，建议提取共用身份事件，避免在 ChatPage、SessionMenu 和连接订阅各自重置。保留原草稿、待发消息语义。
- 新建空白视图立即递增 viewEpoch，清空页签，保留开合与宽度。此时列表可打开，两个分段为空，不发查询、不建会话。旧连接尚在时，屏蔽其 Worker 切片、计数和迟到结果。只清一次 resetSlices 不足以隔离后续推送。
- 首次提交前标记本次创建的来源视图。新 sessionId 的 ready 可能早于 newSession 返回。按激活请求和视图代次关联，待确认身份后绑定、重新拉快照，保留本地页签。创建失败继续空白视图；创建成功但 rehydrate 失败重试同步，不重复创建。
- 切换历史会话成功才清页签，验证失败且原会话仍在则保留。原实例已释放又恢复失败时禁用旧操作并展示重试。同 ID 重连保留 UI，递增连接代次，重建订阅、查询和游标。明确切换与普通 undefined 过渡分开处理。
- 给查询、订阅及分页附加当前 viewEpoch、连接代次和请求标识。主进程检查连接与 store，renderer 应用前复核身份和页签。关闭旧页的清理不得取消新页订阅。新会话挂起期间及切换过程中不把旧请求的结果回填进新缓存。

### 重连和操作的具体约束

- 当前 [useWorkerConversation](../../../apps/desktop/src/renderer/main-window/pages/chat/use-conversation-stream.ts) 的 effect 依赖 workerId、sessionId，主进程 activate 则会更换 RemoteStateStore 并清理旧订阅。建议由主进程在成功绑定新 store 时分配 connectionEpoch，随 ready 和快照传递。即使 sessionId 相同也按新代次重订阅。引用计数使用代次与 workerId 组合键，解绑携带原代次；旧代次的请求不得扣减新计数。快照沿用 getSnapshotSlices 的 revision 检查，历史分页额外检查查询条件和请求序号。
- 当前 [WorkerSidePage](../../../apps/desktop/src/renderer/main-window/pages/chat/workers/worker-side-page.tsx) 通过 active 是否存在判断 running，idle 也可能进入运行态 UI。重构时分别计算 isAlive、isExecuting、selectedTaskId。仅当连接就绪、当前视图已绑定、Worker 正在执行、选中 ID 等于 active.taskId、任务仍 running 且无停止请求时才展示取消。点击时锁定渲染的 taskId 并再次校验，不能在异步回调里改取下一阶段 ID。沿用 [SessionService](../../../apps/desktop/src/main/session-service.ts) 的按任务取消语义，切换期间禁用并校验请求所属会话。任务已结束时刷新状态，不改为取消整个 Worker。
- 回归用例应让重连前后使用同一个 workerId，先建立新订阅，再延迟送达旧代次的解绑和上一页结果。检查新订阅仍有效、旧消息未写入。另一个用例在 A 的取消按钮按下后模拟 B 接管，验证从未向 B 发送取消。

### 交互及资源管理

- Header 右端开关在收起时紧跟会话菜单及竖线，展开时在页签行右端。Home 保留页签行。加号取消选择，已有页签保留。选择已有页签不重复创建。关闭选中项优先左邻，其次右邻，最后回 Home；关闭非选中项不抢焦点。
- 标签可横滚，激活项滚入可见区域，加号与开关固定。参考现有 model-reasoning-fields.tsx 的原生拖放，以稳定 key 排序，处理拖出取消、边缘滚动、禁止外部文件落入。拖动手柄与按钮设 no-drag，沿用 RevealColumn 的 data-settled 保护 Electron 窗口拖动区。
- 右键作用于点中的标签，提供关闭、关闭其他、关闭全部、左移、右移。关闭其他保留并选中目标。安装的是 Radix DropdownMenu，支持受控开关、键盘菜单，默认锚定触发器。可先用现有菜单锚定页签内的操作按钮，右键和 Shift+F10 同入口。若要求精确跟随指针，再评估专用 ContextMenu。菜单优先消费 Esc，普通面板 Esc 返回输入区，避开输入法合成与弹窗。方向键移动焦点，Enter 或空格激活，避免键盘掠过时反复加载会话。
- 指示器点击进入活跃中，Home 和页签入口恢复上次分段。活跃列表含 idle，建议计数文案同步改为“活跃中”。已结束按原因筛选、时间排序。Worker 退出不抢分段、焦点或阅读位置。列表正在显示时建议不重复弹出预览。
- 详情默认跟随最近任务。用户选旧任务后保持选择，新任务以提示引导返回最近。查看 A 时 B 正在执行，禁止对 A 发取消，也不能无提示地取消 B。仅当前正在执行且选中的任务提供取消，idle 隐藏取消与加载动画。详情顶部切换任务不改变下方会话身份。
- 仅挂载当前内容，收起动画结束卸载。运行中的详情沿用 subscribeWorkerConversation 和结束尾页；已结束可直接 readList，避免向已不存在的实例发 live subscribe。首屏请求 200 条，按实际游标向前翻。实时切终态不能丢最后一页，收尾后再读取作校准。错误、缺记录、无消息可独立于任务卡展示。
- 列表保存首个可见 ID 和偏移，项消失时回退近邻。会话底部跟随者返回后继续跟随；上翻者仅在已加载窗口还有对应 UUID 时恢复。当前 [locate](../../../packages/core/src/infra/persistence/jsonl-append-only-list.ts) 会逐条查找，且现有 Worker UI 仅向前补页，不为恢复位置自动扫描超长记录。锚点丢失时回到最新并提示。关闭页签清理其状态和无人使用的会话缓存，防止 WayangStore 持续累积全文。
- 主窗口最窄 720px，原侧边页最小 320px 与对话区 420px 合计超过下限。建议优先保证对话区 420px，在 720–739px 窗口允许侧边页缩至 300–319px。实际宽度随 resize 重算，不覆盖偏好；双击复位 400px，最大 680px。跨重启保存宽度为可选增强，开合仅窗口内保留。

## 7. 与草稿的差异及验收

保留草稿中的容器开合、Home 外观、拖宽、指示器入口和 Worker 会话渲染。替换按任务铺历史、两个分组同时展示、临时组件状态，以及仅依据 sessionId 清空页签的逻辑。补齐分段、任务选择器、拖排和菜单。无需重写 Controller 或改变 CLI 行为。

| 验证层 | 必测场景 |
|---|---|
| Core | 多阶段运行 → idle → 复用 → 释放只留一条，失败、取消、超时、手动、关机、构造失败，旧回调与取消竞争，写失败不发布 |
| 恢复 | 旧双 ID、只有单 ID、缺记录、别名冲突、重复恢复、崩溃遗留 running/idle、未知版本，旧快照只读打开不改盘 |
| 协议与主进程 | 相同时间翻页不丢不重、筛选失效游标、结束通知先后两种顺序、切换中返回旧页、重连、会话收尾后不轮询 |
| Renderer | 空白页打开列表零请求、首次激活保留页签、切历史成功与失败、返回分段、查看旧任务不误取消、后台页签零活跃会话订阅 |
| Electron | 最小宽度、右端新旧开关、窗口拖动与页签拖排、菜单与键盘、长标题、缩放、快速收展、减少动画、多次切换后内存 |

**工作区验收记录：**

- `CI=1 pnpm test`：4,699 通过，7 跳过，含桌面 1,047 条。新增同一会话重连用例：保留 Worker ID，使用新连接代次重新订阅，按旧代次解绑，并忽略迟到的旧首屏。
- `pnpm run lint`、`pnpm --filter @wayang-ai/desktop run build`、`git diff --check` 通过。lint 有 5 条不在本次修改文件中的既有警告。
- 使用隔离配置在真实 Electron 中以 720 px 视口点击通过：展开、从 Home 打开 Worker 列表、活跃与已结束分段、已结束空态、Home 和页签互切、收起并重新展开后保留分段。未连接模型，未使用真实会话。
- 在同一台 Mac 上以合成任务和一对一 Worker 记录做本地基准，各项取 11 次的中位数。写入使用实际的临时文件、fsync 与原子 rename；恢复包含读取及内存索引重建。首屏只测后端查询和响应字节，不等于 Renderer 耗时或 IPC 传输延迟。

| 历史记录数 | 快照字节 | 写入 ms | 恢复 ms | 首 50 条查询 ms | 首 50 条 JSON 字节 |
|---:|---:|---:|---:|---:|---:|
| 100 | 69,559 | 5.23 | 0.42 | 0.13 | 10,957 |
| 1,000 | 700,459 | 8.06 | 3.93 | 0.93 | 11,059 |
| 10,000 | 7,063,459 | 37.29 | 53.83 | 17.77 | 11,160 |

**仍待实测**：真实长会话的首屏渲染、反复切换后的堆占用，以及 Electron 下多页签拖排、菜单与焦点。**建议接受的降级**：旧会话无法证明的终止原因显示未知；不跨未加载页强求恢复精确滚动位置。两者不妨碍浏览已保存的任务与会话。
