# 方案：controller / agent 对话列表正文字重默认 500

分支 `release/desktop/1.2.0`，只读调研，未改代码。所有路径相对 `apps/desktop/src/renderer/`。

## 1. 现状（正文样式来源）

两个列表**共用同一套行组件**，不是两套样式：

- controller 会话页：`main-window/pages/chat/chat-area.tsx:300` `renderRow(...)`；流式行 `chat-area.tsx:274` 直接渲染 `<AssistantRow>`
- worker / agent 会话：`main-window/pages/chat/workers/worker-conversation.tsx:157` 同一个 `renderRow`（注释 L45 明说「和 controller 会话页同一套行组件」）
- `rows/render-row.tsx:35` → `UserRow`（worker 里 `variant="prompt"`），`:40` → `AssistantRow`

| 正文 | 组件 | 样式来源 | 当前 font-weight |
|---|---|---|---|
| assistant 正文（两个列表） | `rows/assistant-row.tsx:74` `<MarkdownContent>` → `markdown/markdown-content.tsx:71` `.x-markdown-light.x-markdown-tiny` | `markdown/x-markdown-tiny.scss` 根块 `.x-markdown-tiny`（约 L21-26：只有 font-size / line-height / color / overflow） | **无声明** → 继承 `shared/globals.css:174-190` `body`（也无 font-weight）→ UA 默认 **400** |
| 用户气泡 / worker prompt 气泡 | `rows/user-row.tsx:105-108` 气泡 `text-sm leading-relaxed text-foreground` | Tailwind 工具类 | 无 font 类 → **400** |

x-markdown 基础层与 light 主题（`@ant-design/x-markdown@2.10.0` 的 `dist/x-markdown.css`、`themes/light.css`）grep 均无正文 font-weight 规则，只有 `th` 的 `--border-font-weight:600`（被主题覆盖为 500）。所以 400 完全是继承来的，没有任何一处显式写着 400。

`.x-markdown-tiny` 内部**显式**写了字重的只有四处：h1-h3 = 500（L61）、h4-h6 = 400（L85）、th = 500（L162）、td = 400（L176）。`strong`（L90）只设颜色 → UA `bolder`。`pre` / `code`（L104 行内 code 只设底色圆角；代码块 `markdown-content.tsx:49` `font-mono text-xs`）均无字重 → 继承。

## 2. 方案（改 2 个文件）

1. **`markdown/x-markdown-tiny.scss`** 根块 `.x-markdown-tiny` 增加 `font-weight: 500;`，并在同一根块内补一条钉住规则 `pre, code { font-weight: 400; }`（否则它们会跟着继承到 500）。
2. **`rows/user-row.tsx:107`** 气泡 className 追加 `font-medium`（Tailwind = 500）。

两条改动即覆盖两个列表（共用组件），流式行、ask 面板、压缩摘要行一并生效。

**是否用 CSS 变量**：建议**不新增**。Tailwind v4（`package.json` tailwindcss ^4.3.5）下气泡侧用不了 SCSS 变量，走全局 CSS var 要多动 `globals.css` 且 Tailwind 任意值类名可读性差；改两处成本可忽略。若维护者想以后一处调，再加 `:root { --chat-body-font-weight: 500 }` + 气泡 `font-(weight:--chat-body-font-weight)`，改动面变 3 文件——不推荐为这个需求先做。

### 跟随 / 不跟随清单

| 元素 | 跟随到 500？ | 理由 |
|---|---|---|
| assistant 正文 p / li / blockquote / a | ✅ 跟随 | 就是目标 |
| 用户气泡、worker prompt 气泡正文 | ✅ 跟随（改动 2） | 目标 |
| ask 面板问题文案（`parts/ask-panel.tsx:96`）、上下文压缩摘要（`rows/system-row.tsx:116`） | ✅ 跟随 | 同用 `MarkdownContent`，都是正文 |
| 代码块 `pre code`、行内 code | ❌ 显式钉 400 | 等宽字体（SF Mono / Menlo / Consolas）多数只有 Regular/Bold，500 按字体匹配规则本就回落 400；钉住是防将来换字体时变糊 |
| h1-h3 | ✅ 维护者已定：由 500 提到 **700**（L61 顺手改，不取 600） | 已是 500，与正文**同级**，失去「靠字重区分」（L57 注释原意）；批注已拍板，不再是待确认项 |
| h4-h6 | ❌ 保持显式 400（L85） | 比正文轻一级，作为「小节标题」仍成立；改成跟随 500 也可，见下 |
| td 表格单元格 | ❌ 保持显式 400（L176） | 12px 密排，500 显拥挤；与 th 500 形成对比 |
| `strong` / bold | 不受影响 | UA `bolder`：父 400 或 500 都解析到 700 → 中文字体（PingFang 无 700）回落 600，前后一致 |
| 时间戳（`user-row.tsx:133,141` 11/12px、`assistant-row.tsx:133`） | ❌ 不变 | 在 `.x-markdown-tiny` 与气泡之外，继承 body 400 |
| 思考块（`shared/components/ui/thinking.tsx:233` `text-xs text-muted-foreground`） | ❌ 不变 | 辅助文本，在 MarkdownContent 之外 |
| 工具行 / 成对事件行 / 进度上报（`paired-event-line` 等，部分自带 `font-medium`） | ❌ 不变 | 辅助文本，不在改动选择器内 |
| worker 侧页 notice（`workers/worker-side-page.scss:141-146`，12px） | ❌ 不变 | 不在改动选择器内 |

h4-h6 若维护者倾向「标题一律 ≥ 正文」，可把 L85 改为 `inherit`；本方案默认不动。

## 3. 边界

- **小字号拥挤**：500 只落在 14px 正文（气泡 `text-sm`、markdown `$font-size: 14px`）。12px 的 td / code 被显式钉 400，11-12px 时间戳不在范围内 → 无拥挤点。
- **h1-h6 / bold**：见上表；bold 前后渲染一致（推断，依据 CSS `bolder` 映射 + PingFang SC 字重档位，未实测截图）。
- **空态 / 占位**：worker 侧「worker 还没有输出」「worker 会话不存在」走 `.wayang-worker-side__notice`（`worker-conversation.tsx:133,139,144`）→ 不变。controller 页在 `chat-area.tsx` / `chat-page.tsx` grep `empty|占位` 无显式空态文案命中（未逐行通读，若有也在 MarkdownContent 之外）。
- **字体回落**（推断）：macOS `-apple-system` → SF Pro Medium，中文 PingFang SC Medium，均有真实 500 字面，无伪粗体；Windows `Microsoft YaHei` 只有 400/700，按 CSS 匹配规则 500 → 先找 400，视觉无变化、不会触发 synthetic bold。Arial 回退同理。
- **测试**：`rows/__tests__/assistant-row.test.tsx:55,62` 只断言 `.x-markdown-tiny` 存在与文本，不涉及字重类 → 无需改测试。e2e 未核对。

## 4. 改动面与验收

改动面：`x-markdown-tiny.scss` +2 条规则，`user-row.tsx` +1 个类名，共 2 文件、≤5 行；无逻辑改动、无新依赖。

手动验收（深色 / 浅色各过一遍，颜色 token 不动，只看字重）：
1. controller 会话页：右侧用户气泡正文、assistant 正文均为 500；DevTools 看 `.x-markdown-tiny` computed `font-weight: 500`，`pre code` 为 400。
2. worker 侧页（点 worker 卡打开）：左侧灰色 prompt 气泡、worker 输出正文均为 500。
3. 流式输出中的那一行（生成中）与已落盘行字重一致，无闪变。
4. 含 h2 / h3 / 表格 / 代码块 / 行内 code / **粗体** 的回复：标题层级仍可辨、td 与代码不显糊、粗体明显重于正文。
5. 长用户消息折叠态（line-clamp 4 行 / prompt 2 行）截断位置不变（`leading-relaxed` 固定行高，字重不影响）。
6. 时间戳、工具行、思考块、ask 面板按钮文字（`ask-panel.tsx:140` 自带 `font-normal`）保持原样。

## 5. CHANGELOG 条目草稿（`apps/desktop/CHANGELOG.md` → v1.2.0 → 桌面端 → 体验优化）

- **对话正文默认字重调为 500**：controller 会话页与 worker 会话页的用户消息、assistant 正文（含问答面板的问题文案、上下文压缩摘要）统一改为 medium（500），长段落更易读；markdown 标题 h1–h3 由 500 加重至 700 保持层级；代码块、行内代码、表格单元格、时间戳与工具行保持原字重。
