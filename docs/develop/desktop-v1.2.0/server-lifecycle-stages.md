# #145 server 生命周期分阶段 — 方案设计（desktop 1.2.0 候选）

- 来源：#145 `feat(core): server 生命周期分阶段，skill 等不依赖会话的能力在会话之前可调`（2026-12-18，enhancement，无评论讨论）。
- 基线：`release/desktop/1.2.0` @ `59e9399`（与 main @ `b20c5ec` 同源，CHANGELOG 1.2.0 段仍为「规划中」，`apps/desktop/CHANGELOG.md:5-7`）。
- 调查方式：只读。未改产品文件、未切分支、未做故障注入实验；失败语义全部从代码与 issue 描述定性。
- 文中 `文件:行` 均指基线提交。

---

## 0. 先校正一个前提

任务简报把 #145 定位成「桌面端管理 CLI server 的 spawn/ready/退出，现无分阶段生命周期」。读完 issue 与代码，这个前提**只对 core 侧成立，对桌面宿主侧不成立**：

| 层 | 现状 | 证据 |
| --- | --- | --- |
| core server 启动 | **无阶段**：transport / RPC / `READY` 全部在 Supervisor 起来之后才建；失败只有「进程退出 + stderr」 | `packages/core/src/server/wayang-server.ts:79-95`、`:440-444` |
| 桌面宿主 `ServerProcessHost` | **已有**六态状态机 `starting → ready → degraded → restarting → fatal (+stopped)`，含指数退避自愈、首次启动失败即 fatal、会话切换不计退避 | `apps/desktop/src/main/server-process-host.ts:8-29`、`:57`、`:76-81`、`:232-243`、`:523-559` |
| CLI client | 一次性 `waitForReady`，ready 后意外退出直接 `exit(1)`，无自愈 | `apps/cli/src/client/connect.ts:143-148`、`:156-187` |

所以 issue 要的不是「给桌面造一个状态机」（已有），而是**让 server 自己分阶段、让宿主看得见阶段**，进而：

1. 不依赖会话的能力（skill 列表、8 个配置热更）在会话起来之前就能调，两端宿主不必再直接 import core 绕路；
2. 客户端能区分「进程没起来」和「会话起得慢」——#101 的冷启动压缩阻塞 `READY` 就是这个结构上的症状（issue「影响」第 3 条）。

本方案按 issue 的真实范围设计：**core 分阶段 + 两端 client 消费 `stage` + `list_skills` RPC**。桌面宿主状态机只在「消费 stage」所需的最小范围内改动，**不重写**。任务简报里的「spawning → ready → degraded/restarting → stopped」状态机与重启策略，桌面端已经落地，下文只核对它与新阶段模型的衔接，不另起一套。

---

## 1. 现状梳理

### 1.1 core：一次启动的完整顺序

```
serverMain (main.ts:106)
  ├─ config 不是对象 → throw ServerBootError('CONFIG_MISSING')       main.ts:109-114
  ├─ validateCanonicalConfig 不过 → throw ServerBootError('CONFIG_INVALID')  main.ts:120-123
  ├─ parseSessionArg                                                 main.ts:125
  └─ runWayangServer (wayang-server.ts:66)
       ├─ resume 模式：getSession 找不到 → throw Error("Session ... not found")   :72-77
       ├─ new Supervisor(...)   ← 同步构造，一次做完：                      :79-89
       │     SessionManager.plan / planNew                               supervisor.ts:125-136
       │     SessionLock.acquire()  → 冲突抛 SessionLockedError(持锁 pid/startedAt)  supervisor.ts:145-146
       │     new SystemContext（日志 sink 在此打开）                     supervisor.ts:158-164
       │     new SkillRegistry(resolveSkillDirs(...))                   supervisor.ts:192-195
       │     new TaskExecuteEngine / ControllerAgent.create             supervisor.ts:202-210
       ├─ await supervisor.restore()                                     :91 → supervisor.ts:234-286
       ├─ await supervisor.start()  （controller loop fire-and-forget；#101 后不再等冷启动压缩）  :92 → supervisor.ts:288-311
       ├─ createStreamTransport(stdin, stdout)  ← transport 到这里才建   :94
       ├─ new RpcServer(transport)                                       :95
       ├─ rpc.register × 29 个方法                                        :182-438
       ├─ rpc.notify(READY, { sessionId, sessionDir, workspaceDir })     :440-444
       └─ process.on SIGTERM/SIGINT → graceful shutdown → exit(0)        :449-456
```

关键事实：

- **`READY` 之前进程不应答任何 RPC**（transport 都不存在）。`READY` 只发一次，无阶段字段（`wayang-server.ts:440-444`；`packages/protocol/src/rpc/protocol.ts:117`）。
- issue 写「27 个 RPC 方法」，基线实际 **29 个**：`list_read` / `list_locate` 是 #124（1.1.0）在 issue 创建后加的（`protocol.ts:92-94`）。两者都是会话运行时方法，归 `sessionStarted`。
- RPC 错误码只有三个：`METHOD_NOT_FOUND -32601 / INVALID_PARAMS -32002 / INTERNAL -32000`（`protocol.ts:37-41`），没有「阶段未到」。
- `ServerBootError` 只覆盖 config 两类（`main.ts:45-58`），会话层失败（不存在、锁冲突）是裸 `Error` / `SessionLockedError` 向上抛。
- 两端入口都把启动失败收敛为 **exit 1 + stderr**：CLI `.catch(fatal)`（`apps/cli/src/cli.ts:98-107`、`:138`）；桌面 utility 进程 `.catch(fatal)`（`apps/desktop/src/utility/server-host.ts:22-23`、`:78`）。
- **没有端口**：传输是 stdio（CLI）或 Electron `MessagePort`（桌面，`server-process-host.ts:427-428`），「端口冲突」这类失败在本架构下不存在。

### 1.2 桌面宿主：spawn → ready → exit

| 环节 | 位置 | 行为 |
| --- | --- | --- |
| fork | `server-process-host.ts:389-405` | `utilityProcess.fork(utility-entry.js, [--config/--data-dir/--workspace-dir/--log-dir/--cache-dir/--default-worker-workspace/--session/--log-level])`，config 对象经 env `CONFIG_OBJECT_ENV` 注入（`:404`） |
| stderr/stdout 采集 | `:410-423` | stderr 尾部保留 4000 字符作诊断 |
| exit promise | `:430-432` | `child.once('exit', code)` |
| 就绪判定 | `waitForReady` `:592-630` | `rpc.on(NOTIFY.READY)` **一到即 resolve**（`:619-625`），不看内容；30s 总超时 → `child.kill()` + reject（`:53`、`:609-618`）；ready 前 exit → reject（`:626-628`） |
| 首次启动 | `start()` `:232-243` | pre-ready 失败 → `enterFatal`，**不重试**（无会话可 resume） |
| ready 后崩溃 | `onUnexpectedExit` → `selfHeal` `:523-559` | `degraded`（renderer 收 `reconnecting`）→ 退避 1s·2ⁿ 封顶 30s → `restarting` → `boot('resume:<id>')`；连续 5 次失败 → `fatal`（renderer 收 `crashed` + stderr 尾） |
| 会话切换 | `switchSession` `:252-277` | graceful stop 旧进程 → `starting` → boot 新参数；失败 → fatal；不计退避 |
| 正常退出 | `gracefulStop` `:571-590` | `SHUTDOWN` RPC → 5s → kill |
| 对外状态 | `onStatus` `:106` | 四词 `connecting / reconnecting / ready / crashed`，与 IPC `ConnectionPhase` 一致（`apps/desktop/src/shared/ipc-contract.ts:215-218`） |
| phase 门控访问器 | `:211-218` | `supervisor` / `rpc` 只在 `phase === 'ready'` 时暴露，否则 `undefined` |

就绪判定只认「有没有收到 `READY`」——这正是 issue 要改的点：宿主无法知道 server 卡在哪一步。

### 1.3 桌面绕路（issue「宿主在绕路」）

- `apps/desktop/src/main/session-service.ts:25-26` 直接 import `SkillRegistry` / `resolveSkillDirs`；`listSkills`（`:309-312`）在主进程现算。
- `checkCoreCompleteness`（`apps/desktop/src/shared/onboard.ts`）是照 core `resolveModelRef` 重写的一份（issue 明确**不在本 issue 范围**，不动）。

### 1.4 CLI client

`apps/cli/src/client/connect.ts:156-187`：`waitForReady` 同桌面——`READY` 一到即 resolve，默认 30s（`:45`，可由 `--ready-timeout` / `WAYANG_READY_TIMEOUT_MS` 调，`:60-67`）；ready 后意外退出 → `console.error` + `process.exit(1)`（`:143-148`）。

### 1.5 UI 现状

- 状态文案：`apps/desktop/src/renderer/main-window/pages/chat/parts/composer.tsx:57-68` `phaseLabel`，已为 `restarting / degraded / fatal / stopped` 预留了文案，但 IPC 只传四个 `ConnectionPhase`，实际只走得到 `connecting / reconnecting / ready / crashed`。
- 用户可执行动作：crash 后无 composer 内按钮；设置页保存后的「重启 / 重试」toast（`pages/settings/config-save-notice.tsx:50-59`）是现成的重启入口。

### 1.6 测试现状

| 测试 | 位置 | 覆盖 |
| --- | --- | --- |
| core 进程内集成 | `packages/core/src/server/__tests__/wayang-server.test.ts:107-210` | `runWayangServer` 接真实 Supervisor + 假 io；boot / 订阅 / 关闭 / resume 不存在 fail-fast |
| core spawn e2e | `packages/core/src/server/__tests__/server-spawn-e2e.test.ts:159-276` | 真实子进程：`READY` 带 session（`:164-166`）、`STATE_EVENT` 为 delta 对象（`:174-179`，1.1.1 修的断言）、SHUTDOWN exit 0（`:189-195`）、SIGTERM exit 0（`:198-206`）、resume 不存在 → 非零退出 + stderr `not found`（`:209-241`）、SIGKILL 后请求失败（`:243-262`）、不写 temp home 之外（`:264-275`）。**`describe.skipIf(!HAS_BUILD)`**（`:159`）需先 build |
| 桌面宿主状态机 | `apps/desktop/src/main/__tests__/server-process-host.test.ts:66-369` | 12 例：ready、自愈 resume、退避、预算耗尽 fatal、成功 ready 重置预算、restart 中死、首启死 fatal、无 id ready fatal、quit 竞争、switch 成功 / 失败、snapshot、resendSnapshot |
| CLI connect | `apps/cli/src/client/__tests__/connect.test.ts` | 存在（未逐例核对） |

1.1.1 的 CHANGELOG 把「e2e 断言跟进、CI 用例超时放宽」记为测试基建修复（`apps/desktop/CHANGELOG.md:11`）。

---

## 2. 方案设计

### 2.1 阶段模型（core，与 issue 一致）

```
initiated ──config 校验通过──▶ configLoaded ──Supervisor 起来──▶ sessionStarted
                     │                          │
                     └──────── 任何一步失败 ──▶ failed（结构化）──▶ process.exit(1)
```

| 阶段 | 含义 | 进入时机（改后代码位置） | 最低阶段在此的能力 |
| --- | --- | --- | --- |
| `initiated` | 进程起来、transport 通、config 尚未被接受 | `createStreamTransport` + `new RpcServer` 一建完 | `shutdown`、`hello`（新增） |
| `configLoaded` | config 校验通过；知道 dataDir / 工作区 / 配置，无会话 | `runWayangServer` 入口（`serverMain` 已校验过，`:120-123`） | `list_skills`（新增）、8 个配置热更 |
| `sessionStarted` | 有会话 | `await supervisor.restore(); await supervisor.start()` 之后 | 现有 18 + 2（`list_read` / `list_locate`）个会话方法 |
| `failed` | 终态 | 任一步 throw | — |

### 2.2 core 改法（`wayang-server.ts`）

**(a) 调顺序**：把 `:94-95` 的 transport / `RpcServer` 建设提到 `:70` 之后、`:72` 之前。方法注册（`:182-438`）保持在 Supervisor 构造之后（handler 闭包引用 `supervisor`），但**每处 `rpc.register` 换成带阶段门槛的包装**：

```ts
const STAGE_ORDER = ['initiated', 'configLoaded', 'sessionStarted'] as const;
let stage: ServerStage = 'initiated';
const advance = (next) => { stage = next; rpc.notify(NOTIFY.READY, { stage, ...identity(next) }); };
const registerStaged = (minStage, method, handler) =>
  rpc.register(method, (params) => {
    if (STAGE_ORDER.indexOf(stage) < STAGE_ORDER.indexOf(minStage)) {
      throw new RpcError(RPC_ERROR.STAGE_NOT_REACHED, `${method} requires stage ${minStage} (current: ${stage})`,
        { method, requiredStage: minStage, currentStage: stage });
    }
    return handler(params);
  });
```

「方法 → 最低阶段」只有一张表（issue「core 的改动」第 4 条）。`shutdown` / `hello` 在 `initiated` 阶段注册并立即可用；`list_skills` 与 8 个配置热更标 `configLoaded`；其余标 `sessionStarted`。

**(b) `READY` 载荷**：`{ stage, sessionId?, sessionDir?, workspaceDir? }`。`configLoaded` 时后三个字段中 `workspaceDir` 已知可带，`sessionId / sessionDir` 不带；`sessionStarted` 时三字段与现在完全一致（issue 验收第 1 条）。

**(c) `list_skills`**：`configLoaded` 阶段建一份 `SkillRegistry`：

```ts
const dataDir = options.storagePaths?.dataDir ?? options.dataDir;   // 与 supervisor.ts:119 同逻辑
const earlySkills = new SkillRegistry(resolveSkillDirs(dataDir, options.workspaceDir, config.skillsDirs));
registerStaged('configLoaded', METHOD.LIST_SKILLS, async () => (await earlySkills.list()).map(({ name, description }) => ({ name, description })).sort(byName));
```

Supervisor 不拆（issue 明确）：会话起来后它仍建自己那份给 agent 用（`supervisor.ts:192-195`），两份同函数同入参。配置热更方法里没有改 `skillsDirs` 的入口（`protocol.ts:95-111`），两份不会漂移。

**(d) 失败的结构化表达**：transport 先建后，`:72-92` 这一段的任何 throw 都发生在「RPC 通道已通」的前提下，可以**先发一帧再退**：

| throw 来源 | `failed.error.code` | `error.data` |
| --- | --- | --- |
| `getSession` 找不到（`:75`） | `SESSION_NOT_FOUND` | `{ sessionId }` |
| `SessionLock.acquire()` 冲突（`supervisor.ts:146`） | `SESSION_LOCKED` | 持锁者 pid / startedAt（`SessionLockedError` 已带） |
| `restore()` / `start()` 内部异常 | `INTERNAL` | `{ message }` |

发出后仍 `process.exit(1)`，**stderr 照旧写**（e2e `:241` 的 `not found` 断言、CLI `fatal` 的用户可见提示都保留）。退出码不变意味着桌面 `waitForReady` 的 `exit before ready` 分支（`:626-628`）与 CLI 的同款分支（`connect.ts:178-183`）行为不变。

> **表达方式待维护者定夺**（见 §6 待决点 ②）：issue 写的是 `stage: 'failed'`（即作为 `READY` 的一个取值）。本方案建议**用独立通知 `NOTIFY.FAILED = 'server.failed'`**，理由：`READY` 的语义是「某阶段已可用」，让 client 的 `READY` handler 永远走可用路径，`FAILED` handler 永远走失败路径，两端 `waitForReady` 各多一个 `rpc.on` 即可；把 failed 塞进 `READY` 则每个 handler 都要先判 stage。两者对客户端代码量差别很小，主要是语义清晰度。

**(e) `hello`**：`initiated` 可调，返回 `{ stage, sessionId? }`。issue 把它列在 `initiated` 能力表里但验收标准没钉——建议顺手做（一个 handler，十几行），否则 `initiated` 阶段只有 `shutdown` 一个方法，测试阶段门槛时没有「合法可调」的样本。

**(f) SIGTERM/SIGINT 注册点**：现在在 `READY` 之后（`:455-456`）。建议提前到 Supervisor 构造成功之后、`restore()` 之前——`restore()` 期间收到信号，现在走 Node 默认行为直接退出，锁要等 heartbeat 过期才能被接管（`supervisor.ts:171-179` 的 staleTakeover 路径）。这是**顺带的行为改进**，非 issue 要求；若维护者想严格按 issue 范围，可以不动。

### 2.3 protocol 改法（`packages/protocol/src/rpc/protocol.ts`）

- `RPC_ERROR` 加 `STAGE_NOT_REACHED: -32003`（与 `-32002 / -32000` 同一自定义段，`:37-41`）。
- `METHOD` 加 `LIST_SKILLS: 'list_skills'`、`HELLO: 'hello'`（`:70-112`）。
- `NOTIFY` 加 `FAILED: 'server.failed'`（若采纳独立通知；`:116-119`）。
- 导出 `ServerStage = 'initiated' | 'configLoaded' | 'sessionStarted'` 类型与 `ReadyPayload`。
- `rpc-client.ts` 不需要改：`on(method, handler)` 已是通用通知订阅（`:87`、`:111-113`）。

### 2.4 桌面宿主改法（`apps/desktop`）

**`server-process-host.ts#waitForReady`（`:592-630`）**，约 +15 行：

```ts
rpc.on(NOTIFY.READY, (params) => {
  const stage = params.stage ?? 'sessionStarted';        // 旧 server 兼容：无 stage 视为最终阶段
  if (stage !== 'sessionStarted') { lastStage = stage; return; }   // 不 resolve，只记
  readyInfo = { sessionId, sessionDir };
  finish();
});
rpc.on(NOTIFY.FAILED, (params) => finish(bootError(params)));      // 立即 reject，不等 exit 事件
```

- 超时文案（`:614-617`）附上 `lastStage`：「server did not become ready within 30000ms (last stage: configLoaded)」——这就是 issue 说的「区分进程没起来 / 会话起得慢」在桌面端的落点。**30s 总超时数值不变**（issue 验收「启动失败、超时、自愈的行为与现在一致」）。
- `HostPhase` **不新增**、`onStatus` 四词**不变**。可选：`start()` 的 `connecting` detail 带 stage，但 `start()` 现在不发 `connecting`（`:227-228`），所以实际上什么都不用动。
- 第二次 `READY` 到达时 `finish` 的 `settled` 守卫（`:602-603`）已让多余调用成为 no-op；`rpc.on` 返回的 off 函数现在也没调（`:619`），不加。

**`session-service.ts#listSkills`（`:309-312`）**：删 `:25-26` 两个 import，改 `host.rpc()?.request(METHOD.LIST_SKILLS)`。注意 `rpc` 访问器只在 `phase === 'ready'` 时非空（`server-process-host.ts:218`），所以**切换 / 自愈窗口内桌面拿不到 pre-ready 的 rpc**，`listSkills` 会失败——这正是 issue 接受的现成行为（「server 不在时面板显示读取失败并保留旧列表」）。要真正用上 `configLoaded` 窗口需要暴露 pre-ready rpc，**不在本期**（见 §4 期 3）。

**`ipc-contract.ts`、renderer**：零改动。

### 2.5 CLI client 改法（`apps/cli/src/client/connect.ts`）

`waitForReady`（`:156-187`）：`rpc.on(NOTIFY.READY, (p) => p.stage === 'sessionStarted' && finish())`，加 `NOTIFY.FAILED` → `finish(error)`。约 +8 行。其余不动（issue「CLI：client 改等 sessionStarted，其余不动」）。

### 2.6 失败语义表（定性，从代码推）

| 场景 | 现状 | 方案后 | 退出码 |
| --- | --- | --- | --- |
| config 缺失 / 非法 | `serverMain` throw `ServerBootError`（`main.ts:109-123`）→ 宿主 `fatal` → exit 1 + stderr | **不变**。config 随进程出生，此时 transport 未建（`serverMain` 是入口），发不出结构化帧——issue「`initiated` 只定义、不扩展」 | 1 |
| resume 会话不存在 | `runWayangServer` throw（`:75`）→ exit 1 + stderr `not found` | 先发 `FAILED{SESSION_NOT_FOUND}` 再 exit 1；stderr 保留 | 1 |
| 会话锁冲突 | `SessionLock.acquire()` throw（`supervisor.ts:146`）→ exit 1 | 先发 `FAILED{SESSION_LOCKED, holder}` 再 exit 1 | 1 |
| `restore()` / `start()` 内部异常 | 裸 throw → exit 1 | `FAILED{INTERNAL}` + exit 1 | 1 |
| 启动慢（> 30s） | 宿主 kill + 「did not become ready」（host `:609-618`；cli `:175`） | **不变**；诊断文案附 `last stage`。#101 已把冷启动压缩挪出 `READY`（`supervisor.ts:295-308`），目前没有已知会让 `sessionStarted` 慢到 30s 的路径 | — |
| ready 后崩溃 | 桌面自愈退避 5 次（`:523-559`）；CLI exit 1（`connect.ts:145-148`） | **不变** | 桌面视预算；CLI 1 |
| 阶段未到就调 | （无此场景） | RPC 错误 `-32003`，server 不崩、不排队 | — |
| `shutdown` 在 `initiated` 阶段调 | （无此场景） | 现有 handler 引用 `supervisor.shutdown()`（`:404-414`），Supervisor 尚未建成需判空后直接 `exit(0)` | 0 |
| SIGTERM / SIGINT | graceful exit 0（`:449-456`） | 不变；若采纳 §2.2(f)，覆盖窗口扩大到 restore 期间 | 0 |
| 端口冲突 | 不适用（stdio / MessagePort，无端口） | 不适用 | — |

### 2.7 UI 呈现与用户动作

**本期零 UI 改动**（issue 验收「启动失败、超时、自愈的行为与现在一致」）。阶段信息只进主进程日志与超时文案。

后续若要让用户看见阶段（不在本期）：`ConnectionStatus.detail` 已是现有字段（`ipc-contract.ts:224`），`composer.tsx:57-68` 的 `phaseLabel` 已有 `restarting / degraded` 文案，把 `HostPhase` 透传到 IPC 即可显示「会话启动中…」；无需新 IPC 通道。

### 2.8 IPC / 协议事件面变化汇总

| 面 | 新增 | 变更 | 不变 |
| --- | --- | --- | --- |
| core RPC（protocol） | `METHOD.LIST_SKILLS`、`METHOD.HELLO`、`RPC_ERROR.STAGE_NOT_REACHED`、`NOTIFY.FAILED`（建议）、`ServerStage` 类型 | `READY` 载荷加 `stage`，且一次启动发两次 | 其余 29 个方法名与载荷 |
| 桌面 IPC（ipc-contract） | — | — | 全部不变（`ConnectionStatus` 不加字段） |
| CLI flags | — | — | `--ready-timeout` 语义不变（总超时） |

---

## 3. 改动落点与跨产品合流规则

| 包 | 文件 | 改动 |
| --- | --- | --- |
| `packages/protocol` | `src/rpc/protocol.ts` | +2 method、+1 error code、+1 notify、+stage 类型（约 +15 行） |
| `packages/core` | `src/server/wayang-server.ts` | 调顺序、`registerStaged` 包装 29 处、`advance()` 两次、`list_skills`、`hello`、`FAILED` 帧、`shutdown` 判空（约 +120 / −15 行） |
| `packages/core` | `src/server/main.ts` | 预计不动（config 校验仍在入口） |
| `packages/core` | `src/server/__tests__/wayang-server.test.ts` 或新 `wayang-server-stages.test.ts` | 阶段推进、门槛表、`list_skills`、`FAILED`（约 +200 行） |
| `packages/core` | `src/server/__tests__/server-spawn-e2e.test.ts` | 见 §5（约 +40 行） |
| `apps/cli` | `src/client/connect.ts` | `waitForReady` 判 stage（约 +8 行） |
| `apps/cli` | `src/client/__tests__/connect.test.ts` | 三条用例（约 +15 行） |
| `apps/desktop` | `src/main/server-process-host.ts` | `waitForReady` 判 stage、`FAILED` 立即 reject、超时文案附 stage（约 +15 / −3 行） |
| `apps/desktop` | `src/main/session-service.ts` | `listSkills` 改 RPC、删 2 个 core import（约 +8 / −6 行） |
| `apps/desktop` | `src/main/__tests__/server-process-host.test.ts`、`helpers/loopback-server.ts` | loopback 要能发两段 `READY`；三条用例（约 +30 行） |
| `apps/desktop` | `src/main/__tests__/session-service*.test.ts` | `listSkills` 走 RPC / 非 ready 失败（待确认现有测试文件名） |

**跨产品规则（`AGENTS.md:52`）**：本需求同时改 `packages/core` / `packages/protocol` / `apps/cli` / `apps/desktop`。按规则，整体改动随 `release/desktop/1.2.0` 合流（feat → release → main）；合入 main 后**不发 CLI 版本**。core 组（core + protocol + shared 同步升降，`AGENTS.md:14`）是否 bump，由 CLI 线收口时按 `git diff --name-only <上一个 v* tag> origin/main -- apps/cli packages/core packages/protocol packages/shared`（`AGENTS.md:27`）决定——上一个 `v*` tag 是 `v1.0.0`，届时 core / protocol / cli 三处都会有 diff，必然 bump；届时在 `apps/cli/CHANGELOG.md` 记一条。桌面 CHANGELOG 按 1.1.1 惯例标「随桌面包内联生效」（`apps/desktop/CHANGELOG.md:11`）。

npm 上的 `@wayang-ai/cli@1.0.0` 内联了自己的 core（`AGENTS.md:19`），不受本次 core 改动影响——**没有外部旧 client 收到双 `READY` 的兼容问题**。

---

## 4. 体量评估

### 4.1 改动面

| 类别 | 文件数 | 行数（估） |
| --- | --- | --- |
| 源码 | protocol 1 + core 1 + cli 1 + desktop 2 = **5** | +170 / −25 |
| 测试 | core 2 + cli 1 + desktop 2–3 = **5–6** | +285 |
| 合计 | 10–11 | **≈ 480 行** |

对比 1.1.1 的单项（`markdown-link-open-external.md` 范围：1 个源文件 + 测试）：#145 大约是其 2–3 倍；对比 #124（拆 Supervisor / 持久化分层）：**远小于**——#145 不拆 Supervisor、不改持久化、不动 renderer。

### 4.2 分期

| 期 | 内容 | 可独立交付 | 用户可见 |
| --- | --- | --- | --- |
| **期 1 核心** | transport 前置、`READY` 带 `stage` ×2、`registerStaged` 门槛表、`-32003`、`FAILED` 帧、`hello`、两端 client 等 `sessionStarted`、全部测试 | 是（行为对用户等价） | 无 |
| **期 2 收益** | `list_skills` RPC、桌面 `listSkills` 改走 RPC、删 core import | 依赖期 1 | 无直接可见（候选面板行为不变）；代码债收口 |
| 期 3（不在 #145） | 无会话启动 `--session none` + `start_session / end_session`；`initiated` 扩展运行时 `loadConfig`；桌面暴露 pre-ready rpc 以用 `configLoaded` 窗口 | — | 桌面切会话不再重启进程 |

**建议期 1 + 期 2 同一 PR**：期 1 单独落地没有用户可见变化，期 2 才是 #128 绕路债的真正收口；拆开只多一次合流成本。

### 4.3 是否并入 1.2.0 — 判断依据

此前定位「重构，独立一轮」。核对后：**这不是重构**——Supervisor 不拆（issue 明确排除）、不改持久化、不改 IPC 契约、不改 renderer；是 `runWayangServer` 一处的**有限重排 + 一个包装函数 + 两个新 handler**。体量约 480 行（含测试），一个 PR 能承载。

| 维度 | 支持并入 1.2.0 | 不支持 / 需注意 |
| --- | --- | --- |
| 版本阶段 | 1.2.0 CHANGELOG 仍是「规划中」（`CHANGELOG.md:5-7`），现在纳入零返工 | — |
| 回归面 | 行为对两端等价（issue 验收明确要求） | core 启动序是**每次启动必经路径**，回归面 = 全部会话启动；靠 §5 的测试钉住 |
| 测试基建 | e2e 与 host 状态机测试都已成型，扩展点清晰（见 §5） | `server-spawn-e2e` 需先 build（`skipIf(!HAS_BUILD)`），本地容易跳过；1.1.1 刚放宽过 CI 超时（`CHANGELOG.md:11`），两次 `READY` 不增加启动耗时 |
| 耦合 | monorepo 内 CLI 与桌面 client 同 PR 改即可；npm 旧 CLI 内联 core 不受影响 | `apps/cli` 必须与 core **同一提交**改，否则 CLI 收到 `configLoaded` 就 resolve、随后调会话方法得 `-32003` |
| 收益 | 收口 #128 留下的「core 能力拆两处」；给 #101 类问题提供「进程在、会话慢」的诊断依据 | 用户不可见，是纯结构收益；若 1.2.0 要压缩范围，这是可推迟项而不影响其他功能 |
| 与 1.2.0 其他候选的交互 | #158（用户消息乐观回显）需在 sessionStarted 前完成 UUID 对账，#146（虚拟列表）只涉及桌面时间线 | — |

**结论**：适合并入 1.2.0，前提是期 1 + 期 2 一起、`apps/cli` 同 PR、§5 的测试全部落地。若维护者认为 1.2.0 应聚焦用户可见功能，推迟到 CLI 线或独立小版本的代价也很低（改动自包含、无 UI 依赖）——这是维护者的取舍点，不是技术阻塞。

---

## 5. 风险清单 + 测试计划

### 5.1 风险

| # | 风险 | 依据 | 缓解 |
| --- | --- | --- | --- |
| R1 | **`FAILED` 帧要赶在进程退出前 flush** | 现有 `SHUTDOWN` 用 `setImmediate` 让响应帧先写（`:404-413`）；`FAILED` 是 notify 不是 response，走同一模式：notify 后 `setImmediate(() => process.exit(1))` | 单测断言「收到 FAILED 后 exit code 1」 |
| R2 | **两端 client 必须与 core 同 PR** | 旧 client 收到第一个 `READY` 就 resolve | PR 内同时改 `connect.ts` 与 `server-process-host.ts`；code review 清单明示 |
| R3 | **Supervisor 同步构造抛出时 transport 已 attach** | `:79-89` 的 throw 现在发生在 rpc 存在之后 | `try/catch` 包 `:72-92`，统一走 `FAILED` + exit；确保没有悬挂的 pending request handler |
| R4 | **桌面 `listSkills` 在切换 / 自愈窗口从「总能返回」变成「失败」** | 现在 `session-service.ts:309-312` 直接算，与 server 无关；改后依赖 `phase === 'ready'`（`server-process-host.ts:218`） | issue 作者声明「面板显示读取失败并保留旧列表是现成行为」——**本次调查未读 renderer skill 面板代码核实**，实施前需确认（见 §6 待决点 ④） |
| R5 | **两份 `SkillRegistry` 漂移** | `supervisor.ts:192-195` 与新增 early 份 | 同函数同入参；配置热更不含 `skillsDirs`（`protocol.ts:95-111`），无漂移路径；加一条测试钉住两份列表相等 |
| R6 | **`shutdown` 在 Supervisor 建成前被调** | handler 闭包引用 `supervisor`（`:408`） | `initiated` 阶段 `shutdown` 判空直接 `exit(0)` |
| R7 | **SIGTERM handler 注册点前移**（若采纳 §2.2(f)） | `:455-456` 现在在 `READY` 后 | 行为改进但非 issue 要求；采纳则在 CHANGELOG 注明 |
| R8 | **第二次 `READY` 到达 host 时 handler 仍挂着** | `rpc.on` 返回的 off 未调（`:619`） | `finish` 的 `settled` 守卫（`:602-603`）已覆盖；不改 |
| R9 | e2e 在本地被 skip | `skipIf(!HAS_BUILD)`（`server-spawn-e2e.test.ts:159`） | CI 跑 build 后执行；本地开发者在 PR 说明里附 e2e 运行记录 |

### 5.2 测试计划

**core 单测**（`packages/core/src/server/__tests__/`，in-process io，沿用 `wayang-server.test.ts:63-104` 的 harness）：

1. 阶段推进：启动后依次收到 `READY{stage:'configLoaded'}`、`READY{stage:'sessionStarted', sessionId, sessionDir, workspaceDir}`，顺序与字段钉死。
2. 门槛表钉住：遍历 `METHOD` 每个方法 → 期望最低阶段（8 个配置热更 = `configLoaded`；`shutdown`、`hello` = `initiated`；其余 = `sessionStarted`）；在 `configLoaded` 阶段调 `submit_input` / `get_status` 等 → `-32003` + `data.{method, requiredStage, currentStage}`；server 不崩，之后 `sessionStarted` 阶段同方法可调通。
3. `list_skills`：两次 `READY` 之间可调；返回 `{ name, description }[]` 按名字排序；与 Supervisor 建成后的 `supervisor.skills` 列表相等。
4. `FAILED`：resume 不存在 → 收到 `FAILED{SESSION_NOT_FOUND}` + 退出码 1；锁冲突 → `FAILED{SESSION_LOCKED}` + exit 1（用两个 `runWayangServer` 抢同一 session 目录复现现有 `SessionLockedError` 路径，不是故障注入）。
5. `hello`：`initiated` 阶段返回 `{ stage }`。

**core e2e 扩展**（`server-spawn-e2e.test.ts`）：

- `spawnServer`（`:97-144`）的 `ready` 收集改成记录**全部** `READY` 帧数组（现在 `:129-133` 第一帧即 resolve）。
- 现有首例（`:160-196`）加断言：`readys.length === 2`、`readys[0].stage === 'configLoaded'`、`readys[1].stage === 'sessionStarted'`；`STATE_EVENT` delta 断言（`:174-179`）保持不动。
- 新例「两次 READY 之间 `list_skills` 可调、`submit_input` 得 `-32003`」：client 在第一帧 `READY` 后、第二帧前发请求（需要 e2e harness 暴露 `onReady(stage)` 钩子；若真实进程两帧间隔太短无法稳定插入，降级为单测覆盖并在 PR 说明里注明）。
- 现有「resume 不存在」例（`:209-241`）加断言：收到 `FAILED{SESSION_NOT_FOUND}`；stderr `not found` 断言保留。
- SIGTERM / SIGKILL / 不写 temp home 三例（`:198-206`、`:243-262`、`:264-275`）不动，作为回归守卫。

**CLI**（`apps/cli/src/client/__tests__/connect.test.ts`）：`configLoaded` 不 resolve、`sessionStarted` resolve、`FAILED` reject 且消息含 code。

**桌面**（`apps/desktop/src/main/__tests__/server-process-host.test.ts` + `helpers/loopback-server.ts`）：

- loopback helper 改为可选发两段 `READY` / 发 `FAILED`。
- 三例：只发 `configLoaded` 时 `start()` 不 resolve；`FAILED` 到达时 `start()` 立即 reject（不等 exit）且 phase 为 `fatal`；超时文案含 `last stage: configLoaded`。
- 现有 12 例全部不动（自愈 / 退避 / switch / quit 竞争语义不变）。
- `session-service` 层：`listSkills` 在 `phase === 'ready'` 走 RPC；非 ready 时 reject。

**不做**：故障注入实验（硬约束）。锁冲突用例用双实例抢锁的真实路径，不 mock 异常。

---

## 6. 待维护者定夺的点

1. **`initiated` 是否也发一次 `READY`**：issue 正文「每次进阶段发一次」（三次），验收「依次发两次」。建议按验收（两次），`initiated` 只能通过 `hello` 观测。
2. **`failed` 的载体**：`READY{stage:'failed'}`（issue 原文）vs 独立 `NOTIFY.FAILED`（本方案建议，§2.2(d)）。
3. **`hello` 是否本期做**：建议做（§2.2(e)），否则 `initiated` 阶段无法正向测试。
4. **桌面 skill 面板在 `listSkills` 失败时的现成行为核实**（R4）：issue 作者断言为现成行为，实施前读 `apps/desktop/src/renderer/main-window/pages/chat/` 的 skill 候选面板确认。
5. **SIGTERM 注册点是否前移**（§2.2(f)、R7）：行为改进，超出 issue 字面范围。
6. **是否并入 1.2.0**（§4.3）：技术上是「有限重排」而非重构，体量约 480 行；取舍在于 1.2.0 是否要容纳一项用户不可见的结构收益。

---

## 建议 CHANGELOG 条目草稿

> ### 桌面端 → 功能迭代
>
> - **server 启动分阶段，skill 列表改走 RPC**：server 启动改成 `initiated → configLoaded → sessionStarted` 三阶段，每个 RPC 方法按「最低可用阶段」登记：配置热更与新加的 `list_skills` 在会话起来之前就能调，会话方法在阶段未到时返回结构化错误（`-32003`）而不是让进程不应答；就绪通知带 `stage`，一次启动发两次（`configLoaded`、`sessionStarted`），桌面与 CLI 的 client 都等到 `sessionStarted` 才接会话。会话起不来（会话不存在、被其他进程锁住）时先发一帧结构化失败再退出，退出码与 stderr 不变。桌面主进程不再直接 import core 的 `SkillRegistry` / `resolveSkillDirs`，composer 的 skill 候选面板改走 `list_skills`，切换 / 自愈期间的行为不变。此为 core 行为，随桌面包内联生效，CLI 下次发版再记进它的 CHANGELOG（方案：[docs/develop/desktop-v1.2.0/server-lifecycle-stages.md](../../docs/develop/desktop-v1.2.0/server-lifecycle-stages.md)；#145）
