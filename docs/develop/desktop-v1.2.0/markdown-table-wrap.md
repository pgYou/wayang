# 方案：#143 对话页 Markdown 表格长单元格改为换行

- 日期：2026-12-26　分支：`release/desktop/1.2.0`　类型：bug（样式）
- 范围：`apps/desktop` 渲染层，一个 SCSS 文件；提示词一个词。
- 规模：**S**（删 4 行、加 2 行）。
- **状态：已确认**（2026-12-26）。三项待定均已定：`th` 的 `nowrap` 保留、提示词本版顺带、不加自动化测试。

## 1. 现状

截断来自 `apps/desktop/src/renderer/main-window/pages/chat/markdown/x-markdown-tiny.scss:179-182`，`tbody tr td` 的四行：`white-space: nowrap`、`max-width: 240px`、`overflow: hidden`、`text-overflow: ellipsis`。

表格的宽度和滚动不需要主题管。基础层（`@ant-design/x-markdown` 的 `dist/x-markdown.css`）已经给 `table` 设了 `display: block; width: max-content; max-width: 100%; overflow: auto`：表格最宽到正文列宽，装不下才横向滚动。所以去掉单元格的截断，长单元格就会在列宽内换行。

assistant 正文、ask 面板、上下文压缩摘要三处共用这个主题，一处改全部生效。

## 2. 改动

`x-markdown-tiny.scss`，只动 `tbody tr td` 块（:179-182）：

```scss
// 删
white-space: nowrap;
max-width: 240px;
overflow: hidden;
text-overflow: ellipsis;
// 加
white-space: normal;
overflow-wrap: anywhere;
```

- **用 `anywhere` 而不是 `break-word`**：只有 `anywhere` 会把长 URL、长标识符算进最小宽度，这一列才能被压窄。实测见 §3。
- **`th` 的 `white-space: nowrap`（:161）保留。** 试过放开：表格一旦被压窄，「备注」「状态」这类两字表头所在的窄列会跟着收缩（实测 49px → 43.3px），表头放不下一行、竖排成两行。`nowrap` 把这类列的最小宽度钉在表头宽度上，列里的短单元格也不会被压成竖排。代价是超长表头会让整张表横向滚动，内容不丢。

## 3. 实测

Chrome 159 无头模式，按同一套规则（基础层的 `table` 规则、主题的 `table` / `th` / `td` 规则、正文字体栈）搭的离线页面，容器 700px。应用用的是 Electron 41.7.1（Chromium 146），手验时在应用里再对一遍。

| 场景 | 改前 | 改后 |
|---|---|---|
| 两列表，一个 100 字单元格 | 单元格 265px、1 行，被截 | 表格 700px 封顶，单元格 649px、2 行，全部可见，不滚动；表头行仍 1 行 |
| 短单元格表 | 宽 100px | 完全相同 |
| 单元格里 120 字符无空格 URL | — | 2 行，不滚动 |
| 8 列都是长单元格 | — | 每列 87px、20 行，不滚动 |
| 超长表头 | — | 整表横向滚动，内容不丢 |
| 两列长单元格，窄容器 460px | — | 表格 460px 封顶，单元格 4 行，不滚动 |

对照：同一张两列表如果把 `th` 也放开，第二列缩到 43.3px、「备注」竖排两行，表头行变 2 行。

## 4. 不动的

- 主题里 `table` 的 `width: fit-content`、`max-width: 100%`（:152-153）被基础层特异度更高的同名规则盖住，是死代码。无害，不顺手删。
- `th` / `td` 的 `padding: 8px 12px` 同样没生效，实际是基础层的 `--td-th-padding`（10.2px 12px）。保持现状，改了外观会变。
- 8 列长单元格那种情况，改后每列很窄、行很高。这是基础层「先换行、后滚动」定下的取舍，本版不改。

## 5. 提示词

本版顺带，放在样式修复之后、单独一个提交（它改变模型输出，和纯样式修复的回滚粒度不同）：

- `apps/desktop/src/utility/host-prompts.ts:26`：括号里的列表加 `small tables`。
- `apps/desktop/src/utility/__tests__/host-prompts.test.ts:14` 逐字钉着这句话，要同步改。
- 这一行只注入给 controller，是现有设计；worker 会话页的表格靠样式修复。

## 6. 测试与验收

- 不加自动化测试：jsdom 没有排版引擎，能加的只有对 scss 源码的字符串断言，测不到布局。现有测试里没有渲染表格的，样式改动不影响它们。
- 手验，对照 issue 的三条验收：100 字单元格全部可见、表格不超过正文列宽；短单元格的表外观不变；窗口压到最窄（720px）表格不撑破正文列。

## 附：CHANGELOG 条目

`apps/desktop/CHANGELOG.md` 里现有条目不用改。
