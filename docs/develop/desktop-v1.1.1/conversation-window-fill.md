# 会话窗口扩容：默认 200→1000 条、后台分批补齐（desktop v1.1.1）

- 来源：主仓草稿 `.agents/tmp/plan-conversation-window-v2.md` 正式化落盘；本文不新增草稿之外的技术主张，file:line 原样保留。
- 维护者目标：默认加载窗口扩到现状的 5~10 倍，但不一次性加载——首批小窗口保证首屏，随后后台分批补到 ~1000 entry row。
- 基线 main @ 2026-12-22，只读调查，未改代码。沿用 #124（[issue-124-conversation-store.md](../desktop-v1.1.0/issue-124-conversation-store.md)）的概念与术语：**尾部一页（tail page）**、**游标 `before`**、**增量（delta）**、**「加载更早」**、**往上翻**。
- 标注约定：**实测**＝有 file:line 证据；**推断**＝由代码结构推出、未跑过；**待验证**＝需要真机/性能测量才能定。

---

## 1. 结论先行

| 项 | 现状（实测） | 建议（1.1.1） |
| --- | --- | --- |
| 首屏尾部一页 | 200 条（server 默认） | **不变，200**。首屏路径零改动 |
| 触顶「加载更早」每批 | 200 条（`CONVERSATION_PAGE_LIMIT`） | **不变，200**，后台补齐复用同一动作 |
| 会话打开后的默认窗口 | 200（要多少靠手翻） | **1000**（5×），首批 200 + 后台 4 批×200，错峰补齐 |
| 调度 | 无 | 新 hook `useBackgroundFill`：首屏落地后 300ms 起，每批落地后再等 200ms 取下一批 |
| 取消 | — | 切会话 / 卸载 / 懒新会话 / 批失败或游标不动 / 到目标 / 到头；用户上滚**不取消**，前台触顶加载优先 |
| 渲染侧 | 时间线无虚拟化（只有轮次导航栏用了 react-virtual） | 首版**不加虚拟化**；加一道性能门禁，不达标再做 `content-visibility` |
| server / core / main / preload | — | **不改**。只改 renderer 的 2 个文件 + 新增 1 hook + 1 测试 |

为什么不直接 10×（2000）：见 §3.1，server 单页上限 1000 条 / 1MB、本机样本、渲染规模三方面都指向 1000 作为首版；目标值做成常量，想调到 2000 改一个数。

---

## 2. 现状（实测）

### 2.1 数字与常量

| 常量 | 值 | 位置 | 作用 |
| --- | --- | --- | --- |
| `CONVERSATION_PAGE_LIMIT` | **200** | `apps/desktop/src/renderer/main-window/pages/chat/use-conversation-stream.ts:8` | 往上翻每批条数（`:30`）+ worker 页开头一页（`:126`）。**controller 首屏那一页不经过它**，走 server 默认 |
| `DEFAULT_PAGE_LIMIT` | 200 | `packages/core/src/infra/persistence/append-only-list.ts:21` | server 侧默认页大小：controller 的 SUBSCRIBE（`wayang-server.ts:185`）与 GET_SNAPSHOT（`:335`）都用它 |
| `MAX_PAGE_LIMIT` | 1000 | `append-only-list.ts:23` | 单页条数上限，`jsonl-append-only-list.ts:200` 钳位 |
| `PAGE_BYTES_LIMIT` | 1 MB | `append-only-list.ts:25` | 单页字节上限，超了从游标一侧起截断（`jsonl-append-only-list.ts:217-249`）。按 #124 文档的「平均一条 2 KB」（[issue-124-conversation-store.md:197](../desktop-v1.1.0/issue-124-conversation-store.md)）折算 **一页实际最多约 500 条** |
| `DEFAULT_CACHE_ENTRIES` | 500 | `jsonl-append-only-list.ts:41` | server 内存里正文缓存条数，读到更早的按偏移补进，只增不减（文档 `:198-199`） |
| `subscribeWorkerConversation(limit = 200)` | 200 | `apps/desktop/src/main/server-process-host.ts:305` | worker 页订阅的默认 limit |
| `rootMargin` | 200px | `apps/desktop/src/renderer/main-window/pages/chat/use-prepend-anchor.ts:55` | 「加载更早」哨兵提前 200px 触发 |

> 结论：**现状默认窗口 = 200 条**，且 200 这个数在 renderer 与 server 两端各自写了一遍（renderer 的常量管不到 controller 首屏）。

### 2.2 数据读取链路

**(a) 首屏 / 会话打开（controller）**

```
renderer store.rehydrate()                     store.ts:161-165（slices.clear → pullAndSeed）
  └ wayang.getInitialState()                   session-service.ts:134 → server-process-host.ts:280-292 getSnapshotSlices
      └ 对 STATE_SLICE_PATHS 逐项 rpc GET_SNAPSHOT { target, path }   ipc-contract.ts:54-70（conversation 在 :55）
          └ wayang-server.ts:329-338：path === 'conversation' → readPage({ kind: 'controller' })
              不收 limit 参数 → 默认 200 条、≤1MB   jsonl-append-only-list.ts:194-249
  └ slices.set(key, applyConversationEvent(EMPTY, tailPage))   store.ts:171
  └ notifySlice → useSliceValue 重渲染       store.ts:203-205, 218-223
```

- 首屏那一页的来源是 **GET_SNAPSHOT 快照扫一遍**，不是 SUBSCRIBE 的握手页：main 订阅 controller 对话时不传 limit（`server-process-host.ts:485-489`），server 把握手页作为 SUBSCRIBE 的响应返回（`wayang-server.ts:195-204`），main 的回调把第一次 `opening` 吞掉、不发渲染层（`:313-318` 同款写法），渲染层只靠 `getInitialState` 拿到尾部。
- 切会话：`session-menu.tsx:68-84` `runSwitch` → `action()`（IPC 切换）→ `wayangStore.rehydrate()`；懒新会话：`session-lazy.ts:43` 同样 `rehydrate()`。server 重启后的 replay 再扫一遍 GET_SNAPSHOT（`server-process-host.ts:496-502`）。
- 落到哪个 slice：`SLICE.conversation = 'controllerAgent:conversation'`（`ipc-contract.ts:74`），值是 `ConversationStream { entries, pending, before, closed }`（`packages/shared/src/conversation-stream.ts:15-24`）。store 对 conversation 类 key 走 `applyConversationEvent` 而不是整份替换（`store.ts:95-101`）。

**(b) 往上翻一批**

```
loadEarlier()（ChatArea 按钮 / 哨兵）
  └ useLoadEarlier  use-conversation-stream.ts:43-60（inFlight 单飞）
      └ loadEarlierInto  :26-37：stream = wayangStore.conversationOf(key)；hasEarlier(stream) 看 before !== null
          └ wayang.readList({ list: 'controller', before: stream.before, limit: 200 })   :30
              └ wayang-api.ts:52 → preload → session-service.ts:405 typedHandle(IPC.readList) → rpc METHOD.LIST_READ
                  └ wayang-server.ts:372-375：limit = optionalInt(…, DEFAULT, 1, MAX)
                      └ list.readPage({ before, limit })   jsonl-append-only-list.ts:194-249
          └ wayangStore.prependConversation(key, page)   store.ts:113-116 → prependConversationPage（conversation-stream.ts:103-111）
              older 去重后接最前，before 换成 page.before
```

- ipc 层校验：`readList.limit` 必须是正整数（`ipc-contract.ts:399-400`），上不限，server 钳到 1000。
- 游标对不上（页面还在时换了会话）→ server `INVALID_PARAMS` → renderer 吞掉不接（`:34-36`），已有测试（`__tests__/use-conversation-stream.test.tsx:160`）。

**(c) session jsonl**：server 的 `JsonlAppendOnlyList`，首次整读建偏移索引，正文缓存最近 500 条，更早的按偏移补读（`jsonl-append-only-list.ts` 文件头注释 `:9` 与 `:41`）。读 1000 条 = 把缓存扩到 1000，一次 `list_read` 命中内存即返回，不每次读盘。

### 2.3 首屏路径

1. `pullAndSeed` 一次性 seed 全部 slice 后再 notify（`store.ts:168-181`），所以 **首屏就是 200 条一起渲染**，没有再分批。
2. `ChatArea` 拿到 stream → `entriesToDisplayItems`（`chat-area.tsx:106-110`）→ `buildSignalGroups`（`:148`）→ `blocks.map(<TimelineBlock/>)`（`:271-281`）。
3. 吸底：`conversationItems` 变化 → `settle()` 压到底 + rAF 再压一次（`chat-area.tsx:185-200`）。
4. 「加载更早」按钮只在 `hasEarlier` 时渲染（`:258-270`）。

### 2.4 触顶分页触发器

- **锚点**：`usePrependAnchor`（`use-prepend-anchor.ts:9-30`）。取之前记 `{ scrollHeight, scrollTop, from: entries[0].uuid }`，`firstKey` 变了就在 `useLayoutEffect` 里 `scrollTop = top + Δheight`。**只有经 `loadEarlierAnchored()` 发起的取页才有锚**；直接改 store 的 prepend 不校正视口。
- **自动触发**：`useAutoLoadEarlier`（`:36-60`），`IntersectionObserver` root = 滚动容器、rootMargin 底部 200px；`enabled = hasEarlier && !loadingEarlier`（`chat-area.tsx:97`），每次 enabled 翻转重建 observer，哨兵在视口内即再触发一次。
- **单飞**：`inFlight` ref，在飞时再调空操作（`use-conversation-stream.ts:48-56`）。
- **短会话场景**：尾部 200 条填不满视口时，哨兵一挂上就 intersecting → 自动连续取到头（推断：observer 初次回调即触发；enabled 随 loadingEarlier 翻转重建，再触发）。这其实已经是「填满视口为止」的自动补齐，只是目标不是固定条数。

### 2.5 渲染侧

- 时间线**没有虚拟化**：`blocks.map` 全量渲染（`chat-area.tsx:271-281`）。`@tanstack/react-virtual` 只在轮次导航栏用（`parts/turn-nav.tsx:2, 63`，固定行高 10px、overscan 6），依赖已装（`apps/desktop/package.json:36`）。
- 行级 memo：`TimelineBlock`（`parts/timeline-block.tsx:36`）与 `assistant-row / user-row / system-row / signal-row` 都是 `memo`。
- 但每次 `entries` 变化，`buildSignalGroups` 重建全部 block 对象（`signal-groups.ts:49-71`，每次 `push` 新对象）→ `TimelineBlock` 的 `block` prop 全是新引用 → **所有 block 重渲染**（推断）。现在每次往上翻就这样，只是规模 200→400；扩到 1000 后每次补批重渲染 ~1000 条。
- O(n) 派生：`entriesToDisplayItems`（`:106`）、`usePairLookups`（`:134`）、`buildTurnDirectory`（`:140-143`）、`buildSignalGroups`（`:148`），每次 `entries` 变各跑一遍。
- worker 页同一套：`workers/worker-conversation.tsx:80-82`（锚点 + 哨兵）、`:150`（按钮），开头一页 limit 200（`use-conversation-stream.ts:126`）。

---

## 3. 扩容分批方案

### 3.1 目标值与理由（可调参数）

所有数字集中在 `use-conversation-stream.ts`，与 `CONVERSATION_PAGE_LIMIT` 并排：

| 参数 | 建议值 | 理由 |
| --- | --- | --- |
| `CONVERSATION_PAGE_LIMIT`（现状，不改） | 200 | 首屏与每批共用的批大小；server 默认值相同（`append-only-list.ts:21`），一页 ≈ 400 KB（2 KB/条）IPC 单消息可接受 |
| `CONVERSATION_FILL_TARGET` | **1000**（5×） | ① 等于 server 单页上限 `MAX_PAGE_LIMIT`（`append-only-list.ts:23`），再大也得拆批，没有「少取几次」的收益；② #124 文档本机 55 个对话文件都在 500 条以内（[issue-124-conversation-store.md:197](../desktop-v1.1.0/issue-124-conversation-store.md)），1000 实际上≈全量，10× 没有样本能证明收益；③ 渲染侧无虚拟化，1000 条 × memo 行是能靠 profiling 验证的上限（§3.6）。**要 10× 改这一个数即可**（2000 = 10 批） |
| `CONVERSATION_FILL_BATCH` | 200（= `CONVERSATION_PAGE_LIMIT`） | 复用 `loadEarlier`，不动 `readList` 的入参形状；单批 ≤1 MB 页上限 / ≤400 KB 实际 |
| `CONVERSATION_FILL_FIRST_DELAY_MS` | **300** | 首屏 tail 落地 → 吸底 effect → rAF 二次压底（`chat-area.tsx:185-200`）之后，让首帧先出 |
| `CONVERSATION_FILL_INTERVAL_MS` | **200** | 错峰：上一批落地 + 一次完整重渲染（所有 block 重渲染，§2.5）后再取下一批；4 批总耗时 ≈ 300 + 4×(RTT≈20 + 200) ≈ **1.2~1.5 s** 补满 1000 |
| `CONVERSATION_FILL_MAX_BATCHES` | **8** | 硬上限防死循环：正常 4 批；1 MB 截断让某批不足 200 时会多取几次，8 批封顶 |
| （可选）`CONVERSATION_FILL_PAUSE_ON_SCROLL_MS` | 不设（首版） | 见 §3.4「用户交互」 |

**首批为什么不缩小 / 不放大**：200 已经是首屏现状，维护者反馈的是「默认窗口太窄」而非「首屏太慢」，首屏路径一行不改风险最低。若将来想让首屏更快，改的是 server GET_SNAPSHOT 接受 `limit`（`wayang-server.ts:329-338` 现在不收）——不在本次范围。

### 3.2 首批（同步）

= 现状尾部一页 200，走 `getInitialState` 快照（§2.2a）。**不改**。

### 3.3 后台分批调度

新 hook `useBackgroundFill`，挂在 `chat-area.tsx:94-97` 那一组旁边，入参全部是现成的：

```ts
useBackgroundFill({
  sessionId,                 // 身份：换了就整套重来
  hasEarlier,                // 还有更早的
  loadingEarlier,            // 前台/后台有一批在飞
  loadedCount: conversation.entries.length,
  cursor: conversation.before,          // 批落地后看它动没动
  fill: loadEarlierAnchored,            // 必须走带锚的那条（§3.5）
});
```

行为（伪代码，常量名同上表）：

```
mount / sessionId 变 / (entries 从空变成非空 = 尾部页落地):
  batches = 0; timer = setTimeout(step, FILL_FIRST_DELAY_MS)

step():
  if (!hasEarlier) return                       // 到头
  if (loadedCount >= FILL_TARGET) return         // 到目标（CONVERSATION_FILL_TARGET）
  if (batches >= FILL_MAX_BATCHES) return       // 封顶
  if (loadingEarlier) { timer = setTimeout(step, FILL_INTERVAL_MS); return }  // 前台优先，让路
  beforeAtFire = cursor
  fill()                                        // 经 usePrependAnchor 记锚 → loadEarlier
  batches++
  // 等这一批落地（loadingEarlier true→false），在 effect 里：
  //   cursor === beforeAtFire → 批失败或游标不动 → 停
  //   否则 timer = setTimeout(step, FILL_INTERVAL_MS)

cleanup(): clearTimeout
```

- 调度原语用 **`setTimeout` 链**，不上 `requestIdleCallback`：Electron/Chromium 支持 rIC，但 rIC 的触发时机在测试里要 mock，且 200ms 的固定错峰已经足够「让路」——首屏后的几秒里主线程本来就不忙。保持最简（CLAUDE.md：避免过度设计）。
- 「尾部页落地」用 `entries.length > 0` 判定；空会话（新会话、懒新会话）`before === null` → `hasEarlier` 为 false → 不启动。
- 每批都经 `readList` 走完整 IPC（§2.2b），4 批 = 4 次 IPC + 4 次 server 内存读，不读盘（§2.2c）。

### 3.4 取消 / 暂停条件

| 条件 | 处理 | 依据 |
| --- | --- | --- |
| **切会话**（`connection.sessionId` 变） | 清 timer，新会话尾部页落地后重新从首批算起 | effect 依赖 `sessionId`；`rehydrate` 会 `slices.clear()`（`store.ts:162`），旧游标随之作废 |
| **懒新会话** | `resetSlices()` 清空 → `hasEarlier` false → 自然停，不触发 | `store.ts:119` 注释；`session-lazy.ts:43` |
| **卸载**（切到设置页，`ChatPage` 卸载） | cleanup 清 timer；回到 chat 页重挂载，从当前 `entries.length` 继续（已补的还在 store 里，不重取） | `App.tsx` 按路由挂载（[main-window-ui-store-plan.md:11](../desktop-v1.1.0/main-window-ui-store-plan.md)） |
| **批失败 / 游标不动** | 停，不重试 | `loadEarlierInto` 吞错不接（`:34-36`）；cursor 不变即视为失败 |
| **到目标 / 到头 / 封顶** | 停 | §3.3 |
| **用户上滚 / 点「加载更早」** | **不取消**，前台优先：后台 step 看到 `loadingEarlier` 就等下一拍。用户的取页与后台补齐走同一个 `loadEarlier`（同一个 `inFlight`），先后顺序由谁先到决定，数据都接在最前，不会乱 | §2.4 单飞；用户上滚的目的（看更早）和后台补齐目的一致，取消反而让快滚的用户退回旧体验 |
| **用户输入 / 其它交互** | 不特殊处理：间隔 200ms 的 `setTimeout` 本身让路；输入期间 `entries` 不变，补批只多一次重渲染 | — |
| 可选（首版不做）：用户滚动中暂停 | 若 profiling 显示补批重渲染让滚动掉帧，再加「最近 300ms 内有 scroll 事件就推迟下一拍」（`use-scroll-lock` 已有滚动输入监听可复用） | 待验证后再决定 |

### 3.5 与触顶向上加载的相互作用

1. **同一个动作**：后台与前台都调 `loadEarlierAnchored()`（`chat-area.tsx:95`），共享 `inFlight`，**绝不会并发两批**。
2. **视口不动**：后台批必须经锚点路径。`usePrependAnchor` 只在「先 `loadEarlierAnchored()` 再 `firstKey` 变」时校正 scrollTop（`use-prepend-anchor.ts:17-29`）；若后台绕过它直接 `prependConversation`，读者会跳一行。**这是本方案唯一必须遵守的接线约束。**
3. **哨兵与按钮**：`enabled = hasEarlier && !loadingEarlier`（`chat-area.tsx:97`）在后台批期间为 false → observer 断开、按钮「加载中…」禁用（`:264-267`）。UX 副作用：会话打开后 ~1.5s 内按钮会闪几次「加载中…」。可接受；若嫌闪，按钮文案只在「用户点过」时切换（小改，可选）。
4. **锚点残留**：锚记下后请求失败，`anchor.current` 留着，但 effect 要求 `firstKey` 变才动（`:21`），后续尾部追加不触发 → 安全（推断，与现状一致）。
5. **补满后**：`before === null` → 按钮消失、observer 断开，与现状「翻到头」一致。1000 以上的长会话仍靠哨兵/按钮继续翻（每批 200）。
6. **TurnNav / 成对回跳**：补批后 `buildTurnDirectory` 多出更早轮次（`chat-area.tsx:140-143`），圆点导航自动能选到更早的；`scrollIntoView` 目标都在已渲染 DOM 里，无需虚拟化配合（§3.6）。

### 3.6 渲染侧是否需要虚拟化

**首版不加。** 理由与门禁：

- 现状无虚拟化（§2.5），时间线是变高行 + 可折叠组 + 吸底/锚点/轮次回跳，全虚拟化要重写 `usePrependAnchor`、`useScrollLock`、`TurnNav` 的落点逻辑，风险与收益不匹配。
- 1000 条 ≈ 2 MB 数据（[issue-124-conversation-store.md:197](../desktop-v1.1.0/issue-124-conversation-store.md) 的 2 KB/条），DOM 节点数取决于 markdown/代码块密度，**待验证**。
- memo 行让「尾部追加/pending 更新」不重渲染旧行（现状如此）；补批时全量重渲染一次是现状已有的行为，只是规模 200→1000。

**性能门禁（实施时必做，写进验收）**：用一个 ≥1000 条的真实长会话，在 Electron 里测：

1. 补满 1000 后的 DOM 节点数与 `Performance` 面板里每批补齐的主线程耗时（目标：单批 <100ms，推断值，待验证）；
2. 补齐期间滚动 FPS（目标不掉到 45 以下）；
3. 吸底压底是否仍到底（`chat-area.tsx:185-200`）。

门禁不达标时的第二阶梯（按侵入性从低到高）：

- **`content-visibility: auto` + `contain-intrinsic-size: auto 120px`** 加在 `TimelineBlock` 外层：跳过屏外块的布局/绘制，DOM 还在，锚点/回跳逻辑不用改。待验证：与 `usePrependAnchor` 的 `scrollHeight` 测量、与 Chromium 自带 scroll anchoring 的相互作用（contain-intrinsic-size 估高不准时锚点差值会偏）。
- 全虚拟化（`@tanstack/react-virtual` 动态行高）：不推荐，见上。

### 3.7 worker 侧边页

同一套 hook 可直接复用（`useWorkerConversation` 暴露的 `hasEarlier / loadEarlier / loading` 形状一致，`worker-conversation.tsx:80-82` 已接锚点与哨兵）。**建议首版不做**：维护者目标说的是 controller 主窗口；worker 对话通常短，且侧边页本来就不是「打开就翻很久」的场景。要做时只加一行 `useBackgroundFill(...)`，常量共用。

---

## 4. 改动文件清单

| 文件 | 改动 |
| --- | --- |
| `apps/desktop/src/renderer/main-window/pages/chat/use-conversation-stream.ts` | `:8` 旁新增常量：`CONVERSATION_FILL_TARGET = 1000`、`CONVERSATION_FILL_FIRST_DELAY_MS = 300`、`CONVERSATION_FILL_INTERVAL_MS = 200`、`CONVERSATION_FILL_MAX_BATCHES = 8`（批大小复用 `CONVERSATION_PAGE_LIMIT`，不另设）。注释写明可调 |
| `apps/desktop/src/renderer/main-window/pages/chat/use-background-fill.ts`（新） | `useBackgroundFill(...)`，§3.3 的调度器；只依赖 React hook 与传入的回调，不碰 store / IPC |
| `apps/desktop/src/renderer/main-window/pages/chat/chat-area.tsx` | `:94-97` 处加一行 `useBackgroundFill({ sessionId, hasEarlier, loadingEarlier, loadedCount, cursor, fill: loadEarlierAnchored })`；注释一句「默认窗口 = 首屏 200 + 后台补到 1000」 |
| `apps/desktop/src/renderer/main-window/pages/chat/__tests__/use-background-fill.test.tsx`（新） | §5 |
| `apps/desktop/CHANGELOG.md`（1.1.1 段） | 一条体验优化：主对话窗口默认加载 ~1000 条，分批后台补齐 |
| `apps/desktop/AGENTS.md` | 若目录说明列到文件级则补一行；实测当前未列出 chat 页文件（grep 无命中），大概率不用动 |

**不改**：`packages/core`（`DEFAULT_PAGE_LIMIT` / `MAX_PAGE_LIMIT` / GET_SNAPSHOT）、`packages/shared/conversation-stream.ts`、`apps/desktop/src/main/*`、`preload`、`ipc-contract.ts`。

---

## 5. 测试点

`__tests__/use-background-fill.test.tsx`（`renderHook` + vi fake timers；`fill` / `hasEarlier` 等用 rerender 模拟落地）：

1. **分批到目标**：hasEarlier 恒 true、每次 fill 后 loadedCount +200 → fill 恰好调 4 次（200→1000），第 1 次在 300ms，之后每次间隔 200ms；到 1000 后再推进 10s 不再调。
2. **到头即停**：第 2 批后 hasEarlier 变 false → 共 2 次。
3. **封顶**：fill 不改 loadedCount / cursor 但 hasEarlier 仍 true（模拟每批 0 条落地）→ 恰好 `FILL_MAX_BATCHES` 次后停。
4. **游标不动即停**：fill 后 loadingEarlier true→false、cursor 不变 → 停，不再调。
5. **前台优先**：step 时 `loadingEarlier` 为 true → 不调 fill，等 200ms 再试；变 false 后调。
6. **切会话取消**：首批计时中 rerender 换 `sessionId` → 旧 timer 清掉，从新会话尾部落地后重新等 300ms。
7. **卸载取消**：unmount 后推进时间不再调 fill。
8. **空会话不启动**：`entries` 空 / hasEarlier false → 不起 timer。
9. 失败路径覆盖：3、4、6、7 即失败/取消路径；补一条「fill 抛错不影响后续（hook 不接 Promise，靠 loadingEarlier 翻转观察）」。

回归（不改，跑一遍）：

- `__tests__/use-conversation-stream.test.tsx:122/138/160/171`（往上翻、单飞、游标失效、懒新会话）；
- `__tests__/chat-area.test.tsx`；
- `packages/shared/src/__tests__/conversation-stream.test.ts`；
- `apps/desktop/src/main/__tests__/server-process-host.test.ts`（main 不改，确认没碰坏）。

真机验收（Electron，≥1000 条长会话）：

- 打开会话：首屏 200 立刻可见且压到底；~1.5s 内顶部「加载更早」按钮经过几次「加载中…」；向上滚动，翻过第 200 条没有停顿（已补齐）。
- 补齐期间不滚动：视口一动不动（锚点生效）。
- 补齐期间快速上滚：不出现重复/乱序条目，`inFlight` 单飞。
- §3.6 性能门禁三项。

---

## 6. 风险与待验证

| 风险 / 不确定 | 处理 |
| --- | --- |
| 1000 条全量 DOM 的渲染/滚动成本 | §3.6 门禁；不达标走 `content-visibility` |
| 每批补齐全量重渲染（block 对象重建，§2.5 推断） | 200ms 错峰已留出一拍；若 profiling 指向这里，让 `buildSignalGroups` 对未变前缀复用旧对象（另议，不在本次） |
| 「加载更早」按钮在补齐期间闪「加载中…」 | 可接受；可选改为仅用户点击后切换文案 |
| 补齐期间 server 忙（15s 超时，见 [issue-124-conversation-store.md:375](../desktop-v1.1.0/issue-124-conversation-store.md)） | 批失败即停，不重试；用户上滚仍可手动触发 |
| worker 页是否纳入 | §3.7：首版不做，接入只需一行 |
| 本机对话样本多数 <500 条，1000 vs 2000 的体感差异 | 待验证：找一条 ≥1500 条的会话对比；这是把 `FILL_TARGET` 调到 2000 的唯一依据 |

---

## 7. 不在范围

- server GET_SNAPSHOT 接受 `limit`（改首屏批大小）。
- `MAX_PAGE_LIMIT` / `PAGE_BYTES_LIMIT` 调整。
- 时间线虚拟化重写。
- CLI TUI 的分页（它共用 `conversation-stream.ts` 的状态规则，分批策略各自定）。
- 跨会话记住「已补齐的窗口」。
