# 方案（修订 v2）：#161 controller 提示词输入框三项 UI 优化

- 分支线：`release/desktop/1.2.0`；只读调研，未改代码。
- **修订说明**：v1 两处前提被维护者澄清纠正——① 「放大弹框」是**已有功能**，不是新增；② Enter 定稿为**所有回车=换行、不加默认发送快捷键**。本版据实定位后重写「弹框」与「Enter」两章；「内边距」章原样保留。
- **顺序约束（维护者已定，保留）**：#161 实施排在 **#146（对话页虚拟列表）之后**。#146 改 `pages/chat` 同目录（chat-area / chat-page 与 `--composer-height` 契约，composer.tsx:16-18），**避免并行**。注意：§2.2 弹框章在 `components/settings`，与 #146 无关，可先做。
- 本方案不涉及 #146 虚拟化本身。

---

## 0. 结论先行

| # | 诉求（issue 原文） | 现状（定位后） | 方案性质 |
|---|---|---|---|
| 1 | 内边距太小显得很挤 | Sender 输入区 `px-3 py-2 gap-2`（sender.tsx:92），编辑器自身无 padding（prompt-editor.scss:4-16） | 改常量，S（**不变**） |
| 2 | 全屏态编辑未保存，退出后内容消失；应保留到页内输入框 | 放大弹框 = **`settings/prompt-field.tsx`（PromptField）**，页内与弹框已绑同一份草稿；**关闭时回滚到打开时快照**（prompt-field.tsx:83-87）= 丢稿根因 | **修语义**：关闭=纯关闭，S |
| 3 | 编辑时被 trim，底部无法回车 | PromptField 弹框是原生 `<textarea>`，Enter **本来就是换行**；「trim」实为**保存后**配置层去首尾空白再回写草稿（agent-group.tsx:202-208）。chat composer 页内 Lexical 编辑器 **Enter=发送**（key-handling.ts:26-32） | chat composer Enter 改为换行，S~M（**行为变更**） |

### ⚠️ 定位结论与维护者描述的差异（需维护者确认，不阻塞本方案）

维护者说「composer 右上角有个放大按钮，点击弹出弹框编辑」。穷尽搜索后的结论：

- **放大按钮 + 弹框确实存在**：`components/settings/prompt-field.tsx:112-121`（`IconButton` + `Maximize2Icon`，`label="放大编辑"`，`absolute top-1 right-1`——右上角）与 `:127-148`（`FormDialog` 内 60vh `Textarea`）。它是 **设置页「提示词」控件**（issue #120），Controller / Puppet 卡（agent-group.tsx:216-226）与第三方 worker 表单（worker-form.tsx:7）三处共用。文案是「放大编辑」而非「全屏」，v1 搜 `fullscreen|全屏` 自然零命中。
- **chat composer（`pages/chat/parts/composer.tsx` + `shared/components/ui/sender.tsx`）没有放大按钮**：图标（ArrowsAlt/Fullscreen/Expand/ZoomIn/Shrink/Maximize 等）零命中；`放大|展开|全屏|收起` 在 `pages/chat` 与 `shared/components/ui` 零命中；composer.tsx 导入表（:1-11）不含 PromptField / Dialog；`git log --all -S 放大编辑` 只命中设置页两提交（ff99bb4c、6ba789d5）；`release/desktop/1.1.0` 的 chat 目录同样没有。项目的 Sender 是自研组件（shared/components/ui/sender.tsx），不是 `@ant-design/x` Sender，无内置展开可查。
- **因此 §2.2（弹框）与 §2.3（Enter）落在两个不同组件上**：弹框语义修正在 **设置页 PromptField**；「所有回车=换行、发送只走按钮」的定稿针对 **chat composer**（PromptField 弹框里 Enter 已是换行，只需钉测试）。两章互不依赖、可独立实施。若维护者实际指的是别处的放大按钮，请给截图或路径，§2.2 作废重定位。

---

## 1. 现状定位（file:line 均在 `apps/desktop/src/renderer/` 下）

### 1.1 内边距（不变）

- `shared/components/ui/sender.tsx:91-92`：输入区容器 `.wayang-sender-input-area flex flex-col gap-2 px-3 py-2`——水平 12px、上下 8px，编辑器与状态/操作行间距 8px。
- `main-window/pages/chat/prompt-editor/prompt-editor.scss:4-16`：`.wayang-prompt-editor` 只定 `min-height: 48px`（注释：两行 20×2 + 上下留白 8）、`max-height: 176px`、`overflow-y: auto`，**无自身 padding**，留白全靠 Sender 外壳。
- `prompt-editor.scss:22-35` + `PromptEditor.tsx:80-87`：占位文字是 `absolute top:0 left:0`，相对 `PlainTextPlugin` 外层 `relative` 容器定位——所以编辑器自身不能随意加 padding，否则占位与正文错位。
- Sender 只有 composer 一个使用方（`grep "ui/sender'"` → composer.tsx + sender.test.tsx），改它不会波及别处。

### 1.2 放大按钮与弹框编辑器：`settings/prompt-field.tsx`（PromptField）

**按钮与弹框**
- 放大按钮：`prompt-field.tsx:112-121`——`IconButton data-testid="${testId}-zoom" label="放大编辑" className="absolute top-1 right-1"`，图标 `Maximize2Icon`（lucide-react，:2）。
- 弹框：`:127-148`——`FormDialog open={zoomed} onClose={closeZoom} submitLabel={onSave === undefined ? '完成' : '保存'} onSubmit={submitZoom} className="max-w-4xl"`，内部 `Textarea h-[60vh]`（:140-147，`data-testid="${testId}-zoom-text"`）。
- `FormDialog`（`form-dialog.tsx`）：内容包在 `<form noValidate onSubmit>` 里（:64-76）；「取消」按钮 `onClick={onClose}`（:68）；`Dialog onOpenChange(false) → onClose()`（:55-57）——Esc / 右上角 × / 点遮罩与「取消」**四条路同一个 `onClose`**；注释 :14「关闭请求一律视为取消」。
- 使用方：Controller / Puppet 卡的「提示词」行 `agent-group.tsx:216-226`（传 `onSave={section.save}` / `dirty` / `saving` / `error` → 主按钮是**「保存」**）；第三方 worker 表单 `worker-form.tsx:7`（不传 `onSave` → 主按钮是**「完成」**，:63 注释）；`settings/index.ts:56` 导出。

**草稿流（为什么「不共享」）**
- PromptField 是受控组件（props `value` / `onChange`，:29-30）。页内 `Textarea`（:105 value、:109 onChange）与弹框 `Textarea`（:142 value、:145 onChange）绑的是**同一对** `value/onChange` → **编辑期已经实时共享**，维护者的期望①「双向带进带出」现状已成立。
- 不共享的是**关闭语义**：`snapshot`（:66）在 `openZoom`（:78-82）记下打开时的文字；`closeZoom`（:83-87）`if (value !== snapshot) onChange(snapshot)` → **任何关闭都回滚到打开时**。这就是 issue 第 2 条「未保存，退出后内容消失」的根因。
- 「保存」：`submitZoom`（:88-96）→ 有 `onSave` 且 `dirty` 时 `setSaveRequested(true); onSave()`；effect（:74-76）等 `dirty` 回 false 且不在 `saving` 才关窗，失败时 `error` 留在弹框、草稿不丢。这套「取消=放弃、保存=提交」是 FormDialog 为设置页表单弹窗（provider / 模型）设计的通用语义（:8-10 注释），对那些使用方仍然正确，只是套在「放大编辑同一段文字」上不合适。
- 草稿真正的归属：`useDraftSection`（`draft-section.ts:27`）——`section.value / setValue / save / cancel / dirty`。页内 `SaveCancelBar`（agent-group.tsx:227-233）的 `onCancel={section.cancel}` 是「放弃全部改动回到已提交值」，属于页内语义，与弹框无关。

### 1.3 Enter 与 trim

**PromptField（设置页）**
- 弹框与页内都是原生 `<textarea>`（`shared/components/ui/textarea.tsx`）：Enter 由浏览器插入换行，**不触发** `<form>` 提交（只有 `<input>` 类字段才会）；`textarea.tsx` / `dialog.tsx` / `prompt-field.tsx` 均无 `onKeyDown`（grep 零命中）；form-dialog.tsx:10「回车即提交」只对 provider / 模型弹窗的 `<input>` 成立。→ **弹框内 Enter 已是换行，无需改。**
- 「被 trim」的真实位置：agent-group.tsx:202-208——注释「保存会去掉首尾空白」，`useEffect` 在已提交值到达后把「只差首尾空白」的草稿对齐成已提交值。即用户在末尾敲的空行在**保存成功那一刻**消失，编辑期并不 trim。（推断：具体去空白发生在 `setAgentPrompt` / 配置写入侧，本次未逐行核实。）定稿不改它：保存值 trim 是配置层契约，与「编辑期保留」不冲突；只加测试钉住「编辑期尾部换行保留」。

**chat composer（对话页 Lexical 编辑器）**
- Enter 规则 `prompt-editor/key-handling.ts:26-32` `decideEnter`：面板开 → select；Shift → newline；组合中 → ignore；无可发文本 → ignore（`canSubmit` 用 `trim().length>0`，EditorCommandsPlugin.tsx:101 → 空编辑器 Enter 被吞，PromptEditor.test.tsx:85）；忙碌且不许排队 → ignore；否则 → **submit**。
- KEY_ENTER 处理 `EditorCommandsPlugin.tsx:94-110`：`newline` → `return false` 交给 Lexical 默认；其余 `preventDefault`，`submit` 时 `onSubmitRef.current(text.trim())`。
- 提交路径：发送按钮 `sender.tsx:133-135`（`onSubmit(value.trim())`）→ composer.tsx:144 `onSubmit={submit}` → `submit`（composer.tsx:100-106：先 `clearComposerDraft` 再 `onSubmit(text.trim())`）→ chat-page.tsx:94 `submitInput(text)`。键盘 Enter 走 EditorCommandsPlugin.tsx:109 → PromptEditor.tsx:71 同一个 `onSubmit` → 同一个 `submit`。
- 占位文案写死了旧约定：composer.tsx:95-97「Enter 发送的消息会先排进待处理区…」/「输入任务，/ 选 skill，Enter 发送，Shift+Enter 换行…」。
- Esc 规则 `key-handling.ts:36-40`：面板开 → close-panel（TriggerMenuPlugin.tsx:206 以 CRITICAL 先消费）；忙碌 → cancel（EditorCommandsPlugin.tsx:114-122 → `onAbort`）。**与 Enter 解耦，本次不动。**
- `PromptEditor` 唯一使用方是 composer.tsx（`grep -rln PromptEditor` 非测试命中仅 composer.tsx + sender.tsx 的类型引用）；AskPanel 不复用它（chat-page.tsx:83-86 是整体替换 Composer）。
- 换行节点：Shift+Enter 段内插 `LineBreakNode`（`<br>`），`$toSendText` 记 `\n`（serialize.ts:12）；段落之间也记 `\n`（serialize.ts:18-19）。

---

## 2. 逐项方案

### 2.1 内边距（S，不变）

- **改**：`sender.tsx:92` `px-3 py-2` → **`px-4 py-3`**（水平 12→16，上下 8→12）；`gap-2` 保留（底部到状态/操作行已有 8px，再加会显得脱节）。若视觉仍紧，再升到 `px-5`——这是纯观感，实施时对着应用看，不加测试。
- **不改** `.wayang-prompt-editor`（避免占位错位，§1.1）；`min-height: 48px` 的注释公式（prompt-editor.scss:5）不含外壳 padding，无需动。
- 不改引用块 `.wayang-mention`（prompt-editor.scss:59-72，`line-height: 20px` 与正文一致）。
- 不在 Sender 加 prop 做可配置——只有一个使用方，YAGNI。

### 2.2 弹框草稿共享 + 关闭语义修正（PromptField，S）

**原则：弹框只是同一份草稿的另一个视图；关闭是纯关闭动作，不丢弃。** 不引入新草稿副本、不做 portal / 展开态——这些 v1 的「新增」内容全部作废。

**改**
- `prompt-field.tsx:66` 删 `snapshot`；`:78-82 openZoom` 只剩 `setSaveRequested(false); setZoomed(true)`；`:83-87 closeZoom` → `() => setZoomed(false)`（去掉 `onChange(snapshot)` 回滚）。Esc / × / 遮罩经 FormDialog `onClose`（form-dialog.tsx:55-57、:68）自动变成「关闭即保留」，FormDialog 零改动。
- 头注释 `:15-16` 改为「弹框编辑同一份草稿，关闭即保留；『保存』提交到已提交值」。

**「保存」按钮语义评估（按现有 UI）**
- 现有 UI 两种形态：Controller / Puppet 卡（agent-group.tsx:216-226）传 `onSave` → 主按钮「保存」= `onSave()` 提交配置，成功后自动关窗（:74-76），失败窗留、稿不丢；第三方 worker 表单不传 `onSave` → 主按钮「完成」= 仅关窗，提交交给卡片保存条（worker-form.tsx:63）。
- **推荐（A，最小改动）：保留「保存」，语义不变。** 关闭改为保留后，「保存」仍有独立意义——落盘——且与页内 `SaveCancelBar`（agent-group.tsx:227-233）完全等价，用户在弹框里写完可以顺手保存。「完成」形态本来就是纯关闭，自然符合定稿。
- 不推荐（B）移除「保存」只留「关闭」：Controller 场景要关窗后再去点保存条，多一步；且 `saveRequested` / 自动关窗逻辑（:68、:74-76）要一并拆，改动面反而更大。
- 「取消」文案：按钮现在不再丢弃，叫「取消」会误导。给 `FormDialog` 加一个可选 prop `cancelLabel?: string`（默认 `'取消'`，form-dialog.tsx:68 用它），PromptField 传 `'关闭'`。FormDialog 其他使用方（provider-card / models-group / agent-group 的编辑弹窗）仍是取消=放弃，文案不变。若维护者觉得加 prop 多余，退路是只改行为不改文案——但建议改。

**不改**
- `useDraftSection`、页内 `SaveCancelBar` 的 `cancel`（放弃全部改动）——页内语义，与弹框无关。
- 字节数 / 8KB 校验（`:69-70`、`:136`）——弹框内超限仍就近提示、保存禁用。
- 保存后配置层去首尾空白 + agent-group.tsx:206-208 的草稿对齐（§1.3）。

**影响面**：仅 `prompt-field.tsx` + `form-dialog.tsx` 一个可选 prop。settings 目录与 #146 无关，**可先于 #146 合入**。

### 2.3 Enter 定稿：所有回车=换行（chat composer，S~M，行为变更）

**定稿（维护者已定）**：页内 Enter / Shift+Enter **都换行**；**不加任何默认发送快捷键**（不做 ⌘/Ctrl+Enter）；发送只走发送按钮。PromptField 弹框已是换行（§1.3），本章只改 chat composer。

**改**
- `key-handling.ts:26-32` `decideEnter` 收缩为：面板开 → `'select'`；组合中 → `'ignore'`；其余 → `'newline'`。删掉 `shiftKey` / `canSubmit` / `busy` / `submitWhileLoading` 入参与 `'submit'` 决定（`EscapeDecision` 不动）。顺带把 `isComposing` 判断提到 `shiftKey` 之前的问题一并消失（v1 顺序是 Shift → 组合中，组合中 Shift+Enter 会漏成换行）。
- `EditorCommandsPlugin.tsx:94-110` KEY_ENTER：`'select'` / `'ignore'` → `preventDefault; return true`；`'newline'` → `return false`（Lexical 默认：Enter 新段落、Shift+Enter `LineBreakNode`）。删 :101 `canSubmit` 计算与 :109 `onSubmitRef.current(...)` 分支；`busyRef` / `queueRef` 若只剩 Esc 用则按实际引用清理（Esc 的 `busyRef` 要留，:114-122）。
- `PromptEditor.tsx:28` `onSubmit` prop 与 `:71` 透传：Enter 不再提交后无调用方（composer.tsx:144 / :151 两处 `onSubmit` 里，:151 是给 Sender 的，要留）。建议删除 PromptEditor 的 `onSubmit` prop 与 composer.tsx:144 的传入，避免留一条死路径；实施时若觉得 drive-by，可保留不删。
- 占位文案 composer.tsx:95-97：改为不再提 Enter 发送——忙碌态「controller 正忙，点发送的消息会先排进待处理区…」；空闲态「输入任务，/ 选 skill，Enter 换行…」（措辞实施时定，原则：不承诺快捷键）。
- 空编辑器 Enter：现在会换行（以前被吞，PromptEditor.test.tsx:85）→ 可以空行开头，这是定稿的自然结果；提交时 trim（composer.tsx:103、sender.tsx:134）保证不会发出空白。接受，不加拦截。

**不改**
- 三处提交 trim（EditorCommandsPlugin.tsx:109 随分支删除；composer.tsx:103、sender.tsx:134 保留）。
- Esc：面板开 → 关面板；忙碌 → 停止（`onAbort`）。与 Enter 解耦，不动。
- Sender 发送按钮逻辑 sender.tsx:126-139。

**对现有 Enter / 发送路径的影响面与回归点**

| 路径 | 以前 | 以后 | 回归点 |
|---|---|---|---|
| 空闲 + 有稿 + Enter | 发送 | 换行，**不发**；要点发送按钮 | 文案要说清；`onSubmit` 调用次数为 0 |
| 空闲 + 空编辑器 + Enter | 吞掉 | 换行（空行开头） | 提交 trim 仍兜底 |
| **busy + 有稿 + Enter** | `submitWhileLoading` 为真 → 排队发送；为假 → 吞掉 | 一律换行 | **排队只能靠按钮**：sender.tsx:126 `(!loading \|\| (submitWhileLoading && canSubmit))` 保证允许排队时按钮可见，要钉测试；忙碌且不许排队时 Enter 从「吞掉」变「换行」，用户不会误以为已发出（以前被吞也无反馈，现在多一行，更明确） |
| **压缩排队（compactionQueued）** | 同上，随 `submitWhileLoading` | 同上 | 同上；状态行（composer.tsx:109-120）不变 |
| **ask 面板（AskPanel）** | Composer 整体卸载（chat-page.tsx:83-86） | 不受影响：AskPanel 不复用 PromptEditor / Sender | 回答完重挂 Composer，草稿在 store |
| IME 组合中 Enter | ignore | ignore（且不再被 Shift 分支抢先） | 中文输入法选词回车不能变成换行，钉测试 |
| `/` 面板开 + Enter | select | select（TriggerMenuPlugin.tsx:206 CRITICAL 先消费，不变） | 现有测试继续过 |
| 发送按钮（sender.tsx:133-135） | 发送 | 发送（唯一入口） | composer.test.tsx / sender.test.tsx 现有用例不变 |
| Esc | 关面板 / 停止 | 不变 | 不动 |

---

## 3. 边界

| 场景 | 预期 | 依据 / 处理 |
|---|---|---|
| 设置页：放大弹框里改了文字，点「关闭」/ × / Esc / 遮罩 | 弹框关，页内文本域显示改后的文字，`dirty` 为真、保存条出现 | `closeZoom` 不再回滚；页内与弹框同 `value`（prompt-field.tsx:105 / :142） |
| 设置页：弹框里点「保存」 | 提交到配置；成功自动关窗；失败窗留、稿不丢 | :88-96、:74-76 不变 |
| 设置页：弹框里末尾敲空行后点「保存」 | 保存成功后草稿被对齐成去首尾空白的已提交值（空行消失） | agent-group.tsx:202-208，配置层契约，不改；测试钉住「关闭不消失、保存后才对齐」 |
| 设置页：弹框里 Enter | 换行，不触发保存 / 关窗 | 原生 `<textarea>` 不提交 form；钉测试 |
| 设置页：其他 FormDialog（provider / 模型 / 编辑弹窗）点「取消」 | 仍放弃改动，文案仍「取消」 | `cancelLabel` 默认值 |
| composer：多行草稿 + 引用块，输入中 | 草稿保留尾部换行，`composerText` 尾带 `\n`，发送时 trim | publish 原样写 text（EditorCommandsPlugin.tsx:67-74）；提交 trim composer.tsx:103 |
| composer：busy + 不许排队 + Enter | 换行，不吞、不发 | §2.3 回归表 |
| composer：busy + 允许排队 | 发送按钮可见、点了排队；Enter 只换行 | sender.tsx:126 |
| composer：切会话 | 草稿整组重置 | composer.tsx:29，不变 |
| composer：Esc | 关面板 / 停止 | key-handling.ts:36-40，不变 |

---

## 4. 测试计划（vitest）

> CLAUDE.md：「加测试前先问」——以下为建议清单，实施时确认。

**`settings/__tests__/settings-forms.test.tsx`**（现有 :533 钉的是 worker「完成」路径，它断言 `dialog-submit` 为「完成」且弹窗编辑写回同一草稿——**仍然成立，不用改**；在其旁新增）
1. Controller 形态（传 `onSave` / `dirty`）：打开弹框 → 改文字 → 点 `dialog-cancel`（文案「关闭」）→ 弹窗关、页内 `textarea.value` 为改后文字、`onChange` **未**被以快照回滚调用。
2. 同上按 Esc / 点遮罩关闭（Dialog `onOpenChange(false)`）→ 同 1。
3. 弹框里 Enter：`typeIntoTextarea` 模拟换行 → `onSave` 未调用、弹窗仍开。
4. 弹框里末尾空行 → 关闭后页内保留 `\n`；（agent-group 层）保存成功后草稿对齐——若 agent-group 已有测试文件就在旁边补，否则只钉 PromptField 这一层。
5. FormDialog 默认：不传 `cancelLabel` 仍渲染「取消」（provider 弹窗现有用例覆盖即可，不新增）。

**`pages/chat/prompt-editor/PromptEditor.test.tsx`**（:58 / :71 / :85 / :102 等钉 Enter=submit 的用例要**改**）
6. Enter → `latest.text` 含 `\n`、`onSubmit` 未调用；Shift+Enter 同样换行；空编辑器 Enter → 换行（原 :85「被吞」改预期）。
7. 组合中 Enter / Shift+Enter → 不动作（ignore）。
8. 面板开 Enter → select（现有用例不变）。
9. 尾部换行钉住：`type('a')` + Enter → `text === 'a\n'`。

**`pages/chat/parts/composer.test.tsx`**
10. busy=true、submitWhileLoading=true、有稿、Enter → `onSubmit` 未调用、`sender-submit` 可见；点 `sender-submit` → `onSubmit(text.trim())` 调用一次。
11. busy=true、submitWhileLoading=false、有稿、Enter → 不发送、不 abort（`onAbort` 未调用）；Esc → `onAbort` 调用一次（Esc 不变的回归钉）。
12. 占位文案不含「Enter 发送」。

**`key-handling` 纯函数**（key-handling.ts:4 注释「测试直接钉规则」）
13. `decideEnter({panelOpen:true}) → 'select'`；`{isComposing:true, shiftKey:true} → 'ignore'`；其余组合 → `'newline'`。`decideEscape` 用例不变。

内边距无单测（纯视觉）。

---

## 5. 改动面与实施顺序

**规模：S~M**（无 core / protocol / IPC 改动，纯 renderer）。

| 文件 | 改动 | 约 |
|---|---|---|
| `components/settings/prompt-field.tsx` | 删 `snapshot` 与回滚；`openZoom` / `closeZoom` 简化；注释；传 `cancelLabel="关闭"` | −8 / +3 |
| `components/settings/form-dialog.tsx` | 可选 `cancelLabel` prop（默认 `'取消'`） | +3 |
| `pages/chat/prompt-editor/key-handling.ts` | `decideEnter` 收缩为 select / ignore / newline；`EnterInput` 去掉 shiftKey / canSubmit / busy / submitWhileLoading | −6 / +2 |
| `pages/chat/prompt-editor/EditorCommandsPlugin.tsx` | KEY_ENTER 分支重写；删 canSubmit 与 submit 分支 | −8 / +3 |
| `pages/chat/prompt-editor/PromptEditor.tsx` | 删 `onSubmit` prop（可选） | −2 |
| `pages/chat/parts/composer.tsx` | :144 删 `onSubmit` 透传（随上）；占位文案 :95-97 | 2 行 |
| `shared/components/ui/sender.tsx` | :92 内边距 | 1 行 |
| 测试 | §4 | +60 |

**顺序**：① §2.2 弹框语义（settings，**不必等 #146**）→ ② 内边距（独立可先合）→ ③ **等 #146 合入后**再做 §2.3 Enter（同目录、避免并行）→ ④ 测试随各步走。

---

## 6. 建议 CHANGELOG 条目草稿（`apps/desktop/CHANGELOG.md` → v1.2.0）

> 注意：分支上 **已提交** 的 CHANGELOG（b2cbef7）与 `docs/develop/desktop-v1.2.0/prompt-editor-ux.md` 仍是 v1 措辞（「composer 支持全屏编辑，退出不丢稿」）。实施时同步改；本次只读未动。

#### 问题修复

- **提示词放大编辑与输入框共享草稿，关闭不丢稿**：设置页 Controller / Puppet / 第三方 worker 的「提示词」放大弹窗，此前「取消」、右上角 ×、Esc、点遮罩都会把文字回滚到打开时的样子；现在弹窗与输入框编辑的是同一份草稿，关闭只是关闭，改动原样留在输入框里（保存条随之出现）。「保存」仍提交到配置并在成功后关窗，失败时错误留在弹窗、草稿不丢；弹窗主按钮旁的「取消」改名为「关闭」（#161）

#### 体验优化

- **composer 输入区留白放宽**：controller 输入框的输入区内边距由 12/8px 放宽到 16/12px，多行与引用块不再贴边；占位、状态行与操作行位置不变（#161）

#### 功能迭代

- **composer 回车改为换行**：对话页输入框里 Enter 与 Shift+Enter 现在都换行，不再发送；**没有默认发送快捷键**，发送只按右侧发送按钮（忙碌且允许排队时按钮仍可见、点了照旧排队）。`/` 候选面板开着时 Enter 仍是选中候选，中文输入法组合中回车不动作，Esc 仍是关面板 / 停止 controller。空输入框也能以空行开头，发送时仍去掉首尾空白（#161）
