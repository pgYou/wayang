# server-spawn-e2e 测试修复方案（desktop v1.1.1）

- 来源：调查报告 `.agents/tmp/report-server-spawn-e2e.md`（release/desktop/1.1.1 @ 9f86136，只读调查），本文把其「根因 + 修复建议」正式化为可执行方案。
- 范围：仅 `packages/core/src/server/__tests__/server-spawn-e2e.test.ts`（测试文件），不动产品代码、版本号、tag、CHANGELOG。
- 维护者已批准。

---

## 1. 根因

`server-spawn-e2e.test.ts` 的「controller reply reaches the client over stdio」用例在仓库根稳定失败（15s 超时），不是环境问题：

| 事实 | 证据 |
| --- | --- |
| #124 起 `STATE_EVENT.data` 已是 delta 对象 `ListChange { appended / pending / committed }`（三者只出现其一） | `packages/protocol/src/types/conversation.ts:500-510`；`git log -S"appended"` 命中 468b661 / 65db766 / feba297（Refs #124） |
| 被测子进程正常完成回合：fake provider 收到 1 次 controller 请求，`LLM call done`，客户端收到 `appended`（user）→ `pending`（assistant）→ `committed`（assistant，content `"ok."`）三条 `state.event` | 报告 §3 子进程 `wayang.log` 与通知记录 |
| 测试仍按旧「对话快照数组」断言：`Array.isArray(params.data)` 恒假 → `waitFor` 谓词恒假 → 15s 后必超时 | `server-spawn-e2e.test.ts:155-159` |
| CI 绿是因为从未执行：`CLI_PATH` 相对 `process.cwd()`，turbo 以 `packages/core` 为 cwd → `HAS_BUILD=false` → `describe.skipIf` 整套 skip；且 CI 的 Unit tests 先于 Build | `test.ts:29-30,133`；`.github/workflows/ci.yml:38-42`；根 `package.json:19` `turbo run test` |
| 同目录其他测试早已按新形状断言 | `wayang-server-list.test.ts:327-338` |

## 2. 三个方向

### ① 断言改认 delta 形状（必须）

`test.ts:148-159`：收集 `ListChange[]`，等待「`committed.type === 'assistant'` 且 `message.content === 'ok.'`」出现。类型来自 `@wayang-ai/protocol` 的 `ListChange`，与 `wayang-server.test.ts:11,154` 的用法一致。

报告中的「待验证」项——修断言后 `SHUTDOWN → exit 0` 是否通过——以实际运行结果回答（见 §4）。

### ② CLI_PATH 改为相对测试文件解析（必须）

`test.ts:29`：`process.cwd()` → `dirname(fileURLToPath(import.meta.url))` 向上四级到仓库根，再拼 `apps/cli/dist/cli.js`。这样无论从仓库根（根 `vitest.config.ts` projects）还是 `packages/core`（turbo 包目录 cwd）运行，都指向同一份 build 产物，消除 `HAS_BUILD` 的 cwd 误判。

`describe.skipIf(!HAS_BUILD)` 的 skip 语义**保留**：CI 的 Unit tests 先于 Build，此时 `dist/cli.js` 确实不存在，仍 skip，不把 CI 弄红。路径解析约定沿用 `src/__tests__/cwd-ban.test.ts:17-19`。

### ③ spawn env 收敛（防宿主环境渗入）

`test.ts:88,194`：两处 `env: { ...process.env }` 改为经 `childEnv()` 过滤。

实现方式与报告建议的「最小白名单（PATH/HOME/TMPDIR/LANG）」有偏差，采用 **denylist**：剔除 `WAYANG_*`、`ANTHROPIC_*`、`OPENAI_*` 与 proxy 变量（`HTTP_PROXY / HTTPS_PROXY / ALL_PROXY / NO_PROXY`，大小写各一），其余（PATH/HOME/TMPDIR/LANG/NODE_* 等）原样保留。理由：

- 白名单容易漏掉子进程真正需要的变量（Node 查找、locale、临时目录等），一旦漏掉表现为难排查的启动失败；denylist 只拿掉已知的「会改变被测行为」的变量，风险面小。
- 被测 CLI 的 `config-loader` 只读 `WAYANG_LLM_API_KEY / WAYANG_ENDPOINT / WAYANG_MODEL / WAYANG_TAVILY_API_KEY`（`apps/cli/src/config-loader.ts:26,33,274-280`），`WAYANG_CONFIG_OBJECT` 只被 `server-entry.js` 读取；用 `WAYANG_` 前缀整段剔除可覆盖现状与近未来（如改 spawn 目标为 `server-entry.js`）。
- fake provider 在 127.0.0.1，proxy 变量渗入可能导致子进程走代理；一并剔除。

## 3. 验收标准

1. `packages/core` 下复跑 server-spawn-e2e 全套件 **5/5 过**（硬标准；修前为 5 skipped）。
2. 仓库根 `pnpm exec vitest run` 首次全绿（2863 过 / 0 失败）。
3. `apps/desktop` 抽跑 chat 相关测试不受影响。
4. `pnpm run lint` 过。
5. 不动产品代码、版本号、tag；CHANGELOG 不加条目（测试修复非桌面产品变更）。

## 4. 待验证项的回答（2026-12-22 实测）

- 报告「待验证」：修断言后 `SHUTDOWN → exit 0` 是否过——**过**。`packages/core` 下 `vitest run src/server/__tests__/server-spawn-e2e.test.ts`：5 passed (5)，其中首个用例断言 `result.signal === null && result.code === 0`；从仓库根跑同样 5 passed (5)。此前从 `packages/core` 跑为 5 skipped。
- 仓库根 `pnpm exec vitest run`：2863 passed / 0 failed / 7 skipped（164 文件）。注：机器负载 20–40 期间曾出现单次全量各有 1 个与本改动无关的时序用例超时（`run-process.test.ts`、`permission-bridge.test.ts`，每次不同、单独复跑均过），负载回落后全绿。
- `apps/desktop` 抽跑 chat 相关 9 个文件：113 passed。
- `pnpm run lint`：0 errors（5 个 warnings 均为既有文件，不在本次改动内）。
