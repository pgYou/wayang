# 方案：controller 对话页时间线虚拟列表（desktop v1.2.0，issue #146）

> 状态：方案草稿（只读调查产出，未改任何产品文件）。
> 基线：`release/desktop/1.2.0` @ `59e9399`（= `main` @ `b20c5ec` + 版本号/CHANGELOG 骨架提交；调查开始时工作区在 main，期间被外部切到 1.2.0 线，本任务未执行任何 checkout）。`git diff b20c5ec HEAD -- apps/desktop/src/renderer/main-window/pages/chat` 为空，本文所有 file:line 在两处均成立。
> 依赖版本（已核对 node_modules）：`react@19.3.1`、`@tanstack/react-virtual@3.14.28` → `@tanstack/virtual-core@3.19.13`。
> 关联：#124（分页加载）、`docs/develop/desktop-v1.1.1/conversation-window-fill.md` §3.6（1.1.1 明确把虚拟化推后）、1.1.1 合并线 `7a03a5c ← 73ba7c2`（窗口扩容）。

---

## 0. 结论先行

| 项 | 结论 |
| --- | --- |
| 做不做 | 做。1.1.1 的「性能门禁 + 第二阶梯 `content-visibility`」（conversation-window-fill.md:189-204）不满足 #146 的验收——它只跳过布局/绘制，DOM 与 React 更新成本仍是 O(n)；#146 要求「视口外的不挂 DOM」（issue 验收第 1 条）。 |
| 怎么做 | **引库**：`@tanstack/react-virtual`（已是依赖，`apps/desktop/package.json:36`；`parts/turn-nav.tsx:63` 已有生产用法）。不自己写 windowing。 |
| 虚拟单位 | 沿用现有 **块**（`TimelineBlock`：一条消息或一组连续信号），不按 ZCode 的「轮」。块序列已经是 `buildSignalGroups` 的产物（`chat-area.tsx:132`），`TimelineBlock` 已 memo（`parts/timeline-block.tsx:38`）。 |
| 尾部不进虚拟 | 流式行、压缩生命周期行、进行中圆点、待处理段（`chat-area.tsx:272-304`）继续在虚拟容器**之外**按文档流渲染，对应 ZCode「最后一轮永远在虚拟列表外面」。 |
| 占位高度 | 三级：**块的真实高度缓存 → 同类块的中位数 → 种子值**。不照搬 ZCode 的「一屏」（issue 自己已否决）。 |
| 与 1.1.1 分批的关系 | 分批逻辑（`use-background-fill.ts`、`use-prepend-anchor.ts`）**不改**：前插一页全是未量过的块，按估计值撑高，`scrollHeight` 在同一 commit 内同步变大，`usePrependAnchor` 的差值补偿（`use-prepend-anchor.ts:17-23`）照常成立。`CONVERSATION_FILL_TARGET=1000` 1.2.0 不动。 |
| 改动面 | 产品代码约 +250/−40（5 个文件 + 2 个新文件）；测试约 +330。详见 §7。 |
| e2e | 不可行：仓库 e2e 只 spawn `wayang server`（`e2e/harness.ts:2,109`），不驱动 Electron。靠单测 + 真机手测清单（§6.3）。 |

---

## 1. 原始诉求（`gh issue view 146`）

- 现象：`chat-area.tsx` 把已加载内容全部渲染成 DOM，每个块一个 `TimelineBlock`，在 `data-testid="chat-scroller"` 里从上到下排，没有虚拟化。#124 落地后已加载内容只增不减。
- 影响：DOM 数与 React 每次更新成本随已加载条数线性增长；流式输出每来一块文本都走一遍；滚动、展开收起信号组、轮次导航跳转变慢。
- 期望：只渲染视口附近；容器高度 = 已加载全部内容；现有滚动行为不变（生成中贴底、上滚停跟随、回底恢复、前插一页视口不动、轮次导航与回底按钮照常）；正在输出的最后一轮始终渲染。
- 占位高度：量过的用真实高度；没量过的用估计值，**估计值取多少由方案定**（ZCode 按一屏，对我们不适用）。
- 验收标准（6 条）：2000 条时 DOM 只有视口附近 + 高度 = 全部已加载块之和；块滚出再回来高度不变、总高不跳；估计值换真实高度时正在看的内容不跳（贴底继续贴底、离底保持位置）；前插一页后内容不动；流式贴底、窗口宽度变化不抖；现有 `chat-area` 用例全绿 + 新增覆盖。
- 无评论。

---

## 2. 现状：渲染链路与 DOM 行为

### 2.1 数据 → 块 → DOM

| 环节 | 位置 | 行为 |
| --- | --- | --- |
| 窗口来源 | `use-conversation-stream.ts:8,15` | 尾页 200（`CONVERSATION_PAGE_LIMIT`），后台分批补到 1000（`CONVERSATION_FILL_TARGET`）；`pending` 是正在输出的那一行，不在 `entries` 里。 |
| 后台补批 | `use-background-fill.ts:31-95` | 尾页落地 300ms 起每 200ms 一批，走带锚的 `loadEarlierAnchored`；到 1000 / 到头 / 封顶 8 批 / 批失败即停。 |
| 整份转 DisplayItem | `chat-area.tsx:90-94` | `entriesToDisplayItems(conversation.entries)`，O(n)，每次 entries 变化重跑。 |
| 分组 | `chat-area.tsx:132` → `signal-groups.ts:49-60` | `buildSignalGroups`：锚点行（user / 有正文 assistant / 错误与提示 system / 压缩标记，`signal-groups.ts:30-42`）独占一块；其余连续 ≥2 条收成 `group`。 |
| 渲染 | `chat-area.tsx:260-271` | **`blocks.map` 全量挂载**，每块一个 `TimelineBlock`，key = `blockKey`（`timeline-block.tsx:9-11`）。 |
| 行 memo | `timeline-block.tsx:32-38` | 块 props 稳定时整条时间线只有变化的块重渲染——这是现状能在 1000 条下撑住的主要理由，但它只省 React 重渲染，**不省 DOM 与布局/绘制**。 |

### 2.2 DOM 结构（`chat-area.tsx:226-308`）

```
div.h-full.overflow-y-auto.py-6  [chat-scroller]        ← 唯一滚动容器（scrollRef）
  div.max-w-250.flex-col.gap-3.pb-(--chat-bottom)        ← 阅读栏
    div [earlierRef]  「加载更早」按钮（hasEarlier 时）    ← useAutoLoadEarlier 哨兵
    TimelineBlock × N                                        ← 全量
    AssistantRow(streaming) / CompactionLifecycleRow / LoadingDots / PendingDivider + pending-item
    div [bottomRef]
TurnNav(scrollContainer=scrollEl)                             ← 在滚动容器之外，绝对定位
```

- **上限**：没有渲染侧上限。DOM 块数 = 已加载 entries 经分组后的块数，默认窗口 ≤1000 条（约 1000 块，信号组会合并一些）；用户触顶继续加载时无上限（`hasEarlier` 为真就一直能取）。
- **信号组内部**：`Collapse` 只裁切不卸载（`shared/components/ui/collapse.tsx:5-6,19-23`；`signal-group.tsx:21-22,124-126`），收起的组里每一行仍在 DOM 里。所以 DOM 节点数实际 ≈ 条数而非块数。
- 组头吸顶 `sticky top-0`（`signal-group.tsx:105`）+ IntersectionObserver 贴顶检测（`signal-group.tsx:67-89`）。

### 2.3 依赖「目标行已在 DOM」的三条路径（虚拟化后必须改）

| 路径 | 位置 | 现状 | 虚拟化后的问题 |
| --- | --- | --- | --- |
| 轮次导航跳转 | `turn-nav.tsx:125-134` | `scrollContainer.querySelector('[data-turn-uuid=…]')` 找到再 `scrollIntoView({block:'start'})`；锚点在 `render-row.tsx:33-35`（`scroll-mt-12` 留 48px）。 | 目标块未挂载 → `querySelector` 为 null → `jumpTo` 静默 no-op。 |
| 轮次导航高亮 | `turn-nav.tsx:73-106` | 一次性 `querySelectorAll` 锚点并 `IntersectionObserver` 观察它们，effect 只依赖 `[items, scrollContainer]`。 | 锚点随虚拟窗口挂/卸，effect 不会重跑；观察的是过期集合，高亮圆点卡死。 |
| 成对事件回跳 | `paired-event-line.tsx:134-135,144-157,208-213` | `findPairRow` 用 `document.querySelector('[data-pair=…]')`；找到后 `revealGroupOf`（组内行发 `REVEAL_ITEM_EVENT`，`signal-groups.ts:202-214`）→ `scrollIntoView({block:'center'})`。 | 目标行未挂载 → 整条 no-op；`REVEAL_ITEM_EVENT` 是在行元素上派发的，行不存在就发不出。 |

### 2.4 依赖滚动几何的三条路径（虚拟化后**可以不改**，但要验证）

| 路径 | 位置 | 为什么仍成立 |
| --- | --- | --- |
| 吸底跟随 | `chat-area.tsx:174-189` | `scrollTop = scrollHeight`。虚拟容器的撑高层高度 = `getTotalSize()`，`scrollHeight` 同步反映。 |
| 前插锚点 | `use-prepend-anchor.ts:17-29` | 取页前记 `scrollHeight/scrollTop`，`firstKey` 变化后在 `useLayoutEffect` 里补差值。前插的 200 条全是未量块，`estimateSize` 同步给出估计值，撑高层在**同一 commit** 变高，差值 = 新块的估计高度之和 + 「加载更早」按钮高度。 |
| 跟随锁 / 回底判定 | `use-scroll-lock.ts:76-118` | 只读 `scrollTop/scrollHeight/clientHeight` 与输入事件；`distanceToBottom`（`:18`）不受布局方式影响。 |

---

## 3. 方案比较

### 3.1 自定义 windowing

要自己写：scroll 监听 + rAF 节流、可视区间推导（变高行需前缀和 + 二分）、ResizeObserver 测量与按 key 缓存、上方行变高时的滚动补偿、overscan、`scrollToIndex`（smooth）、宽度变化时的重测。参照 `turn-nav.tsx` 固定行高版就要 291 行，变高版预估 300–450 行核心代码 + 一套自己的单测；滚动补偿与 smooth 跳转是最容易出细微 bug 的两块。与 `CLAUDE.md`「Prefer existing libraries over custom implementations」相悖。**不推荐。**

### 3.2 `content-visibility: auto`（1.1.1 的第二阶梯）

DOM 仍在、React 更新成本不变，只省布局/绘制。不满足 #146「视口外的不挂 DOM」与「DOM 里只有视口附近的内容」验收。**不采用。**

### 3.3 `@tanstack/react-virtual`（推荐）

- 已是依赖（`apps/desktop/package.json:36`），`turn-nav.tsx:63-69` 已在生产路径用（固定行高）；本仓库已踩过「`scrollToIndex` 与测量同 commit 时 Chromium 合并 scroll 通知」的坑（`turn-nav.tsx:108-121`）。
- 变高行是它的主路径：`measureElement` ref + 内部 ResizeObserver；`getItemKey` 让库内测量按 key 记（`turn-nav.tsx:66` 先例），前插页不会让已量的尾部块丢测量。
- 核对 `virtual-core@3.19.13` 已有本方案需要的全部开关（`dist/esm/index.d.ts`）：`scrollMargin`（:80）、`shouldAdjustScrollPositionOnItemSizeChange`（:142）、`useAnimationFrameWithResizeObserver`（:92）、`useScrollendEvent`（:89）、`initialOffset`（:68）、`scrollToIndex({align})`。
- 默认补偿规则（`index.js:1098-1104`）：**只有整行在视口上方且当前不是后向滚动时才补偿**——这正好是 ZCode 自己写的那条规则，上游已内置，首版不用自定义谓词。
- 成本：新增约 150 行接线代码；风险集中在 §2.3 的三条 DOM 耦合路径与测试基建。

**推荐 3.3。**

---

## 4. 关键设计点

### 4.1 虚拟单位与 DOM 布局

- 单位 = 块（`TimelineBlock`），`count = blocks.length`，`getItemKey = blockKey`。
- 滚动容器内结构改为：

```
div [chat-scroller]（不变，仍是 scrollRef）
  div.max-w-250.flex-col（不变）
    div [earlierRef]「加载更早」                      ← 列表上方，不虚拟（scrollMargin 的一部分）
    div.relative  [virtualRef]  高度 = getTotalSize()   ← 撑高层（同 RailSpacer，turn-nav.tsx:184-194）
      div[data-index=i] absolute top-0 left-0 w-full translateY(start - scrollMargin)  ← 仅可视窗口 + overscan
        TimelineBlock
    AssistantRow(streaming) / Compaction / Busy / Pending   ← 列表下方，不虚拟（现状）
    div [bottomRef]
```

- **UI 纪律**：动态值（撑高层高度、行的 translateY）走 ref + effect 命令式注入，JSX 不留内联样式（`turn-nav.tsx:34-35` 注释 + `RailSpacer` :184-194 先例）。
- `scrollMargin` = 撑高层相对滚动内容原点的偏移 = 「加载更早」容器高度 + 滚动容器 `py-6` 的上内边距 24px。按钮随 `hasEarlier` 出现/消失，`scrollMargin` 要跟着变：在 `useLayoutEffect` 里用 `virtualRef.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop` 量出来写进 virtualizer 选项（ZCode 同样做法）。
- **尾部按 issue 要求始终渲染**：pending 转正时流式行从虚拟外进入虚拟内（key `s-${id}` → `${id}`，`chat-area.tsx:275` / `render-row.tsx:42`），现状也是重挂，不是回归。贴底时它在可视窗口内；离底阅读时它在窗口外不挂——与现状「挂在屏外」等效。

### 4.2 变高行测量：三级占位

**问题**：`estimateSize(index)` 对没量过的块要给一个数。ZCode 用 `clientHeight`（一轮很长）；我们的块小，200 块 × 一屏会把总高放大上百倍（issue 原文）。

**设计**：`estimateSize(i)` 按顺序取：

1. **块级真实高度缓存**（新文件 `use-block-heights.ts`）：`Map<blockKey, {size, width}>`。库的 `measureElement` 回调（ResizeObserver）里同步写入——与 ZCode `TimelineRowHeightCache` 同一思路：库内缓存只在实例活着时有效，StrictMode 重挂 / 切错误页回来会退回估计值导致滚动条跳；我们这份自己持有。
2. **同类中位数**：按块类别（见下表）维护最近 64 个样本的中位数。读过几十块之后，同类估计就收敛到真实量级，比任何固定种子值都准。
3. **种子值**（**推断值，待真机校准**；机制上种子只影响「从未量过的块」的首屏估计，中位数很快接管）：

| 类别 | 判定 | 种子（px） | 依据 |
| --- | --- | --- | --- |
| user 行 | `kind:'row' && item.role==='user'` | 96 | 一条提问 + 行头 + 间距，推断 |
| assistant 正文行 | `kind:'row' && role==='assistant'`（必含 content 或 ask，`signal-groups.ts:35-40`） | 320 | 正文长度方差最大，中位数最有价值 |
| signal / system 行 | 其余 `kind:'row'` | 40 | 灰字行 |
| 收起的组 | `kind:'group'` 且 `!openGroups.has(id)` | 32 | 只有组头（`signal-group.tsx:102-123`） |
| 展开的组 | `kind:'group'` 且已展开 | `32 + items.length × 40` | 组头 + 平铺行（`signal-group.tsx:125`） |

- **为什么不用 `clientHeight` 兜底**：我们首屏 200 块在视口内只占得到十几块，其余 190 块按一屏估 → 总高 ≈ 190 屏，滚动条几乎不可拖。issue 已明确否决。
- **误差的性质**：没量过的块带来的总高误差 ≤ Σ|真实 − 中位数|，随滚动单调收敛（每量一块替换一块）；贴底打开会话时读者在尾部，尾部块几帧内就被量到，看不到总高收缩；滚动条长度在首屏后偏短、随滚动微调，是 ZCode 文档也接受的代价。
- **缓存归属与清理**（§4.5 详述）：模块级、按 sessionId 分桶。

### 4.3 滚动锚定：四种场景与库的叠加关系

| 场景 | 现状机制 | 虚拟化后 | 要不要额外代码 |
| --- | --- | --- | --- |
| **贴底跟随（流式 / 提交）** | `chat-area.tsx:174-189` 在 `conversationItems/streamingItems/unreadSignalItems/busy` 变化时 `scrollTop = scrollHeight`，rAF 再压一次。 | 撑高层高度随 `getTotalSize()` 同步变化；流式行在虚拟外，流式期间总高不变，不影响。 | 不改。库的默认补偿对视口下方的行不动作，贴底由我们的 effect 负责。 |
| **离底阅读时上方块换真实高度**（上滚进入未量区） | 无（全量 DOM，没有「未量」）。 | 上滚时视口上方的 overscan 块先挂、先量；此时库的 `scrollDirection` 还是 forward/idle，默认规则（`index.js:1098-1104`）会对**上方**变高的块补 `scrollTop`，读者脚下不动。进入后向滚动后库刻意不补（避免连锁跳），但那时 overscan 已把要看的块量过了。 | 首版不加自定义谓词；若真机手测仍见跳动，再加 `shouldAdjustScrollPositionOnItemSizeChange = pinned ? false : default`（ZCode 版本）。 |
| **前插一页（加载更早 / 后台补批）** | `use-prepend-anchor.ts:17-23` 按 `scrollHeight` 差值补。 | 新块全未量 → 估计值同步撑高 → 同一 commit 内差值可取 → 补偿量 = 估计高度之和。**不逐行补**：库的 `resizeItem` 只对已挂载的行触发，前插的 200 块在视口上方远处，不挂载、不触发。 | 不改。验收第 4 条由此成立。 |
| **展开/收起信号组** | 文档流自然推下。 | 库 ResizeObserver 量到新高度：组在视口上方 → 补偿；在视口内/下方 → 不补，与现状一致。 | 不改。 |
| **窗口宽度变化** | 浏览器 scroll anchoring。 | 可视窗口内的行逐个重测，上方行逐个触发补偿 → 可能抖。 | 首版用库默认；`useAnimationFrameWithResizeObserver: true` 可把一批 resize 合并到一帧（核对：`index.d.ts:92`）。宽度变化后**离屏块的缓存高度是旧宽度的**，见 §4.5 的清理规则。 |

- `overscan`：按块数。块高差两个数量级（32px 的组头 ↔ 2000px 的长正文），单一数字只能折中。建议 **8**（推断；视口约 15–25 块，8 块 ≈ 半屏到一屏余量），并给容器加 `data-rendered-block-count`（同 `turn-nav.tsx:140` 的 `data-rendered-item-count`）方便单测与真机 DevTools 核对。
- `initialOffset`：会话切换时 `scrollOffset` 停在旧值；现有 `sessionId` effect（`chat-area.tsx:163-167`）复位 `pinnedRef`，吸底 effect 随后压底，库收到 scroll 事件后切到尾部窗口。首帧可能先挂一次顶部窗口再切尾部（多一次挂载，不可见）。列为真机手测点；若可见闪烁再考虑 `initialOffset`。

### 4.4 行数上限的交互

- `CONVERSATION_FILL_TARGET = 1000`（`use-conversation-stream.ts:15`）**1.2.0 不动**。1.1.1 选 1000 的理由 ③「渲染侧无虚拟化，1000 是 profiling 能验证的上限」（conversation-window-fill.md:112）在虚拟化后消失，但理由 ①②（server 单页上限、样本分布）仍是数据侧约束。
- 虚拟化只解决 DOM/布局/绘制。仍是 O(n) 的数据派生：`entriesToDisplayItems`（`chat-area.tsx:90-94`）、`buildSignalGroups`（:132）、`buildTurnDirectory`（:124-127）、`usePairLookups`（:118）——它们只在 `entries` 变化（提交、补批）时重跑，流式期间不跑。补批时 `buildSignalGroups` 重建全部块对象 → 可视窗口内 `TimelineBlock` 的 memo 失效一次（现状同样全量重渲染，只是规模从 1000 降到可视窗口）。
- **结论**：渲染侧不再是 `FILL_TARGET` 的约束；将来要调到 2000 以上是数据派生成本的决定，另议。
- 用户触顶继续加载仍无上限（`hasEarlier`），虚拟化后 DOM 恒定，但 `estimateSize` 的前缀和随块数线性增长——react-virtual 的 `getMeasurements` 是 memo 的，只在 deps 变化时重算，可接受。

### 4.5 清理策略

| 对象 | 规则 | 理由 |
| --- | --- | --- |
| 块级高度缓存 | 模块级 `Map<sessionId, LRU<blockKey, {size,width}>>`；单会话上限 4000 条（同 ZCode），超过淘汰最久未写的；最多保留 4 个会话桶。`sessionId` 变化时切桶，不清空（切回来还命中）。 | ZCode 在 StrictMode 重挂 / 错误页回来时丢库内缓存的教训；ChatArea 自身不随切换重挂（`chat-area.tsx:155-157`），但模块级成本只有十几行，且覆盖所有重挂路径。 |
| 同类中位数样本 | 每类最近 64 个样本，随会话桶走。 | 收敛快、不敏感于离群长文。 |
| 宽度变化 | 监听滚动容器 ResizeObserver 的**宽度**变化（高度变化忽略）；宽度变了 → 清空当前会话桶的 `size`（保留样本统计）。 | 旧宽度的真实高度对新宽度是错的估计；清掉退回中位数比留着错值好。这是「宽度变化不抖」验收的关键配套：清空后可视窗口内的行由库重新量到真实值，上方离屏块按中位数占位，总高一次性变化而不是逐行变化。 |
| `openGroups` | 不变（`chat-area.tsx:138`，按组 id 记，id 是 uuid 不会撞）。 | 虚拟行卸载后展开状态仍在，滚回来恢复展开。 |
| 虚拟行内部状态 | 行卸载即丢：已点开的工具卡、成对事件卡滚出 overscan 再回来会收起（现状因为常驻 DOM 不会）。 | **行为变化**，列入风险 R5；首版接受，overscan 8 让「刚滚出去就回来」不丢。 |

### 4.6 §2.3 三条 DOM 耦合路径的改法

统一入口：ChatArea 提供 `revealItem(itemId, align: 'start' | 'center'): Promise<void>`（放进一个 Context，与 `StopFollowingProvider` 同层，`use-stop-following.ts`）：
1. 由 `blocks` 派生 `Map<itemId, blockIndex>`（`useMemo`，`chat-area.tsx:132` 旁）；
2. `virtualizer.scrollToIndex(blockIndex, { align })`（块在视口外时）；`align:'start'` 的 48px 留白通过 `scrollToOffset(item.start - scrollMargin - 48)` 实现；
3. 等下一次 commit 行挂上后，`document.querySelector` 找到行，走原有逻辑（`locatePair` 的组展开 + `scrollIntoView({block:'center'})` / 轮次锚点的 `scrollIntoView({block:'start'})`）。原有代码路径不变，只是前置一步「确保挂载」。

| 路径 | 改动 |
| --- | --- |
| `turn-nav.tsx:125-134` `jumpTo` | 改为 `revealItem(item.id, 'start')`；`stopFollowing()` 仍在跳转前调用（:132）。 |
| `turn-nav.tsx:73-106` 高亮 | 删 IntersectionObserver；改为纯计算：每次 `virtualizer.getVirtualItems()` 变化，在 `measurementsCache` 里找最后一个 `start <= scrollOffset - scrollMargin + 48` 的 user 块 → `activeIndex`。不再依赖 DOM。 |
| `paired-event-line.tsx:208-213` PairJump | `findPairRow` 为 null 时不再 no-op，而是 `revealItem(target, 'center')` 后再 `locatePair(row)`。`revealGroupOf`（`REVEAL_ITEM_EVENT`）不变。 |

---

## 5. 风险清单

| # | 风险 | 影响 | 缓解 |
| --- | --- | --- | --- |
| R1 | **跳转/高亮三条路径漏改**（§2.3） | 轮次导航点了没反应、圆点高亮卡死、成对事件回跳静默失败 | §4.6 统一入口；单测覆盖「目标未挂载」分支（§6.1）。 |
| R2 | **估计值偏差导致滚动条长度跳** | 首屏后滚动条偏短/偏长，滚动中收缩 | 中位数收敛；种子值真机校准；贴底打开不受影响。 |
| R3 | **上滚进未量区时内容跳** | 验收第 3 条不达标 | overscan 8 让块在进入视口前被量；库默认对上方变高补偿。真机手测点。 |
| R4 | **窗口拖宽抖动** | 验收第 5 条不达标 | `useAnimationFrameWithResizeObserver`；宽度变化清缓存（§4.5）；必要时加 ZCode 的「宽度稳定后再补」谓词。真机手测点。 |
| R5 | **虚拟行卸载丢内部状态** | 工具卡/成对事件卡滚远再回来收起 | 接受；overscan 兜住短距离。若反馈强，把卡片展开状态提到 store（另议）。 |
| R6 | **`scrollMargin` 没跟上「加载更早」按钮出现/消失** | 可视区间算偏几十像素，顶部少挂/多挂一行 | 按钮容器加 ref，`useLayoutEffect` 量偏移写回选项。 |
| R7 | **会话切换首帧挂顶部窗口** | 多一次挂载，可能一帧闪 | 真机手测；必要时 `initialOffset`。 |
| R8 | **happy-dom 无布局、ResizeObserver 空壳** | 现有 38 个 `chat-area` 用例（`chat-area.test.tsx`）中依赖手工几何的（:494-650）需改 | §6.1 的 mock 方案。 |
| R9 | **`Collapse` 常驻 DOM 的组** | 展开的组块高可达数千像素，一个块就占满视口；块内仍全量 DOM | 单位是块不是行，组内行数受 1.1.1 分组规则限制；不在本 issue 范围。 |
| R10 | **`buildSignalGroups` 重建块对象** | 补批时可视窗口的 memo 失效一次 | 现状已有、规模更小；1.1.1 文档 §6 已记「未变前缀复用旧对象（另议）」。 |

---

## 6. 测试计划

### 6.1 单测（vitest + happy-dom，`vitest.config.ts:22-27`）

基建：复用 `composer.test.tsx:22-44` 的可手动触发的 `ResizeObserver` mock；给滚动容器 stub `getBoundingClientRect`（高度 800）与 `scrollTop/scrollHeight`（`chat-area.test.tsx:494-530` 已有同类 stub）。虚拟行高度由测试通过 `measureElement` 路径手动触发 ResizeObserver 回调注入。

| 用例 | 文件 | 断言 |
| --- | --- | --- |
| 只挂可视窗口 + overscan | `chat-area.test.tsx` 新增 | 200 块、视口 800px、种子 40px → `data-rendered-block-count` < 200 且 ≥ 视口内块数；撑高层 `style.height` = 各块估计值之和。 |
| 量过的块滚出再回来高度不变 | 同上 | 触发某行 RO 回调注入 500px → 滚远（scrollTop 大）→ 滚回 → 该行 `estimateSize` 仍 500（通过撑高层高度差断言）。 |
| 高度缓存按 sessionId 隔离、LRU 上限 | 新 `use-block-heights.test.ts` | 纯逻辑，不渲染：写入 4001 条淘汰最旧；切桶不串。 |
| 同类中位数估计 | 新 `use-block-heights.test.ts` | 64 个样本后中位数替换种子。 |
| 前插一页视口不动 | 改 `chat-area.test.tsx:600-650` 现有前插用例 | `scrollHeight` 来自撑高层 + 估计值；`scrollTop` 差值 = 200 × 种子。 |
| 流式贴底 | 现有吸底用例（`:530-650`）不改断言 | 只改几何 stub。 |
| 轮次跳转到未挂载块 | `turn-nav.test.tsx` 新增 | `querySelector` 找不到锚点时 `scrollToIndex` 被以正确 blockIndex 调用，随后 `scrollIntoView` 被调用（mock virtualizer 或 stub `scrollTo`）。 |
| 轮次高亮不依赖 DOM | `turn-nav.test.tsx` 改 | 不再需要 `IntersectionObserver`；给定 `measurementsCache` 与 `scrollOffset` 算 activeIndex。 |
| 成对回跳到未挂载行 / 收起组 | `paired-events.test.tsx` 新增 | `findPairRow` 为 null → `revealItem` → 行挂上后 `locatePair` 走原路（组展开事件仍发）。 |
| 宽度变化清缓存 | `use-block-heights.test.ts` | 宽度 RO 触发后 `estimateSize` 退回中位数。 |
| **现有 38 个 `chat-area` 用例全绿** | — | issue 验收第 6 条；预计 10–15 个需改几何 stub。 |

### 6.2 e2e

不可行：`e2e/harness.ts:2,109` 只 spawn `wayang server`（CLI/TUI 场景），没有 Electron 驱动。不新增。

### 6.3 建议维护者真机手测的点（本方案不做负载实验，以下都是定性推断）

1. ≥2000 条会话：DevTools Elements 里 `chat-scroller` 下的 `TimelineBlock` 数量 ≈ 视口 + overscan；滚动条长度首屏后是否可接受。
2. 上滚进入从未渲染的区域：脚下内容是否跳动（R3）。
3. 流式输出时贴底；流式中上滚、再回底按钮。
4. 拖动窗口宽度：离底阅读时不抖（R4）。
5. 轮次导航跳转到远处未挂载的轮（R1）；成对事件回跳到未挂载的收起组。
6. 触顶「加载更早」、以及后台补批 4 次期间视口不动。
7. 切换会话首帧落底、无顶部闪现（R7）。
8. 展开工具卡后滚远再回来（R5，确认接受）。

---

## 7. 预估改动面

| 文件 | 改动 | 估行 |
| --- | --- | --- |
| `pages/chat/chat-area.tsx`（现 318） | virtualizer 接线、撑高层、`scrollMargin` 量取、`revealItem` Context、`data-rendered-block-count`；`blocks.map` 替换 | +80 / −20 |
| `pages/chat/use-block-heights.ts`（新） | 块级缓存 + 同类中位数 + 宽度变化清理 | ~90 |
| `pages/chat/use-timeline-virtualizer.ts`（新） | 把 useVirtualizer 与 estimateSize/scrollMargin/measureElement 回调收在一处，便于单测 | ~60 |
| `pages/chat/parts/turn-nav.tsx`（现 291） | `jumpTo` 走 `revealItem`；高亮改纯计算 | +25 / −30 |
| `pages/chat/rows/paired-event-line.tsx`（现 256） | PairJump 未挂载分支 | +12 |
| `pages/chat/parts/timeline-block.tsx` / `signal-group.tsx` / `use-prepend-anchor.ts` / `use-scroll-lock.ts` / `use-background-fill.ts` | 不改（验证即可） | 0 |
| `pages/chat/__tests__/chat-area.test.tsx` | RO/几何 mock + 新用例 + 现有几何 stub 调整 | +200 |
| `pages/chat/__tests__/use-block-heights.test.tsx`（新） | 纯逻辑用例 | +70 |
| `pages/chat/parts/__tests__/turn-nav.test.tsx` | 跳转/高亮用例改 | +40 |
| `pages/chat/rows/__tests__/paired-events.test.tsx` | 未挂载回跳用例 | +30 |
| 文档 | `docs/develop/desktop-v1.2.0/chat-virtualization.md`（本文定稿）+ `apps/desktop/CHANGELOG.md` | — |

合计：产品代码 ≈ **+267 / −50**，测试 ≈ **+340**。实施顺序建议：① 高度缓存（纯逻辑 + 单测）→ ② virtualizer 接线、`blocks.map` 替换、现有用例改几何 → ③ 三条 DOM 耦合路径 → ④ 宽度变化清理 → ⑤ 真机手测清单。

---

## 8. 不在范围

- `CONVERSATION_FILL_TARGET` 调整（§4.4）。
- `buildSignalGroups` 对未变前缀复用旧对象（R10）。
- 虚拟行内部状态（工具卡展开）提升到 store（R5）。
- 信号组内部按行虚拟化（R9）。
- worker 侧边页（1.1.1 §3.7 同样未纳入）。

---

## 建议 CHANGELOG 条目草稿

- **对话页时间线虚拟列表**：已加载的会话内容只渲染视口附近的块（一条消息或一组连续信号），视口外只留按真实高度 / 同类中位数占位的撑高层，DOM 数量不再随已加载条数增长（默认窗口 1000 条、上翻继续加载都适用）。滚动行为不变：生成中贴底、上滚停止跟随、回底恢复、往上加载更早一页后正在看的内容不动；正在输出的那一轮始终渲染、不进虚拟列表。轮次导航与成对事件回跳改为先把目标块滚入挂载再定位，目标在远处也能跳。（方案：[docs/develop/desktop-v1.2.0/chat-virtualization.md](../../docs/develop/desktop-v1.2.0/chat-virtualization.md)；#146）
