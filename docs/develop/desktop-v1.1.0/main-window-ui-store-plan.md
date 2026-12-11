desktop-v1.1.0 · 主窗口 UI store 规划（MobX）——第一步：composer 输入草稿跨页面保留

> 维护者直接需求（无 issue，CHANGELOG 规划段「体验优化」条目：composer 输入草稿跨页面保留）。本文由 `composer-draft-mobx-store.md` 改写而来：原稿只针对 composer 草稿，评审时确认它是「当前会话的视图状态随页面切换丢失」这一类问题里的一例，因此扩成主窗口 UI store 的规划，composer 草稿作为第一步落地。
> 决策：渲染层的客户端 UI 状态采用 MobX（mobx + mobx-react-lite）；WayangStore 保持纯服务端镜像不动；store 放主窗口目录，不放 `renderer/shared/`。
> 基线 release/desktop/1.1.0 @ 55d37ab，2026-12-11。标注约定：结论分「实测」（有 file:line 证据）与「推断」。

## 一、问题与根因（实测）

- 现象：composer 输入内容在切到设置页再返回后丢失；pendingInquiry 到来时同样丢失。
- 根因一：输入非受控。Composer（`pages/chat/parts/composer.tsx:95-105`）只给 Sender 传 `onSubmit` / `onCancel`，不传 `value` / `onChange`，文本存在 Sender 内部（`shared/components/ui/sender.tsx:159`）。
- 根因二：持有状态的组件会被卸载。`App.tsx:86` 的 `<ChatPage key={route.key} />` 只在 `/chat` 路由时渲染，切到设置页即卸载；`chat-page.tsx:77-79` 在 pendingInquiry 到来时用 AskPanel 替换 Composer。组件卸载，局部 state 就没了。
- 同类的另一例：worker 面板。`workers/use-worker-panel.ts:48-51` 的面板模式、侧边页 tab、宽度都是钩子局部 state，切到设置页再返回后，固定好的面板收起、开着的 tab 全关、拖过的宽度回到默认值。
- WayangStore 不适合放这些状态：它是纯手写 Map + `useSyncExternalStore` 的服务端镜像（`shared/lib/store.ts`），slice 全部来自服务端契约，`rehydrate` 先清空再拉快照（`store.ts:139`）。本地 UI 状态放进去会在重连时被清掉，也破坏「slice 一切来自服务端」的不变量。
- 渲染层现在没有状态库。组件外的状态已经有三种写法并存：`wayangStore`（服务端镜像）、`router`（`shared/lib/router.ts`）、`chat-area.tsx:33-35` 的模块级可变变量（atBottom）。

原稿的一处事实更正：Sender 已经支持受控模式，不需要改。`sender.tsx:79` 有 `value?: string`，`:162-163` 按它是否传入切换受控与非受控，受控时提交不自清（`:192-193`），由持有者清。

## 二、主窗口状态盘点与归属

| 职责 | 现有状态 | 现在放在哪 | 归属 |
| --- | --- | --- | --- |
| 服务端会话镜像（推送） | slices、连接状态 | `shared/lib/store.ts` | 保持现状 |
| 导航 | 路由栈 | `shared/lib/router.ts` | 保持现状 |
| 按需拉取的服务端数据 | worker 会话（`use-worker-conversation.ts`，1 秒轮询）、会话索引（`session-menu.tsx:44`）、config（`use-config-commit.ts:30-33`）、版本号（`about-group.tsx:20`） | 各组件局部 state，卸载即重拉 | 数据层，不进 UI store |
| 当前会话的视图状态 | composer 草稿、AskPanel 回答草稿（`ask-panel.tsx:168`）、worker 面板模式与侧边页 tab、signal 组展开（`chat-area.tsx:133`）、懒新会话标记（`session-lazy.ts:16`） | 组件局部 state 或模块变量 | **session-view store** |
| 窗口级偏好 | 侧边页宽度、设置页当前分组（`settings-page.tsx:25`） | 组件局部 state | **layout store**（按需） |
| 表单编辑草稿 | 设置页各行、onboard 向导（`onboard-flow.tsx:44-51`） | 组件局部 state | 保持现状 |
| 瞬态 | 弹窗开关、hover、动画挂载标记、拖动中 | 组件局部 state | 保持现状 |

按需拉取的数据不进 UI store：#124 的方案会把会话切片改成分页拉取，#121 的方案会把 worker 会话的轮询改成推送，这两块属于数据层，和 UI 状态的生命周期不同。

## 三、设计

### 3.1 判定规则

同时满足两条才进 UI store：

1. 状态由客户端产生（不是服务端数据的副本）。
2. 状态需要活过持有它的组件实例（跨页面、或持有者会被卸载）。

其余留在组件里。

### 3.2 目录与结构

按 `apps/desktop/AGENTS.md:39` 的目录规则，跨窗口的放 `renderer/shared/`，窗口内复用的放窗口目录，页面私有的放 `pages/`。主窗口的状态不放 `renderer/shared/`。

目标形态（第一步只建 `ui-store.ts` 与 `session-view-store.ts`，缩进的四项是 session-view 里的字段组，按迁入节奏拆成独立文件）：

```
apps/desktop/src/renderer/main-window/stores/
  ui-store.ts            # UiStore 根类、createUiStore、StoreProvider、useUiStore
  session-view-store.ts  # 当前会话的视图状态：换会话时整体重置
    composer             # 草稿文本；#128 的光标与指令浮层状态之后也落这里
    ask                  # AskPanel 的回答草稿
    workerPanel          # 面板模式、侧边页 tab、当前 tab
    timeline             # signal 组展开状态
  layout-store.ts        # 窗口级、跨会话：侧边页宽度；设置页上次所在分组为候选项
```

不预建空类：第一步只有 composer 一个字段组，直接写在 `SessionViewStore` 上；一个子状态迁入时再拆文件。

### 3.3 生命周期与会话身份

- **session-view 只描述「当前正在看的会话」**，每个状态只有一个槽位，不按 sessionId 建 Map。换会话时整组重置。
- **身份信号是 `connection.sessionId`**（`shared/ipc-contract.ts:182-186`，可选字段）。`undefined` 表示切换中或还没连上，不算身份，不触发重置。
- **重置由 `App.tsx` 订阅连接状态来触发**，不放 `ChatPage`。现在的重置挂在 `chat-page.tsx:43-46`，而 ChatPage 自己会被卸载。App 里订阅一次，`sessionId` 有值且与上次不同时调用 `sessionView.enterSession(id)`。
- **懒新会话不触发重置**。`beginNewSession()` 走 `resetSlices()`（`store.ts:100-104`），只清 slice、不动连接状态，`sessionId` 保持旧值直到首条消息把 server 会话建起来。所以点「新会话」后输入框里的内容保留，与现状一致；首条消息发出后身份变化，此时草稿已随提交清空。
- **同一会话内的重连或重启不触发重置**：`sessionId` 不变。
- **草稿不跨会话保留**。面板与 tab 现在就是换会话即重置（`use-worker-panel.ts:125-129`），草稿与它们同一生命周期。如果之后要跨会话保留，在 composer 子状态里换成 Map 即可，但得先把懒新会话标记做成可观察状态才能拿到正确的键。
- **layout 跨会话保留**，首版只在内存里，不落盘。将来要落盘，位置是 config.json 的 `desktop` 段。

### 3.4 MobX 使用约定

- observable 与 action 只在 `stores/` 里定义，组件里不出现 `makeObservable`、`runInAction`。
- 订阅靠 `observer`，只包真正读写 store 的最小组件。时间线里靠 `memo` + 稳定引用跳过重渲染的行不加 `observer`。
- UI store 不写 `wayangStore`，也不把服务端数据抄进来。两个 store 之间只有 `App.tsx` 里那一处身份订阅。
- store 写成类，经 `StoreProvider` 注入，不导出可变的模块级单例。测试自己 `createUiStore()`，与 `WayangStore` 可用假 bridge 构造的做法一致，符合测试状态自包含的约定。
- hook 是取值的 accessor（如 `useComposerDraft()`），必须在 `observer` 组件内调用。

依赖位置：mobx 加在 `apps/desktop/package.json` 的 **devDependencies**。`apps/desktop/src/main/__tests__/packaging.test.ts:128-132` 钉死了 `dependencies` 只能是 ajv 与 ajv-formats，react 本身也在 devDependencies。当前最新版是 mobx 7.1.8、mobx-react-lite 5.1.4（peerDependencies：mobx ^7.0.0，react ^18 || ^19），实施时以 lockfile 解析为准。

## 四、分步落地

### 第一步（本次）：骨架 + composer 草稿

改动清单：

1. `apps/desktop/package.json`：devDependencies 增加 mobx、mobx-react-lite。
2. 新增 `stores/ui-store.ts`：`UiStore`（根，持有 `sessionView`）、`createUiStore()`、`StoreProvider`、`useUiStore()`、`useComposerDraft()`。
3. 新增 `stores/session-view-store.ts`：`composerDraft`、`setComposerDraft(text)`、`clearComposerDraft()`、`enterSession(sessionId)`、`reset()`。`enterSession` 对相同 id 直接返回。
4. `main-window/App.tsx`：
   - store 实例用惰性初始化创建一次。
   - `useEffect` 里 `wayangStore.subscribeStatus(...)` 订阅连接状态，回调里把 `wayangStore.getStatus().sessionId` 交给 `enterSession`。
   - `page` 外包一层 `StoreProvider`。
5. `pages/chat/parts/composer.tsx`：组件用 `observer` 包裹；`useComposerDraft()` 取草稿；`<Sender>` 增加受控的 `value` 与 `onChange`；`onSubmit` 里先 `clearDraft()` 再调上层 `onSubmit(text)`。
6. `shared/components/ui/sender.tsx`：不改。
7. `shared/lib/__tests__/ui-discipline.test.ts:57-61`：扫描范围加上 `main-window/stores`。
8. `apps/desktop/AGENTS.md`：目录结构（`:29-34`）补 `stores/`；`:99` 的扫描范围说明同步；新增一小节写 3.4 的约定。

测试：

- 新增 `stores/__tests__/session-view-store.test.ts`：设置与清空；`enterSession` 重置全部状态；相同 id 不重置；`undefined` 不重置。
- 新增 `stores/__tests__/ui-store.test.tsx`：Provider 外调用 `useUiStore` 报错；Provider 内拿到的是注入的实例。
- `parts/__tests__/composer.test.tsx`：现有 `render` 包一层 `StoreProvider`；新增「输入 → 卸载 → 用同一个 store 重挂载 → 草稿仍在」与「提交后清空」。
- `pages/chat/__tests__/chat-page.test.tsx`：`<ChatPage />` 包一层 `StoreProvider`；新增「输入 → pendingInquiry 到来 → 消失 → 草稿仍在」。

### 第二步：worker 面板状态迁入

它有退场动画的时序，单独改、单独测。

- `session-view-store.ts`：增加 `workerPanel`（模式、tab 列表、当前 tab）及其动作。
- 新增 `layout-store.ts`：`sideWidth` 与 `setSideWidth`。宽度是用户的布局偏好，跨会话保留。
- `use-worker-panel.ts`：`useState` 换成读写 store；返回值形状保持 `WorkerPanelController` 不变，`WorkerPanel` / `WorkerSidePage` / `WorkerIndicator` 不用改。钩子里只留瞬态：悬浮延时（`:54`）、`resizing`、挂载与退场标记（`:80`、`:98`）。
- 重挂载时的两条规则：悬浮态属于瞬态，离开 chat 页时归位为 hidden，固定态保留；挂载标记按 store 里的持久状态初始化（固定态与「有 tab」直接是已挂载）。
- 删除 `use-worker-panel.ts:125-129` 的 `reset` 与 `chat-page.tsx:43-46` 的重置 effect，改由 `enterSession` 负责。
- 测试：固定态切页返回仍固定；tab 保留；换会话重置；侧边页宽度跨会话保留。

### 第三步（按需，不排期）

- `timeline`：signal 组展开状态（`chat-area.tsx:133`）。
- `ask`：AskPanel 的回答草稿（`ask-panel.tsx:168`）。
- 懒新会话标记（`session-lazy.ts:16`）做成可观察状态，让 UI 能得知自己处于待建会话阶段。
- `chat-area.tsx:33-35` 的 atBottom 模块变量不动：它用 `useSyncExternalStore` 的时序理由写在 `chat-area.tsx:50-57`，迁入 store 的收益不抵风险。

## 五、验收（第一步）

1. 输入文本后切设置页再返回，文本保留。
2. pendingInquiry 出现又消失后，草稿保留。
3. 发送成功后当前草稿清空；AskPanel 的回答流程不受影响。
4. 切换到其它会话后草稿清空；懒新会话时输入框内容保留到首条消息发出。
5. `pnpm run lint`、`apps/desktop` 下 `pnpm exec vitest run`、`pnpm run build` 全绿，含 `packaging.test.ts`。

## 六、不在本次范围

- 发送失败时保留草稿。现在提交即清空，与现状一致。
- 草稿跨会话保留。
- 窗口偏好落盘。
- 把 `router` 并入 store。
- `shared/lib` 下已有的主窗口专属模块挪位：`router.ts` 的路由表写死了主窗口的三个页面，`session-lazy.ts` 也只有主窗口在用。它们已经偏离「shared 只放跨窗口代码」的规则，新 store 不跟着放过去即可，挪位另议。
- 按需拉取数据的缓存层。

## 七、风险与对策

- **仓库第一个 UI 状态库**：靠 3.4 的约定和 AGENTS.md 固化用法，避免写法碎片化。
- **`observer` 用在 memo 化的行上**：约定只包最小组件；时间线相关的行不碰。
- **mobx-react-lite 5.x 的 API 未核实**：设计只依赖 `observer`。实施前读安装包的 `.d.ts` 确认导出，不凭记忆用其它 API。
- **StrictMode 下 effect 双调用**：store 惰性初始化只建一次；订阅在 effect 清理函数里退订；`enterSession` 对相同 id 幂等。
- **与 #128 的衔接**：#128 要把输入值与光标状态上提，应落在 session-view 的 composer 子状态里，不要另起第二套。
- **CHANGELOG**：规划段「composer 输入草稿跨页面保留」这条仍然成立。第二步若纳入 1.1.0，需要另补一条并同步范围计数。
