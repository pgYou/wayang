# #145 Server 分阶段启动与多 Server 连接设计

[Issue #145](https://github.com/pgYou/wayang/issues/145) · Desktop 1.2.0 · 方案待复核 · 评审基线 `c4b275e`

## 1. 从一个客户端同时连接两台 Server 出发

桌面端启动本地 Server A，随后连到已运行的远端 Server B。两台机器上都有会话 `s1`。用户在 B 发了一条消息，切回 A 后 B 断线。此时 A 应照常接收输入，B 的待发消息应留在 B。重新连接 B 时，客户端要能查到 B 当前有哪些能力、会话是否还在，并恢复对应的订阅。退出桌面时，客户端可以停止自己托管的 A，B 上的任务继续运行。

这个场景决定了三条设计约束。

1. **连接可以晚于 Server 建立。** 客户端通过握手获取当前状态，通知负责传递后续变化。
2. **Server 和会话分别就绪。** 配置和工作区已可用时，就可以查询 Skills。发送消息还需要目标会话完成恢复。
3. **每条连接有自己的上下文。** 请求、订阅、错误、重试和缓存从发起到结束都属于确定的目标。当前选中的标签页只决定用户正在看哪里。

### 目标结构

```mermaid
flowchart TB
  UI[Desktop 客户端] --> Manager[连接管理器]
  Manager --> A[连接 A · 独立 RPC 与订阅]
  Manager --> B[连接 B · 独立 RPC 与订阅]
  Owner[本地进程管理] -.启动和回收.-> Local[本地 Server A]
  A <-->|MessagePort| Local
  B <-->|经过认证的远端通道| Remote[远端 Server B]
  Local --> WA[工作区 A · Skills]
  Remote --> WB[工作区 B · Skills]
  WA --> SA[会话 s1 · Supervisor A]
  WB --> SB[会话 s1 · Supervisor B]
  WB --> SC[会话 s2 · Supervisor C]
```

### 本期交付与后续演进

| 迭代 | 交付 | 可验证的边界 |
|---|---|---|
| **1.2.0 · #145** | 本地托管进程、单连接、单工作区、自动启动一个会话。引入握手、阶段门槛、结构化失败和 `list_skills`。把连接逻辑从进程控制中提取出来 | 用两组独立的内存连接验证同名会话隔离，用已就绪实例验证晚连接。桌面、CLI 仍各自启动一个本地进程 |
| 后续 · 常驻 Server | 支持停在配置就绪阶段、独立创建和停止会话、会话失败后重新选择 | 关闭一个会话后仍可查询 Skills 和会话索引 |
| 后续 · 多连接 | 客户端管理多份连接配置、按来源分区的 UI 与持久缓存、工作区及会话选择 | 从 A 切到 B 时 A 仍在运行。B 断线只影响 B |
| 后续 · 远端接入和多会话 | 远端传输、认证与权限、多个客户端、按会话寻址和管理多个 Supervisor | 远端客户端可以独立断开。某一会话失败时，其余会话继续服务 |

后两项可以先用多个本地进程验证路由，再接入网络。开放远端监听前必须完成身份认证、传输保护、权限控制及服务端路径隔离。单 Server 多会话可以独立排期。

## 2. 三个生命周期

| 对象 | 状态变化 | 负责人 |
|---|---|---|
| 客户端连接 | 建连 → 握手 → 已连接 → 断开或重连 | 每个 `ServerConnection` 自己管理 RPC、握手、订阅和本次连接的清理 |
| Server 实例 | `initiated` → `configLoaded` → 停止或失败 | core 管理协议入口、配置、工作区资源和当前会话引用 |
| 会话 | 尚未创建 → 启动或恢复中 → `sessionStarted` → 结束或失败 | 一个会话对应一个 Supervisor，拥有锁、持久化、Controller、信号和任务 |

`configLoaded` 表示 Server 的配置和默认工作区能力已经可用。会话启动后这些能力继续可用。`sessionStarted` 表示本期默认会话已可使用。协议用 `stage` 表达本期单会话启动进度，内部独立持有 Server 资源和已就绪会话引用。以后引入多会话时，每个会话分别报告状态，启动第二个会话不会让 Server 或其他会话回退。

### 进程控制和连接的职责

- **本地进程管理**由桌面 `ServerProcessHost` 和 CLI 启动器承担。它们掌握子进程句柄、启动参数、stderr、退出码和进程回收策略。桌面沿用已有的切换、自愈和退避状态机。
- **连接管理**接收现有 `RpcTransport`，封装 `RpcClient`、握手、阶段快照、订阅及断开清理。只依赖传输和协议。桌面 MessagePort、CLI stdio 复用同一套握手规则。
- **断开连接**清理这条连接上的监听、订阅、待决请求和计时器。本地宿主需要停止所托管的进程时另行调用 `shutdown`，超时后由所有者回收子进程。将来远端连接关闭时只执行断开流程，Server 管理权限由服务端独立校验。

现有 [ServerProcessHost](../../../apps/desktop/src/main/server-process-host.ts) 已有进程状态机。[RpcTransport](../../../packages/protocol/src/rpc/transport.ts) 和 [RpcClient](../../../packages/protocol/src/rpc/rpc-client.ts) 已经按实例隔离。共用的握手逻辑放在 protocol 的 RPC 层，进程与 UI 策略留在宿主。

### 身份与路由

| 标识 | 来源与有效期 | 用途 |
|---|---|---|
| `serverId` | 逻辑服务的稳定标识。1.2.0 由宿主为默认本地配置注入稳定标识，作用域限当前产品和数据根。远端由服务端持久化并在认证后核验 | 跨重连识别数据归属。多配置接入时每份配置有独立绑定 |
| `instanceId` | core 每次启动生成，进程存活期间固定 | 区分同一服务重启前后的状态和订阅 |
| 连接代次 | 客户端每次建立新连接时生成，可直接用连接对象身份 | 即使重连到同一进程，也能丢弃旧回调和迟到响应 |
| `sessionId` | Server 返回，在所属 Server 内定位会话 | 定位草稿、时间线、待发消息和重放目标 |
| `subscriptionId` | 当前 RPC 连接分配 | 在一条连接内查找监听器，重连后重新申请 |

1.2.0 的 `serverId` 可用产品内默认别名（如 `desktop-local`、`cli-local`），缓存天然位于该数据根下。本地别名不能直接作为跨机器身份。多连接客户端将持久键扩为「连接配置 ID、已核验的 serverId、会话 ID」，在线回调额外校验连接代次。配置改指另一个服务后，先隔离原有缓存和待发项，再绑定新服务。

每条连接拥有独立的 `RemoteStateStore`。主进程在闭包中捕获来源，RPC 请求 ID 和订阅 ID 都可以从 1 开始。1.2.0 仍向单个桌面视图转发当前连接的状态，在转发之前过滤旧连接。启用多连接 UI 时，IPC 请求和状态事件携带来源与目标会话，Renderer 按来源分区，再在区内复用现有 `target:path` 切片键。远端路径由所属 Server 解释，工作区身份由该 Server 提供。

## 3. 握手和通知

本期新增两个 RPC 方法 `hello`、`list_skills`，新增一条失败通知 `server.failed`。复用 `ready` 报告启动进度。一次正常本地启动依次发送两次 `ready`。**客户端以握手取得的快照和已收到的通知共同判断可用性。**

### 3.1 协议草案

```ts
type SessionIdentity = {
  sessionId: string
  sessionDir: string
  workspaceDir: string
}

type Progress =
  | { stage: 'initiated' }
  | { stage: 'configLoaded' }
  | ({ stage: 'sessionStarted' } & SessionIdentity)

type HelloResult = Progress & {
  protocolVersion: number
  serverVersion: string
  serverId: string
  instanceId: string
  capabilities: string[]
}

type ReadyPayload = Exclude<Progress, { stage: 'initiated' }> & {
  instanceId: string
}

type BootFailure = {
  instanceId: string
  phase: 'config' | 'session'
  code: 'CONFIG_MISSING' | 'CONFIG_INVALID' | 'SESSION_NOT_FOUND'
      | 'SESSION_LOCKED' | 'INTERNAL'
  message: string
  data?: Record<string, unknown>
}
```

- `hello({})` 只读且可重复调用。协议版本由 protocol 独立定义，初版取 1。构建时注入 core 版本用于诊断。桌面和 CLI 各自的产品版本独立演进。
- `capabilities` 来自当前连接可使用的已登记方法名，表示支持范围。实际调用还要满足资源就绪条件。将来按认证主体过滤并逐次授权。传输层已有的 `RpcClient.capabilities` 描述管道种类，协议能力保存在握手结果里。
- 当前本地 `sessionStarted` 带齐三个会话字段。未来远端协议只对获授权的资源返回必要信息，以资源标识取代客户端直接使用服务端目录。
- 本期两端都内联同版 core。正式握手缺失、协议主版本不匹配或必要字段缺失时，明确报告协议不兼容并关闭该连接。升级现有只发空 `ready` 的测试夹具。独立部署的旧端如需互通，另行定义兼容范围。

### 3.2 首次连接、晚连接与重连

```mermaid
sequenceDiagram
    participant C as 客户端连接
    participant S as Server
    participant W as 工作区
    participant R as 会话
    C->>C: 先监听 ready、server.failed 和关闭
    C->>S: hello()
    S-->>C: 当前能力、实例身份、阶段快照
    alt 连接时尚在启动
      S->>W: 校验配置，初始化 Skills
      S-->>C: ready(configLoaded)
      C->>S: list_skills()
      S-->>C: 返回技能摘要
      S->>R: 自动创建或恢复默认会话
      S-->>C: ready(sessionStarted)
    else 连接到已就绪实例
      C->>C: 从 hello 取得当前会话身份
    end
    C->>S: 建立会话订阅，获取初始快照
```

图中展示一种可能的送达顺序。两个通知可以先于握手回复，也可以都早于客户端接入。

1. 在发送 `hello` 前安装通知和关闭监听，启动总超时计时。握手完成前暂存本连接的最新进度，启动失败和关闭立即终止等待。
2. 校验协议、能力、实例身份和当前连接代次。只合并同一实例的进度，采用已观察到的最高启动阶段。相同阶段只处理一次。若快照显示 `sessionStarted`，直接满足配置和会话两个条件。较早的回复不能覆盖更新的状态。
3. 配置可用时开放 Skills 请求。会话可用时才创建远端会话代理、订阅、恢复快照并报告会话就绪。每个连接代次只执行一次会话初始化。握手成功与收到两帧通知分别测试。
4. 每次断开都取消旧等待，释放监听和订阅。重连从新握手开始。校验服务身份后，按新连接恢复订阅和会话快照。若切换期间有旧响应返回，在写入 UI 或触发重试前核对连接代次和会话身份。
5. 首次启动与自愈沿用宿主的总时限（桌面 30 秒，CLI 默认 30 秒且可配置）。收到中间进度时记录最后阶段，超时日志包含最后阶段、目标会话和可用的诊断信息。

## 4. 服务端启动与 RPC 门槛

### 4.1 先建立协议入口，再准备资源

1. 宿主准备配置对象和 I/O。core 在 [serverMain](../../../packages/core/src/server/main.ts) 的配置校验之前创建 transport、RpcServer 和启动上下文，登记全部方法，再开始处理请求。直接调用 [runWayangServer](../../../packages/core/src/server/wayang-server.ts) 的测试和嵌入入口复用同一套启动函数，每个通道只有一个消息处理器。
2. `initiated` 时可调用 `hello` 和 `shutdown`。将配置校验安排在后续事件循环回调。沿用 `validateCanonicalConfig`、会话参数与读预算校验，配置对象仍由宿主传入。
3. 准备共享的配置服务、默认工作区和 SkillRegistry。发布 `ready(configLoaded)`，让出事件循环，再继续默认会话启动。此时配置方法直接操作 Supervisor 将使用的同一份配置对象。
4. 自动解析新建或恢复目标，构造 Supervisor，执行 `restore()`，完成 [#158 用户输入恢复对账](state-event-coalescing.md)，再 `start()`。会话启动期间只有内部启动流程持有未就绪的 Supervisor。检查停止标记后一次性发布会话引用及 `ready(sessionStarted)`。冷启动压缩按 #101 继续在 Controller 循环中进行。
5. 启动期间收到停止请求时先阻止后续阶段发布，再回收已获取的资源。每个异步边界恢复后检查停止标记。构造中途抛错也需释放已经取得的锁和日志资源，清理操作可重复调用。

**请求在 Server 分派时判定阶段。** Node 的同步构造、目录扫描和文件读取会占用事件循环。`await` 已完成的 Promise 只让出微任务，`setImmediate` 可以提供调度机会，但无法保证客户端在两帧之间完成一次往返。正常启动自动推进，客户端随时可以调用已满足条件的方法。需要保证发命令后才创建会话的场景归入后续常驻模式。

### 4.2 每个方法只登记一次

同一份注册信息包含方法名、资源归属、最低阶段和处理函数。生成能力列表、做运行时检查、测试完整性都用这份注册信息。运行时根据请求所属连接取得资源，门槛通过后才解析目标。现有 `fixedTargets` 和 worker 解析逻辑在会话就绪后绑定。

| 资源 | 最低阶段 | 方法 |
|---|---|---|
| 协议与进程 | `initiated` | `hello`、`shutdown` |
| 配置 | `configLoaded` | `update_provider`、`add_provider`、`remove_provider`、`update_model`、`add_model`、`remove_model`、`update_controller_model`、`update_worker_settings` |
| 默认工作区 | `configLoaded` | `list_skills` |
| 会话交互 | `sessionStarted` | `submit_input`、`resolve_inquiry`、`perform_compaction`、`abort_controller` |
| 任务与 worker | `sessionStarted` | `list_tasks`、`cancel_task`、`update_task`、`respond_permission`、`respond_worker_inquiry`、`chat_worker`、`dispose_worker` |
| 会话状态与列表 | `sessionStarted` | `get_status`、`get_snapshot`、`subscribe`、`unsubscribe`、`conversation_list_turns`、`conversation_get_turn`、`list_read`、`list_locate` |

当前协议共 28 个方法，新增 2 个后共 30 个，其中 2 个在通道建立后可调、9 个依赖配置和工作区、19 个依赖会话。已知方法在资源未就绪时立即返回 `STAGE_NOT_REACHED (-32003)`，附 `{ method, requiredStage, currentStage }`。未知方法按现有约定返回 `METHOD_NOT_FOUND`。门槛错误在调用处理函数前产生，客户端可在条件满足后重新发起。网络中断后的写请求仍按各自幂等语义处理。

### 4.3 Skills 的归属

- 默认工作区按 `resolveSkillDirs(storagePaths?.dataDir ?? dataDir, workspaceDir, config.skillsDirs)` 解析目录。Server 构造一份 [SkillRegistry](../../../packages/core/src/services/skills/registry.ts)，通过构造参数交给 [Supervisor](../../../packages/core/src/services/supervisor.ts)。直接构造 Supervisor 的现有调用保留自建回退。注册表构造时同步扫描一次，日志使用启动期可用的日志接口。
- `list_skills({})` 返回按名称排序的 `{ name, description }[]`。主进程包装为现有 IPC 的 `{ skills }`。本期以运行实例的注册表为准。与当前桌面每次读配置并扫描磁盘相比，新装 Skills 或修改目录配置在实例重建后可见。后续若要热刷新，候选与 Agent 一起切换注册表。
- 桌面 [SessionService](../../../apps/desktop/src/main/session-service.ts) 通过当前连接提供的 `listSkills()` 调用，握手和配置就绪后即可发送。普通会话方法继续受会话就绪条件约束。配置保存沿用宿主的写盘与热更流程，Server 支持提前调用配置 RPC。
- 切换、自愈和懒新会话时，记录请求所属连接和工作区。当前连接处于空档时保留同一工作区旧列表并提示读取失败。若页面在配置就绪前已发起请求，主进程在该连接的总启动超时内等待配置可用，失败或切换时结束等待。新连接配置就绪后，对此前失败或仍在使用旧缓存的面板触发一次刷新，避免只依赖 `sessionId` 的变化。已有 [SkillCatalogProvider](../../../apps/desktop/src/renderer/main-window/pages/chat/prompt-editor/use-skill-catalog.tsx) 会保留失败前的列表，补上连接恢复触发和旧响应过滤。切到其他来源时先隔离旧列表。

## 5. 失败和关闭

| 情况 | 本期处理 |
|---|---|
| 宿主读取配置、解析环境或建立传输前失败 | 宿主直接报告错误、保留 stderr 和退出码 |
| core 已有通道，配置校验失败 | `server.failed` 携带 `phase=config` 及现有配置错误码 |
| 目标会话不存在、锁冲突、恢复失败 | `server.failed` 携带 `phase=session` 和对应代码。锁冲突提供可用的持锁者信息 |
| 启动期 `shutdown` 或退出信号 | 先标记停止，RPC 请求尽力回复，清理部分启动的资源后正常退出。停止信号在取得资源前安装 |
| 收到失败帧、超时、通道关闭或进程退出 | 客户端只结算一次，保留最具体的错误，清理等待和监听。本地宿主负责回收对应子进程 |
| 已运行的子进程意外退出 | 桌面按原会话退避自愈，CLI 报错退出。初次启动失败和用户切换失败沿用现有策略 |

本期本地进程只有一个目标会话，启动失败后由宿主入口以退出码 1 结束。core 先发送失败通知、等待底层输出完成或有界超时，再向宿主抛出原错误。stdio 使用写入完成回调，MessagePort 等待本地投递完成。接收方要处理退出先于通知的情况，保留 stderr 兜底。接收方以实际收到的通知为准。

后续常驻 Server 的单会话错误属于该次会话操作，连接和其他会话继续工作。远端连接只允许在认证授权后使用相应 RPC，尤其是配置写入、会话管理和关闭进程。

## 6. 落地顺序与验收

| 顺序 | 改动位置 | 验收 |
|---|---|---|
| 1 | [protocol 方法与错误码](../../../packages/protocol/src/rpc/protocol.ts)、共用握手逻辑 | 校验方法覆盖、协议不兼容、迟到快照、重复通知、握手期间断开。客户端能连接已启动实例 |
| 2 | core 启动入口、路由、Supervisor 和工作区资源 | 在可控的阶段暂停点验证两次通知、所有 RPC 门槛、配置变更生效、Skills 同实例、失败清理与 #158 恢复顺序 |
| 3 | [CLI 连接](../../../apps/cli/src/client/connect.ts)、桌面宿主和 Skills 调用 | 同步迁移所有等待第一帧 `ready` 的测试与实际消费者。仅收到配置阶段时可读 Skills，会话命令仍被拦截 |
| 4 | 桌面候选面板和跨连接测试 | 同会话恢复刷新、迟到返回、保留同源缓存、不同来源隔离。CLI 与桌面随同一变更集验证 |

### 必须覆盖的时序

1. **启动阶段确实可服务**。测试通过注入可控的启动调度器，分别在配置校验前和构造 Supervisor 前暂停。用真实 RPC 发送 `hello`、`list_skills`、配置方法、`submit_input` 和 `shutdown`。验证执行、拒绝或清理后再放行。测试进程使用独立夹具控制暂停，生产协议保持两个新增方法。
2. **正常启动和晚连接**。构建后跑真实子进程 E2E，记录两次 `ready` 顺序、完整字段和退出码。另用已启动的测试服务重新绑定连接，只回应 `hello`，客户端仍可完成订阅。校验 `hello` 先到、后到、两帧夹在中间三种顺序。
3. **多来源隔离**。并行创建两组连接，刻意复用 `sessionId=s1`、`subscriptionId=sub-1` 和请求 ID。B 退出、迟到回复或重新连接后，A 的列表、待决请求和连接状态保持正确。关闭连接 B 时验证进程管理调用次数为零。
4. **启动取消和失败**。真实双实例争锁、恢复不存在的会话、启动期间退出、超时与失败同时到达。验证只结算一次、锁可重新取得、停止后没有新就绪通知、桌面重试预算正确。
5. **跨版本工作**。与 #158 合流后，确认新握手不会提前重放待发输入。多来源上线前为本地缓存补来源命名空间，旧数据只绑定原本地配置。#146 的时间线消费当前选中会话的切片。

## 7. 需要复核的取舍

| 决策 | 本期建议 | 影响 |
|---|---|---|
| 本地 Server 身份 | 默认配置使用本地别名，进程启动时生成新实例 ID | 避免增加机器级身份文件。接入多个来源前需将缓存键扩展到连接配置和已核验的服务身份 |
| Skills 可见时机 | 面板和 Agent 共用运行实例的注册表 | 启动时只扫描一次。运行期间新装的 Skills 在实例重建后显示 |
| 配置阶段的可用窗口 | 自动启动，按服务端分派时刻判定 | 可以在会话恢复期间处理请求。若客户端必须在建会话前完成指定操作，则需要把会话启动权交给客户端，增加显式的会话启动协议 |
