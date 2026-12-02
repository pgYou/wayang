# AGENTS.md

This file provides guidance to AI coding agents when working with code in this repository.

## Project Overview

Wayang is a multi-agent orchestration platform — a CLI tool that coordinates multiple AI workers (LLM agents) to execute tasks concurrently. A **Controller** agent (powered by Vercel AI SDK) interprets user intent, decomposes work into tasks, and dispatches them to **Worker** agents. Workers can be built-in "puppet" agents (LLM-driven with tools) or third-party agents like Claude Code (via `@anthropic-ai/claude-agent-sdk`).

## 版本迭代流程

本节描述人（维护者）参与的发版流程，分三步：版本准备、版本规划、需求开发与合流。

### 版本准备

进入一个新版本时，先做分支与元信息准备：

- 从 main 拉出 `release/x.y.z` 分支并推送远端，例如 `git branch release/0.8.1 main && git push -u origin release/0.8.1`。
- 修改 `package.json` 的 `version` 为新版本号。
- 在 `CHANGELOG.md` 顶部新增该版本的段落，写清版本号与日期。

### 版本规划

- 版本规划先以 draft 形式写进 `CHANGELOG.md` 的新版本段落：包含本次要做的 issue、预期范围与里程碑，作为实施前的记录。
- 实施完成后按真实落地情况校准该段落：补齐条目、移除未做的项、修正描述。`CHANGELOG.md` 最终以实际交付为准，不保留与实施不符的规划文字。

### 需求开发与合流

- 并行需求或改动较大的需求，基于 `release/x.y.z` 拉 `feat/xxx` 分支开发；需要同时推进多个需求时用独立 worktree 隔离工作区（见「工作区布局」）。
- 需求开发完成、跑完门槛后，直接在本地把 feat 分支合入 `release/x.y.z` 并推送，例如 `git checkout release/x.y.z && git merge --no-ff feat/xxx && git push`。
- 合入 release 分支不需要开 PR（feat → release 走本地合并）；PR 只用于需要评审的场景，以及 release 最终合回 main（release → main）。
- 开发前先确定验收标准；实现后跑完门槛（`pnpm run lint`、`pnpm exec vitest run`、`pnpm run build`）再合入 release。
- release 收口：版本号与 `CHANGELOG.md` 按实际交付校准、`pnpm run lint` / `pnpm exec vitest run` / `pnpm run build` 全绿后，开 PR（`release/x.y.z` → `main`）。
- PR 由维护者 review 并合入 main；agent 不得自行合并到 main，也不得在 PR 未合并前打 tag。
- 维护者合入后：切到 main、`git pull` 拉最新，再在 main 上打 tag `vX.Y.Z` 并推送（push tag 即正式发布，见下节）；桌面端再打 `desktop-vX.Y.Z` 并推送（自动构建 dmg 并发布 GitHub Release）。
- 具体发布流程见下方《发布与 tag》。
- 小改动（文档、文案、单文件修补）可直接在 release 分支上提交，不必单开 feat 分支。

### 发布与 tag

tag 必须在 main 分支且已 pull 到最新后创建，不要在 release 分支上打 tag。两个产品靠 tag 前缀分流，各触发各的 workflow（`v*` 与 `desktop-v*` 互不重叠，推哪个 tag 只跑哪一条）：

| tag              | 触发                   | 结果                                                                              |
| ---------------- | ---------------------- | --------------------------------------------------------------------------------- |
| `vX.Y.Z`         | `release.yml`          | 立即正式发布 `@wayang-ai/cli` 到 npm                                                |
| `desktop-vX.Y.Z` | `desktop-release.yml`  | 在 GitHub 的 arm64 macOS runner 上构建 dmg，建 GitHub Release 并挂上 `Wayang-<version>-arm64.dmg` |

npm 发布由 tag 驱动，只有两种入口，语义完全不同：

- push 形如 `v0.9.4` 的 tag：立即正式发布到 npm。没有 dry-run、没有二次确认，推送即生效。
- 手动 workflow_dispatch：`dry_run` 默认 `true`，只执行 `npm publish --dry-run`；要正式发布必须把 `dry_run` 显式设为 `false`。

桌面端的手动 workflow_dispatch 是演练：只构建、把 dmg 作为 workflow artifact 上传，不建 Release。

发布前置条件：tag 名与对应包的 `version` 一致——npm 是 `v` + `apps/cli` 的版本（不一致会在 `Verify tag matches apps/cli package version` 步骤失败），桌面端是 `desktop-v` + `apps/desktop` 的版本（tag 所在的提交还必须在 main 上，workflow 会校验）；CHANGELOG.md 已按实际交付校准（桌面端的 Release 说明直接取自该版本段落，找不到段落就中止）；`pnpm run lint`、`pnpm exec vitest run`、`pnpm run build` 全绿。

改 workflow 的 `run:` 块时，变量展开一律写 `${VAR}`：macOS runner 的 `run:` 用的是系统自带的 bash 3.2，`$VAR` 后面紧跟非 ASCII 字符时它会把该字符的第一个字节并进变量名——展开为空、字符成乱码（1.0.0 桌面端 Release 说明的首行就栽在这里）。验证 `run:` 块要把它抽出来用 `/bin/bash` 真正执行一遍，`bash -n` 查不出这类问题。

### 工作区布局

- 主仓常驻 `release/x.y.z` 分支，不用于直接开发需求；它承担合流与发布收口的角色（正式发布在 main 上打 tag）。
- 需求一律在独立 worktree 的功能分支上开发，worktree 从 release 分支拉出，例如 `git worktree add -b feat/xxx ../wayang-xxx release/x.y.z`；并行需求各占一个 worktree。
- 同一个分支只能被一个工作区检出：`release/x.y.z` 由主仓检出，worktree 只挂 `feat/xxx` 或 `docs/xxx`。
- 需求完成后回到主仓合流：`git merge --no-ff feat/xxx && git push`，不需要 PR。
- 合流后清理：`git worktree remove ../wayang-xxx` 并删除已合入的功能分支，保持 `git worktree list` 只有主仓与在进行中的需求。

### 临时文件与中间产物

- worker 的临时文件与中间产物统一放任务 workspace 内的 `.agents/tmp/`（`.agents/` 已加入 `.gitignore`，整体不提交）。
- 不要用 `/tmp`：它不在 workspace 内，每条命令都会触发跨目录审批。
- 不要用 `~/.wayang/`：0.8.3 起该目录已从敏感列表放行，但它属于运行时数据目录（会话、审计），不是临时区；中间产物不要混进去。
- 仓库根的 `.wayang-desktop/`（desktop `pnpm run dev` 的运行期数据与日志，已 gitignore，含配置里的密钥）同样是运行期数据目录，不是临时区，中间产物不要放进去。
- 需要长期保留的产物放任务 workspace 内的正常路径并纳入版本控制，不要留在 `.agents/`。

### 问题跟踪与 PR 关联

- 开发过程中发现的问题（bug、体验缺陷、设计疑问、待验证的假设）先提交 issue 记录，写清现象、影响、期望行为与验收标准；不要用对话记录或 TODO 注释代替 issue。
- 修复或实现时，PR 正文必须引用对应 issue：修复类用 `Fixes #N`（合并后自动关闭），关联类用 `Refs #N`；并在 PR 描述里说明改动范围与验收结果。
- 一个 PR 可以关联多个 issue，但主 issue 只写一个（放在开头的 Fixes/Refs）。
- 问题解决后回填 issue：结论、关联 PR 链接；确认无需再跟进时再关闭。
- 需求范围与版本的关系：issue 纳入某个版本时，同步写进该版本 CHANGELOG 段落的规划里（见「版本规划」）。
- 直接合入 release 分支时（不走 PR），相应的合入 commit 信息必须引用 issue（`Fixes #N` 或 `Refs #N`），并在合入说明里写清改动范围与验收结果。

## Commands

```bash
pnpm run build          # turbo：按依赖拓扑构建（packages 库产物 → apps/cli 交付物）
pnpm run cli            # 构建（turbo 增量）+ 运行 CLI（本地 .env.local + config.local.json）
pnpm test               # turbo run test（各包 vitest，前置库构建）
pnpm run test:watch     # vitest (watch mode)
pnpm run lint           # check:boundaries + turbo lint + eslint e2e/
```

Run a single test file: `pnpm exec vitest run src/path/to/file.test.ts`

## Architecture

### Runtime Flow

```
CLI (meow) → bootstrap → loadConfig → SessionManager → Supervisor → start
                                                          ├── ControllerLoop (signal-driven event loop)
                                                          ├── TaskExecuteEngine (task + worker lifecycle)
                                                          └── renderInkUI (React/Ink TUI)
```

### Core Components (`src/services/`)

- **Supervisor** — assembles all services and manages top-level lifecycle (restore, start, shutdown). No business logic — delegates to engine and controller agent.
- **TaskExecuteEngine** — unified task + worker lifecycle manager. Handles: task state machine (pending → running → completed/failed), scheduling (direct calls, not hooks), worker creation/tracking/abort, and active worker state for TUI. Depends on SignalQueue (one-way: emits signals).
- **ControllerAgent** — LLM agent that processes signals (user input, worker completions/failures/progress), decides actions via tools (add_task, cancel_task, etc.), and streams responses. Creates its own ControllerAgentState internally. Uses Vercel AI SDK `streamText`.
- **WorkerAgent** ("puppet") — built-in LLM worker that executes a single task with tools (bash, read_file, write_file, done, fail). Uses `collectLoop` (non-streaming).
- **ClaudeCodeWorker** — third-party worker delegating to Claude Code via `@anthropic-ai/claude-agent-sdk`. Independent implementation (not extending BaseAgent).
- **SignalQueue** — message bus between workers and controller. Controller loop blocks on `waitForSignal()`, processes batch of unread signals each iteration.

### Signal-Driven Controller Loop

The controller does NOT poll. `mainControllerLoop` calls `signalQueue.waitForSignal()` which resolves when new signals arrive (user input, worker events). Signals are dequeued in batch and fed to `ControllerAgent.run()`.

### State System (`src/infra/state/`)

- **BaseWayangState** — observable state tree using lodash `get/set` with path-based subscriptions. Changes auto-persist and notify subscribers.
- Persistence helpers: `JsonFilePersistence` (full overwrite) and `JsonlFilePersistence` (append-only, used for conversation logs).
- **ControllerAgentState** / **WorkerState** — concrete state classes with conversation, runtimeState, and dynamicState sections.

### TUI (`src/tui/`)

Built with React + Ink (terminal UI). Key structure:
- `App` → `SupervisorProvider` → `RouteProvider` → pages (controller-page, worker-detail-page)
- State bridge: `use-wayang-state` hook subscribes to `BaseWayangState` paths and triggers React re-renders.

### Tools (`src/services/tools/`)

Two tool sets created via dependency injection:
- **Controller tools**: add_task, list_tasks, cancel_task, get_task_detail, read_worker_conversation, get_worker_status, update_task, query_signals, skip_reply, chat_worker, respond_permission, respond_inquiry, dispose_worker, read_notebook, update_notebook, search_files, ask_user_question, use_skill
- **Worker tools**: bash, read_file, write_file, edit_file, search_files, search_content, web_search, list_tasks, update_progress, done, fail, use_skill

The controller reads worker transcripts through `<sessionDir>/workers/<workerId>/conversation.jsonl`
(`src/services/worker-transcript.ts`), so a worker stays inspectable after it finished or was cancelled.
Conversation output is always paginated with explicit truncation markers (limit / offset / maxChars / full).

### Path Alias

`@/` maps to `src/` (configured in tsconfig.json paths and vitest alias). Use `@/` imports throughout source code.

## Configuration

Environment variables: `WAYANG_LLM_API_KEY`, `WAYANG_ENDPOINT`, `WAYANG_MODEL` (see `.env.example`).

Config file (`~/.wayang.config.json` or `--config`): defines providers (connection info only), named `models` entries, the `controller.model` / `worker.model` bindings, maxConcurrency, and third-party worker definitions (e.g. claude-code with capabilities, emoji, maxTurns). See `docs/guides/configuration.md`.

**Config spelling — core is canonical-only.** `WayangConfig` (protocol) models the current shape only. Pre-#88 spellings are translated ONCE at each host's config entry by protocol `normalizeConfig` (the CLI's `loadConfig`; the desktop's CLI-config import) — never inside core. Core's intake (`serverMain` → `validateCanonicalConfig`) refuses a config that still carries a deprecated key or fails validation, and core never reads `process.env` for its config (the `WAYANG_*` model fallback is materialized by the CLI entry as a real provider + `models` entry). Do not add compat branches to core; extend `normalizeConfig` instead.

## Key Patterns

- **Dependency injection over imports**: tools, spawn functions, and service dependencies are injected via constructor params or setter methods.
- **SystemContext as shared infrastructure**: `SystemContext` carries logger, config, hooks, sessionDir, etc. All domain objects receive `ctx` in their constructor — never pass individual properties like `ctx.logger` or `ctx.sessionDir` separately.
- **State subscriptions for UI reactivity**: TUI components subscribe to specific state paths; state changes trigger React re-renders through the `use-wayang-state` hook.
- **Hooks are for non-core side effects only**: `LifecycleHooks` is for optional, peripheral concerns (e.g. metrics, debugging, UI notifications) — things you could remove without breaking the main flow. **Core logic flow (task scheduling, worker lifecycle, signal processing) must use direct method calls, not hooks.** If removing a hook listener would break the system, that logic does not belong in hooks.
- **Session persistence**: sessions are stored under `~/.wayang/` with JSONL conversation logs for crash recovery and resume (`--resume`).
- **Context compaction**: ControllerAgent uses LLM-based summarization when context window fills up, with fallback to half-truncation.

## 文件规模

单体文件过长不只是可读性问题：worker（尤其第三方 agent）读取整篇时会超时或卡死，改造时改动面难以评估，review 也难。以下为标准：

- **TS/TSX 源文件**：硬上限 500 行，建议 ≤300 行。超过 500 行必须在重构 issue 中登记并排期拆分。
- **测试文件**：建议 ≤800 行，超过按模块拆：一个 `describe` 一个文件，共享夹具抽到独立 fixture 文件。
- **文档**：硬上限 500 行，建议 ≤300 行。设计文档按「索引 + 分册」拆：索引页写目标、范围与分册目录，分册各管一个主题（协议、providers、实施计划等）。
- **例外**：自动生成的文件（若存在）在文件头注释里注明豁免与生成来源，不受上述上限约束。

自查：

```bash
find src -name "*.ts" -o -name "*.tsx" | grep -v __tests__ | xargs wc -l | sort -rn | head -20
find src -path "*__tests__*" \( -name "*.ts" -o -name "*.tsx" \) | xargs wc -l | sort -rn | head -10
find docs -name "*.md" | xargs wc -l | sort -rn | head -10
```

拆分遵循纯搬移原则：只移动与调整 import，不改行为；原路径 re-export 保持公开导出面兼容；一个文件一个提交，便于回滚与 review。

## Before Implementing, Confirm the Approach

- **Stop and describe your planned approach in 2-3 sentences before making significant changes**, especially to core architecture, state management, or agent patterns.
- If the user has already explained the architecture, **restate your understanding** before coding to confirm alignment.
- **Do not assume fixed phase counts or agent-specific patterns** unless the user explicitly states them. Ask first.
- If the user interrupts or rejects your approach, **stop immediately, ask for clarification, and restart** — do not iterate on the same wrong direction.
- **Before designing custom machinery around a library, survey its existing capability surface.** Read the installed package's `.d.ts` and, when semantics matter, the bundled implementation under `node_modules/<pkg>/dist` — they are the source of truth, not memory. A restructure or hand-rolled loop is only justified after confirming no built-in hook or option covers the need (e.g. AI SDK `prepareStep` for per-step message injection replaces a custom step loop; claude-agent-sdk's `createSdkMcpServer` for custom worker tools replaces `canUseTool` interception of virtual tool names).

## Testing Conventions

- **Run the full test suite after modifying core modules** (state management, controllers, workers, agent loop).
- **Mock state should be self-contained** — do not rely on shared mutable mock state between tests.
- **Avoid same-second assumptions** in test IDs or timestamps — use unique prefixes or UUIDs.
- **When writing tests for async/streaming behavior**, account for timing variability and signal type correctness.
- **After fixing bugs discovered during testing, re-run the suite** to confirm no regressions.