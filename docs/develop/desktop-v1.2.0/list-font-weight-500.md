# 方案：对话列表正文字重默认 500

分支 `release/desktop/1.2.0`，只读调研，未改代码。路径相对 `apps/desktop/src/renderer/`。

## 1. 现状

controller 会话页和 worker 会话页共用同一套行组件，AI 正文都经 `MarkdownContent` 渲染，根类是 `.x-markdown-tiny`（`main-window/pages/chat/markdown/x-markdown-tiny.scss:23`）。这个根块和 `body`（`shared/globals.css:174`）都没有声明 `font-weight`，所以正文是浏览器默认的 400。

根块里显式写了字重的只有四处：h1–h3 = 500（`:61`）、h4–h6 = 400（`:85`）、th = 500（`:162`）、td = 400（`:176`）。代码块、行内代码、粗体没有写，靠继承。

## 2. 改动（2 个文件）

**`x-markdown-tiny.scss`**

- 根块 `.x-markdown-tiny` 加 `font-weight: 500;`。assistant 正文、问答面板的问题文案、上下文压缩摘要都用这个类，一处改完全部生效。
- h1–h3 由 500 改成 700（`:61`）。h2 / h3 和正文同字号，原来靠字重区分，正文到 500 后标题要再重一级。值是维护者定的。
- 根块里加一条 `pre, code { font-weight: 400; }`。代码没有自己的字重，会跟着继承到 500；钉住让代码保持原样。

**`rows/user-row.tsx:107`**

- 气泡加 `font-medium`。用户消息不在 `.x-markdown-tiny` 里，不加就还是 400。这一条超出了「改一个默认值」的范围，只想改 AI 输出的话可以去掉。

其余不用动：h4–h6 和 td 本来就写着 400；粗体是浏览器按 `bolder` 算的，不受影响；时间戳、思考块、工具行不在这两个选择器里。

## 3. 验收

controller 页和 worker 页各打开一条带标题、代码、表格、粗体的回复：正文是 500（DevTools 里 `.x-markdown-tiny` 的 computed `font-weight`），标题明显重于正文，代码和表格与改前一样。字重不随主题变化，深浅色不用各测一遍。

没有测试断言这些字重，不需要改测试。

## 4. CHANGELOG 条目（`apps/desktop/CHANGELOG.md` › v1.2.0 › 桌面端 › 体验优化）

- **对话正文默认字重调为 500**：controller 会话页与 worker 会话页的用户消息与 assistant 正文改为 medium（500），长段落更易读；markdown 标题 h1–h3 相应由 500 加重至 700 保持层级，代码与表格保持原字重。
