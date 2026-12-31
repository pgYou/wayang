# 方案：#171 Markdown 自动链接在中文/全角标点处截断

- 日期：2026-12-31　分支：`release/desktop/1.2.1`　类型：bug（渲染）　规模：**S**（一个文件加约 25 行 + 一个单测文件）　**状态：定稿（维护者已确认 2026-12-31）**

## 1. 问题与根因

现象：正文里 `https://iwiki.woa.com/p/4071981044（version 3 → 4）` 渲染成链接 `https://iwiki.woa.com/p/4071981044（version`，全角括号及其后文字被吞进 href。链路：`apps/desktop/src/renderer/main-window/pages/chat/markdown/markdown-content.tsx:67-75` 把正文直接交给 `XMarkdown`（`@ant-design/x-markdown` 2.10.0，`apps/desktop/package.json:26`），底层是 `marked`（解析到 16.4.2）。wayang 没传 `config`、没自定义 `a`，裸链接完全由 marked 内建 GFM `url` tokenizer 决定：正则 `^((?:protocol)://|www\.)(?:[a-zA-Z0-9\-]+\.?)+[^\s<]*`，`[^\s<]*` 一直吃到空白或 `<`；随后的 `_backpedal` 只回退 ASCII 标点（`?!.,:;*_'"~` 与不成对的半角 `()`），不认识全角/中文标点。实测（node 直跑 marked 16.4.2）：`x（注）`、`x，后`、`x。后`、`x）后` 全部整段进 href；`x(abc)`、`x.`、`x)` 正常。**根因是库的匹配规则，不是 wayang 侧的正则或 transformer。**

## 2. 目标行为

自动链接（裸 URL）在**第一个 CJK/全角标点前断开**，断开后的文字按普通文本继续渲染：

| 输入 | href | 后续文本 |
|---|---|---|
| `https://a.com/x（version 3 → 4）` | `https://a.com/x` | `（version 3 → 4）` |
| `https://a.com/x）后文` | `https://a.com/x` | `）后文` |
| `见 https://a.com/x，后文` / `https://a.com/x。` | `https://a.com/x` | `，后文` / `。` |

断开字符集：U+3000–303F（、。「」『』《》）、全角形式 U+FF01–FF0F / FF1A–FF20 / FF3B–FF40 / FF5B–FF65（！（），。：；？［］｛｝等）、以及 `— … “” ‘’ ·`。
**保留**（沿用 marked 现状）：半角括号配对 `https://a.com/x(abc)` 整体在链接内；不配对 `https://a.com/x(abc 后文`、结尾 `x)`、结尾句号 `x.` 回退到 `https://a.com/x`；URL 里的中文路径 `https://a.com/中文页面` 不截；`[文本](url)` 语法链接与行内代码里的 URL 不动。

## 3. 改动

只动 `markdown-content.tsx`：给 `XMarkdown` 加 `config` prop（类型 `MarkedExtension`）。x-markdown 在 `lib/XMarkdown/core/Parser.js:58` 最后一个 `use`，优先级最高；parser 按 `useMemo([config, …])` 缓存，所以这个对象必须是**模块级常量**，不能写在 JSX 里。内容是一个 `level: 'inline'` 的 extension，名字复用 `link`、不带 `renderer`（渲染仍走 x-markdown 的 `openLinksInNewTab` 链接渲染器）：

- `tokenizer(src)`：`inLink` 状态返回 `false`（避免 `[https://a.com/x（注）](url)` 嵌套）；`/^(?:https?:\/\/|www\.)[^\s<]*/` 匹配同一段；找不到 CJK/全角标点就返回 `false` 交给 marked 原逻辑（ASCII 行为零变化）；找到则 `raw = href = 匹配.slice(0, idx)`，marked 会把剩余 `（version 3 → 4）` 继续按文本 tokenize，不丢字。
- `start: src => src.search(/https?:\/\/|www\./)`。
- 已验证：经 x-markdown 2.10.0 自带 `Parser.parse` 跑此 extension，§2 全部样例输出正确（`<a href="…/x">…/x</a>（version 3 → 4）`）。
- 备选（不取）：`components.a` 在 React 层裁 href 再把尾巴挪到 `<a>` 外，要在组件里拆 children，比 tokenizer 一处判断绕；升级 marked——上游规则未变，无效。

## 4. 不做

- 不改 x-markdown 包、不 fork marked。
- URL 中间含全角标点的地址（如 `https://a.com/【x】`）会被截断：未编码全角标点本就不是合法 URL，接受。
- 结尾句号/半角括号不做二次处理，继续用 marked 的 `_backpedal`。

## 5. 验收

- 单测：新建 `apps/desktop/src/renderer/main-window/pages/chat/markdown/__tests__/markdown-content.test.tsx`（vitest + testing-library，渲染 `<MarkdownContent content=… />`，断言 `a` 的 `href` 与紧随的文本节点）。`marked` 不是 apps/desktop 的直接依赖，测试里不要 import 它。覆盖 §2 全部样例 + 反例：`(abc)` 保留、`[文本](url)` 不受影响、行内代码原样。
- 手测（assistant 正文，流式结束后）：issue 原句；`见 https://a.com/x，后文`；`https://a.com/x（注释）。结束`；`https://a.com/x(abc) 后文`；`www.example.com/p（注）`；行内代码 `` `https://a.com/x（注）` `` 原样；连续两条 `https://a.com/x（注）https://b.com/y（注）` 各自成链。
