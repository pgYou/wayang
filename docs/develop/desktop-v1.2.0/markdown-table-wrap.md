# 方案：#143 对话页 Markdown 表格长单元格改为换行完整可读

- 日期：2026-12-23　分支：`release/desktop/1.2.0`　类型：bug（样式）
- 范围：`apps/desktop` 渲染层，纯 SCSS，一处文件
- 预估改动面：**S**（主题文件 1 处，删 3 行、改 1 行、加 1 行；可选 1 条 scss 断言测试）

## 1. 诉求（issue #143）

- 现象：会话里的 Markdown 表格单元格单行、最宽 240px、超出省略号，无悬停提示。
- 期望：长单元格换行、完整可读；短单元格外观（字号、边框、圆角、间距）不变。
- 验收：① 两列表放 100 字单元格，文字全可见、单元格随内容增高、表格不超正文宽度；② 短单元格外观与现在一致；③ 窄窗口下表格不撑破正文列。
- 后续项：修完后 `apps/desktop/src/utility/host-prompts.ts` 可把表格列进允许的基础语法（本文 §6 给建议）。

## 2. 现状核实

### 2.1 截断规则本体与作用范围

`apps/desktop/src/renderer/main-window/pages/chat/markdown/x-markdown-tiny.scss:173-183`（`tbody tr td`）：

```scss
white-space: nowrap;      // :179
max-width: 240px;         // :180
overflow: hidden;         // :181
text-overflow: ellipsis;  // :182
```

- 只作用于 `tbody` 的 `td`；`th` 另有 `white-space: nowrap`（:161），无 `max-width`。
- 选择器 `.x-markdown-tiny tbody tr td`（特异度 0,1,3）。基础层 `x-markdown.css` 没有 `td` 的 `white-space / max-width / overflow` 规则（已 grep `dist/x-markdown.css` 与 `themes/light.css`，light 主题无任何 td/th/table 规则），所以这四行就是唯一来源。
- 作用范围 = 所有挂 `x-markdown-tiny` 的 `MarkdownContent`：`assistant-row.tsx`、`system-row.tsx`、`ask-panel.tsx`（`markdown-content.tsx:71`）。三处共用同一主题，一处改全部生效。

### 2.2 渲染链路

`MarkdownContent`（`markdown-content.tsx:67-74`）→ `XMarkdown` → 基础样式 `@ant-design/x-markdown/dist/x-markdown.css` + `themes/light.css` + 主题 `x-markdown-tiny.scss`（:7-9）。`components` 只覆盖了 `code`（:64），`table / td / th` 走 x-markdown 默认渲染，**外层没有包裹容器**，滚动行为落在 `<table>` 元素自身。

### 2.3 基础层已经做对的事（关键）

`node_modules/@ant-design/x-markdown@2.10.0/dist/x-markdown.css`：

```css
.x-markdown:not(.x-md-disable-all):not(.x-md-disable-table) table:not(pre) {
  border-collapse: collapse; display: block; margin: var(--table-margin);
  max-width: 100%; overflow: auto; width: max-content;
}
```

特异度 (0,4,1)，压过主题 `.x-markdown-tiny table`（:151-157，特异度 0,1,1）。实际生效的组合是：

- `display: block` + `width: max-content`：表格先按「所有单元格单行」的宽度定宽；
- `max-width: 100%`：封顶在正文列宽（`.x-markdown-tiny` 自己 `overflow: hidden`，:27）；
- `overflow: auto`：装不下就横向滚动。

主题里的 `width: fit-content`（:153）和 `max-width: 100%`（:152）被基础层同名属性覆盖，是死代码（本次不动，只记录）。

**推论**：只要把 `td` 的 `nowrap + max-width: 240px` 去掉，表格宽度超过正文列时，内层 table 会在封顶后的宽度里做自动布局，单元格就会换行；横向滚动只在「最小内容宽度」（不可断的长串）也超过列宽时才出现。也就是说，「压缩列宽 vs 横向滚动」的取舍基础层已经定了——**先换行、后滚动**，主题不需要再写任何 table 级布局规则。

### 2.4 当初为什么截断（来龙去脉）

- 引入提交：`f5d85e71`（2026-11-26，「feat: 调优wayang-desktop页面」），该提交一次性新建了整个 `x-markdown-tiny.scss`（313 行），表格段与现状一致（`git show f5d85e71 -- …/x-markdown-tiny.scss` 第 261-283 行），提交说明未提及表格。此后文件只有 `9513dcb1` 动过纵向节奏，没碰表格。
- 同期宿主提示词要求纯文本、明确不要表格（issue 正文「影响」段所述，#120 / PR #141 才放宽为「克制地用基础 Markdown」）。
- **推断**（无提交说明佐证）：当时表格属于「模型不该输出的罕见形态」，240px 省略号是「别把正文列撑坏」的保守兜底，不是经过讨论的排版决策；提示词放宽后表格变多，兜底就暴露成 bug。
- 是否防超宽布局：基础层已有 `max-width: 100%` + `overflow: auto`（§2.3），所以 240px 不是防超宽所必需，去掉不会让表格撑破正文列。

## 3. 方案

### 3.1 改动（唯一一处）

`x-markdown-tiny.scss:173-183`，`tbody tr td` 块：

```scss
// 改前
white-space: nowrap;
max-width: 240px;
overflow: hidden;
text-overflow: ellipsis;

// 改后
white-space: normal;
overflow-wrap: anywhere;
```

- `white-space: normal`：单元格按列宽换行，行高沿用 `line-height: 20px`（:178），短内容仍是单行，外观不变。
- `overflow-wrap: anywhere`：长单词 / URL / 长行内代码可断行。选 `anywhere` 而不是 `break-word`：`anywhere` 同时压低最小内容宽度，让列能被压窄，避免本可换行的长 URL 触发整表横向滚动；`break-word` 不影响 min-content，长 URL 一列就会把表顶出列宽去滚。`overflow-wrap` 可继承，单元格里的行内 `code`、链接文本同样受益。
- 删 `max-width: 240px / overflow: hidden / text-overflow: ellipsis`：不再有截断。
- `padding / font-size / line-height / vertical-align / 边框` 全部不动；`th` 的 `white-space: nowrap`（:161）本版不动（表头通常短，保持现状最稳）。
- 不在主题里加 `table { width / max-width / overflow }`：基础层已设且特异度更高（§2.3），写了也不生效，按文件头注释（:4-10）不写。

### 3.2 是否保留宽度上限

- 表格级：**保留**，由基础层 `max-width: 100%` 提供，不需要主题重复（:152 的重复留着无害，顺手删属 drive-by，不做）。
- 单元格级：**不保留**。单元格宽度由表格自动布局决定——表格先按 max-content 定宽再被列宽封顶，列多时自动分配。若给 `td` 加 `min-width` 来「逼」滚动而不是压窄，会让窄窗口下重新出现横向滚动，与验收 ③ 相悖，本版不加；真遇到超宽表再作为独立 issue 评估。

### 3.3 回归影响：现有表格用例

- 仓库内没有任何测试渲染 `<table>`（grep `apps/desktop/src` 下 `*.test.*`，无命中）；`assistant-row.test.tsx:55,62` 与 `ask-records.test.tsx:252` 只断言 `.x-markdown-tiny` 的存在 / 文本，不受样式影响。
- 主题的其他规则不选 `td`，改动互不影响。
- 流式输出：x-markdown 对表格在收到终止空行前一直 placeholder（`es/XMarkdown/hooks/useStreaming.d.ts:65-69`），不会出现半截表格的布局抖动，与本改动无关。

## 4. 边界场景

| 场景 | 预期行为 | 依据 |
|---|---|---|
| 超宽表格（列很多） | 表格封顶列宽，各列按自动布局压窄、行变高；不滚动 | 基础层 `max-width:100%` + `width:max-content`（§2.3） |
| 单元格含长 URL / 长行内代码 | `overflow-wrap: anywhere` 断行，不滚动 | 新增规则；`overflow-wrap` 继承 |
| 单元格含不可断且极宽内容（如多个无空格长串并列） | 列宽不够时整表 `overflow: auto` 横向滚动，不撑破正文列 | 基础层 `overflow:auto`；根 `.x-markdown-tiny { overflow:hidden }`（:27）兜底 |
| 单元格内嵌套列表 / 围栏代码块 | GFM 表格单元格只允许行内内容，不会出现块级列表 / 围栏代码；只有行内 `code` 和 `<br>`，按上一行处理 | Markdown 语法限制；`components` 只覆盖 `code`（`markdown-content.tsx:64`） |
| 窄窗口（`MIN_WIDTH = 720`，`window-manager.ts:25`） | 阅读栏 `max-w-250` + `px-6`（`chat-area.tsx:245`）约 670px 可用；ask 面板 `max-w-240` + `p-4`（`ask-panel.tsx:66`）更窄。表格仍封顶列宽、单元格换行 | 同上 |
| 表头过长 | `th` 仍 `nowrap`，会把该列撑到表头宽；超长表头可能触发整表横向滚动 | 现状保留；若实测常见，后续给 `th` 同样放开（见 §7） |

## 5. 测试计划

样式改动无法在 jsdom 里验证布局（无排版引擎），分两层：

1. **自动化（建议加，需确认）**：仿 `parts/__tests__/turn-nav.test.tsx:71-72` 的做法，`readFileSync` 读 `x-markdown-tiny.scss`，断言 `td` 块不含 `white-space: nowrap` / `max-width: 240px` / `text-overflow: ellipsis`，且含 `overflow-wrap: anywhere`。防止回归，但只是字符串断言。按 CLAUDE.md「添加测试前先问」，这条等维护者点头再加。
2. **手动验收（必做，对照 issue 三条验收）**：起 desktop dev，让 controller 或直接粘贴输出：
   - 两列表 + 一个 100 字单元格 → 文字全可见、行高 20px、表格宽 ≤ 正文列；
   - 短单元格表 → 外观与改前一致（对比 `padding / 边框 / 圆角 / 字号`）；
   - DevTools 把窗口压到 720px → 表格不撑破列；
   - 加一条含 120 字符无空格 URL 的单元格 → 断行而非滚动；再放一张 8 列表 → 列被压窄、不滚动。
   - 顺带核对 DevTools 里 `td` 实际 `padding`：基础层有 `--td-th-padding`（`x-markdown.css` 的 `.x-markdown{…}` 变量块），主题 `td { padding: 8px 12px }`（:175）特异度低于基础层 `td/th` 规则，可能未生效——本次不改，只记录。

## 6. host-prompts 是否顺带（后续项评估）

现状 `apps/desktop/src/utility/host-prompts.ts:26`：

> You may use basic Markdown formatting (bold, inline code, code blocks, short lists) …

**建议：本版顺带，但独立提交，排在样式修复验证通过之后**，措辞在列表里加 `small tables`。

- 支持顺带：issue 明说「修好之后可以把表格列进」；样式与提示词同一版本落地才有用户可感知的闭环；改动是一行字符串，零风险面。
- 要分开：① 提示词改变模型输出分布，没有自动化测试兜底，和纯样式修复不是一个风险类型；② 有先后依赖（样式没修就放开会放大 #143）；③ 回滚粒度。
- 两处共用同一主题（`assistant-row` / `ask-panel`），ask 面板也会出现表格，一并受益。

## 7. 实施清单

1. 改 `x-markdown-tiny.scss:179-182`（§3.1）。
2. 按 §5(2) 手动验收，记录结果（含 720px 窗口）。
3. （待确认）加 §5(1) 的 scss 断言测试。
4. 独立提交：`host-prompts.ts:26` 加 `small tables`。
5. 不做：`table` 的死代码（:152-153）、`th` 的 `nowrap`、`td` 的 `padding` 生效问题——如有需要另开 issue。

## 附：建议 CHANGELOG 条目草稿（`apps/desktop/CHANGELOG.md` › v1.2.0 › 桌面端 › 问题修复）

- **会话里的 Markdown 表格不再截断**：assistant 正文（含 ask 面板）的表格长单元格改为换行完整显示，表格宽度仍封顶在正文列、装不下时横向滚动；短单元格外观不变。宿主提示词同步把「小表格」列进允许的基础 Markdown 语法（#143）
