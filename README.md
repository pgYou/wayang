<div align="center">

<img src="assets/wayang-logo.png" alt="Wayang" width="500">

### Welcome to play with Wayang

Orchestrate multiple AI agents with natural language — plan, dispatch, and coordinate in parallel.

[![npm](https://img.shields.io/npm/v/@wayang-ai/cli)](https://www.npmjs.com/package/@wayang-ai/cli) [![GitHub Release](https://img.shields.io/github/v/release/pgYou/wayang)](https://github.com/pgYou/wayang/releases) [![License: MIT](https://img.shields.io/badge/license-MIT-green)](LICENSE)

[中文文档](docs/README.zh-CN.md) · [Changelog](CHANGELOG.md) · [Configuration guide](docs/guides/configuration.md)

</div>

---

## Why Wayang

Complex AI workflows need more than a single chat. Wayang puts an intelligent **Controller** in charge: it understands your intent, decomposes the work into tasks, dispatches them to parallel **Workers**, and synthesizes the results — all through natural conversation.

|                | Capability                                                                              |
| -------------- | --------------------------------------------------------------------------------------- |
| **Plan**       | Decompose complex requests into parallelizable sub-tasks                                |
| **Dispatch**   | Assign Workers, control concurrency, queue what does not fit                             |
| **Coordinate** | Aggregate results, keep context coherent, react to progress, questions and failures     |
| **Respond**    | Keep talking to the Controller while Workers run — messages queue and are answered in turn |

**Core principle:** _the LLM handles intelligence (understanding, judgment, response); code handles mechanics (scheduling, queuing, state management)._

## Two ways to run it

- **CLI** — `wayang` in your terminal: an Ink / React TUI that is a thin client of the headless server. Installed from npm.
- **Desktop app** — a native macOS app (Electron + React) on the same server and protocol: chat with the Controller, watch Workers in a card panel and a side page, read each Worker's conversation, edit the config in a settings page. Download it from [GitHub Releases](https://github.com/pgYou/wayang/releases/latest) (Apple Silicon macOS), or run it from source.

## Features

**Orchestration**

- Full task lifecycle — create → execute → progress → complete / fail — with cancellable tasks and a configurable concurrency limit
- Non-blocking interaction: keep talking while tasks run; messages sent while the Controller is busy are queued and shown in the timeline
- Workers report progress; the Controller can read any Worker's conversation and message a Worker while it runs
- The Controller can ask _you_ — several questions at once, each skippable — instead of guessing

**Workers**

- Built-in **puppet** Workers: LLM-driven, with bash / file / search tools and an explicit `done` / `fail` contract
- **Claude Code** as a Worker, through the Claude Agent SDK
- Any **ACP** agent CLI as a Worker (generic `acp` type; `codebuddy` and `opencode` ship with defaults)
- Every task can declare its own workspace, so one Controller dispatches into several projects at once

**Safety**

- A permission gate decides every file and bash access: inside the task workspace is allowed, sensitive directories ask or deny, bash commands are classified before they run
- Task-level approval memory: approve a read once per task, not once per call
- An audit log records every permission decision — what was decided, never file contents

**Sessions**

- Crash-recoverable sessions; `wayang --resume` picks up where you left off
- Headless server + JSON-RPC: the TUI and the desktop app are thin clients of the same server
- Automatic context compaction for the Controller and for puppet Workers

**Extensibility**

- Skills (`SKILL.md` packages) that any agent can load at runtime
- Optional web search through [Tavily](https://tavily.com)

## Quick start

### CLI

Requires Node.js >= 20.

```bash
npm install -g @wayang-ai/cli
```

This installs the global command `wayang` (alias `waya`):

```bash
wayang                # new session (or resume the latest one for this workspace)
wayang --resume       # pick a session to resume
wayang --resume <id>  # resume a specific session
wayang --new          # start a new session regardless of the latest one
wayang server         # headless server only (RPC over stdio)
```

On first run, with no config file, an interactive setup asks for your provider and model.

| Flag                        | Description                                                                            | Default                 |
| --------------------------- | -------------------------------------------------------------------------------------- | ----------------------- |
| `--wayang-root <path>`      | Root for Wayang state: data at `<path>/.wayang`, config at `<path>/.wayang.config.json` | `~` (`$HOME`)           |
| `-w, --workspace-dir <path>`| Working directory for tools (alias `--workspace`)                                      | cwd                     |
| `-c, --config <path>`       | Config file path                                                                       | `~/.wayang.config.json` |
| `-r, --resume [id]`         | Resume a session; without an id, an interactive picker                                 | —                       |
| `--all`                     | With `--resume`: list sessions from every workspace                                     | —                       |
| `-n, --new`                 | Start a new session                                                                    | —                       |
| `--verbose`                 | Debug logging                                                                          | —                       |
| `-h, --help` / `-v, --version` | Help / version                                                                       | —                       |

### Desktop app

Download `Wayang-<version>-arm64.dmg` from [GitHub Releases](https://github.com/pgYou/wayang/releases/latest) — macOS on Apple Silicon only. The dmg is ad-hoc signed and not notarized, so the first time macOS will refuse to open it: right-click Wayang and choose **Open** (or allow it under *System Settings → Privacy & Security*).

On first launch the app walks you through its setup — or imports an existing `~/.wayang.config.json`. [Configure](#configure) below explains how the desktop app's config relates to the CLI's.

To run it from source instead:

```bash
git clone https://github.com/pgYou/wayang.git
cd wayang
pnpm install
pnpm run build        # cli / core / protocol build outputs
pnpm run desktop      # electron-vite dev, with hot reload
```

Dev data, logs and caches stay inside the checkout (`.wayang-desktop/`). `pnpm run desktop:dist` builds a dmg under `apps/desktop/release/`. Details: [apps/desktop/README.md](apps/desktop/README.md).

## Configure

The CLI and the desktop app read the same config format, but each keeps its own copy and edits it differently:

|                 | CLI                                                       | Desktop app                                                                               |
| --------------- | --------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Where it lives  | `~/.wayang.config.json` (or the file given to `--config`) | `~/Library/Application Support/Wayang/config.json` — managed by the app                    |
| How you edit it | Any editor                                                | The first-run setup, then **Settings** (most changes apply without a restart)              |
| Getting started | Interactive setup on first run, or write the file yourself | Welcome page: walk through the setup, or **import** an existing `~/.wayang.config.json`    |

### The config format

Providers describe *how to connect*; models are named entries that the Controller and the Workers reference:

```json
{
  "providers": {
    "default": { "baseURL": "https://api.anthropic.com", "apiKey": "sk-xxx" }
  },
  "models": {
    "sonnet": { "provider": "default", "name": "claude-sonnet-4-20250514", "contextWindowTokens": 200000 }
  },
  "controller": { "model": "sonnet" },
  "worker": { "model": "sonnet", "maxConcurrency": 3 }
}
```

- `contextWindowTokens` is the model's context budget; the Controller and puppet Workers compact the conversation once it reaches 60% of that budget. It defaults to 256K (K / M are 1024-based).
- Configs written before 1.0 (`modelName` on a provider, `controller.provider` / `worker.provider` bindings, `permission.deniedDirs`, …) still work: they are translated once — by the CLI when it loads the file, by the desktop app when it imports it. New configs use the shape above.
- Third-party Workers are declared under `workers.<id>` — see the next section.

### CLI specifics

- `apiKey` can be left empty and supplied through `WAYANG_LLM_API_KEY`. With no config file at all, `WAYANG_ENDPOINT` + `WAYANG_MODEL` + `WAYANG_LLM_API_KEY` are enough to start.

### Desktop app specifics

- The app never reads `~/.wayang.config.json` on its own. That file appears only as an **import** source on the welcome page: it is read once, translated to the current format and saved as the app's own config; the original file is left untouched.
- `WAYANG_LLM_API_KEY` / `WAYANG_ENDPOINT` / `WAYANG_MODEL` are CLI-only. The desktop app takes everything from its own config — the API key goes into the setup, or into **Settings → 模型** later.
- Sessions live with the app's data, separately from the CLI's `~/.wayang`.

Every field, with defaults: [configuration guide](docs/guides/configuration.md).

## Workers

| Type                       | What it is                                                                              | Needs                                       |
| -------------------------- | --------------------------------------------------------------------------------------- | ------------------------------------------- |
| `puppet` (built-in)        | Wayang's own LLM Worker: bash, file and search tools, an explicit `done` / `fail`        | A model binding (`worker.model`)            |
| `claude-code`              | Claude Code, driven through the Claude Agent SDK                                         | The Claude Code CLI, installed and logged in |
| `acp`                      | Any agent CLI that speaks the Agent Client Protocol, launched by your own `command` / `args` / `env` | That CLI                    |
| `codebuddy` / `opencode`   | `acp` with the defaults for these two CLIs                                               | The respective CLI                          |

```json
"workers": {
  "claude-code": { "type": "claude-code", "description": "Coding assistant powered by Claude Code", "capabilities": ["code", "debug", "refactor", "git"] },
  "opencode": { "type": "opencode", "description": "OpenCode (ACP)", "capabilities": ["code", "refactor", "shell"] }
}
```

The Controller picks among the Workers that are enabled, going by each one's `description` and `capabilities`. ACP Workers get two Wayang tools over MCP (`update_progress`, `ask_controller`), and their tool calls pass through the same permission gate as puppet Workers. A disabled row (`"enable": false`) is not validated, so an unfinished definition can stay in the file.

Prerequisites, launch overrides and the permission gate of each type: the “四类 worker 怎么选” chapter of the [configuration guide](docs/guides/configuration.md). Design: [docs/develop/design/acp](docs/develop/design/acp).

## Permissions

Workers act on your machine, so nothing runs unchecked:

- **Inside a task's workspace** (plus the task's `allowedDirs` and the configured `globalAllowedDirs`), file reads and writes are allowed.
- **Sensitive directories** (`.ssh`, `.aws`, `.gnupg`, … plus your own `sensitiveDirs`) are never silent: `sensitiveMode: "ask"` (default) sends an approval request to the Controller, `"deny"` refuses outright.
- **bash** is classified before it runs (read / write / inert / exec / network / unknown); anything dynamic, nested or outside the workspace asks first.
- **Approval memory** (`permission.approvalMemory`, default `"task"`): within one task, the same read path is approved once.
- Every decision lands in the session's audit log — the decision and the path, never the file contents.

## Skills

Skills are on-demand expertise packages — a directory with a `SKILL.md` (Anthropic style) and optional resource files — that any agent can load at runtime with the `use_skill` tool. They are discovered once at startup from:

1. `~/.wayang/skills/` — global, cross-project (under the Wayang root: `<wayang-root>/.wayang/skills/`)
2. `<workspace>/.wayang/skills/` — project-level; commit these to share them with a team
3. Any extra directory listed in `config.skillsDirs`

Only the `description` frontmatter is required. The Controller and puppet Workers see the catalog in their system prompt and load a skill's body on demand; Claude Code Workers read `SKILL.md` with their own file tools. Wayang never executes a skill's scripts itself — a Worker's shell tool does.

## Architecture

```
┌──────────────────────────────┐        ┌──────────────────────────────┐
│ CLI · Ink / React TUI        │        │ Desktop · Electron + React   │
│ thin client                  │        │ thin client                  │
└──────────────┬───────────────┘        └──────────────┬───────────────┘
               │ JSON-RPC over stdio                    │ JSON-RPC over MessagePort
┌──────────────┴───────────────────────────────────────┴─────────────────┐
│ Headless server - @wayang-ai/core                                      │
│   ┌──────────────────────┐        ┌────────────────────────────────┐   │
│   │ Controller           │        │ Worker pool                    │   │
│   │ plan · dispatch      │        │ puppet · claude-code · ACP     │   │
│   │ synthesize results   │        │ bash · files · search          │   │
│   └──────────┬───────────┘        └──────────────┬─────────────────┘   │
│   ┌──────────┴───────────────────────────────────┴─────────────────┐   │
│   │ Signal queue · Task scheduler · Permission gate · Sessions     │   │
│   └────────────────────────────────────────────────────────────────┘   │
└────────────────────────────────────────────────────────────────────────┘
```

The Controller is **signal-driven**: it waits on the signal queue and runs when something arrives — your message, a Worker's progress, completion, failure or question. There is no polling loop. Workers never call the Controller directly; everything goes through the queue, and the record of it is the session.

## Repository layout

A pnpm workspace driven by turborepo:

```
apps/
  cli/        @wayang-ai/cli — the published package: the TUI, config loading and
              first-run setup, the headless server entry, the MCP bridge ACP workers use
  desktop/    @wayang-ai/desktop (private) — Electron shell + React renderer
packages/
  core/       @wayang-ai/core — Controller, Workers, task engine, signal queue, server
  protocol/   @wayang-ai/protocol — shared types, config schema, RPC framing
e2e/          end-to-end scenarios: a fake LLM provider against a real server process
docs/         guides and design documents
```

`core` and `protocol` are compiled into the CLI bundle, so the npm package is self-contained. The desktop app embeds the same server in a utility process.

## Development

```bash
pnpm install
pnpm run build        # turbo: packages → apps, in dependency order
pnpm run lint         # boundary check + typecheck + eslint, every package
pnpm test             # unit tests, every package
pnpm run test:e2e     # build + end-to-end scenarios
pnpm run cli          # run the CLI from source against this repo (local .env.local / config.local.json)
pnpm run desktop      # run the desktop app in dev mode
```

- Node.js >= 20; pnpm (the version is pinned in `package.json`).
- CI runs lint, unit tests, build and e2e on every push and pull request.
- Package boundaries are enforced by a script: apps use `@wayang-ai/*` by name, the desktop renderer never imports core, and the CLI and the desktop app never import each other.
- Releases: work lands on `release/x.y.z` branches, a PR brings the branch to `main`, and pushing a `vX.Y.Z` tag on `main` publishes to npm. The full flow, and the rules agents working in this repo follow, are in [AGENTS.md](AGENTS.md).

## Documentation

- [Configuration guide](docs/guides/configuration.md) — every field, the Worker types, permissions, troubleshooting
- [Monorepo design](docs/develop/monorepo-design.md) — package model, build and release pipeline
- [Desktop app design](docs/develop/desktop-app-design.md) — architecture and current state of the desktop app
- [Server / RPC design](docs/develop/v0.5-server-rpc-design.md) — the headless server and its protocol
- [ACP design](docs/develop/design/acp) — the ACP Worker adapter: protocol, base, providers, permissions, config
- [Permission policy](docs/develop/design/permission-policy-0.8.1.md) and [Worker adapter](docs/develop/design/worker-adapter-0.9.0.md)
- [Changelog](CHANGELOG.md)

## Roadmap

A direction, not a schedule — the scope shifts as real usage feeds back. Shipped so far: headless server + RPC, ACP Workers, the desktop app. Still ahead:

- **Collaboration core** — structured planning (`plan` / `replan`), task groups and dependencies with topology-aware dispatch, human-readable task IDs (`WAY-N`), git worktree isolation so several Workers can edit one repo in parallel, a Worker-to-Worker channel, a cross-session backlog
- **Execution power** — MCP tool mounting, richer built-in tools (git, code navigation, web fetch), per-Worker tool allowlists and skill packs
- **Always-on & remote** — a daemon with a scheduled backlog, human-in-the-loop by default; secure remote access; notifications
- **Memory & quality loop** — a workspace knowledge base, a searchable task archive, review Workers, tests as the definition of done
- **Ecosystem** — a Worker plugin protocol and scaffolding, a community skill directory, sandboxing

## License

MIT
