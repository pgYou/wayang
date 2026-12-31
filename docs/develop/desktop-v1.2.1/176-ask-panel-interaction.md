# 方案：#176 「向用户提问」面板（AskPanel）四项交互优化

- 分支线：`release/desktop/1.2.1`；设计任务，未改代码。状态：定稿（维护者已确认 2026-12-31；回改 = 提交前可改）。行号以本分支为准；`ask-panel.tsx` = `apps/desktop/src/renderer/main-window/pages/chat/parts/ask-panel.tsx`。

## 1. 现状与问题

- **回改**：答案「一题一送、只进不退」。`ask-panel.tsx:78` 以 `pending.index` 为 key 换题重挂；`chat-page.tsx:88` 每答一题即调 `wayang.answerInquiry` →（`wayang-api.ts:46` → preload `index.ts:72` → `main/session-service.ts:398` → core `session-routes.ts:203` → `controller-agent.ts:186`）→ `packages/core/src/services/agents/controller-state.ts:114-127` `resolveInquiry`：push 答案、index+1，答完最后一题立即 settle 并清空 `pendingInquiry`。没有回退入口，已送出的答案改不了。
- **Other**：`ask-panel.tsx:151-153` 点「其他」后 `SelectChoices` 原地整体换成 `FreeInput`，选项列表消失，只能输入或跳过，退不回去。
- **键盘**：`ask-panel.tsx:135` 给 default 选项 `autoFocus`，面板一出现焦点就落在该行，误按空格 / 回车 = 原生 click 选中（误触根因）；`:85-90` Esc 跳过当前题。
- **溢出**：选项行是 `Button`（`ask-panel.tsx:140` `h-8 w-full justify-start px-3 font-normal`）+ 纯文本（`:143`）；`Button` 基类自带 `whitespace-nowrap`（`shared/components/ui/button.tsx:11`）且无 `overflow-hidden`；上游 `packages/core/src/services/tools/ask-user-question.ts:12-15` 的 options 无字数上限，长文案合法 → 文字画出边框外。

## 2. 目标行为

1. **回改（提交前可改，维护者已定）**：答案先暂存在桌面端本地，不再逐题送 core；答完最后一题才一次性按顺序送出。此前任意时刻点「上一步」（第 2 题起显示在「跳过」旁）回到前一题，重答即覆盖本地答案，「跳过」记 `[SKIPPED]` 同样可回改；右上角关闭 = 已答的照送、剩余送 `[SKIPPED]`（对 controller 语义不变）。送出后不可改（工具调用已返回）。中途答案不持久化——与现状一致（`controller-state.ts:21-23` resolver 与答案本就只在内存，重启后 `:116` 直接 return）。
2. **Other 内联**：点「其他」行，该行在其下方展开输入框（Textarea + 尾部「确认」按钮，空时禁用），其余选项保留可见可点；点「确认」= 以 `[Other] ` 前缀作答。收起：再点「其他」行标题；点任一预设项 = 直接作答并丢弃已输入文字。text 题型的独立输入框不变。
3. **去掉快捷键**：删 default 选项的 `autoFocus`（误触根因）与 Esc 跳过；灰底标 default 保留。保留文本框 Enter 提交 / Shift+Enter 换行 / 组字中不提交（`ask-panel.tsx:173-177`，输入框惯例而非快捷键）。Tab 聚焦后空格 / 回车触发是浏览器原生无障碍行为，不处理。
4. **长选项换行**：选项行 `h-8` → `h-auto min-h-8 py-1.5`，加 `whitespace-normal text-left break-words`（`cn` 含 tailwind-merge，覆盖基类 `whitespace-nowrap`）。宽档（面板 `max-w-240`，`ask-panel.tsx:66`）：文字到面板右缘才换行；窄档：面板随窗口 `w-full` 收缩（两侧 `px-11`），同一套 class 更早换行。行高随内容增长，不省略不截断，整行可点；单行短选项高度仍 32px、外观不变；`break-words` 兜底无空格长串（路径 / URL）。

## 3. 改动点（全部在 `ask-panel.tsx`）

- `AskPanel`（`:48-82`）：新增本地 `answers: string[]` 与 `viewIndex`；渲染 `questions[viewIndex]`（忽略 `pending.index`，它保持 0 直到送出）；`onAnswer` 改写本地；最后一题答完按序调 `onAnswer` N 次；`skipRest` = 本地已答 + 剩余 `[SKIPPED]` 一次送完。`AskPanel` 随 `pendingInquiry` 置 null 卸载（`chat-page.tsx:87`），新一轮提问自然重置，不需额外 key。
- `AskQuestion`（`:84-114`）：删 `onKeyDown`（Esc）；新增「上一步」ghost 按钮（`viewIndex > 0` 时显示，`data-testid="ask-back"`）。
- `OptionList`（`:117-148`）：删 `:135` `autoFocus`；`:140` class 改为 `h-auto min-h-8 w-full justify-start px-3 py-1.5 text-left font-normal whitespace-normal break-words`。
- `SelectChoices`（`:150-164`）：`other` 态不再 `return <FreeInput>`；改为在「其他」行下渲染行内输入（Textarea + 「确认」`data-testid="ask-other-submit"`），再点「其他」行 toggle；点预设项直接 `onAnswer`。
- `FreeInput`（`:167-199`）：不动，text 题型继续用。
- **涉及 core / protocol 的边界**：推荐方案零改动，不新增 RPC。若维护者要「送出后仍可改」，需 core 新增回退 RPC（`resolveInquiry` 减 index、pop 答案）+ `ipc-contract.ts` 新方法 + `pendingInquiry` 携带已答列表，标「随桌面包内联生效」——本方案不做。

## 4. 不做

- 不改 `controller-state.ts` / `inquiry.ts` / `ipc-contract.ts`；不做最后一题后的「复核清单」步骤（答完即送）。
- 不改 `button.tsx` 基类；不给选项加字数上限（上游合法输入，UI 兜底）；不改 text 题型。
- 不碰 worker 侧 `inquire`（`session-routes.ts:238`，另一个工具）。

## 5. 验收

- **手测**：① 让 controller 发 3 题，答第 1 题 → 第 2 题出现「上一步」；点回第 1 题，输入态不残留，重答后前进，最终问答卡里三题答案与重答一致。② select 题点「其他」：列表仍在，输入框内联、尾部「确认」禁用直至有字；点预设项直接作答；再点「其他」收起。③ 面板出现后不点任何地方直接按空格 / 回车 / Esc：无反应。④ 让模型出一道 60 字以上 + 一道含长路径的选项：宽窗 1–2 行、窄窗 3 行以上，文字不越边框、整行可点；短选项高度不变。⑤ 答 1 题后点右上角关闭 → 第 1 题真答案、其余 `[SKIPPED]`。
- 实施前核对：core 的 inquiry 5 分钟自动裁决计时是按整个 inquiry 还是按题计；本地暂存后答案在最后一次性送到，超时行为须与现状一致（按整个 inquiry 计则无变化）。结论写进提交说明。
- **单测**（`parts/__tests__/ask-panel.test.tsx`）：改 `:123`（去掉「takes focus」断言）、`:132`（Other 内联 + 确认按钮）、`:175`（删 Esc 用例，保留跳过按钮用例）、`:190`（换题由本地驱动，`pending.index` 不变）；新增：上一步回改并覆盖、最后一题后按序一次性送出 N 次、挂载后焦点不在选项上、空格 / 回车不触发 `onAnswer`、选项行带 `whitespace-normal` / `h-auto`、关闭送出已答 + `[SKIPPED]`。core 侧 `controller-state-inquiry.test.ts` 不动。
