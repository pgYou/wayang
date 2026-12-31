# 工程结构与技术规范

## Project Overview

Wayang is a multi-agent orchestration platform — a CLI tool that coordinates multiple AI workers (LLM agents) to execute tasks concurrently. A **Controller** agent (powered by Vercel AI SDK) interprets user intent, decomposes work into tasks, and dispatches them to **Worker** agents. Workers can be built-in "puppet" agents (LLM-driven with tools) or third-party agents like Claude Code (via `@anthropic-ai/claude-agent-sdk`).

## 包边界

`packages/core` 实现服务端、会话和 Agent 生命周期；`packages/protocol` 定义跨端通信和类型；`packages/shared` 放客户端共用逻辑。CLI 和桌面端分别位于 `apps/cli`、`apps/desktop`。桌面 renderer 通过 preload 暴露的客户端接口读写业务状态，业务操作通过 server 接口执行。更改通信契约时一起核对服务端与客户端。桌面端另读[包级规范](../../../apps/desktop/AGENTS.md)，依赖边界由[仓库检查脚本](../../../scripts/check-boundaries.mjs)验证。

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
- Persistence objects (issue #124): every piece of persisted data is a property of the plain object `ctx.persistence` (`PersistenceManager`), named after its business meaning — `controllerConversation`, `controllerRuntime`, `tasks`, `workers[<id>].conversation`, … Two interfaces by shape: `AppendOnlyList` (append-only, paged by cursor, one pending entry) and `MutableObject` (whole-value replace). Only `FilePersistenceManager` creates the file implementations (`JsonlAppendOnlyList` / `JsonMutableObject`); state classes declare which top-level field persists to which object and never know file paths. Persistence objects live as long as the session, state only as long as its agent.
- **ControllerAgentState** / **WorkerState** — concrete state classes with conversation, runtimeState, and dynamicState sections.

### TUI (`src/tui/`)

Built with React + Ink (terminal UI). Key structure:

- `App` → `SupervisorProvider` → `RouteProvider` → pages (controller-page, worker-detail-page)
- State bridge: `use-wayang-state` hook subscribes to `BaseWayangState` paths and triggers React re-renders.

### Tools (`src/services/tools/`)

Two tool sets created via dependency injection:

- **Controller tools**: add_task, list_tasks, cancel_task, get_task_detail, read_worker_conversation, get_worker_status, update_task, query_signals, skip_reply, chat_worker, respond_permission, respond_inquiry, dispose_worker, read_notebook, update_notebook, search_files, ask_user_question, use_skill
- **Worker tools**: bash, read_file, write_file, edit_file, search_files, search_content, web_search, list_tasks, update_progress, done, fail, use_skill

The controller reads a worker's conversation through that worker's own conversation list — the engine
resolves it (`resolveWorkerConversation(workerId)`), and it outlives the worker, so a worker stays
inspectable after it finished or was cancelled. `src/services/worker-transcript.ts` holds the
formatting helpers those tools render with.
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
- **Session persistence**: sessions are stored under `~/.wayang/` with JSONL conversation logs for crash recovery and resume (`--resume`). A conversation is one `AppendOnlyList` per agent that outlives the agent: clients read it by cursor (`list_read`) and subscribe to its changes through the agent's state (`STATE_EVENT` carries deltas — appended / pending / committed — never the whole array).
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
