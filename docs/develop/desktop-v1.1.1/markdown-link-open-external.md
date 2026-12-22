# controller 对话页 markdown 链接点击无反应修复方案（desktop v1.1.1）

- 来源：#154（现象：对话页 AI 输出里的 markdown 链接渲染成链接样式，点击既不开系统浏览器也无反馈；worker 侧边页共用同一渲染组件，同样受影响）。
- 范围：仅 `apps/desktop/src/main/security-guard.ts`（主进程 webContents 守卫）与它的测试；不动 renderer 的 markdown 组件、不动 IPC / 协议。
- 影响面：主会话与 worker 侧边页在同一 `BrowserWindow` 里（`window-manager.ts` 是唯一 `new BrowserWindow` 处，`:86` 唯一 `security.install` 调用），一处修复两处生效。

---

## 1. 现状（根因）

| 事实 | 证据 |
| --- | --- |
| 对话页 markdown 由 `XMarkdown` 渲染，已传 `openLinksInNewTab` | `apps/desktop/src/renderer/main-window/pages/chat/markdown/markdown-content.tsx:67-68` |
| `openLinksInNewTab` 的产物是 `<a href="…" target="_blank" rel="noopener noreferrer">` | `@ant-design/x-markdown@2.10.0` `dist/x-markdown.js:4663-4673`（`configureLinkRenderer`） |
| Electron 里 `target="_blank"` 的点击**不走 `will-navigate`**，走 `setWindowOpenHandler`（等价 `window.open`） | Electron 文档 `webContents.set-window-open-handler`；修前测试注释也写明「window.open 则一律被拒」 |
| 主进程守卫对 `will-navigate` 放行 http(s) 到系统浏览器，但 `setWindowOpenHandler` **无条件返回 `{ action: 'deny' }`** | `security-guard.ts:43-53`（修前） |

→ 链接被当成「拒绝的弹窗」静默丢掉：不开窗口、不交系统浏览器、无任何反馈。issue 里「已配置但行为不符」的疑问即在此：`will-navigate` 那条路是对的，但 markdown 链接根本不经过它。

原测试 `security-guard.test.ts:77`（修前）把「window.open 一律被拒」锁成了预期，并据此得出「renderer 里链接不能用 target=_blank」——而 markdown 渲染组件恰恰默认就是 `target=_blank`，两者早就不一致。

## 2. 改法

只在 `security-guard.ts` 收口，renderer 零改动（issue 验收第 3 条：不依赖 renderer `preventDefault` 的单点修复）。

### ① 协议门：`externalBrowserUrl(url)`

`new URL(url)` 解析后只认 `protocol === 'http:' | 'https:'`，其余（`javascript:`、`file:`、`wayang:`、`data:`、`about:blank`、空串 / 非法 URL）返回 `null`。解析失败走 `catch` 而不是抛出——`shell.openExternal` 对非法 URL 会 reject，门在它前面把住。

用解析而不是正则：原 `/^https?:\/\//` 会漏掉 `HTTPS://…`（大写 scheme），`new URL` 会把 protocol 归一到小写；同时 `javascript:` 这类永远到不了 `openExternal`。与 controller 读门同思路——先定边界再放行。

门通过后送出的是解析后的 `parsed.href` 而不是原始串：保证「校验的对象 == 送出的对象」，`"  https://evil.com\n"` 这类带前导空白 / 换行的输入到不了 OS（审查次要 ①）。

### ② 汇流：`openOutsideApp(url)`

```ts
function openOutsideApp(url: string): void {
  if (isInternalUrl(url)) return;          // 应用自身 origin（dev server / file://）不外开
  const external = externalBrowserUrl(url);
  if (external) void shell.openExternal(external);
}
```

`will-navigate` 与 `setWindowOpenHandler` 都调它，两条路一套规则。

### ③ `setWindowOpenHandler`

```ts
contents.setWindowOpenHandler(({ url }) => {
  openOutsideApp(url);
  return { action: 'deny' };               // 永远不开新窗口
});
```

`deny` 不变（issue 期望 3：不影响应用内其他交互；弹窗依旧一个不开），只是 deny 之前把 http(s) 的交给系统浏览器。焦点：`shell.openExternal` 在 macOS 的 `activate` 选项默认为 `true`（Electron `shell.md`），实现没有传 `{ activate: false }`，所以点链接后系统浏览器会切到前台、应用退到后台——Windows / Linux 的默认浏览器同样会抢焦点。这是预期行为（用户点链接就是想看链接），不额外改。

### 不做的事

- 不改 `markdown-content.tsx`：`openLinksInNewTab` 是正确配置，问题在主进程没接住。
- 不在 renderer 加 `onClick → ipc → openExternal`：会出现 renderer / 主进程两处放行逻辑，且是 issue 明确不要的单点修复。
- 不加 `will-redirect` / `will-frame-navigate`：本次改动面不涉及重定向与 iframe，不扩面。

## 3. 测试点

`apps/desktop/src/main/__tests__/security-guard.test.ts`（替身 `setWindowOpenHandler` 改为接收 `{ url }`）：

| 用例 | 断言 |
| --- | --- |
| `target="_blank"` http(s) 链接 | 返回 `{ action: 'deny' }` 且 `shell.openExternal` 恰好调 1 次、参数原样 |
| `target="_blank"` 非 http(s)：`javascript:` / 大写 `JAVASCRIPT:` / `file://` / `wayang://` / `about:blank` / `data:` / 非法字符串 / 空串 | 全部 deny、`openExternal` 0 次、不抛错 |
| `target="_blank"` 指向应用自身 origin（`http://localhost:5173/…`） | deny 且不外开 |
| `will-navigate` 同一协议门：`javascript:` / `data:` / 非法 URL | `preventDefault` 各 1 次、`openExternal` 0 次、不抛错；`file://` 仍是应用 origin，放行（既有行为不变） |
| 既有两条 `will-navigate` 用例 | 不动，继续过 |

## 4. 验收结果（2026-12-22 实测，worktree feat/issue-154-markdown-link-open-external @ b420e06 基线）

- `apps/desktop` `vitest run src/main/__tests__/security-guard.test.ts`：6 passed（修前 3 条）。
- `apps/desktop` `vitest run src/main src/renderer/main-window/pages/settings`：15 文件 157 passed。
- `apps/desktop` `vitest run src/renderer/main-window/pages/chat`（回归）：38 文件 446 passed。
- `pnpm run lint`：8/8 tasks successful（0 errors）。
- `apps/desktop` `pnpm run build`：main / preload / renderer 三段均 built。
- 真机点击（issue 验收第 1、4 条「主会话与 worker 侧边页两处均验证生效」）：本任务未起 Electron 真机走查；两处共用一个 `BrowserWindow` 的 webContents 守卫，由 `window-manager.ts:86` 唯一安装点保证，留待维护者验收观察。
