# AGENTS.md

This file provides guidance to AI coding agents when working with code in this repository.

## Project Overview

Wayang is a multi-agent orchestration platform — a CLI tool that coordinates multiple AI workers (LLM agents) to execute tasks concurrently. A **Controller** agent (powered by Vercel AI SDK) interprets user intent, decomposes work into tasks, and dispatches them to **Worker** agents. Workers can be built-in "puppet" agents (LLM-driven with tools) or third-party agents like Claude Code (via `@anthropic-ai/claude-agent-sdk`).

## 版本迭代流程

本节描述人（维护者）参与的发版流程，分三步：版本准备、版本规划、需求开发与合流。发版按产品拆线、版本按组解耦：

- 两条 release 线各自从 main 切、各自收口（PR → main）、各自打 tag：`release/cli/x.y.z` 管 CLI（`apps/cli` + `packages/core` + `packages/protocol` + `packages/shared`），`release/desktop/x.y.z` 管桌面端（`apps/desktop`）。
- 三组版本序列各自独立：`apps/desktop`、`apps/cli`、`packages/core` + `packages/protocol` + `packages/shared`（core、protocol 与 shared 同组、同步升降）。发版只看实际 diff：相对上一个对应 tag 没有变更的组不 bump、不占版本号、不发。
- CHANGELOG 放各自子包内：桌面端记在 `apps/desktop/CHANGELOG.md`（自 1.0.1 起），CLI 记在 `apps/cli/CHANGELOG.md`（含 ≤1.0.0 的合并历史）；根目录 `CHANGELOG.md` 只是拆分指引。

| 产品 | release 线              | 版本组                                                              | tag              | 发布物                                                                      | CHANGELOG                   |
| ---- | ----------------------- | ------------------------------------------------------------------- | ---------------- | --------------------------------------------------------------------------- | --------------------------- |
| CLI  | `release/cli/x.y.z`     | `apps/cli`、`packages/core`、`packages/protocol`、`packages/shared` | `vX.Y.Z`         | `@wayang-ai/cli` 发 npm（core / protocol / shared 内联进 bundle，不单独发） | `apps/cli/CHANGELOG.md`     |
| 桌面 | `release/desktop/x.y.z` | `apps/desktop`                                                      | `desktop-vX.Y.Z` | dmg → GitHub Release                                                        | `apps/desktop/CHANGELOG.md` |

### 版本准备

版本准备从实际 diff 出发，先定这一轮谁发版、bump 谁，再动分支与元信息：

1. 以 main 为基线找上一个对应 tag（CLI 看最新的 `v*`，桌面看最新的 `desktop-v*`），按组看 diff：
   - `git diff --name-only <上一个 v* tag> origin/main -- apps/cli packages/core packages/protocol packages/shared`
   - `git diff --name-only <上一个 desktop-v* tag> origin/main -- apps/desktop`
2. 按组决定：有变更的组 bump 对应 `package.json` 的 `version`；无变更的组不动——不占版本号、不发。三组都没变就不发版。典型形态：
   - 只改了桌面端：只 bump `apps/desktop`，走桌面线，只打 `desktop-v*`。
   - 改了 `apps/cli`、`packages/core`、`packages/protocol` 或 `packages/shared`：bump `apps/cli` 与有变更的 core / protocol / shared（三者同步），走 CLI 线，只打 `v*`；桌面端不动。
   - 两个产品都有变更：两条线各走各的，版本号互不绑定（可以相同也可以不同）。
3. 从 main 拉对应产品的 release 线并推送远端，例如 `git branch release/cli/1.0.1 main && git push -u origin release/cli/1.0.1`。
4. 在该产品子包的 CHANGELOG 顶部（桌面 `apps/desktop/CHANGELOG.md`，CLI `apps/cli/CHANGELOG.md`）新增该版本的段落，写清版本号与日期。

### 版本规划

- 版本范围从 issue 列表出发：规划开始时先通读当前 open issue 列表（`gh issue list`），结合上一版收口情况与遗留事项，向维护者给出建议纳入本版的范围清单（可包含未建 issue 的工作项，以条目形式列出）并说明取舍理由。范围未经维护者确认，不进入方案撰写。
- 方案按 issue 撰写（方案文档放 `docs/develop/<产品>-vX.Y.Z/`，桌面即 `docs/develop/desktop-vX.Y.Z/`，每个 issue 一份），完成后交维护者 review。方案未经维护者确认，不得开始编码实施。
- 范围与方案确认后，以 draft 形式把规划写进对应产品 CHANGELOG 文件的新版本段落：包含本次要做的 issue、预期范围与里程碑，作为实施前的记录。
- CHANGELOG 规划草稿在引言段之后放**进度总表**：一行一个事项，列为 事项 / 方案文档 / Issue / 状态；状态词固定五种（已合入 release（PR #n）· PR 待合（#n）· 实施中 · 方案Review 待复核 · 方案draft 待批注），待推进在前、已合入在后。**任何状态变化先改总表再改条目标记**；总表与条目末尾的〔进展〕标记同为规划期元数据，收口时一并移除。
- 实施完成后按真实落地情况校准该段落：补齐条目、移除未做的项、修正描述。CHANGELOG 最终以实际交付为准，不保留与实施不符的规划文字。
- 桌面线只写 `apps/desktop/CHANGELOG.md`，CLI 线只写 `apps/cli/CHANGELOG.md`；一个 `## vX.Y.Z (日期)` 段落对应一个 tag，发版 workflow 直接取该段落（缺失即失败）。
- CHANGELOG 版本段落内的条目按「问题修复 / 体验优化 / 功能迭代」三类分小节组织，顺序固定为问题修复 → 体验优化 → 功能迭代，桌面与 CLI 同规则：修复错误行为的归「问题修复」，不改行为的显示 / 交互 / 手感改进归「体验优化」，新增能力归「功能迭代」；边界模糊的条目按主语义归类。
- 段落内若还有产品 / 模块级小节（如桌面端的「桌面端」），三类小节置于其下；小节层级不影响发版取段——`scripts/changelog-section.mjs` 只认 `## vX.Y.Z` 版本级标题。
- 版本规划定稿后，立即从 release 线向 main 开一个 PR（初稿用 Draft），不等开发完成：
  - 本版所有纳入的 issue 用 `Fixes #N` 关联到这一个 PR（多个 issue 逐行写），维护者直接下达、没有 issue 的需求以条目形式注明；issue 的实现仍走 feat 分支本地合入 release 线，不另开 per-issue PR。
  - GitHub 只在 PR 合入默认分支（main）时才自动关闭关联 issue，合入 release 线只建立关联、不关闭；收口即合并这一个 PR 到 main，本版 issue 随之统一自动关闭。
  - 不得出现「修复已合入但无 PR 关联 issue」的状态；补历史关联时用 `gh issue comment` 或编辑该 PR 正文回填 `Fixes` 引用。
- 维护者直接下达、无需单独跟踪讨论的需求，可以不建 GitHub issue，直接进入版本规划：记入 CHANGELOG 规划段（条目不带 (#N) 引用），按「调研 → 方案 → 讨论 → 实施」推进；在这个版本 PR 的正文里以条目形式注明，不写 `Fixes` 引用。已建 issue 的工作项仍按上一条约定关联。

### 需求开发与合流

- feat 分支从对应产品的 release 线切：桌面 UI → `release/desktop/x.y.z`；控制器 / CLI / 核心库 → `release/cli/x.y.z`。需要同时推进多个需求时用独立 worktree 隔离工作区（见「工作区布局」）。
- 跨产品变更（一个需求同时改桌面与 CLI / 核心），还是遵守 feat -> release -> main 的代码合流路线。比如迭代 desktop 时 需要修改core，不可避免的影响、改动。整体改动依然随 release/desktop/xxx 合流。但是不 release分支合入main后，不发cli版本。
- 需求开发完成、跑完门槛后，直接在本地把 feat 分支合入对应产品的 release 线并推送，例如 `git checkout release/cli/1.0.1 && git merge --no-ff feat/xxx && git push`。
- 合入 release 线。风险较小的feat改动走本地合并，不开 feat → release 的 PR（issue 关联与进度跟踪统一放在版本规划时开好的那一个 release → main PR 上，见「版本规划」）；大需求、需要评审的场景 （改动大的feat -> release，不确定可以询问user意见）以及 release 线最终合回 main（release → main）才走 PR 合并。
- 开发前先确定验收标准；实现后跑完门槛（`pnpm run lint`、`pnpm exec vitest run`、`pnpm run build`）再合入 release。
- release 收口：按「版本准备」对一次 diff，只给有变更的组保留 bump（最终没变更的组撤回）；版本号与对应 CHANGELOG 段落按实际交付校准、门槛全绿后，把版本规划时开好的那一个 PR（`release/cli/x.y.z` → `main` 或 `release/desktop/x.y.z` → `main`）更新到位并取消 Draft，交维护者 review。
- 不要过度验证，小改动不跑全量验证。多轮改动 每一轮只跑局部必要验证（或者完全不用验证，比如改文案、注释等），全改完一起跑大范围验证。
- PR 由维护者 review 并合入 main；agent 不得自行合并到 main，也不得在 PR 未合并前打 tag。
- 维护者合入后：切到 main、`git pull` 拉最新，只给本次有变更的产品打 tag——CLI 线打 `vX.Y.Z`，桌面线打 `desktop-vX.Y.Z`（push tag 即正式发布，见下节）。
- 小改动（文档、文案、单文件修补）可直接在 release 分支上提交，不必单开 feat 分支。

### Hotfix

- 线上问题按产品修：从出问题的那个 tag 切 fix 分支——CLI 从 `vX.Y.Z`、桌面从 `desktop-vX.Y.Z` 切 `fix/xxx`，不要从已经往前走的 release 线切。
- 修完 bump 对应包的 patch 版本、在该产品的 CHANGELOG 追加段落，门槛全绿后开 PR 回 main（`fix/xxx` → `main`），维护者合入后在 main 打 tag 发布。
- 合入 main 后，把 fix 提交 cherry-pick 回该产品当前活跃的 release 线（`git checkout release/cli/x.y.z && git cherry-pick <sha>`），避免下一次发版把修复丢掉；没有活跃的 release 线就跳过。

### 发布与 tag

tag 必须在 main 分支且已 pull 到最新后创建，不要在 release 分支上打 tag。两个产品靠 tag 前缀分流，各触发各的 workflow（`v*` 与 `desktop-v*` 互不重叠，推哪个 tag 只跑哪一条）：

| tag              | 触发                  | 结果                                                                                              |
| ---------------- | --------------------- | ------------------------------------------------------------------------------------------------- |
| `vX.Y.Z`         | `release.yml`         | 立即正式发布 `@wayang-ai/cli` 到 npm（core / protocol 内联在包里，不单独发）                      |
| `desktop-vX.Y.Z` | `desktop-release.yml` | 在 GitHub 的 arm64 macOS runner 上构建 dmg，建 GitHub Release 并挂上 `Wayang-<version>-arm64.dmg` |

只给本次有变更的产品打 tag：桌面线收口只推 `desktop-v*`，CLI 线收口只推 `v*`。两条线的版本号互不绑定，各自独立发版。

npm 发布由 tag 驱动，只有两种入口，语义完全不同：

- push 形如 `v1.0.1` 的 tag：立即正式发布到 npm。没有 dry-run、没有二次确认，推送即生效。
- 手动 workflow_dispatch：`dry_run` 默认 `true`，只执行 `npm publish --dry-run`；要正式发布必须把 `dry_run` 显式设为 `false`。

桌面端的手动 workflow_dispatch 是演练：只构建、把 dmg 作为 workflow artifact 上传，不建 Release。

发布前置条件：

- tag 名与对应包的 `version` 一致：npm 是 `v` + `apps/cli` 的版本（不一致会在 `Verify tag matches apps/cli package version` 步骤失败），桌面端是 `desktop-v` + `apps/desktop` 的版本（tag 所在的提交还必须在 main 上，workflow 会校验）。
- 空变更防护：`v*` tag 相对上一个 `v*` tag 在 `apps/cli`、`packages/core`、`packages/protocol`、`packages/shared` 下没有任何 diff，`release.yml` 失败；`desktop-v*` tag 相对上一个 `desktop-v*` tag 在 `apps/desktop` 下没有任何 diff，`desktop-release.yml` 失败。没变更就别打 tag（见「版本准备」）。
- CHANGELOG 已按实际交付校准：`release.yml` 要求 `apps/cli/CHANGELOG.md` 有该版本的段落；桌面端的 Release 说明直接取自 `apps/desktop/CHANGELOG.md` 的该版本段落，找不到就中止。
- `pnpm run lint`、`pnpm exec vitest run`、`pnpm run build` 全绿。

改 workflow 的 `run:` 块时，变量展开一律写 `${VAR}`：macOS runner 的 `run:` 用的是系统自带的 bash 3.2，`$VAR` 后面紧跟非 ASCII 字符时它会把该字符的第一个字节并进变量名——展开为空、字符成乱码（1.0.0 桌面端 Release 说明的首行就栽在这里）。验证 `run:` 块要把它抽出来用 `/bin/bash` 真正执行一遍，`bash -n` 查不出这类问题。

### 工作区布局

- 主仓常驻当前活跃产品的 release 线（`release/cli/x.y.z` 或 `release/desktop/x.y.z`），不用于直接开发需求；它承担合流与发布收口的角色（正式发布在 main 上打 tag）。两条线同时活跃时，另一条线用独立 worktree 检出，例如 `git worktree add ../wayang-release-desktop release/desktop/x.y.z`。
- 需求一律在独立 worktree 的功能分支上开发，worktree 从对应产品的 release 线拉出，例如 `git worktree add -b feat/xxx ../wayang-xxx release/desktop/x.y.z`；并行需求各占一个 worktree。
- 同一个分支只能被一个工作区检出：release 线由主仓（或挂它的那个 worktree）检出，需求 worktree 只挂 `feat/xxx` 或 `docs/xxx`。
- 需求完成后回到检出该 release 线的工作区合流：`git merge --no-ff feat/xxx && git push`；issue 关联由版本规划时开好的那一个 release → main PR 承担，不需要为合流额外开 PR。
- 合流后清理：`git worktree remove ../wayang-xxx` 并删除已合入的功能分支，保持 `git worktree list` 只有主仓与在进行中的需求。
- **feat worktree 与任务 workspace（权限坑）**：实施类任务若使用 feat worktree（`git worktree add` 建在主仓旁的兄弟目录），派工时 add_task 的 `workspace` 应直接指向该 worktree（先建目录再派），或显式传 `allowedDirs: [worktree路径]`。原因：任务的默认 workspace 是主仓，worktree 是其兄弟目录，`task-workspace` 规则的严格包含判断不命中，worker 的每次文件编辑都会逐个升级到权限询问。`add_task` 的 workspace/allowedDirs 与用户配置的 `permission.globalAllowedDirs` 是彼此独立的入参，不会互相合并；要让 `~/src/wayang` 下目录静默放行，全局做法是在设置里配置 `permission.globalAllowedDirs`（权限 → 共享访问目录）。已派发任务的 scope 固定，改派工参数需重新 add_task。

### 临时文件与中间产物

- worker 的临时文件与中间产物统一放任务 workspace 内的 `.agents/tmp/`（`.agents/` 已加入 `.gitignore`，整体不提交）。
- 不要用 `/tmp`：它不在 workspace 内，每条命令都会触发跨目录审批。
- 不要用 `~/.wayang/`：0.8.3 起该目录已从敏感列表放行，但它属于运行时数据目录（会话、审计），不是临时区；中间产物不要混进去。
- 仓库根的 `.wayang-desktop/`（desktop `pnpm run dev` 的运行期数据与日志，已 gitignore，含配置里的密钥）同样是运行期数据目录，不是临时区，中间产物不要放进去。
- 需要长期保留的产物放任务 workspace 内的正常路径并纳入版本控制，不要留在 `.agents/`。

### 问题跟踪与 PR 关联

- 开发过程中发现的问题（bug、体验缺陷、设计疑问、待验证的假设）先提交 issue 记录，写清现象、影响、期望行为与验收标准；不要用对话记录或 TODO 注释代替 issue。
- 修复或实现时，PR 正文必须引用对应 issue：修复类用 `Fixes #N`（合入默认分支 main 后自动关闭），关联类用 `Refs #N`；并在 PR 描述里说明改动范围与验收结果。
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

## 测试强度

desktop-v1.2.0 发版 CI 的 `pnpm test` 被一条 30s 用例（真实计时器 + 真实 HTTP）拖到超时、runner 跑崩，发版中断。单测的职责是快速、确定性地给反馈，不是压 runner。以下为纪律：

- **单测默认确定性**：用 fake timers / 事件驱动等待；禁止真实 `sleep`、真实计时轮询（如 `wait(…, 30_000)`）、真实网络与起服务；文件系统只用 `mkdtemp` + 用例内清理。
- **真实进程 / 真实 HTTP / 真实计时器的集成测试走 e2e 车道**：`e2e/**/*.test.ts` + `e2e.config.ts`（testTimeout 90s / hookTimeout 30s），`pnpm run test:e2e`（先 build、against dist，CI 单独 step），不进默认 `pnpm test`。
- **单条用例超时上限 10s**（vitest 当前默认 testTimeout 5s / hookTimeout 10s，各包 `vitest.config.ts` 均未覆盖）；不得靠调大超时掩盖慢——用例慢先改设计，存量 >10s 的显式放宽只减不增。
- **整套 `pnpm test` 时长目标**：packages 全部 ≤ 3 分钟 runner 时间。这是目标不是硬卡：超了先定位慢用例，不加 CI timeout。
- **并发度**：vitest worker 维持默认（按 CPU 数、`fileParallelism` 开），不在包内再调高；runner 吃不消时优先给慢包设 `maxWorkers`（建议 ≤4），不动超时。
- **新增测试若突破以上任一条**：PR 描述必须写明原因与已尝试的替代方案，按「Before Implementing, Confirm the Approach」先问再合。
- **放宽处注释写明原因即可**（如「真实子进程 e2e」），不写「见 PR 正文」。
