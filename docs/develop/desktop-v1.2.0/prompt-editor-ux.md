# 方案（修订 v4，勘误）：#161 设置页提示词输入框（PromptField）三项优化

- 分支线：`release/desktop/1.2.0`；只读调研，未改代码。
- **修订说明**：维护者再次澄清——#161 的三个场景**全部在设置页**（Controller / Puppet 卡的「提示词」行，`PromptField`），与对话页 chat composer 无关。v2 的 §2.1（改 composer Sender 内边距）与 §2.3（composer Enter=换行）整体作废；本版把「内边距」重定向到 PromptField 的两个 textarea，把「Enter / trim」重写为「保存不去首尾空白」。§2.2（弹框草稿共享 + 关闭语义）维持 v2 不变。
- 全文不再出现 composer / sender / 虚拟化 / #146 相关内容。
- **v4 勘误（2026-12-26）**：维护者实测指出 §1.3 的 Enter 结论不对。在应用同版本 Electron（41.7.1）上用真实 `PromptField` / `FormDialog` 和真实键盘事件复测——焦点在弹框文本域里时 Enter **不提交**；但插入的换行会被 `agent-group.tsx` 的对齐 effect **当场撤掉**。v3 说「草稿里末尾的 `\n` 一直在，保存成功那一刻才消失」是错的。§0 / §1.3 / §2.3 / §3 / §4 / §6 据此修正；三项改动本身不变。`agent-group.tsx`、`config-draft.ts` 的行号按 #153 合入后的 release 线重新核对过。

---

## 0. 结论先行

| # | 诉求（issue 原文） | 现状（定位后） | 方案性质 |
|---|---|---|---|
| 1 | 内边距太小显得很挤 | 页内 textarea 上 4 / 右 40 / 下 0 / 左 12px（prompt-field.tsx:110 覆盖 textarea.tsx:20 基类）；放大弹框 textarea 上 4 / 右 12 / 下 4 / 左 12px（:146 无覆盖，吃基类 `px-3 py-1`） | 两处各改一行 class，S |
| 2 | 全屏态编辑未保存，退出后内容消失；应保留到页内输入框 | 放大弹框 = `settings/prompt-field.tsx`（PromptField），页内与弹框已绑同一份草稿；**关闭时回滚到打开时快照**（prompt-field.tsx:83-87）= 丢稿根因 | **修语义**：关闭=纯关闭，S（**同 v2**） |
| 3 | 编辑时被 trim，底部无法回车 | 根因是 `agent-group.tsx:238-240` 的对齐 effect：**每次草稿变化都跑**，草稿与已保存值只差首尾空白就立刻改回去——末尾按 Enter、空框里直接按 Enter，换行当场消失（页内与弹框一样）。保存时 `setAgentPrompt`（config-draft.ts:301-312）再 trim 一次。Enter 本身不提交表单（已实测，§1.3） | 删对齐 effect + 保存不再 trim，S |

放大弹框定位：`settings/prompt-field.tsx` 的 PromptField（维护者已确认）。

---

## 1. 现状定位（file:line 均在 `apps/desktop/src/renderer/` 下）

### 1.1 内边距：PromptField 的两个 textarea

**基类** `shared/components/ui/textarea.tsx`
- `:20`：`field-sizing-content max-h-[150px] min-h-9 w-full resize-none overflow-y-auto rounded-lg border border-transparent bg-grey-2 px-3 py-1 text-sm …`——基类内边距 **水平 12px（`px-3`）、上下 4px（`py-1`）**；高度公式见 `:10-12` 注释（20px 行高 + 上下 4px + 上下 1px 边框 = 一行 36px）。
- `:24`：`className` 经 `cn()` 合并在最后；`cn`（`shared/lib/cn.ts:13`）是 `clsx` + **tailwind-merge**，所以使用方传的 `pt-* / pb-* / pr-* / pl-* / px-* / py-*` 会**正确覆盖**基类对应边，不会两条并存。
- 基类另有 5 个使用方（`worker-type-fields.tsx:3`、`worker-form.tsx:5`、`permission-group.tsx:4`、`workspace-group.tsx:6`、`ask-panel.tsx:15`）→ **不改基类**，只在 PromptField 两处局部覆盖。

**页内 textarea** `main-window/components/settings/prompt-field.tsx:101-111`
- `:110` `className={cn('field-sizing-fixed max-h-none resize-none pt-1 pb-0 pr-10', FOUR_ROWS_HEIGHT)}`，`FOUR_ROWS_HEIGHT = 'h-[86px]'`（`:25`）。
- 与基类合并后的**实际内边距**：上 **4px**（`pt-1` 覆盖 `py-1` 的上边）、右 **40px**（`pr-10` 覆盖 `px-3` 的右边，给 `:112-121` 的放大按钮 `absolute top-1 right-1` 留位）、下 **0**（`pb-0`）、左 **12px**（基类 `px-3` 左边未被覆盖）。
- 为什么下边距是 0、上只留 4：`:21-24` 注释——文本域内边距在滚动区之内，留下内边距会在下边框处露出下一行的上沿；高度 86 = 20×4 + 上 4 + 上下边框 2，**只够 4 整行**。所以页内的竖向内边距与 `FOUR_ROWS_HEIGHT` 是绑定的，要放宽必须一起改。

**放大弹框 textarea** `prompt-field.tsx:140-147`
- `:146` `className="field-sizing-fixed h-[60vh] max-h-none resize-none"`——**没有任何 padding 覆盖**，吃基类 `px-3 py-1`：**上 4 / 右 12 / 下 4 / 左 12px**。
- 弹框容器 `DialogContent`（`shared/components/ui/dialog.tsx:43`）自身 `p-6`（24px），弹框 `max-w-4xl`（prompt-field.tsx:138）；所以弹框里文字到弹窗边缘是 24 + 12 = 36px 水平、24 + 4 = 28px 竖直，但**文本域灰底面内**只有 12 / 4px——60vh 的大编辑面配 4px 竖向内边距，是「挤」的主要来源。

**弹框与页内是否共用同一 padding？——不共用。** 两者只共同继承基类的左边 12px（`px-3`）和上边 4px；页内额外把下边压到 0、右边放到 40px，弹框则保持基类。两处要分别改，互不影响。

### 1.2 放大按钮与弹框：`settings/prompt-field.tsx`（PromptField）

**按钮与弹框**
- 放大按钮：`prompt-field.tsx:112-121`——`IconButton data-testid="${testId}-zoom" label="放大编辑" className="absolute top-1 right-1"`，图标 `Maximize2Icon`（lucide-react，:2）。
- 弹框：`:127-148`——`FormDialog open={zoomed} onClose={closeZoom} submitLabel={onSave === undefined ? '完成' : '保存'} onSubmit={submitZoom} className="max-w-4xl"`，内部 `Textarea h-[60vh]`（:140-147，`data-testid="${testId}-zoom-text"`）。
- `FormDialog`（`form-dialog.tsx`）：内容包在 `<form noValidate onSubmit>` 里（:64-76）；「取消」按钮 `onClick={onClose}`（:68-69）；`Dialog onOpenChange(false) → onClose()`（:55-57）——Esc / 右上角 × / 点遮罩与「取消」**四条路同一个 `onClose`**；注释 :14「关闭请求一律视为取消」。
- 使用方：Controller / Puppet 卡的「提示词」行 `agent-group.tsx:248-258`（传 `onSave={section.save}` / `dirty` / `saving` / `error` → 主按钮是**「保存」**）；第三方 worker 表单 `worker-form.tsx:67-76`（不传 `onSave` → 主按钮是**「完成」**，:63-65 注释）；`settings/index.ts:56` 导出。

**草稿流（为什么「不共享」）**
- PromptField 是受控组件（props `value` / `onChange`，:29-30）。页内 `Textarea`（:105 value、:109 onChange）与弹框 `Textarea`（:142 value、:145 onChange）绑的是**同一对** `value/onChange` → **编辑期已经实时共享**，维护者的期望①「双向带进带出」现状已成立。
- 不共享的是**关闭语义**：`snapshot`（:66）在 `openZoom`（:78-82）记下打开时的文字；`closeZoom`（:83-87）`if (value !== snapshot) onChange(snapshot)` → **任何关闭都回滚到打开时**。这就是 issue 第 2 条「未保存，退出后内容消失」的根因。
- 「保存」：`submitZoom`（:88-96）→ 有 `onSave` 且 `dirty` 时 `setSaveRequested(true); onSave()`；effect（:74-76）等 `dirty` 回 false 且不在 `saving` 才关窗，失败时 `error` 留在弹框、草稿不丢。这套「取消=放弃、保存=提交」是 FormDialog 为设置页表单弹窗（provider / 模型）设计的通用语义（:8-10 注释），对那些使用方仍然正确，只是套在「放大编辑同一段文字」上不合适。
- 草稿真正的归属：`useDraftSection`（`draft-section.ts:27`）——`section.value / setValue / save / cancel / dirty`。页内 `SaveCancelBar`（agent-group.tsx:259-266）的 `onCancel={section.cancel}` 是「放弃全部改动回到已提交值」，属于页内语义，与弹框无关。

### 1.3 Enter 与「被 trim」

**Enter（实测：应用同版本 Electron 41.7.1，真实 `PromptField` / `FormDialog`，主进程发真实键盘事件）**

- 焦点在文本域里时，Enter、Shift+Enter、小键盘 Enter 都是**插入换行，不提交表单**；Cmd / Ctrl / Alt + Enter 什么都不做。弹框与页内完全一样。全桌面端代码里没有任何 Enter 处理（三个全局 `keydown` 监听只管 Esc 与向上翻页键）；form-dialog.tsx:10「回车即提交」只对 provider / 模型弹窗的 `<input>` 成立。
- 唯一会「按 Enter 提交」的情况：焦点落在弹框的「保存 / 完成」按钮上（比如之前点过它）。这时 Enter 等于点按钮 → `submit` → `submitZoom`。
- 在末尾按 Enter 看起来没反应，不是 Enter 被接走了，是换行一插入就被对齐 effect 撤掉——见下。

**「尾部换行消失」的真实链路（按 Enter 的那一刻，不是保存时）**
- 编辑期：`:109` / `:145` `onChange(e.target.value)` 原样写进草稿；`useDraftSection` 不加工；字节数 `utf8ByteLength(value)`（:69）连首尾空白一起算。
- **根因：`agent-group.tsx:238-240` 的对齐 effect，每次草稿变化都会跑**——`if (draft !== committed && draft.trim() === committed) setDraft(committed)`。已保存值是「P」时在末尾按 Enter，草稿变成「P\n」，立刻被改回「P」；空框里直接按 Enter，草稿「\n」立刻被改回空。实测页内与弹框都是这样，这就是 issue「底部无法回车」的现象本身。注释 :234-235 把它说成「保存成功后对齐」，但它没有任何「保存后」的条件。
- **保存时再 trim 一次：`shared/lib/config-draft.ts:301-312` `setAgentPrompt(config, agent, text)`**——`:302 const trimmed = text.trim()`，之后既用它判空（`:305 / :310 trimmed.length === 0` → 删键），也用它写入（`:306 / :311 prompt = trimmed`）。唯一调用方 agent-group.tsx:232（`commit(setAgentPrompt(config, role, text))`）。
- 写入侧没有第二道 trim：`commit`（`commit.ts:9` 类型）→ `useConfigCommit` → `saveConfig` → `config-store.ts`（`normalizeConfig`，grep 无针对 prompt 的 trim；config-draft.ts 其余 trim 只在 `tavilyApiKey` :199-200 与 `parseDirList` :269，都是别的字段）。
- **core 消费侧自带 trim**：`packages/core/src/services/agents/prompts/prompt-injection.ts:24-25` `promptInjectionOf`——`const trimmed = text?.trim(); return trimmed ? { append: trimmed } : undefined`。即配置里存不存首尾空白，模型拿到的注入文本完全一样。
- 第三方 worker 表单（worker-form.tsx:70 `set({ prompt })`）随整张表单保存，不经 `setAgentPrompt`，本来就不 trim——不在本次改动内，也不受影响。

---

## 2. 逐项方案

### 2.1 内边距（S）

**原则**：不动基类 `textarea.tsx:20`（6 个使用方）；只在 PromptField 两处局部覆盖。两处 padding 不共用，分别给值。

**放大弹框 textarea（主要放宽点）** `prompt-field.tsx:146`
- 现：`"field-sizing-fixed h-[60vh] max-h-none resize-none"`（12 / 4）。
- 改：`"field-sizing-fixed h-[60vh] max-h-none resize-none px-4 py-3"` → **水平 16px、上下 12px**。tailwind-merge 会用 `px-4 py-3` 替换基类 `px-3 py-1`，不会叠加。
- 60vh 的大编辑面，12px 竖向是常规正文编辑器的舒适值；若觉得仍紧可升 `py-4`（16px），实施时对着应用看。

**页内 textarea** `prompt-field.tsx:110`
- 现：`pt-1 pb-0 pr-10` + `h-[86px]`（上 4 / 右 40 / 下 0 / 左 12）。
- **推荐只放宽左边**：`pt-1 pb-0 pr-10` → `pt-1 pb-0 pr-10 pl-4` → **左 16px**，右 40 不动（放大按钮位），上 4 / 下 0 不动。
- 竖向**不建议**动：`h-[86px]` 与 `pt-1 pb-0` 绑定（`:21-25` 注释：内边距在滚动区内，下边距会在下边框露出下一行上沿；86 = 20×4 + 4 + 2 只够 4 整行）。若维护者坚持上边也要放宽，必须同步改高度：`pt-2` → `FOUR_ROWS_HEIGHT = 'h-[90px]'`（20×4 + 8 + 2），下边仍保持 0。这是纯观感，实施时对着应用看，不加测试。

**不改**：`textarea.tsx:20` 基类；`max-w-4xl` / `DialogContent p-6`；`worker-form.tsx:59` 的描述 Textarea 等其他使用方。

### 2.2 弹框草稿共享 + 关闭语义修正（PromptField，S）——同 v2

**原则：弹框只是同一份草稿的另一个视图；关闭是纯关闭动作，不丢弃。**

**改**
- `prompt-field.tsx:66` 删 `snapshot`；`:78-82 openZoom` 只剩 `setSaveRequested(false); setZoomed(true)`；`:83-87 closeZoom` → `() => setZoomed(false)`（去掉 `onChange(snapshot)` 回滚）。Esc / × / 遮罩经 FormDialog `onClose`（form-dialog.tsx:55-57、:68）自动变成「关闭即保留」，FormDialog 行为零改动。
- 头注释 `:15-16` 改为「弹框编辑同一份草稿，关闭即保留；『保存』提交到已提交值」。

**「保存」按钮语义评估（按现有 UI）**
- 现有 UI 两种形态：Controller / Puppet 卡（agent-group.tsx:248-258）传 `onSave` → 主按钮「保存」= `onSave()` 提交配置，成功后自动关窗（:74-76），失败窗留、稿不丢；第三方 worker 表单不传 `onSave` → 主按钮「完成」= 仅关窗，提交交给卡片保存条（worker-form.tsx:63-65）。
- **推荐（A，最小改动）：保留「保存」，语义不变。** 关闭改为保留后，「保存」仍有独立意义——落盘——且与页内 `SaveCancelBar`（agent-group.tsx:259-266）完全等价。「完成」形态本来就是纯关闭，自然符合定稿。
- 不推荐（B）移除「保存」只留「关闭」：Controller 场景要关窗后再去点保存条，多一步；且 `saveRequested` / 自动关窗逻辑（:68、:74-76）要一并拆，改动面反而更大。
- 「取消」文案：按钮现在不再丢弃，叫「取消」会误导。给 `FormDialog` 加一个可选 prop `cancelLabel?: string`（默认 `'取消'`，form-dialog.tsx:69 用它），PromptField 传 `'关闭'`。FormDialog 其他使用方（provider-card / models-group / agent-group 的编辑弹窗）仍是取消=放弃，文案不变。

**不改**
- `useDraftSection`、页内 `SaveCancelBar` 的 `cancel`（放弃全部改动）——页内语义，与弹框无关。
- 字节数 / 8KB 校验（`:69-70`、`:136`）——弹框内超限仍就近提示、保存禁用。

**影响面**：仅 `prompt-field.tsx` + `form-dialog.tsx` 一个可选 prop。

### 2.3 保存保留换行：去掉 `setAgentPrompt` 的 trim（S）

**目标**：用户在提示词末尾敲的空行，保存后**仍在**；页内与弹框所見即所存。

**选项评估**

| 选项 | 做法 | 结论 |
|---|---|---|
| **A（推荐）** | `config-draft.ts:301-312`：判空仍用 `text.trim().length === 0`（空白=删键恢复默认，不变），**写入改为原样 `text`**（:306 / :311）。同时删 `agent-group.tsx:234-241` 的对齐 effect——它就是换行一按就被撤掉的根因（§1.3），不只是落地后才变成的死代码；去掉 trim 后保存前后的值严格相等，`dirty` 自然回 false，这个 effect 也不再需要 | 改一个函数 + 删一个 effect；core 注入侧 `prompt-injection.ts:24` 自带 trim，模型收到的文本零变化 |
| B | 保留 `setAgentPrompt` 的 trim，只删 agent-group 的对齐 effect，让草稿留着尾部换行 | **不可行**：`useDraftSection` 以 `value !== committed` 判 `dirty`，trim 后两者永不相等 → 保存后保存条不消失（agent-group.tsx:234-235 注释正是为此而加） |
| C | 「trim 保留但只影响非提示词字段」 | 与 A 等价：config-draft.ts 里另外两处 trim（`tavilyApiKey` :249-250、`parseDirList` :319）本来就是别的字段，**原样保留**；A 只动 `setAgentPrompt` 这一处 |

**推荐 A 的两个已知副作用**
- 首部空白也会一并保留（如开头的空格 / 空行）。接受：所见即所存，且 core 在注入时 trim（prompt-injection.ts:24-25），对模型零影响；不引入「只 trimStart」这种半吊子规则。
- 配置文件里的 `controller.prompt` / `worker.prompt` 可能以 `\n` 结尾。可读性略降，无功能影响；`config-store.test.ts:73` 的 roundtrip 用例不涉及首尾空白，仍过。

**改**
- `config-draft.ts:296-300` 文档注释「`text` 去掉首尾空白后为空就删掉这个键」→ 改为「`text` 只含空白就删掉这个键；否则原样写入（首尾换行保留，issue #161）」。
- `:302` `const trimmed = text.trim()` → `const blank = text.trim().length === 0`；`:305` / `:310` `if (blank)`；`:306` / `:311` `= text`。
- `agent-group.tsx` 删 `:234-241`（注释、`committed`、`setDraft` 解构、`useEffect`）；`useEffect` 若无其他引用则一并从 import 去掉（实施时看）。

**对其他 FormDialog 字段零影响**
- provider / 模型 / 编辑 agent 弹窗各自走 `setProvider*` / `setControllerModel` / `setWorkerModel` / `applyPuppetDefaultsForm`（后者见 agent-group.tsx:89），**不经过 `setAgentPrompt`**；`setAgentPrompt` 唯一调用方是 agent-group.tsx:232。
- `tavilyApiKey` trim（config-draft.ts:249-250）、`parseDirList` 逐行 trim（:319）不动。
- 第三方 worker 的 prompt（worker-form.tsx:70）不经此函数，本来就不 trim。
- `FormDialog` 的改动只有 §2.2 的 `cancelLabel` 可选 prop，默认值不变。

**已保存值**：配置文件里现有的 prompt（都是 trim 过的）不受影响，**只影响本次改动之后的新保存**。

---

## 3. 边界（全部在设置页）

| 场景 | 预期 | 依据 / 处理 |
|---|---|---|
| 放大弹框里改了文字，点「关闭」/ × / Esc / 遮罩 | 弹框关，页内文本域显示改后的文字，`dirty` 为真、保存条出现 | `closeZoom` 不再回滚；页内与弹框同 `value`（prompt-field.tsx:105 / :142） |
| 弹框里点「保存」 | 提交到配置；成功自动关窗；失败窗留、稿不丢 | :88-96、:74-76 不变 |
| 弹框或页内末尾敲空行后点「保存」 | 保存成功后文本域**仍带尾部换行**，保存条收起；配置里写入原样文本 | §2.3 A；`draft === committed` → `dirty` false |
| 只输入空白（空格 / 空行）后保存 | 等于清空：删键、恢复默认 | `blank` 判定不变（config-draft.ts:255 / :260） |
| 页内或弹框在末尾按 Enter（其余文字没改） | 换行出现并**留在文本域里**，保存条出现 | 改前：换行当场被对齐 effect 撤掉（§1.3）。§2.3 A 删掉它；钉测试 |
| 弹框里 Enter（焦点在文本域） | 换行，不提交、不关窗 | Electron 41.7.1 实测：Enter / Shift+Enter / 小键盘 Enter 都不提交；只有焦点落在「保存 / 完成」按钮上时 Enter 才提交。钉测试 |
| 弹框「取消」按钮 | 文案「关闭」，行为=关闭 | `cancelLabel`；仅 PromptField 传 |
| 其他 FormDialog（provider / 模型 / 编辑弹窗）点「取消」 | 仍放弃改动，文案仍「取消」 | `cancelLabel` 默认值 |
| 字节数 | 首尾空白照样计数，保存后真的写入，计数与配置一致 | prompt-field.tsx:69；settings-page.test.tsx:388 用例不变 |
| 已保存的旧 prompt | 不变 | 只影响新保存 |
| 模型实际收到的注入文本 | 与改前完全相同 | core `prompt-injection.ts:24` 注入时 trim |

---

## 4. 测试计划（vitest）

> 以下为建议清单，随方案评审确认。

**`main-window/components/settings/__tests__/settings-forms.test.tsx`**（现有 :533 钉的是 worker「完成」路径，断言 `dialog-submit` 为「完成」且弹窗编辑写回同一草稿——**仍然成立，不用改**；在其旁新增）
1. Controller 形态（传 `onSave` / `dirty`）：打开弹框 → 改文字 → 点 `dialog-cancel`（文案「关闭」）→ 弹窗关、页内 `textarea.value` 为改后文字、`onChange` **未**被以快照回滚调用。
2. 同上按 Esc / 点遮罩关闭（Dialog `onOpenChange(false)`）→ 同 1。
3. 已保存值非空时，在弹框末尾按 Enter → 弹框 value 立刻以 `\n` 结尾；关闭后页内 value 一致。（改前这条不过：换行当场被对齐 effect 撤掉。）
4. 弹框里 Enter：模拟换行 → `onSave` 未调用、`submit` 未触发、弹窗仍开。
5. FormDialog 默认：不传 `cancelLabel` 仍渲染「取消」（provider 弹窗现有用例覆盖即可，不新增）。

**`main-window/pages/settings/__tests__/settings-page.test.tsx`**（PromptAppendRow 一层）
6. 现有 :386-392 用例输入 `'  汇报先给结论。  '`、期望写入 trim 后值——**要改**：改为输入 `'汇报先给结论。\n'`，期望 `lastSaved()` 的 `controller.prompt === '汇报先给结论。\n'`，且保存条收起（`save-bar-save` 长度 0，即原 :234-241 对齐逻辑删掉后 `dirty` 仍能回 false）。
7. 失败路径：`saveConfig` reject → 保存条仍在、错误可见、草稿（含尾部换行）不丢。
8. 只输入 `'\n'` / `'   '` → 保存后 `controller.prompt` 键被删（恢复默认）。
9. 页内已有提示词，光标移到末尾按 Enter → 文本域 value 立刻以 `\n` 结尾、保存条出现（钉住对齐 effect 已删）。

**`shared/lib/__tests__/config-draft-prompts.test.ts`**
9. :15-21「writes the trimmed text」**要改**：`'  汇报先给结论。  '` → 原样写入；新增 `'x\n'` → `'x\n'`。
10. :29-33「blank text removes the key」补一例 `'  \n  '` → 删键（空白含换行）。

内边距无单测（纯视觉）。

---

## 5. 改动面与实施顺序

**规模：S**（无 core / protocol / IPC 改动，纯 renderer 设置页 + 一个纯函数）。

| 文件 | 改动 | 约 |
|---|---|---|
| `main-window/components/settings/prompt-field.tsx` | 删 `snapshot` 与回滚；`openZoom` / `closeZoom` 简化；注释；传 `cancelLabel="关闭"`；`:146` 弹框 textarea 加 `px-4 py-3`；`:110` 页内加 `pl-4` | −8 / +4 |
| `main-window/components/settings/form-dialog.tsx` | 可选 `cancelLabel` prop（默认 `'取消'`） | +3 |
| `shared/lib/config-draft.ts` | `setAgentPrompt` 判空保留、写入原样；文档注释 | 4 行 |
| `main-window/components/settings/agent-group.tsx` | 删 :234-241 对齐 effect | −7 |
| 测试 | §4 | +40 |

**顺序**：① §2.2 弹框语义（settings）→ ② §2.3 去 trim（config-draft + agent-group，改两个现有用例）→ ③ §2.1 内边距 → ④ 测试随各步走。

---

## 6. 建议 CHANGELOG 条目草稿（`apps/desktop/CHANGELOG.md` → v1.2.0）

> 注意：apps/desktop/CHANGELOG.md 的 v1.2.0 段已随本版（v3）定稿同步修正；实施时以本文档为准。

#### 问题修复

- **提示词放大编辑与输入框共享草稿，关闭不丢稿**：设置页 Controller / Puppet / 第三方 worker 的「提示词」放大弹窗，此前「取消」、右上角 ×、Esc、点遮罩都会把文字回滚到打开时的样子；现在弹窗与输入框编辑的是同一份草稿，关闭只是关闭，改动原样留在输入框里（保存条随之出现）。「保存」仍提交到配置并在成功后关窗，失败时错误留在弹窗、草稿不丢；弹窗主按钮旁的「取消」改名为「关闭」（#161）
- **提示词末尾可以回车，保存不再去掉首尾换行**：设置页 Controller / Puppet 的提示词，此前在末尾敲的空行一敲就被还原（草稿与已保存值只差首尾空白时会被立刻对齐回去），保存时还会去掉首尾空白，所以底部加不了空行；现在所见即所存，首尾换行按得出来、留得住，原样写入配置，只含空白的提示词仍等于清空（恢复默认）。模型实际收到的注入文本不变（Wayang 在注入时仍会去掉首尾空白）；已保存的旧提示词不受影响（#161）

#### 体验优化

- **设置页提示词输入框留白放宽**：Controller / Puppet / 第三方 worker 的「提示词」放大弹窗编辑面，内边距由 12/4px 放宽到 16/12px；页内四行文本域左边距由 12px 放宽到 16px。行高、四行高度、字节数与放大按钮位置不变（#161）
