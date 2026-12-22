# 「中间过程」分组「历时」实时走表方案（desktop v1.1.1）

- 来源：主仓草稿 `.agents/tmp/plan-elapsed-timer-v2.md` 正式化落盘；该草稿第一部分是对旧稿 `.agents/tmp/plan-elapsed-timer.md`（puppet 产出）的逐条 review，第二部分是重写后的完整方案，本文按原结构合并保留。
- 调查基线：main @ 2026-12-22，只读；所有结论均附 file:line，未核实处标「待验证」。
- 本文不新增草稿之外的技术主张；file:line 原样保留。

---

## 1. 症状与根因

症状：折叠「中间过程」分组的「历时」不走表——轮次进行期间数字冻住，直到组内有新行 commit 才跳一下。

根因：「历时」是纯派生静态差（`signal-group.tsx:42` → `signal-groups.ts:188-194`），组件无定时器，只有新行 commit 才重渲染。**而轮次的墙钟时间大部分花在 worker 执行、controller 空闲等待信号上（`controller-loop.ts:116 waitForSignal`），这段时间没有任何 commit**——所以「等新行 commit 再重算」永远等不到。

对应渲染与取值链：`apps/desktop/src/renderer/main-window/pages/chat/parts/signal-group.tsx:42,108` 渲染「历时」，值来自 `:42` 的 `useMemo(signalGroupDuration(items), [items])`；`signalGroupDuration` = 组内末行 timestamp − 首行 timestamp（`apps/desktop/src/renderer/main-window/pages/chat/signal-groups.ts:188-194`），格式化 `formatGroupDuration`（`:179-185`）。

---

## 2. 对旧稿的 review 结论

图例：✅ 成立（经独立核实）｜❌ 错误｜⚠️ 有风险/不完整｜⬜ 缺失

### 2.1 根因部分

| # | 旧稿结论 | 判定 | 核实证据 / 说明 |
| --- | --- | --- | --- |
| R1 | 「历时」渲染在 `parts/signal-group.tsx:108`，值来自 `:42 useMemo(signalGroupDuration(items), [items])` | ✅ | `apps/desktop/src/renderer/main-window/pages/chat/parts/signal-group.tsx:42,108`，逐字核对无误。 |
| R2 | `signalGroupDuration` = 组内末行 timestamp − 首行 timestamp（`signal-groups.ts:188-194`）；格式化 `formatGroupDuration`（:179-185） | ✅ | `apps/desktop/src/renderer/main-window/pages/chat/signal-groups.ts:179-194`。 |
| R3 | 组件无 timer，只有 `items` 引用变化（`chat-area.tsx:106-110 → :148`）或 `open` 切换才重渲染；「两行 commit 之间（长工具执行期）不走表」 | ✅（但结论的推论见 L1） | `signal-group.tsx` 全部 effect 仅 :45-51（reveal 事件）与 :56-78（IntersectionObserver），无 interval；`timeline-block.tsx:36` `memo` 进一步保证只有 props 变化的块重渲染；`chat-area.tsx:106-110` 由 `conversation.entries` 派生，`:148` 由它派生 blocks。 |
| R4 | composer 的 MobX store 只有草稿字段（`session-view-store.ts:25-26, 33-34`），进行中语义在共享 slice `SLICE.busy`（`store.ts:253 useBusy` / :307），经 `chat-page.tsx:34 → ChatArea prop` | ✅ | 实际路径 `apps/desktop/src/renderer/main-window/stores/session-view-store.ts:25-26,33-34`；`apps/desktop/src/renderer/shared/lib/store.ts:252-254`（`useBusy`），`:307` 为非 hook 选择器；`chat-page.tsx:34,78`；`chat-area.tsx:29,74`；轮次目录 `chat-area.tsx:140-143` → `shared/lib/chat-metrics.ts:97` `running: busy && isLastUser`。 |

### 2.2 「分组包含最新进行中轮次」判定

| # | 旧稿结论 | 判定 | 核实证据 / 说明 |
| --- | --- | --- | --- |
| L1 | live 组 = `busy && blocks.at(-1).kind === 'group'` | ⚠️ **半对：结构判定对，「进行中」判定错** | 结构部分 ✅：分组只吃 `conversationItems`（`chat-area.tsx:148`），流式行（:113-116）与未读信号（:117-120）在 blocks 之后单独渲染（:271-281 之后）；user 行是锚点（`signal-groups.ts:31`），所以「最后一个块是组」⇔ 该组贴着最后一条 user 之后 ⇔ 含最新轮次的已提交行。<br>**进行中部分 ❌**：`SLICE.busy` 只在 **单次 controller 激活** 期间为 true——`packages/core/src/services/agents/controller-agent/turn-run.ts:39` 置 true、`:43 finally` 置 false；controller 循环每批信号唤醒一次、`run()` 返回后即 `waitForSignal()`（`packages/core/src/services/controller-loop.ts:97-116`）。**worker 执行期（中间过程分组的绝大部分墙钟时间）busy=false**。按旧稿实现，走表只发生在 controller 短暂运行的几秒内，worker 等待期完全冻住——这正是症状所处时段，症状基本仍在。旧稿「待验证 2」的答案是否定的。 |
| L2 | 尾部 < `MIN_GROUP`（=2）不成组 → 无 live 组 | ✅ | `signal-groups.ts:45,54-58`。 |

### 2.3 方案部分

| # | 旧稿结论 | 判定 | 核实证据 / 说明 |
| --- | --- | --- | --- |
| P1 | 定时器放组件内（`SignalGroup` 加 `live` prop，`useNow(live, 500)`），不放 store | ✅ | `workers/use-now.ts:7-16` 已参数化且 active 门控；放组件内可让 tick 只重渲染 `SignalGroup` 自身（`children` 为同一 ReactNode，不重渲染行），`TimelineBlock` memo 不受影响。 |
| P2 | 「500ms 与 `THINKING_TICK_MS` 同拍」 | ⚠️ 措辞误导 | 仅周期相同。`thinking.tsx:63,74-87` **刻意不用 setInterval**，按 startedAt 对齐 500ms 刻度使秒数准点翻转；`useNow` 是裸 `setInterval`。两者锚点不同（组首行 vs 思考开始），本就无需同相，但不该声称「同拍」。见 §3.3 的取舍。 |
| P3 | `duration = live ? formatGroupDuration(now - items[0].timestamp) : signalGroupDuration(items)` | ❌ 有缺陷 | 绕过了 `signalGroupDuration` 的两道口径：`span < 1000` 不显示、`!Number.isFinite` 不显示（`signal-groups.ts:191-192`）。live 分支会在 <1s 时显示「0 秒」，与 :187 注释「不足 1 秒不出」矛盾。应改为给 `signalGroupDuration` 加可选终点参数，口径集中一处（见 §3.2）。旧稿「无需改 signal-groups.ts」因此不成立。 |
| P4 | 启停：「轮次完成：busy 翻 false → 定格」 | ❌ 前提错 | 同 L1：busy 翻 false 只是「本次激活结束」，不是轮次收尾。一个轮次内 busy 会 true/false 翻转多次。 |
| P5 | 只有这一个组挂 timer，其余零开销 | ✅ | 由 L1 结构判定 + `useNow` 门控共同保证。 |

### 2.4 边界部分

| # | 旧稿结论 | 判定 | 核实证据 / 说明 |
| --- | --- | --- | --- |
| E1 | 后台/休眠节流：绝对时间现算，恢复即准，无漂移 | ✅ | `useNow` 每 tick `Date.now()`，历时按 `now − first` 现算（§3.2 保持这一点）。 |
| E2 | 多分组并发进行中不可能 | ✅ | 单 controller、单 `busy`；user 行为锚点使 live 组只能是尾组；`buildSignalGroups`/`SignalGroup` 仅 `chat-area.tsx`/`timeline-block.tsx` 引用（grep 核实），worker 侧页不用分组。 |
| E3 | 定格回跳：末行 commit 早于 busy 翻转 >1s 则小幅回跳，建议不处理 | ⚠️ 低估 | assistant 行的 `timestamp` = `buildAssistantEntry` 调用时刻（step 结束，`packages/core/src/services/agents/utils/build-assistant-entry.ts:53`），与 busy=false 相差仅生成器收尾，这部分成立。但**纯 skip_reply 步骤不显示**（`packages/shared/src/display.ts:81-83` 返回 null），末条可见行可能是更早的工具步骤/信号行，回跳上界 = 最后一个隐藏步骤的时长（推理可达数秒）。见 §3.5。 |
| E4 | 格式口径沿用 `formatGroupDuration`，<1s 不显示 | ✅（但 P3 把它丢了） | `signal-groups.ts:179-185,191-192`。 |
| E5 | 既有测试 `signal-group.test.tsx:71` 断言静态「历时 2 分 23 秒」，需补 live 用例 | ✅ | 文件 `parts/__tests__/signal-group.test.tsx:71`；该文件 :125-146 已用 `vi.useFakeTimers`，可直接复用。 |

### 2.5 旧稿「待验证」的答案

| # | 旧稿待验证 | 结论 |
| --- | --- | --- |
| V1 | 未消费 signal 何时 drain 进 entries | **已解决**：在被消费的那次激活开头一次写入（`turn-run.ts:75-79 appendEntries`），且 busy=true（:39）先于它。影响：仅使 `items` 引用变化，不改变本方案判据。 |
| V2 | busy 翻 false 是否严格等于轮次收尾 | **已解决，否**：见 L1。 |

### 2.6 旧稿缺失项（⬜）

- ⬜ **「进行中」的正确定义**——最关键缺失（L1/P4）。
- ⬜ 1s / NaN 门槛在 live 分支的保留（P3）。
- ⬜ 新激活开始时的瞬态误判窗口：`turn-run.ts:39` busy=true 早于 `:79` 把 user 输入写进 entries；若两条状态推送不同批，上一轮尾部组可能被判 live 一帧（显示跳到「首→now」再回来）。毫秒级、无害，记为已知瞬态（待验证：推送是否批处理）。
- ⬜ `useNow` 的 `now` 初值是挂载时刻（`use-now.ts:8`）：live 翻 true 的首帧用的是陈旧 `now`，effect 跑完（:11 `setNow(Date.now())`）才修正；一帧内的中间值，无害。
- ⬜ ESC 中断路径：`recordUserAbort`（`turn-run.ts:191-222`）提交 interrupted assistant 行并追加 `subtype: Interrupted` 的系统行；后者非 error，按 `isGroupAnchor`（`signal-groups.ts:34`）**进组**作为末行——停表后定格值正确，无需特殊处理，但应在方案里写明（§3.4 已写入）。
- ⬜ `chat-area` 接线层的测试点（哪一组拿到 live）。
- ⬜ `apps/desktop` 的 `CLAUDE.md`「Ask before adding test cases」——列测试点可以，真正加用例前需维护者确认。

**review 一句话结论**：旧稿的核心错误是「进行中」判定（L1/P4）——`SLICE.busy` 只覆盖 controller 激活期，worker 执行期 busy=false，按旧稿实现症状基本仍在；v2 改用 `inFlight = busy ∪ 任务在途`（§3.1），并把历时口径集中回 `signalGroupDuration`（P3，§3.2）。

---

## 3. v2 方案

### 3.1 「live 组」判定（修正旧稿核心错误）

**结构条件**（沿用旧稿，已核实）：

```
tailGroup = blocks.at(-1)            // blocks = buildSignalGroups(conversationItems), chat-area.tsx:148
isTailGroup = tailGroup?.kind === 'group'
```

理由：user 行是锚点，尾组必在最后一条 user 之后；流式行与未读信号不在 blocks 内。

**进行中条件**（修正）：`busy` 不够，需要「controller 时间线仍有在途工作」。renderer 现有可用 slice（`apps/desktop/src/shared/ipc-contract.ts:54-71`）：

| 候选 | 来源 | 覆盖 | 不覆盖 |
| --- | --- | --- | --- |
| `SLICE.busy` | `turn-run.ts:39/43` | controller 正在生成 | worker 执行期 |
| `SLICE.tasksRunning` / `SLICE.tasksPending` | `packages/core/src/services/task-execute-engine/task-lifecycle.ts:48-80`；hook `store.ts:277-288 useTasks` | worker 执行、排队 | 已无任务但 controller 还没写最终回复的瞬间（由 busy 补上） |
| `SLICE.pendingInquiry` | `store.ts:264` | worker 提问等用户答 | 该期间任务本就 running，冗余 |

**建议值**：

```
inFlight = busy || tasks.running.length > 0 || tasks.pending.length > 0
liveGroupId = inFlight && isTailGroup ? tailGroup.id : undefined
```

理由：

- `busy || 任务在途` 的并集正好覆盖「中间过程」的全部生命周期：controller 自己在跑（busy）、或它派出的任务在跑/排队（tasks）；两者都空 = 这一段确实结束了。
- 只用 renderer 已订阅的 slice，零 core 改动；与「进行中指示」「轮次目录」共用 busy，口径可解释。
- 不引入 `activeWorkers`/`pendingInquiry`/未读信号：它们都是上面三项的子集或瞬态，加了只增复杂度。

**不推荐的替代**：

- 仅 `busy`（旧稿）：实现最简，但不覆盖 worker 等待期，症状基本仍在（§2.2 L1）。
- core 侧新增「轮次在途」标志（按 rootTurnId 链判定）：最精确，但要动 `packages/core` + 协议 + slice 表，超出 1.1.1 修复范围；若维护者对「历史任务仍在跑时尾组走表」有异议再考虑。

**已知瞬态**（接受，不处理）：

- 新激活开始时 `busy=true`（`turn-run.ts:39`）早于 user 输入入 entries（`:79`）：若推送不同批，上一轮尾组被判 live 一帧。待验证：状态推送是否批处理。
- 旧轮次遗留的长任务仍在跑时，新轮次若以工具步骤结尾（无正文），尾组会走表——语义上仍是「中间过程未完」，可接受。

### 3.2 历时计算（修正旧稿 P3，口径集中）

`signal-groups.ts` 的纯函数加可选终点：

```ts
/** `until` 给出时（live 组）算「首行 → until」，否则「首行 → 末行」；1 秒门槛与时间戳校验不变。 */
export function signalGroupDuration(items: DisplayItem[], until?: number): string | undefined {
  const first = items[0]?.timestamp;
  const last = items[items.length - 1]?.timestamp;
  const span = (until ?? last ?? Number.NaN) - (first ?? Number.NaN);
  if (!Number.isFinite(span) || span < 1000) return undefined;
  return formatGroupDuration(span);
}
```

`SignalGroup` 内：

```ts
const now = useNow(live, 500);                       // workers/use-now.ts:7，不改
const duration = useMemo(
  () => signalGroupDuration(items, live ? now : undefined),
  [items, live, now],
);
```

- live：首行 → now，每 tick 现算（绝对时间，休眠恢复即准）。
- 停表：回到 末−首，定格。
- <1s 不显示、时间戳不全不显示——两条口径与静态路径一致。

### 3.3 定时器位置与 500ms 节拍

- 位置：`SignalGroup` 组件内，`useNow(live, 500)`。tick 只触发该组件自身 setState；`children` 同一 ReactNode 不重渲染，`TimelineBlock`（memo）不重渲染，`ChatArea` 不重渲染。只有 live 组挂 interval。
- 与 `THINKING_TICK_MS`（`thinking.tsx:63`）的关系：**周期相同（500ms），相位无关**。两者锚点不同（组首行 timestamp vs 思考 startedAt），不需要共用时钟。差别：`useNow` 用 `setInterval`，秒数翻转相对真实秒沿最多滞后 <500ms；`thinking` 为对齐刻度用自排 setTimeout。对「· 历时」这种次级灰字，≤500ms 滞后可接受；**不建议**为对齐改 `useNow`（会牵动 `worker-panel.tsx:59`、`worker-side-page.tsx:72` 两个现有消费者）。若维护者要求准点翻转，可给 `useNow` 加可选 `alignTo` 参数——留作后续，不在本次。
- 不取 1000ms：与思考框同一节拍视觉一致（两处数字同频变化），且 500ms 让 live 翻 true 后最多 500ms 内出现「1 秒」。

### 3.4 停表时机（修正旧稿 P4）

| 事件 | 效果 |
| --- | --- |
| `inFlight` 翻 false（busy=false 且无 running/pending 任务） | `live=false` → 定格 末−首，interval 清理（`use-now.ts:13`） |
| 最终正文回复 commit | 成为锚点行，尾组不再是最后一块 → `liveGroupId=undefined`，同上 |
| 新 user 消息 commit | user 行为锚点，同上 |
| ESC 中断 | busy=false；interrupted 系统行进组作末行（`turn-run.ts:208-221`，非 error 行按 `signal-groups.ts:34` 进组）→ 定格值含中断时刻，正确 |
| 切会话 / 卸载 | `conversation.entries` 重置 → blocks 重建；effect cleanup 清 interval |

### 3.5 定格回跳（修正旧稿 E3 的上界）

live 期间显示「首→now」，停表瞬间切到「末−首」。末行 timestamp：

- assistant 行 = step 结束时刻（`build-assistant-entry.ts:53` nowISO 于 onStep）；
- signal 行 = 信号产生时刻（`display.ts:235`，worker 侧时间）。

回跳幅度 = 停表时刻 − 末行时刻。典型路径（最后一步是正文回复）几毫秒；**但纯 skip_reply 步骤不显示**（`display.ts:81-83`），若轮次以隐藏步骤收尾，末条可见行更早，回跳可达该隐藏步骤的推理时长（数秒）。

建议：**先不做缓解**，保持派生纯函数；验收时观察。若肉眼明显，再做最小缓解——`SignalGroup` 内 `useRef` 记录 live 期间的最大 span，停表后取 `max(末−首, 记录值)`（组 id 不变时首行固定、真实值单调增，取 max 安全）。

### 3.6 边界情况汇总

| 情况 | 结论 |
| --- | --- |
| 后台/休眠节流（Chromium 隐藏 ≥1s、遮挡可到分钟级） | 绝对时间现算，恢复第一拍即正确，无累积漂移；后台期间数字冻住可接受 |
| 多分组并发 live | 不可能（单 controller、user 锚点切分、worker 侧页不用分组） |
| 尾部 <2 行 | 不成组，无「历时」，不计时 |
| 时间格式口径 | 沿用 `formatGroupDuration`（`signal-groups.ts:179-185`）：<60s「N 秒」；<60min「N 分 M 秒」/整分「N 分」；≥1h「N 小时 M 分」（秒省略）。live/静态同一函数 |
| 组跨多次激活持续追加 | 组 id = 首行 id 不变（`signal-groups.ts:55`），组件实例不重挂，timer 不重启；新行 commit 使 `items` 变化只重算 useMemo |
| 历史任务仍在跑 + 新轮次以工具步骤收尾 | 尾组走表（语义：中间过程未完），接受 |
| `useNow` 首帧陈旧 `now` | 一帧内中间值，effect 立即修正，不处理 |

### 3.7 改动文件清单

| 文件 | 改动 | 相对旧稿 |
| --- | --- | --- |
| `apps/desktop/src/renderer/main-window/pages/chat/signal-groups.ts` | `signalGroupDuration(items, until?)` 加可选终点 | **新增**（旧稿说不改） |
| `apps/desktop/src/renderer/main-window/pages/chat/parts/signal-group.tsx` | 加 `live: boolean` prop；`useNow(live, 500)`；duration 按 live 分支 | 同旧稿，但经 `signalGroupDuration` |
| `apps/desktop/src/renderer/main-window/pages/chat/parts/timeline-block.tsx` | 透传 `live` | 同旧稿 |
| `apps/desktop/src/renderer/main-window/pages/chat/chat-area.tsx` | `useTasks()`（`store.ts:277`）取 pending/running；派生 `inFlight`、`liveGroupId`；按 `block.kind==='group' && block.id===liveGroupId` 传 live | **判定改为 busy ∥ 任务在途** |
| `apps/desktop/src/renderer/main-window/pages/chat/__tests__/signal-groups.test.ts` | `until` 参数用例 | **新增** |
| `apps/desktop/src/renderer/main-window/pages/chat/parts/__tests__/signal-group.test.tsx` | live 走表/停表用例 | 同旧稿 |
| `apps/desktop/src/renderer/main-window/pages/chat/__tests__/chat-area.test.tsx` | 接线用例（尾组 live、锚点后不 live） | **新增** |
| （不改）`workers/use-now.ts`、`thinking.tsx`、`packages/core`、`shared/ipc-contract.ts` | — | — |

### 3.8 测试点（加用例前按 apps/desktop/CLAUDE.md 先征询维护者）

`signal-groups.test.ts`：

1. `signalGroupDuration(items, until)`：until − first ≥1000 → 格式化；<1000 → undefined；until 省略 → 旧行为不变。

`signal-group.test.tsx`（已有 fake timers 基建 :125-146）：

2. `live=true`，`items` 首行 timestamp = T0，挂载时 Date.now ≈ T0+3s：推 500ms → 文案含「4 秒」；再推 500ms → 「5 秒」（走表）。
3. 同一挂载 `live` true→false：文案回到 末−首 的静态值（停表）。
4. `live=true` 但 now − first <1000：不出现「历时」（门槛保留）。
5. 失败路径：`items[0].timestamp` 为 NaN → live 下也不出文案。

`chat-area.test.tsx`（已有 `ChatArea busy` 渲染基建 :54,116,378）：

6. busy=true、尾块为组 → 该组走表；尾块为正文 assistant 行 → 前面的组不走表。
7. busy=false 但 tasks.running 非空、尾块为组 → 走表（本方案与旧稿的判别点）。

### 3.9 待验证

- 状态推送（`dynamicState.busy` 与 `conversation`）是否同批到达 renderer——决定 §3.1「已知瞬态」是否可见；预期不可见。
- 切会话时 `tasks.running/pending` slice 是否随会话重置（`chat-area.tsx:99` 已按 sessionId 订阅会话；任务 slice 的重置时机未查）。
- `useTasks` 额外订阅 `tasks.history`：任务终态变化会触发 `ChatArea` 重渲染，blocks memo 稳定、代价可忽略，但未实测。
