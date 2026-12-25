# 方案：#161 controller 提示词输入框三项 UI 优化

- 分支线：`release/desktop/1.2.0`；只读调研，未改代码。
- **顺序约束（维护者已定）**：#161 实施排在 **#146（对话页虚拟列表）之后**。两者都动 `pages/chat` 同目录（#146 改 chat-area / chat-page 与 `--composer-height` 契约，见 composer.tsx:16-18），**避免并行**；#146 落地后在它之上做，展开层是 `fixed` 全覆盖、与列表虚拟化互不依赖。
- 本方案不涉及 #146 虚拟化本身。

---

## 0. 结论先行

| # | 诉求（issue 原文） | 现状 | 方案性质 |
|---|---|---|---|
| 1 | 内边距太小显得很挤 | Sender 输入区 `px-3 py-2 gap-2`（sender.tsx:92），编辑器自身无 padding（prompt-editor.scss:4-16） | 改常量，S |
| 2 | 全屏态编辑未保存，退出后内容消失；应保留到页内输入框 | **本线不存在「全屏编辑态」**（见 §1.2）；草稿已在 UI store（composer.tsx:27-29） | **新建「展开编辑」态** + 复用 store 草稿，M |
| 3 | 编辑时被 trim，底部无法回车 | trim 只在提交三处（§1.3），编辑期不 trim；页内态 Enter=发送是设计 | 展开态 Enter=换行 / ⌘Enter=发送；钉测试；一个待验证假设 |

两个需要维护者确认的点（不阻塞按本方案推进）：
- **#2 的解读**：issue 描述的「全屏态编辑 + 未保存 + 退出后消失」在代码里没有对应物（§1.2 列了证据）。本方案按「新增展开/全屏编辑态，退出回落页内输入框」出。若维护者实际指 **macOS 原生窗口全屏**下丢草稿，那是另一个 bug：现架构草稿在 store，原生全屏切换不经重挂载（app-header.tsx:41-42 只是订阅 `windowState`），理论上不该丢，需要复现步骤；此时 §3.2 大部分作废，只剩一条回归用例。
- **#3 的根因**：代码事实与「编辑时 trim」不符（§1.3）。最可能的真实体感是「页内态 Enter 直接发走了」或「段尾 Shift+Enter 的 `<br>` 不显示新行」（假设，jsdom 测不出，需真实应用验证）。

---

## 1. 现状定位（file:line 均在 `apps/desktop/src/renderer/` 下）

### 1.1 内边距

- `shared/components/ui/sender.tsx:91-92`：输入区容器 `.wayang-sender-input-area flex flex-col gap-2 px-3 py-2`——水平 12px、上下 8px，编辑器与状态/操作行间距 8px。
- `main-window/pages/chat/prompt-editor/prompt-editor.scss:4-16`：`.wayang-prompt-editor` 只定 `min-height: 48px`（注释：两行 20×2 + 上下留白 8）、`max-height: 176px`、`overflow-y: auto`，**无自身 padding**，留白全靠 Sender 外壳。
- `prompt-editor.scss:22-35` + `PromptEditor.tsx:80-87`：占位文字是 `absolute top:0 left:0`，相对 `PlainTextPlugin` 外层 `relative` 容器定位——所以编辑器自身不能随意加 padding，否则占位与正文错位。
- Sender 只有 composer 一个使用方（`grep "ui/sender'"` → composer.tsx + sender.test.tsx），改它不会波及别处。

### 1.2 「全屏态」不存在

- 全仓（desktop + cli）`grep -ri "fullscreen|全屏"` 命中仅为 **macOS 原生窗口全屏** 的 header 收拢：`shared/components/shared/app-header.tsx:41-50`、`window-controls.tsx`、`shared/ipc-contract.ts:187-249`、`main/application.ts` / `main/window-manager.ts`。
- `git log --all -S fullscreen -- apps/desktop/src/renderer/main-window/pages/chat apps/cli/src/tui` 零命中；`git log --all --grep 全屏` 只有 c1a83bc9（自定义 header）。
- `sender.tsx:68-150` 无展开/放大按钮；`PromptEditor.tsx:24-40` 的 props 无 expanded/fullscreen。
- 草稿存放：composer.tsx:27-29 注释 + `main-window/stores/ui-store.ts:42-45`（`useComposerDraft` 读 `sessionView.composerText / composerState`）。编辑器跟随草稿恢复/清空的回声机制在 `EditorCommandsPlugin.tsx:156-185`（`publishedRef` 比对 → 不同才 `setEditorState(parseEditorState(value.state))`）。重挂载恢复已有测试：composer.test.tsx:194、204；PromptEditor.test.tsx:115。

### 1.3 trim 与 Enter

- `prompt-editor/EditorCommandsPlugin.tsx:67-74` `publish()`：`text = $toSendText()` **原样**写入 `next.text`；`trim()` 只用来判空决定 `state` 是否为 null。→ 编辑期草稿**保留**尾部换行。
- 提交时 trim 三处（冗余但一致）：`EditorCommandsPlugin.tsx:109`（Enter 提交）、`parts/composer.tsx:103`（`submit`）、`sender.tsx:134`（发送按钮）。1.1.0 分支同样只在提交时 trim（`git show release/desktop/1.1.0:…/composer.tsx` 第 95 行）。
- Enter 规则 `prompt-editor/key-handling.ts:26-32` `decideEnter`：面板开 → select；Shift → newline；组合中 → ignore；`canSubmit` 用 `trim().length>0`（EditorCommandsPlugin.tsx:101）→ 空编辑器 Enter 被吞（PromptEditor.test.tsx:85）→ **无法以空行开头**；否则 → submit。页内态 **Enter=发送** 是设计（placeholder composer.tsx:95-97 写明 Shift+Enter 换行）。
- Esc 规则 `key-handling.ts:36-40`：面板开 → close-panel（TriggerMenuPlugin.tsx:206 以 CRITICAL 先消费）；忙碌 → cancel（EditorCommandsPlugin.tsx:114-122 → `onAbort`）。
- 换行节点：Shift+Enter 在段内插 `LineBreakNode`（渲染 `<br>`），`$toSendText` 记作 `\n`（serialize.ts:12）；块级节点（段落）之间也记 `\n`（serialize.ts:18-19）。

---

## 2. 逐项方案

### 2.1 内边距（S）

- **改**：`sender.tsx:92` `px-3 py-2` → **`px-4 py-3`**（水平 12→16，上下 8→12）；`gap-2` 保留（底部到状态/操作行已有 8px，再加会显得脱节）。若视觉仍紧，再升到 `px-5`——这是纯观感，实施时对着应用看，不加测试。
- **不改** `.wayang-prompt-editor`（避免占位错位，§1.1）；`min-height: 48px` 的注释公式（prompt-editor.scss:5）不含外壳 padding，无需动。
- 不改引用块 `.wayang-mention`（prompt-editor.scss:59-72，`line-height: 20px` 与正文一致）。
- 不在 Sender 加 prop 做可配置——只有一个使用方，YAGNI。

### 2.2 展开编辑态 + 草稿回落（M）

**原则：编辑器实例可以换，草稿只有 store 这一份。** 不引入新的草稿副本、不做「保存/取消」语义——**退出即保留**（正是 issue 第 2 条要的「保留到页内输入框」）。

**状态**（composer.tsx）
- `expanded` 用 Composer 本地 `useState(false)`（与 composer.tsx:85 的 `editor` 同处）。它是视图模式不是草稿；被 AskPanel 顶替（chat-page.tsx:83-86）时随组件卸载复位，可接受。
- 草稿读写不变：composer.tsx:84 `useComposerDraft()`、:150 `sessionView.setComposerDraft(next)`。展开态的编辑器绑同一对 `value/onChange`，**无需状态提升、无需共享 store**——已经有共享 store。

**放置**（推荐 portal）
- 把 composer.tsx:136-159 的 `<Sender>…</Sender>` 整块提成 `card` 变量；`expanded` 时 `createPortal` 到 `document.body`，外包一层 `fixed inset-0 z-50` 遮罩 + 居中面板（`max-w-3xl`，编辑器 `max-height` 放大到约 `60vh`，覆写 `.wayang-prompt-editor` 一条修饰类），面板内保留同样的 `wayang-composer-overlay` 容器（composer.tsx:131-135）让 `/` 候选面板仍有 host——`setPanelHost` ref 回调（composer.tsx:134）在任一位置都会挂上，**同一时刻只挂一个**。
- z 档取 `z-50`（popover·dialog 档，composer.scss:14-15 的三档契约，不发明新数字）。
- 位置切换会让 React 重挂载 `PromptEditor`（树位置变了）→ 走已有恢复路径（EditorCommandsPlugin.tsx:158-185，含引用块），**丢的只有撤销栈**。可接受；想连撤销栈一起保，就得 always-portal + 类切换，但 `position: fixed` 可能被祖先 `backdrop-filter/transform` 困住（chat-page 的「玻璃片」浮层未逐一核实），不值得冒险。
- `useComposerHeight`（composer.tsx:94）：页内卡片卸载 → observer 断开（已有测试 composer.test.tsx:117），`--composer-height` 留旧值，列表底部留白不变；收起重挂再量。无需改。

**进出**
- 入口：Sender `suffix`（composer.tsx:143）最前面加图标按钮「全屏编辑」（`data-testid="composer-expand"`，`dont-focus`），同 key-handling 风格纯函数可测的部分只在 Enter/Esc。
- 出口（全部保留草稿）：① Esc（面板关着）→ 收起；② 同一按钮变「收起」→ 收起；③ 提交（⌘/Ctrl+Enter 或发送按钮）→ 走现有 `submit`（composer.tsx:100-106：先 `clearComposerDraft` 再 `onSubmit(text.trim())`）后 `setExpanded(false)`。
- Esc 规则：`decideEscape` 加 `expanded` 入参 → 展开态**优先返回 `'collapse'`**（在 busy→cancel 之前）：展开态 Esc 永远不中止 controller，停止仍用 `sender-cancel` 按钮（sender.tsx:114-124）。EditorCommandsPlugin.tsx:114-122 把 `'collapse'` 映射到新增 `onCollapse`；`PromptEditor` 加 `expanded` / `onCollapse` 两个 prop（PromptEditor.tsx:24-40）。TriggerMenuPlugin 的 Esc 仍是 CRITICAL（TriggerMenuPlugin.tsx:206）→ 先关菜单，再按一次才收起，正确。
- 聚焦：重挂后 `editor.focus()`（PromptEditor.tsx:63 的 handle 已有）；光标位置若 state JSON 含 selection 则自然恢复，否则实施时在 `onCollapse/expand` 后 `selectEnd()`。

**不破坏的现有语义**
- 忙碌 / 压缩排队：`busy`、`submitWhileLoading`、placeholder（composer.tsx:95-97）、状态行（:109-120）、ContextRing 都在 Sender 的 prefix/suffix 里，随卡片一起走，零改动。
- 切会话：身份订阅整组重置草稿（composer.tsx:29）→ 展开态编辑器同步清空；`expanded` 保持（视图模式），不做额外处理。
- 发送与「保存」两入口一致性：**没有保存入口**；发送按钮（sender.tsx:134）与键盘提交都汇到 `onSubmit` → 同一个 `submit`。

### 2.3 Enter 与 trim 时机（S）

- **trim 时机已是「提交时」**（§1.3），不改三处 trim（避免 drive-by）。只补测试钉住「草稿保留尾部换行、提交时才 trim」。
- **展开态 Enter=换行、⌘/Ctrl+Enter=发送**——大面积编辑器的通行约定，也正是 issue 第 3 条「底部要能回车」的场景。改 `decideEnter`（key-handling.ts:26-32）加 `expanded`、`modKey`：面板开 → select、组合中 → ignore 仍在前；`expanded && !modKey` → `'newline'`（交给 Lexical 默认：新建**段落**，可见新行，不走 `<br>`）；`modKey` → submit。EditorCommandsPlugin.tsx:96-104 传 `event?.metaKey || event?.ctrlKey`。
- 页内态规则**不变**（Enter 发送、Shift+Enter 换行）。
- **待验证假设（实施第一步）**：页内态段尾 Shift+Enter 插入的 `LineBreakNode`（`<br>`）作为段落最后一个节点时，Chromium 可能不显示新行、直到继续输入——这比「trim」更符合「底部无法回车」的体感。jsdom 测不出，要在真实应用里按一次看。若确认：段尾 Shift+Enter 改为 `$createParagraphNode()` 新段落（`$toSendText` 已把块间记 `\n`，serialize.ts:18-19，发送文本不变）；若否：不动。
- 空编辑器 Enter 被吞（PromptEditor.test.tsx:85）= 不能以空行开头，保持。

---

## 3. 边界

| 场景 | 预期 | 依据 / 处理 |
|---|---|---|
| 多行草稿 + 引用块，展开 ↔ 收起 | 文字、段落、chip 原样回来 | `state` 是整份编辑器 JSON，publish 同时写 text/state（EditorCommandsPlugin.tsx:71）；恢复走 :158-185 |
| 粘贴带尾换行 | 编辑器保留尾部空行（可见），`composerText` 尾部带 `\n`，**发送时 trim 掉** | Lexical 纯文本粘贴按行拆段落，块间 `\n`（serialize.ts:18-19）；提交 trim composer.tsx:103。与现状一致，加测试钉住 |
| 展开态 ⌘Enter vs 发送按钮 | 同一路径：先清草稿、再 `onSubmit(trim)`、再收起 | 都汇到 `onSubmit` → composer.tsx:100-106 |
| 展开态 + busy + Esc | 收起，**不** abort | `decideEscape` 新序：expanded → collapse 先于 busy → cancel |
| 展开态 + IME 组合中 Enter | 不动作 | key-handling.ts:29 `isComposing → ignore` 在 expanded 分支之前 |
| 展开态中 pendingInquiry 到来 | Composer 整体卸载 → AskPanel；回答完重挂为页内态、草稿在 | chat-page.tsx:83-86；`expanded` 复位可接受 |
| 展开态切会话 | 草稿清空，展开态保持 | composer.tsx:29 整组重置 |
| 收起后 `/` 面板 | host 回到页内 overlay 层 | `setPanelHost` ref 回调随挂载位置切换（composer.tsx:134） |
| 页内卡片卸载期间 | `--composer-height` 留旧值 | use-composer-height；composer.test.tsx:117 |

---

## 4. 测试计划（vitest；复用 composer.test.tsx:133-200 的 `createUiStore + StoreProvider + root.render` 挂载与 `typeInto/editorOf` 驱动、PromptEditor.test.tsx 的 `type/sendText`）

> CLAUDE.md：「加测试前先问」——以下为建议清单，实施时确认。

**composer.test.tsx 新增 describe「Composer — expanded editing」**
1. 点「全屏编辑」：卡片出现在 `document.body` 的遮罩里（`data-testid="composer-expanded"`），页内卡片消失，store 草稿文本不变。
2. 展开态输入 → `store.sessionView.composerText` 跟着变；点「收起」→ 页内编辑器显示同一文本（含一个 chip，复用 :204 的写法）。
3. 展开态 Esc：收起、`onAbort` **未被调用**（传 `busy=true` 钉住失败路径）。
4. 展开态 Enter：`composerText` 含 `\n`、`onSubmit` 未调用；`Ctrl+Enter`：`onSubmit` 调用一次、文本 trimmed、草稿已清、已收起。
5. 展开态卸载再挂载（模拟 AskPanel 顶替，复用 :194 的 unmount/mount）：重挂为页内态且草稿在。

**PromptEditor.test.tsx**
6. `expanded` 下 Enter 换行、Shift+Enter 仍换行、Ctrl/Meta+Enter 提交、组合中 Enter 不动作（:58 / :71 / :102 旁边）。
7. 尾部换行钉住：`type('a')` + Shift+Enter → `latest.text === 'a\n'`；提交 → `onSubmit('a')`（trim 一次）。
8. 粘贴带尾换行：`PASTE_COMMAND` 或 `setEditorState` 注入 → 草稿尾部带 `\n`，提交 trim。

**key-handling 纯函数**（key-handling.ts:4 注释「测试直接钉规则」，在其既有测试文件旁补）
9. `decideEnter({expanded:true, modKey:false}) → 'newline'`；`modKey:true → 'submit'`；`expanded:true, panelOpen:true → 'select'`；`expanded:true, isComposing:true → 'ignore'`。
10. `decideEscape({expanded:true, busy:true}) → 'collapse'`；`expanded:false, busy:true → 'cancel'`。

内边距无单测（纯视觉）。

---

## 5. 改动面与实施顺序

**规模：S~M**（无 core / protocol / IPC 改动，纯 renderer）。

| 文件 | 改动 | 约 |
|---|---|---|
| `parts/composer.tsx` | `expanded` state、`card` 提取 + portal 放置、展开/收起按钮、`submit` 后收起、头注释补「草稿只有 store 一份」 | +50 |
| `parts/composer.scss` | 遮罩 / 展开面板 / 编辑器放大高度修饰类 | +20 |
| `prompt-editor/PromptEditor.tsx` | `expanded` / `onCollapse` props 透传 | +5 |
| `prompt-editor/EditorCommandsPlugin.tsx` | Enter 传 modKey；Esc 处理 `'collapse'` | +10 |
| `prompt-editor/key-handling.ts` | `decideEnter` +expanded/modKey；`decideEscape` +expanded | +8 |
| `shared/components/ui/sender.tsx` | :92 内边距 | 1 行 |
| 测试 | §4 | +120 |

**顺序**：① 先在真实应用验证 §2.3 的 `<br>` 假设（决定是否加段尾换行修正）；② 内边距（独立可先合）；③ **等 #146 合入后**再做展开态（同目录、避免并行）；④ 测试随各步走。

---

## 6. 建议 CHANGELOG 条目草稿（`apps/desktop/CHANGELOG.md` → v1.2.0；按主语义拆两条：观感归「体验优化」，新交互归「功能迭代」）

#### 体验优化

- **composer 输入区留白放宽**：controller 输入框的输入区内边距由 12/8px 放宽到 16/12px，多行与引用块不再贴边；占位、状态行与操作行位置不变（#161）

#### 功能迭代

- **composer 支持全屏编辑，退出不丢稿**：输入框新增「全屏编辑」按钮，卡片放大为居中大面板；全屏态 **Enter 换行、⌘/Ctrl+Enter 发送**、Esc 或「收起」退出，退出时内容原样回到页内输入框（含 `/` 引用块、多行与撤销前的光标位置），不存在「未保存丢失」——草稿只有 UI store 一份，两个编辑态共用；忙碌 / 压缩排队期间发送语义与页内一致，全屏态 Esc 只收起、不中止 controller（方案：docs/develop/desktop-v1.2.0/prompt-editor-ux.md；#161）

> 若维护者确认 #2 指 macOS 原生全屏丢稿，则第二条改为「问题修复」：**原生全屏切换不再丢失输入中的草稿**（按实际根因改写）。
