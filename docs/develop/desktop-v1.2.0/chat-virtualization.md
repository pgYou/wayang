# 方案：controller 对话页时间线虚拟列表（desktop v1.2.0，issue #146）

> 状态：已合入 release（PR #184，3163d33）。以下先记录实际实现和验证，后附 r2.1 评审稿供追溯。

## 实施说明

只改桌面 Renderer。聊天页继续消费已有会话切片，分页大小、默认加载窗口、IPC、服务端订阅和 #158 发送逻辑保持原样。与 #145 没有实施顺序依赖。

### 哪些内容留在 DOM

- [ChatArea](../../../apps/desktop/src/renderer/main-window/pages/chat/chat-area.tsx) 先按既有规则生成展示项，每项是一条消息或一组连续信号。生成时从最后一条用户消息开始，整轮已提交块、流式行、乐观回显、压缩行和队列都按普通文档流渲染。找不到轮首时暂留已加载的活动内容。
- 历史按分组前的 entry 数量判断。超过 24 条时，[VirtualConversation](../../../apps/desktop/src/renderer/main-window/pages/chat/parts/virtual-conversation.tsx) 使用一个虚拟列表，视口上下各多挂 8 行。执行组收起时仅保留组头；展开时组员逐条进入同一列表，滚动到组内时额外挂载吸顶组头。正在生成的轮次和较短的历史沿用原有布局。
- 用户切换虚拟区执行组时直接提交最终布局，由 View Transition 对已挂载的行播放展开收起效果。滚轮或触摸滚动可打断动画，开启减少动态效果时直接切换。
- [TimelineHeights](../../../apps/desktop/src/renderer/main-window/pages/chat/timeline-heights.ts) 保留最近 4 个会话、每会话 4000 个实测尺寸。初次估计读缓存，再读同类最近 64 个样本的中位数，最后用种子值。当前列表已使用的估计值保持稳定，避免新样本改变远处未测行的累计高度。
- 组展开状态由会话的 SessionViewStore 保存。常用工具卡、成对事件卡、用户长消息等通过 `useRowExpansion` 按 ID 在 `SessionViewStore` 里读写展开状态。同会话重连保留，切换会话清空，不落盘。更深层的临时状态（如卡内「原始数据」）仍会随卸载重置。浏览器全选、跨屏拖选只能覆盖已挂载内容。

### 滚动与跳转

| 时机 | 处理顺序 |
|---|---|
| 贴底与流式更新 | 保留意图锁。额外观察整个内容列的高度，处理测量延迟及列表外尾部增高。读者离底时不强制回底 |
| 前插历史 | 取页返回后、写入切片前记录最新几何量，允许请求期间继续滚动。子组件先写撑高层，父组件再按高度差补偿 |
| 阅读栏变宽或变窄 | 宽度稳定 150ms 后记录当前锚点和行内偏移，用可见行的实测值重建缓存，再恢复锚点并同步窗口 |
| 轮次跳转 | 以用户消息 ID 查块索引，用 `scrollToIndex` 留出 48px。高亮在滚动时按帧二分查找，活动轮用 DOM 锚点 |
| 成对回跳 | [地址索引](../../../apps/desktop/src/renderer/main-window/pages/chat/timeline-navigation.ts) 单独记录提问和权限请求的 pairKey。先滚到目标块，挂载后展开组并定位行。不存在的目标不改变跟随状态 |

### 验证记录

[专项用例](../../../apps/desktop/src/renderer/main-window/pages/chat/__tests__/virtual-conversation.test.tsx) 覆盖高度缓存、活动轮边界、成对索引、2,000 块窗口、卡片重挂、前插和跳转。另用 Chromium 独立加载实际 ChatArea 和 2,000 条变长用户消息。1000 × 720 视口初始贴底挂载 15 条，中段挂载 24 条。缩至 700px 宽并前插 200 条后，原阅读行仍在原位（误差小于 1px）。这些数字是该样本的结果，不代表任意内容的固定上限。未覆盖完整 Electron 宿主。

---

## r2.1 评审记录（历史方案）

以下保留当时的调查与候选做法，实施差异以上文为准。

> 基线：`release/desktop/1.2.0` @ `b3afce1`。r2.1 把 `chat-area.tsx` 的 file:line 按 #177（#158）合入后的版本（370 行）重新核对；其他被引用的文件 #177 未触及，file:line 沿用 r1 调查。
> 并行需求：#158 已合入 release（PR #177）。它给 `chat-area.tsx` 加了 `tailItems`（乐观回显的本地用户行，渲染在虚拟外尾部）以及 `reconcileByUuid` / `useTakeoverGrace` 两段派生；本稿已把 `tailItems` 纳入尾部结构。
> 依赖版本（已核对 node_modules）：`react@19.3.1`、`@tanstack/react-virtual@3.14.28` → `@tanstack/virtual-core@3.19.13`。
> 关联：#124（分页加载）、`docs/develop/desktop-v1.1.1/conversation-window-fill.md` §3.6（1.1.1 明确把虚拟化推后）、1.1.1 合并线 `7a03a5c ← 73ba7c2`（窗口扩容）。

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
| 整份转 DisplayItem | `chat-area.tsx:92-96` | `entriesToDisplayItems(conversation.entries)`，O(n)，每次 entries 变化重跑。 |
| 分组 | `chat-area.tsx:169` → `signal-groups.ts:49-60` | `buildSignalGroups`：锚点行（user / 有正文 assistant / 错误与提示 system / 压缩标记，`signal-groups.ts:30-42`）独占一块；其余连续 ≥2 条收成 `group`。 |
| 渲染 | `chat-area.tsx:298-309` | **`blocks.map` 全量挂载**，每块一个 `TimelineBlock`，key = `blockKey`（`timeline-block.tsx:9-11`）。 |
| 行 memo | `timeline-block.tsx:32-38` | 块 props 稳定时整条时间线只有变化的块重渲染——这是现状能在 1000 条下撑住的主要理由，但它只省 React 重渲染，**不省 DOM 与布局/绘制**。 |

### 2.2 DOM 结构（`chat-area.tsx:265-360`）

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
| 吸底跟随 | `chat-area.tsx:211-226` | `scrollTop = scrollHeight`。数据变化驱动的压底不变；但列表内块的首量 / 重量经 ResizeObserver 异步落地，effect 感知不到，要补一路 `onChange` 重压（§4.3 行 2）。 |
| 前插锚点 | `use-prepend-anchor.ts:17-29` | 取页前记 `scrollHeight/scrollTop`，`firstKey` 变化后在 `useLayoutEffect` 里补差值。前插的 200 条全是未量块，`estimateSize` 同步给出估计值；撑高层高度由库在布局效应里直写，**只要 virtualizer hook 先于本 hook 调用**，同一 commit 的布局阶段差值就 = 新块的估计高度之和 + 「加载更早」按钮高度（§4.3 行 5、R11）。 |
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
- 能力面（`virtual-core@3.19.13` `dist/esm/index.d.ts`，r2 补齐）：`scrollMargin`（:80）、`gap`（:81）、`scrollPaddingStart/End`（:75-76）、`initialOffset`（:77）、`initialRect`（:68）、`initialMeasurementsCache`（:83）、`measure()`（:238）、`useAnimationFrameWithResizeObserver`（:92）、`useScrollendEvent`（:89）、`scrollToIndex({align})`（以 index 为目标持续 reconcile，`reconcileScroll` 最长 5s）。react-virtual 侧另有 `directDomUpdates` + `containerRef`：容器高度与行位移由库直写 DOM，**React 只在窗口起止索引或 `isScrolling` 变化时重渲染**，纯尺寸变化不重渲染。本方案不用的：`anchorTo: 'end'` / `followOnAppend`（§4.3）、`shouldAdjustScrollPositionOnItemSizeChange`（默认规则够用）。
- 默认补偿规则有两支（`index.js:1088-1102`）：**首量**（这个 key 从未量过）只要行顶在视口上方就补偿，不分滚动方向——它是「估计值换真实高度」的主路径；**重量**（量过之后尺寸又变）只在整行在视口上方且当前不是后向滚动时才补偿。ZCode 自己写的那条规则对应的是重量支。首版不用自定义谓词，但宽度变化要让旧尺寸重新变成「首量」（§4.5）。
- 坐标系：`measurementsCache[i].start` 与 `virtualRow.start` **已含 `scrollMargin`**（首项 `start = paddingStart + scrollMargin`，`index.js:839/902`），`scrollToIndex` 的落点同样含；只有渲染位移才减（`translateY(start - scrollMargin)`）。自己算偏移时不要再减一次。
- 成本：新增约 150 行接线代码；风险集中在 §2.3 的三条 DOM 耦合路径与测试基建。

**推荐 3.3。**

---

## 4. 关键设计点

### 4.1 虚拟单位与 DOM 布局

- 单位 = 块（`TimelineBlock`），`count = blocks.length`，`getItemKey = blockKey`。
- 滚动容器内结构改为：

```
div [chat-scroller]（不变，仍是 scrollRef；加 overflow-anchor: none，见下）
  div.max-w-250.flex-col.gap-3（不变；gap-3 此后只管「加载更早」↔ 撑高层 ↔ 尾部）
    div [earlierRef]「加载更早」                      ← 列表上方，不虚拟（scrollMargin 的一部分）
    div.relative  [containerRef]  高度由库直写 = getTotalSize()   ← 撑高层（JSX 不设 height）
      div[data-index=i] absolute top-0 left-0 w-full   ← 位移由库直写 translateY(start - scrollMargin)，JSX 不设 transform
        TimelineBlock                               ← 块间 12px 由 virtualizer 的 gap: 12 还原
    AssistantRow(streaming) / #158 tailItems / Compaction / Busy / Pending   ← 列表下方，不虚拟（现状）
    div [bottomRef]
```

- **单位与选项**：`count = blocks.length`、`getItemKey = blockKey`、`gap: 12`、`overscan: 8`（§4.3）、`scrollPaddingStart: 48`。`gap: 12` 不能省：行改成 absolute 之后阅读栏的 `flex-col gap-3`（`chat-area.tsx:283`）不再作用于块与块之间，不补就贴在一起、总高少 12px × n、量到的高度与槽位对不上；库按 `runningStart += size + gap` 累加（`index.js:851`），末块不带尾隙，与现状一致。
- **UI 纪律与写入时机**：撑高层高度、行的 translateY 由库直写（`directDomUpdates: true`，容器挂 `virtualizer.containerRef`，行元素 `position: absolute; top: 0; left: 0` 且不自行设 transform），JSX 不留内联样式，满足 `turn-nav.tsx:34-35` 的纪律。但**不能照搬 `RailSpacer` 的 `useEffect` 注入**（`turn-nav.tsx:185-189`）：被动效应在布局效应之后，`usePrependAnchor` 的 `useLayoutEffect`（`use-prepend-anchor.ts:17-23`）会先读到**旧的** `scrollHeight`，差值 ≈ 0，前插后视口直接跳走。库的直写发生在 `useVirtualizer` 的布局效应里（`applyContainerSize` → `_willUpdate`），与同一 commit 同步。
- `scrollMargin` = 撑高层相对滚动内容原点的偏移 = 「加载更早」容器高度 + 滚动容器 `py-6` 的上内边距 24px。按钮随 `hasEarlier` 出现/消失，`scrollMargin` 要跟着变：在 `useLayoutEffect` 里用 `virtualRef.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop` 量出来写进 virtualizer 选项（ZCode 同样做法）。它改一次 `getMeasurements` 全量重建一次，但只在按钮出现/消失时发生。
- **尾部按 issue 要求始终渲染**：pending 转正时流式行从虚拟外进入虚拟内（key `s-${id}` → `${id}`，`chat-area.tsx:313` / `render-row.tsx:42`），现状也是重挂，不是回归。贴底时它在可视窗口内；离底阅读时它在窗口外不挂——与现状「挂在屏外」等效。#158 的 `tailItems` 同属尾部（转正时同样从虚拟外进入虚拟内），吸底 effect 的依赖里也要有它（#158 分支已加）。
- **浏览器 scroll anchoring 关掉**：滚动容器加 `overflow-anchor: none`。现状宽度变化靠浏览器 anchoring 保位置；虚拟化后位置补偿由库负责（§4.3 行 5），两套机制叠加会出现互相补偿的跳动。库按 transform 摆行，本就不触发 anchoring；关掉是为了去掉尾部（文档流）那一半的不确定性。
- **会话切换重挂**（R7）：虚拟列表子树以 `sessionId` 为 key 重挂，`initialOffset: () => Number.MAX_SAFE_INTEGER`。不重挂的话，切换后库的 `scrollOffset` 停在旧值，首帧按旧偏移挂出任意一段；吸底 effect 压到底时末尾块还没挂，画出来的是撑高层的空白尾部，下一帧 scroll 事件才换窗口。重挂后 `calculateRange` 把大数钳到末尾（`index.js:946-950`）、`_willUpdate` 挂载时直接 `scrollTo` 到位（`:631`），首帧就在尾部。库缓存随重挂丢失，由模块级高度缓存经 `initialMeasurementsCache` 播种（§4.2）。

### 4.2 变高行测量：三级占位

**问题**：`estimateSize(index)` 对没量过的块要给一个数。ZCode 用 `clientHeight`（一轮很长）；我们的块小，200 块 × 一屏会把总高放大上百倍（issue 原文）。

**设计**：`estimateSize(i)` 按顺序取：

1. **块级真实高度缓存**（新文件 `use-block-heights.ts`）：`Map<blockKey, {size, width}>`。自定义 `measureElement` 选项里同步写入（库在 ResizeObserver 回调和 ref 挂上时都会调它）——与 ZCode `TimelineRowHeightCache` 同一思路：库内缓存只在实例活着时有效，StrictMode 重挂 / 切错误页回来 / **按 sessionId 重挂**（§4.1）都会退回估计值导致滚动条跳；我们这份自己持有。挂载时把当前会话桶里命中的块经 `initialMeasurementsCache: [{index, key, size, …}]` 播种给库（`index.js:816-822` 按 key 写进 `itemSizeCache`），`estimateSize` 只负责没命中的块。
2. **同类中位数**：按块类别（见下表）维护最近 64 个样本的中位数。读过几十块之后，同类估计就收敛到真实量级，比任何固定种子值都准。
3. **种子值**（**推断值，待真机校准**；机制上种子只影响「从未量过的块」的首屏估计，中位数很快接管）：

| 类别 | 判定 | 种子（px） | 依据 |
| --- | --- | --- | --- |
| user 行 | `kind:'row' && item.role==='user'` | 96 | 一条提问 + 行头 + 间距，推断 |
| assistant 正文行 | `kind:'row' && role==='assistant'`（必含 content 或 ask，`signal-groups.ts:35-40`） | 320 | 正文长度方差最大，中位数最有价值 |
| signal / system 行 | 其余 `kind:'row'` | 40 | 灰字行 |
| 组 | `kind:'group'` | 32 | 只有组头（`signal-group.tsx:102-123`）。不按展开状态分：能展开的块必然已挂载量过，估计值永远轮不到它 |

- **`estimateSize` 必须 O(1) 且是纯函数**：`getMeasurements` 每次重建都从 `pendingMin` 起对每个未量块调一遍 `estimateSize`（`index.js:844-852`），2000 块时一批就是上千次。中位数在样本变化时预先算好（每类一个数），不在 `estimateSize` 里现算；它只读「块类别 → 当前中位数 / 种子」，不读 `openGroups` 这类会变的状态（库的 memo 不知道那些变了，读了也是陈旧值）。
- **为什么不用 `clientHeight` 兜底**：我们首屏 200 块在视口内只占得到十几块，其余 190 块按一屏估 → 总高 ≈ 190 屏，滚动条几乎不可拖。issue 已明确否决。
- **误差的性质**：没量过的块带来的总高误差 ≤ Σ|真实 − 中位数|，随滚动单调收敛（每量一块替换一块）；贴底打开会话时读者在尾部，尾部块几帧内就被量到，看不到总高收缩；滚动条长度在首屏后偏短、随滚动微调，是 ZCode 文档也接受的代价。
- **缓存归属与清理**（§4.5 详述）：模块级、按 sessionId 分桶。

### 4.3 滚动锚定：场景与库的叠加关系

| 场景 | 现状机制 | 虚拟化后 | 额外代码 |
| --- | --- | --- | --- |
| **贴底跟随（数据变化）** | `chat-area.tsx:211-226` 在 `conversationItems/streamingItems/unreadSignalItems/busy` 变化时 `scrollTop = scrollHeight`，rAF 再压一次。 | 流式行、#158 `tailItems`、待处理段都在虚拟外，它们的增长照旧由这个 effect 压底。 | 不改。 |
| **贴底跟随（列表内块的尺寸变化）** | 无此问题：全量 DOM，commit 即最终高度。 | 尺寸变化走 ResizeObserver → `resizeItem` → `onChange` → `applyDirectStyles`，比 effect 晚一帧以上；开了 `directDomUpdates` 后纯尺寸变化**不触发 React 重渲染**，effect 永远不知道。两条真实路径：尾部 live 组增长（`use-live-group-id.ts`：controller 派工 / worker 进度 commit 进组）；流式行转正为末块的首量（估计 320 → 真实高度）。结果是视口离底差着这一拍的增量，下一拍数据到来才被压回。ZCode 的做法是每个测量批次都重新确认跟随权再吸底。 | **要**：virtualizer `onChange` 回调里 `if (pinnedRef.current) { el.scrollTop = el.scrollHeight; refreshAtBottom(); }`。RO 路径下 `applyDirectStyles` 先于回调执行（`react-virtual index.js:65-85`），重压在绘制前落地；ref 挂上那一刻触发的 `onChange` 容器高度还没写，由紧随其后的现有 effect + rAF 兜住。锁着的时候 `pinnedRef` 已被手势同步置 false，不会误压。 |
| **为什么不用 `anchorTo: 'end'`** | — | 它的「贴底吸底」`wasAtEnd`（`index.js:1084`）判的是列表自身的虚拟末尾（`getVirtualDistanceFromEnd() <= scrollEndThreshold`，默认 1px）。我们尾部（流式行 + `pb-(--chat-bottom)`）在虚拟外，贴着真底时这个距离恒 > 1px，永不成立；把阈值调大到吞下尾部，又会和 `useScrollLock` 的意图锁冲突——用户上滚 30px 锁住了，库却认为还在底部继续拽。 | 不用。 |
| **离底阅读时上方块换真实高度**（上滚进入未量区） | 无（全量 DOM，没有「未量」）。 | 上滚时视口上方的 overscan 块先挂，ref 挂上即首量，走**首量**规则：行顶在视口上方就补 `scrollTop`，不分方向（`index.js:1088-1092`），读者脚下不动。r1 这里按重量支推理，结论碰巧成立。 | 不加自定义谓词；真机仍见跳动再加 ZCode 的 `shouldAdjustScrollPositionOnItemSizeChange = pinned ? false : default`。 |
| **前插一页（加载更早 / 后台补批）** | `use-prepend-anchor.ts:17-23` 按 `scrollHeight` 差值补。 | 新块全未量 → 估计值 → `applyContainerSize` 在 `useVirtualizer` 的布局效应里把撑高层写到新高度 → 同一 commit 的布局阶段 `usePrependAnchor` 读到新的 `scrollHeight` → 差值 = 估计高度之和 + 按钮高度变化。**不逐行补**：`resizeItem` 只对已挂载的行触发，前插的 200 块在视口上方远处，不挂载。 | 逻辑不改，但**调用顺序是硬约束**：`useTimelineVirtualizer` 必须在 ChatArea 里先于 `usePrependAnchor` 调用——同一组件的布局效应按 hook 顺序执行，反了就读旧高度（§4.1）。两处写注释，单测守住（§6.1、R11）。 |
| **展开/收起信号组** | 文档流自然推下。 | 库 ResizeObserver 量到新高度：组在视口上方 → 补偿；在视口内/下方 → 不补，与现状一致。 | 不改。 |
| **窗口宽度变化** | 浏览器 scroll anchoring。 | 容器已 `overflow-anchor: none`（§4.1）。已挂载的行由库重量，整行在视口上方且非后向滚动时补偿（滚动停下 `isScrollingResetDelay` 后方向置 null，拖窗口期间不算后向）。离屏行仍带旧宽度的尺寸，上滚重量时走重量规则**不补偿**——所以宽度稳定后要清缓存让它们重新变成首量（§4.5）。一批 RO 回调只做一次 `applyDirectStyles`，不会逐行抖。 | `useAnimationFrameWithResizeObserver` 默认**不开**：它把测量再推后一帧，`scrollToIndex` 的稳定判定也从 2 帧变 3 帧（`index.js:1537`）。真机仍抖再开。 |

- `overscan`：按块数。块高差两个数量级（32px 的组头 ↔ 2000px 的长正文），单一数字只能折中。建议 **8**（推断；视口约 15–25 块，8 块 ≈ 半屏到一屏余量），并给容器加 `data-rendered-block-count`（同 `turn-nav.tsx:140` 的 `data-rendered-item-count`）方便单测与真机 DevTools 核对。
- `initialOffset`：只配合按 `sessionId` 重挂使用（§4.1 末条），不单独加——不重挂的话库缓存的 `scrollOffset` 不会因 `initialOffset` 改变而重读。

### 4.4 行数上限的交互

- `CONVERSATION_FILL_TARGET = 1000`（`use-conversation-stream.ts:15`）**1.2.0 不动**。1.1.1 选 1000 的理由 ③「渲染侧无虚拟化，1000 是 profiling 能验证的上限」（conversation-window-fill.md:112）在虚拟化后消失，但理由 ①②（server 单页上限、样本分布）仍是数据侧约束。
- 虚拟化只解决 DOM/布局/绘制。仍是 O(n) 的数据派生：`entriesToDisplayItems`（`chat-area.tsx:92-96`）、`buildSignalGroups`（:169）、`buildTurnDirectory`（:161-164）、`usePairLookups`（:155）——它们只在 `entries` 变化（提交、补批）时重跑，流式期间不跑。补批时 `buildSignalGroups` 重建全部块对象 → 可视窗口内 `TimelineBlock` 的 memo 失效一次（现状同样全量重渲染，只是规模从 1000 降到可视窗口）。
- **结论**：渲染侧不再是 `FILL_TARGET` 的约束；将来要调到 2000 以上是数据派生成本的决定，另议。
- 用户触顶继续加载仍无上限（`hasEarlier`），虚拟化后 DOM 恒定，但 `estimateSize` 的前缀和随块数线性增长——react-virtual 的 `getMeasurements` 是 memo 的，只在 deps 变化时重算；每次重建从 `pendingMin` 起对未量块逐个调 `estimateSize`，所以它必须 O(1)（§4.2）。

### 4.5 清理策略

| 对象 | 规则 | 理由 |
| --- | --- | --- |
| 块级高度缓存 | 模块级 `Map<sessionId, LRU<blockKey, {size,width}>>`；单会话上限 4000 条（同 ZCode），超过淘汰最久未写的；最多保留 4 个会话桶。`sessionId` 变化时切桶，不清空（切回来还命中）。挂载时经 `initialMeasurementsCache` 播种（§4.2）。 | ZCode 在 StrictMode 重挂 / 错误页回来时丢库内缓存的教训。ChatArea 自身不随切换重挂（`chat-area.tsx:192-194`），但虚拟列表子树按 `sessionId` 重挂（§4.1），库缓存随之丢失——这份模块级缓存是跨切换保留真实高度的唯一载体，不只是保险。 |
| 同类中位数样本 | 每类最近 64 个样本，随会话桶走。 | 收敛快、不敏感于离群长文。 |
| 宽度变化 | 监听滚动容器 ResizeObserver 的**宽度**变化（高度变化忽略）；宽度稳定 150ms 后三步：① 清空当前会话桶的 `size`（保留样本统计）；② `virtualizer.measure()`（清库的 `itemSizeCache`，`index.js:1462-1468`）；③ 对 `virtualizer.elementsCache` 里仍挂载的行逐个 `virtualizer.measureElement(el)` 重量。 | 只清自己的桶不够：库的 `itemSizeCache` 按 key 存着旧宽度的尺寸，上滚重量走重量规则不补偿，拖宽窗口后往上滚每一行到脚下都跳；清掉之后它们重新变成首量，不分方向都补偿。③ 不能省：`measure()` 只清缓存并通知，不会触发重量，而行的尺寸没变 ResizeObserver 也不会回调，已挂载的行会一直停在估计值直到重挂。代价：离屏块退回中位数，读者位置按「上方所有块的累计误差」一次性变化——发生在松手之后，比逐行跳可接受。这是「宽度变化不抖」验收的关键配套。 |
| `openGroups` | 不变（`chat-area.tsx:175`，按组 id 记，id 是 uuid 不会撞）。 | 虚拟行卸载后展开状态仍在，滚回来恢复展开。 |
| 虚拟行内部状态 | 行卸载即丢：已点开的工具卡、成对事件卡滚出 overscan 再回来会收起（现状因为常驻 DOM 不会）。 | **行为变化**，列入风险 R5；首版接受，overscan 8 让「刚滚出去就回来」不丢。 |

### 4.6 §2.3 三条 DOM 耦合路径的改法

统一入口：ChatArea 提供 `revealItem(itemId, align: 'start' | 'center', behavior?): Promise<boolean>`（放进一个 Context，与 `StopFollowingProvider` 同层，`use-stop-following.ts`）：
1. 由 `blocks` 派生 `Map<itemId, blockIndex>`（`useMemo`，`chat-area.tsx:169` 旁）。目标不在索引里（被上下文压缩掉）→ 返回 `false`，**不置锁、不滚**，保持现状「找不到就整条 no-op」的语义；
2. 在索引里 → `stopFollowing()` → `virtualizer.scrollToIndex(blockIndex, { align, behavior })`。48px 留白交给 `scrollPaddingStart: 48`（§4.1），`align: 'start'` 即把块顶放在视口顶下 48px；**不要**手算 `scrollToOffset(item.start - scrollMargin - 48)`——`item.start` 已含 `scrollMargin`（§3.3 坐标系），再减一次会多退约 70px（24px 内边距 + 按钮高度 + 间距）。跨过大量未量块时落点按估计值算，但这个版本的 `scrollToIndex` 以 index 为目标持续 reconcile（`reconcileScroll`，`index.js:1521-1560`，最长 5s），随测量自我修正；
3. 目标块挂上后 resolve `true`：订阅 virtualizer `onChange`，回调里 `virtualizer.range` 覆盖 `blockIndex` 且 `document.querySelector` 找得到目标行即 resolve；超时（1s）兜底 resolve，避免库的 reconcile 被用户滚动打断后调用方永远挂着。之后成对回跳照旧走 `revealGroupOf` → `scrollIntoView({block:'center'})`（组展开动画改变高度，最终居中仍由它做）；轮次跳转到此结束，**不再**叠一层 smooth `scrollIntoView`——会和库的 reconcile 互抢。

| 路径 | 改动 |
| --- | --- |
| `turn-nav.tsx:125-134` `jumpTo` | 改为 `revealItem(item.id, 'start', reduceMotion ? 'auto' : 'smooth')`，锁由 `revealItem` 内部置（目录项都来自已加载块，不会查不到）。 |
| `turn-nav.tsx:73-106` 高亮 | 删 IntersectionObserver；改为纯计算：在 `measurementsCache` 里找最后一个 `start <= scrollOffset + 48` 的 user 块（`start` 含 `scrollMargin`，`scrollOffset` 是容器原生 `scrollTop`，同一坐标系，不再减）。**触发时机不能只靠 `getVirtualItems()` 变化**：它只在窗口起止索引变化时才变，同一批已挂载块内滚动时 user 行跨过 48px 线不会触发，高亮会卡住；react-virtual 的 `onChange` 也只在 `isScrolling` / 起止索引变化时通知。改为监听滚动容器 `scroll`（rAF 节流）重算，数据经同一个 Context 拿。 |
| `paired-event-line.tsx:208-213` PairJump | `findPairRow` 为 null 时调 `revealItem(target, 'center')`：返回 `false`（目标已不在列表里）照旧什么都不做；返回 `true` 后 `locatePair(row)`。`revealGroupOf`（`REVEAL_ITEM_EVENT`）不变。 |

---

## 5. 风险清单

| # | 风险 | 影响 | 缓解 |
| --- | --- | --- | --- |
| R1 | **跳转/高亮三条路径漏改**（§2.3） | 轮次导航点了没反应、圆点高亮卡死、成对事件回跳静默失败 | §4.6 统一入口；单测覆盖「目标未挂载」分支（§6.1）。 |
| R2 | **估计值偏差导致滚动条长度跳** | 首屏后滚动条偏短/偏长，滚动中收缩 | 中位数收敛；种子值真机校准；贴底打开不受影响。 |
| R3 | **上滚进未量区时内容跳** | 验收第 3 条不达标 | overscan 8 让块在进入视口前被量；首量规则不分方向都补偿上方块（§4.3 行 4）。真机手测点。 |
| R4 | **窗口拖宽抖动** | 验收第 5 条不达标 | `overflow-anchor: none`；宽度稳定后 `measure()` + 已挂载行逐个重量（§4.5）；`useAnimationFrameWithResizeObserver` 备用。真机手测点。 |
| R5 | **虚拟行卸载丢内部状态** | 工具卡/成对事件卡滚远再回来收起 | 接受；overscan 兜住短距离。若反馈强，把卡片展开状态提到 store（另议）。 |
| R6 | **`scrollMargin` 没跟上「加载更早」按钮出现/消失** | 可视区间算偏几十像素，顶部少挂/多挂一行 | 按钮容器加 ref，`useLayoutEffect` 量偏移写回选项。 |
| R7 | **会话切换首帧空白**：库的 `scrollOffset` 停在旧值，首帧按旧偏移挂出任意一段，压到底时末尾块还没挂 | 切换会话时闪一帧空白 | 虚拟列表子树按 `sessionId` 重挂 + `initialOffset` 大数（§4.1 末条）；高度缓存经 `initialMeasurementsCache` 播种。真机手测点。 |
| R8 | **happy-dom 无布局**：`clientHeight` 为 0 → `calculateRange` 返回 null，**一个块都不渲染**；库的 `getRect` 只在挂载时读一次尺寸（`index.js:6-9,51`） | 现有 38 个 `chat-area` 用例里所有看已提交行的都挂，不只几何类 | §6.1：文件级 `HTMLElement.prototype.clientWidth/Height` stub，挂载前生效。 |
| R9 | **`Collapse` 常驻 DOM 的组** | 展开的组块高可达数千像素，一个块就占满视口；块内仍全量 DOM | 单位是块不是行，组内行数受 1.1.1 分组规则限制；不在本 issue 范围。 |
| R10 | **`buildSignalGroups` 重建块对象** | 补批时可视窗口的 memo 失效一次 | 现状已有、规模更小；1.1.1 文档 §6 已记「未变前缀复用旧对象（另议）」。 |
| R11 | **`usePrependAnchor` 与 virtualizer 的调用顺序被调换** | 前插后视口跳走（验收第 4 条）；`usePrependAnchor` 现在零测试覆盖 | 两处注释 + 新增前插用例守住（§6.1）。 |
| R12 | **展开信号组的吸顶组头在 `translateY` 行内**（`signal-group.tsx:105` `sticky top-0 z-5`） | transform 行是独立 stacking context，组头的 `z-5` 只在行内生效；它被约束在组自身的盒子里，不会压到后一块，但「祖先带 transform 时的吸顶偏移」要真机确认 | 手测清单第 9 条；若异常，换 `directDomUpdatesMode: 'position'`（写 `top`，`overflow-anchor: none` 已就位）。 |
| R13 | **跨块全选 / 拖选只覆盖已挂载块** | Cmd+A 复制整段会话不再可行；仓库没有「复制会话」功能 | 首版接受，写进 §8；反馈强再议显式导出。 |
| R14 | **`onChange` 重压与上滚手势竞争** | 重压若在手势之后触发，可能把列表拽回底部 | `pinnedRef` 是同步 ref，手势当场置 false（`use-scroll-lock.ts:92-100`），`onChange` 读到的已是锁着；单测覆盖「锁住时 RO 变化不压底」（§6.1）。 |

---

## 6. 测试计划

### 6.1 单测（vitest + happy-dom，`vitest.config.ts:22-27`）

基建（r2 重估）：happy-dom 下 `clientHeight` 为 0 → `calculateRange` 返回 null → **一个块都不渲染**；库的 `getRect` 只在挂载时读一次 `clientWidth/clientHeight`（`virtual-core index.js:6-9,51`），之后靠 ResizeObserver。现有几何 stub（`chat-area.test.tsx:494-530`）是挂载**之后**才定义的，`vitest.setup.ts` 也没有 RO stub。所以第一步是让库在挂载时就拿到视口：文件级 `beforeEach` 把 `HTMLElement.prototype.clientWidth/clientHeight` stub 成 1000/800（挂载前生效；现有用例对 scroller 实例的 `clientHeight` 覆盖仍然优先）。行高在 happy-dom 里是 0，需要非零高度的用例（窗口裁剪、总高、前插差值）再用 `composer.test.tsx:22-44` 那种可手动触发的 RO mock 注入。`usePrependAnchor` 当前**没有任何测试**，前插用例是新增不是修改。

| 用例 | 文件 | 断言 |
| --- | --- | --- |
| 只挂可视窗口 + overscan | `chat-area.test.tsx` 新增 | 200 块、视口 800px、种子 40px → `data-rendered-block-count` < 200 且 ≥ 视口内块数；撑高层 `style.height` = 各块估计值之和 + 12 × (n − 1)（`gap: 12`）。 |
| 量过的块滚出再回来高度不变 | 同上 | 触发某行 RO 回调注入 500px → 滚远（scrollTop 大）→ 滚回 → 该行 `estimateSize` 仍 500（通过撑高层高度差断言）。 |
| 贴底时列表内块变高继续贴底 | 同上 | 锁定在底 → 对尾部组注入 RO 增长 120px（模拟 live 组追加）→ 同一回调内 `scrollTop` 跟到新的 `scrollHeight`；对照：先 wheel-up 锁住 → 同样注入 → `scrollTop` 不动（R14）。 |
| 前插一页视口不动 | `chat-area.test.tsx` **新增**（当前无前插用例，`usePrependAnchor` 零覆盖） | 给首块前插入 200 块估计 40px → 同一 commit 后 `scrollTop` 差值 = 200 × (40 + 12)；故意把 `usePrependAnchor` 挪到 virtualizer 之前时该用例必须失败（守住 R11）。 |
| 高度缓存按 sessionId 隔离、LRU 上限、重挂播种 | 新 `use-block-heights.test.ts` | 纯逻辑，不渲染：写入 4001 条淘汰最旧；切桶不串；`initialMeasurementsCache` 由桶生成，`estimateSize` 对命中的 key 不被调用。 |
| 同类中位数估计 | 新 `use-block-heights.test.ts` | 64 个样本后中位数替换种子；中位数在样本变化时重算，`estimateSize` 本身不遍历样本。 |
| 流式贴底 | 现有吸底用例（`:530-650`）不改断言 | 只改几何 stub。 |
| 轮次跳转到未挂载块 | `turn-nav.test.tsx` 新增 | `querySelector` 找不到锚点时 `scrollToIndex(blockIndex, {align: 'start'})` 被调（stub `scrollTo`），`scrollPaddingStart` 传入 48；不再出现 `scrollIntoView`。 |
| 轮次高亮不依赖 DOM | `turn-nav.test.tsx` 新增（现为纯声明式用例） | 派发 scroll：给定 `measurementsCache` 与 `scrollTop` 算出 `activeIndex`；同一批已挂载块内滚动跨过 48px 线时高亮切换。 |
| 成对回跳到未挂载行 / 收起组 | `paired-events.test.tsx` 新增 | `findPairRow` 为 null → `revealItem` → 行挂上后 `locatePair` 走原路（组展开事件仍发）；目标不在索引里时返回 false 且不置锁。 |
| 宽度变化清缓存 | `use-block-heights.test.ts` + `chat-area.test.tsx` | 宽度 RO 触发并稳定后：桶 size 清空、`virtualizer.measure()` 被调、已挂载行被逐个 `measureElement`；`estimateSize` 退回中位数。 |
| 会话切换首帧在尾部 | `chat-area.test.tsx` 新增 | 切 `sessionId` 后首个 commit 的 `data-rendered-block-count` 对应的就是末尾窗口（不是任意偏移），无空白帧。 |
| **现有 38 个 `chat-area` 用例全绿** | — | issue 验收第 6 条；r2 重估：全部 38 个先过「视口高度 stub」这一关，其中几何类约 12 个改断言。 |

### 6.2 e2e

不可行：`e2e/harness.ts:2,109` 只 spawn `wayang server`（CLI/TUI 场景），没有 Electron 驱动。不新增。

### 6.3 建议维护者真机手测的点（本方案不做负载实验，以下都是定性推断）

1. ≥2000 条会话：DevTools Elements 里 `chat-scroller` 下的 `TimelineBlock` 数量 ≈ 视口 + overscan；滚动条长度首屏后是否可接受。
2. 上滚进入从未渲染的区域：脚下内容是否跳动（R3）。
3. 流式输出时贴底；流式中上滚、再回底按钮。
4. 拖动窗口宽度：离底阅读时不抖（R4）。
5. 轮次导航跳转到远处未挂载的轮（R1）；成对事件回跳到未挂载的收起组。
6. 触顶「加载更早」、以及后台补批 4 次期间视口不动。
7. 切换会话首帧落底、无空白闪现（R7）。
8. 展开工具卡后滚远再回来（R5，确认接受）。
9. 展开一个比视口高的信号组再滚动：组头吸顶的位置与层级是否与现状一致（R12）。
10. Cmd+A / 跨块拖选：确认只覆盖已挂载块，接受为已知取舍（R13）。

---

## 7. 预估改动面

| 文件 | 改动 | 估行 |
| --- | --- | --- |
| `pages/chat/chat-area.tsx`（370） | `conversationItems` / `blocks` 上移到 `usePrependAnchor` 之前；virtualizer 接线；`onChange` 重压；`scrollMargin` 量取；`revealItem` Context；`data-rendered-block-count`；`blocks.map` 替换；虚拟外尾部抽成 `TimelineTail` | +70 / −30（抽出 `TimelineTail` 后 ≈ 350） |
| `pages/chat/parts/timeline-tail.tsx`（新） | 流式行、#158 `tailItems`、压缩行、圆点、待处理段——按现状搬移，只改 import | ~60（搬移） |
| `pages/chat/use-block-heights.ts`（新） | 块级缓存 + 同类中位数 + `initialMeasurementsCache` 播种 + 宽度变化清理 | ~110 |
| `pages/chat/use-timeline-virtualizer.ts`（新） | `useVirtualizer` 与全部选项（`directDomUpdates`、`gap`、`scrollPaddingStart`、`initialOffset`、`initialMeasurementsCache`、`onChange`）、`estimateSize`、`measureElement`、`scrollMargin` 量取收在一处 | ~90 |
| `pages/chat/parts/turn-nav.tsx`（现 291） | `jumpTo` 走 `revealItem`；高亮改 scroll 驱动的纯计算 | +30 / −30 |
| `pages/chat/rows/paired-event-line.tsx`（现 256） | PairJump 未挂载分支 | +12 |
| `pages/chat/use-prepend-anchor.ts` | 逻辑不改；`usePrependAnchor` 的注释写明「调用方必须先调 virtualizer hook」（R11） | +3 |
| `pages/chat/parts/timeline-block.tsx` / `signal-group.tsx` / `use-scroll-lock.ts` / `use-background-fill.ts` | 不改（验证即可） | 0 |
| `pages/chat/__tests__/chat-area.test.tsx` | 文件级视口 stub + 新用例 + 现有几何 stub 调整 | +260 |
| `pages/chat/__tests__/use-block-heights.test.tsx`（新） | 纯逻辑用例 | +90 |
| `pages/chat/parts/__tests__/turn-nav.test.tsx` | 跳转/高亮用例 | +70 |
| `pages/chat/rows/__tests__/paired-events.test.tsx` | 未挂载回跳用例 | +30 |
| 文档 | `docs/develop/desktop-v1.2.0/chat-virtualization.md`（本文）+ `apps/desktop/CHANGELOG.md` | — |

合计：产品代码 ≈ **+375 / −63**（其中 ~60 行是 `TimelineTail` 搬移），测试 ≈ **+450**。实施顺序建议：① 高度缓存（纯逻辑 + 单测）→ ② virtualizer 接线 + 视口 stub、`blocks.map` 替换、现有用例全绿 → ③ 前插用例（R11）与 `onChange` 重压（R14）→ ④ 三条 DOM 耦合路径 → ⑤ 宽度变化清理 → ⑥ 真机手测清单。

---

## 8. 不在范围

- `CONVERSATION_FILL_TARGET` 调整（§4.4）。
- `buildSignalGroups` 对未变前缀复用旧对象（R10）。
- 虚拟行内部状态（工具卡展开）提升到 store（R5）。
- 信号组内部按行虚拟化（R9）。
- worker 侧边页（1.1.1 §3.7 同样未纳入）。
- 跨块全选 / 拖选复制整段会话（R13）：虚拟化后只覆盖已挂载块，首版接受。
- `anchorTo: 'end'` / `followOnAppend`：与「尾部在虚拟外」的结构不兼容（§4.3 行 3），不评估。
- 高度缓存按宽度分桶（宽度来回变化时免清空）：首版用「稳定后清空 + 重新首量」，够用再议。

---

## 9. r2 修订记录（review 结论 → 改动）

| 严重度 | 问题 | 改在哪 |
| --- | --- | --- |
| P0 | 贴底只跟数据变化走，列表内块的测量变化（live 组增长、转正末块首量）不压底 | §0「滚动锚定」、§4.3 行 2：virtualizer `onChange` 里按 `pinnedRef` 重压 |
| P0 | 前插补偿在 `useEffect` 注入撑高层高度的方式下读到旧高度，视口跳走 | §4.1「UI 纪律与写入时机」、§4.3 行 5、R11：`directDomUpdates` + hook 调用顺序硬约束 |
| P1 | §4.6 两处偏移多减一次 `scrollMargin` | §3.3 坐标系、§4.6：改用 `scrollPaddingStart: 48` + `scrollToIndex` |
| P1 | 块间 `gap-3` 在 absolute 行下丢失 | §4.1：`gap: 12` |
| P1 | 宽度变化只清自己的缓存，库缓存仍是旧尺寸，上滚不补偿 | §4.5：稳定后 `measure()` + 已挂载行逐个 `measureElement` |
| P1 | 轮次高亮只在 `getVirtualItems()` 变化时算，会卡住 | §4.6：scroll 驱动（rAF 节流） |
| P1 | `revealItem`「等下一次 commit」未定义；跨未量块落点不准 | §4.6：依赖 `scrollToIndex` 的 index reconcile；`onChange` + 超时 resolve；不再叠 `scrollIntoView` |
| P1 | 会话切换首帧是空白一帧，不是「挂顶部」 | §4.1 末条、R7：按 `sessionId` 重挂 + `initialOffset` |
| P1 | 测试基建影响面低估（happy-dom 零块）；「现有前插用例」不存在 | §6.1：文件级视口 stub；前插用例改为新增 |
| P1 | `estimateSize` 内算中位数、读 `openGroups` | §4.2：O(1) 纯函数，删「展开的组」种子行 |
| P1 | 基线未含 #158；`chat-area.tsx` 逼近 500 行上限 | 头部「并行需求」、§7：纳入 `tailItems`，抽 `TimelineTail` |
| P2 | 默认补偿规则只引了重量支 | §3.3、§4.3 行 4：补首量支 |
| — | 漏掉的库选项 | §0 / §3.3：`directDomUpdates`、`gap`、`scrollPaddingStart`、`initialRect`、`initialMeasurementsCache`；`anchorTo` 评估后不采用 |
| — | r2.1：#177（#158）合入后 `chat-area.tsx` 行号整体偏移（中段 +37、尾部 +52） | 头部基线改为 `b3afce1`；§2 / §4 / §7 里全部 `chat-area.tsx:` 引用按 370 行版本重定；§7 行数与抽出后估算更新。设计内容不变 |

---

## 建议 CHANGELOG 条目草稿

- **对话页时间线虚拟列表**：已加载的会话内容只渲染视口附近的块（一条消息或一组连续信号），视口外只留按真实高度 / 同类中位数占位的撑高层，DOM 数量不再随已加载条数增长（默认窗口 1000 条、上翻继续加载都适用）。滚动行为不变：生成中贴底、上滚停止跟随、回底恢复、往上加载更早一页后正在看的内容不动；正在输出的那一轮始终渲染、不进虚拟列表。轮次导航与成对事件回跳改为先把目标块滚入挂载再定位，目标在远处也能跳。（方案：[docs/develop/desktop-v1.2.0/chat-virtualization.md](../../docs/develop/desktop-v1.2.0/chat-virtualization.md)；#146）
