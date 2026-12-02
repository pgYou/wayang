<div align="center">

<img src="../assets/wayang-logo.png" alt="Wayang" width="500">

### Welcome to play with Wayang

用自然语言指挥多个 AI Agent — 自动规划、调度、并行执行。

[![npm](https://img.shields.io/npm/v/@wayang-ai/cli)](https://www.npmjs.com/package/@wayang-ai/cli) [![desktop](https://img.shields.io/badge/desktop-macOS%20%C2%B7%20Apple%20Silicon-2ea44f)](https://github.com/pgYou/wayang/releases/latest) [![License: MIT](https://img.shields.io/badge/license-MIT-green)](../LICENSE)

[English](../README.md) · [更新日志](../CHANGELOG.md) · [配置指南](guides/configuration.md)

</div>

---

## 为什么需要 Wayang

复杂的 AI 工作流不能只靠单个对话。Wayang 把一个智能 **Controller** 放在主位：它理解你的意图、把工作拆成任务、派发给并行的 **Worker**、再汇总结果——全程只用自然语言对话。

|          | 能力                                                 |
| -------- | ---------------------------------------------------- |
| **规划** | 把复杂需求拆成可并行的子任务                          |
| **调度** | 指派 Worker、控制并发上限、放不下的排队               |
| **协调** | 汇总结果、保持上下文连贯，对进展、提问和失败作出反应   |
| **响应** | Worker 运行期间照常和 Controller 对话——消息排队、依次作答 |

**核心理念：** _LLM 负责智能（理解、判断、回复），代码负责机械（调度、排队、状态管理）。_

## 两种使用方式

- **CLI** —— 终端里的 `wayang`：一个 Ink / React 写的 TUI，是无头 server 的瘦客户端。从 npm 安装。
- **桌面端** —— 一个原生 macOS 应用（Electron + React），跑在同一个 server、同一套协议上：和 Controller 对话，在卡片面板和侧边页里看 Worker、读每个 Worker 的会话，在设置页里改配置。从 [GitHub Releases](https://github.com/pgYou/wayang/releases/latest) 下载（Apple Silicon macOS），或者从源码运行。

## 功能特性

**编排**

- 完整的任务生命周期——创建 → 执行 → 进度 → 完成 / 失败——任务可取消，并发上限可配置
- 非阻塞交互：任务运行期间照常对话；Controller 忙时发出的消息先进队列，显示在时间线的待处理段里
- Worker 上报进展；Controller 能读任何 Worker 的会话，也能在 Worker 运行中给它发消息
- Controller 可以反过来问**你**——一次问几题、每题可跳过——而不是自己猜

**Worker**

- 内置的 **puppet** Worker：LLM 驱动，带 bash / 文件 / 搜索工具，收尾必须调 `done` / `fail`
- **Claude Code** 作为一个 Worker，经 Claude Agent SDK 接入
- 任何支持 **ACP** 的 agent CLI 都能当 Worker（通用 `acp` 类型；`codebuddy` 和 `opencode` 自带默认值）
- 每个任务可以声明自己的工作区，一个 Controller 同时往多个项目里派活

**安全**

- 一道权限闸裁决每一次文件和 bash 访问：任务工作区之内放行，敏感目录询问或拒绝，bash 命令先分类再执行
- 任务级审批记忆：同一条读路径，一个任务内只批一次
- 每一次权限决策都进审计日志——记的是决定了什么，从不记文件内容

**会话**

- 会话可崩溃恢复；`wayang --resume` 接着上次继续
- 无头 server + JSON-RPC：TUI 和桌面端是同一个 server 的瘦客户端
- Controller 和 puppet Worker 都有自动的上下文压缩

**扩展**

- Skills（`SKILL.md` 技能包），任何 agent 都能在运行时加载
- 可选的网页搜索，走 [Tavily](https://tavily.com)

## 快速开始

### CLI

需要 Node.js >= 20。

```bash
npm install -g @wayang-ai/cli
```

装好后有全局命令 `wayang`（别名 `waya`）：

```bash
wayang                # 新会话（或恢复本工作区最近的那个会话）
wayang --resume       # 选一个会话恢复
wayang --resume <id>  # 恢复指定会话
wayang --new          # 不管最近的会话，开一个新的
wayang server         # 只起无头 server（stdio 上的 RPC）
```

第一次运行、没有配置文件时，会有一个交互式引导让你填 provider 和模型。

| 参数                           | 说明                                                                                     | 默认值                   |
| ------------------------------ | ---------------------------------------------------------------------------------------- | ------------------------ |
| `--wayang-root <path>`         | Wayang 状态的根目录：数据在 `<path>/.wayang`，配置在 `<path>/.wayang.config.json`         | `~`（`$HOME`）           |
| `-w, --workspace-dir <path>`   | 工具的工作目录（别名 `--workspace`）                                                       | 当前目录                 |
| `-c, --config <path>`          | 配置文件路径                                                                              | `~/.wayang.config.json`  |
| `-r, --resume [id]`            | 恢复会话；不带 id 时是交互式选择                                                           | —                        |
| `--all`                        | 配合 `--resume`：列出所有工作区的会话                                                      | —                        |
| `-n, --new`                    | 开一个新会话                                                                              | —                        |
| `--verbose`                    | 调试日志                                                                                  | —                        |
| `-h, --help` / `-v, --version` | 帮助 / 版本                                                                               | —                        |

### 桌面端

从 [GitHub Releases](https://github.com/pgYou/wayang/releases/latest) 下载 `Wayang-<version>-arm64.dmg`——只支持 Apple Silicon 的 macOS。安装包是 ad-hoc 签名、未公证，所以第一次打开 macOS 会拦：右键点 Wayang 选**打开**（或在*系统设置 → 隐私与安全性*里放行）。

第一次启动，应用会带你走一遍配置——也可以直接导入已有的 `~/.wayang.config.json`。桌面端的配置和 CLI 的配置是什么关系，见下面的[配置](#配置)一节。

想从源码运行的话：

```bash
git clone https://github.com/pgYou/wayang.git
cd wayang
pnpm install
pnpm run build        # 先有 cli / core / protocol 的构建产物
pnpm run desktop      # electron-vite dev，带热更新
```

开发期的数据、日志和缓存都在仓库目录里（`.wayang-desktop/`）。`pnpm run desktop:dist` 会在 `apps/desktop/release/` 下打出一个 dmg。细节见 [apps/desktop/README.md](../apps/desktop/README.md)。

## 配置

CLI 和桌面端读的是同一种配置格式，但各存一份、改法也不同：

|              | CLI                                               | 桌面端                                                                     |
| ------------ | ------------------------------------------------- | -------------------------------------------------------------------------- |
| 配置在哪     | `~/.wayang.config.json`（或 `--config` 指定的文件） | `~/Library/Application Support/Wayang/config.json`——由应用管理               |
| 怎么改       | 任何编辑器                                         | 首次启动的配置向导，之后在**设置页**里改（大部分改动不用重启）               |
| 怎么开始     | 首次运行有交互式引导，也可以自己写文件              | 欢迎页：走一遍配置，或者**导入**已有的 `~/.wayang.config.json`               |

### 配置格式

provider 只写*怎么连*；模型是命名条目，由 Controller 和 Worker 引用：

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

- `contextWindowTokens` 是模型的上下文预算；Controller 和 puppet Worker 在会话用到预算的 60% 时压缩一次。默认 256K（K / M 按 1024 算）。
- 1.0 之前写法的配置（provider 上的 `modelName`、`controller.provider` / `worker.provider` 绑定、`permission.deniedDirs` 等）不用迁移，会翻译一次——CLI 是加载文件时，桌面端是导入时。新配置按上面的写法。
- 第三方 Worker 声明在 `workers.<id>` 下——见下一节。

### 只有 CLI 才有的

- `apiKey` 可以留空，由 `WAYANG_LLM_API_KEY` 补上。完全没有配置文件时，`WAYANG_ENDPOINT` + `WAYANG_MODEL` + `WAYANG_LLM_API_KEY` 三个环境变量就能启动。

### 只有桌面端才有的

- 应用不会自己去读 `~/.wayang.config.json`。这个文件只作为欢迎页上的**导入**源出现：读一次，翻译成当前格式，存成应用自己的配置；原文件不动。
- `WAYANG_LLM_API_KEY` / `WAYANG_ENDPOINT` / `WAYANG_MODEL` 只对 CLI 有效。桌面端的一切都来自它自己的配置——API Key 填在配置向导里，之后在**设置 → 模型**里改。
- 会话存在应用自己的数据目录里，和 CLI 的 `~/.wayang` 是分开的。

每个字段和默认值见[配置指南](guides/configuration.md)。

## Worker

| 类型                      | 是什么                                                                                   | 前提                                 |
| ------------------------- | ---------------------------------------------------------------------------------------- | ------------------------------------ |
| `puppet`（内置）          | Wayang 自己的 LLM Worker：bash、文件、搜索工具，收尾必须调 `done` / `fail`                 | 一个模型绑定（`worker.model`）        |
| `claude-code`             | Claude Code，经 Claude Agent SDK 驱动                                                     | 本机装好并登录了 Claude Code CLI      |
| `acp`                     | 任何讲 Agent Client Protocol 的 agent CLI，用你自己的 `command` / `args` / `env` 启动       | 那个 CLI                             |
| `codebuddy` / `opencode`  | 带这两个 CLI 默认值的 `acp`                                                               | 对应的 CLI                           |

```json
"workers": {
  "claude-code": { "type": "claude-code", "description": "Coding assistant powered by Claude Code", "capabilities": ["code", "debug", "refactor", "git"] },
  "opencode": { "type": "opencode", "description": "OpenCode (ACP)", "capabilities": ["code", "refactor", "shell"] }
}
```

Controller 在启用着的 Worker 里挑，依据是各自的 `description` 和 `capabilities`。ACP Worker 经 MCP 拿到两个 Wayang 工具（`update_progress`、`ask_controller`），它们的工具调用和 puppet Worker 走同一道权限闸。停用的行（`"enable": false`）不参与校验，没写完的定义可以留在文件里。

每一类的前置条件、启动参数覆盖和权限闸，见[配置指南](guides/configuration.md)的「四类 worker 怎么选」。设计见 [docs/develop/design/acp](develop/design/acp)。

## 权限

Worker 会在你的机器上动手，所以没有一样是不经检查就跑的：

- **任务工作区之内**（加上 `allowedDirs` 和 `autoAllowRoots`），文件的读写放行。
- **敏感目录**（`.ssh`、`.aws`、`.gnupg`……加上你自己的 `sensitiveDirs`）绝不静默处理：`sensitiveMode: "ask"`（默认）向 Controller 发审批请求，`"deny"` 直接拒绝。
- **bash** 先分类再执行（read / write / inert / exec / network / unknown）；动态构造、带内层命令、出工作区的一律先问。
- **审批记忆**（`permission.approvalMemory`，默认 `"task"`）：同一个任务内，同一条读路径只批一次。
- 每一次决策都写进会话的审计日志——记决定和路径，从不记文件内容。

## Skills

Skills 是按需加载的技能包——一个带 `SKILL.md`（Anthropic 的写法）的目录，可以带资源文件——任何 agent 都能用 `use_skill` 工具在运行时加载。启动时从这几处扫描一次：

1. `~/.wayang/skills/` —— 全局、跨项目（在 Wayang 根目录下：`<wayang-root>/.wayang/skills/`）
2. `<workspace>/.wayang/skills/` —— 项目级；提交进仓库就能和团队共享
3. `config.skillsDirs` 里列的额外目录

frontmatter 里只有 `description` 是必填的。Controller 和 puppet Worker 在系统提示里看到技能目录，用到时再加载正文；Claude Code Worker 用它自己的文件工具读 `SKILL.md`。Wayang 从不自己执行技能里的脚本——是 Worker 的 shell 工具在执行。

## 架构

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

Controller 是**信号驱动**的：它等在信号队列上，有东西来了才运行——你的消息、某个 Worker 的进展、完成、失败或提问。没有轮询。Worker 从不直接调用 Controller，一切都经队列，而这一路的记录就是会话。

## 仓库结构

一个用 turborepo 编排的 pnpm workspace：

```
apps/
  cli/        @wayang-ai/cli —— 对发布的包：TUI、配置加载与首次引导、
              无头 server 入口、ACP worker 用的 MCP 桥
  desktop/    @wayang-ai/desktop（私有）—— Electron 壳 + React renderer
packages/
  core/       @wayang-ai/core —— Controller、Worker、任务引擎、信号队列、server
  protocol/   @wayang-ai/protocol —— 共享类型、配置 schema、RPC 分帧
e2e/          端到端场景：假 LLM provider 对上真实的 server 进程
docs/         指南与设计文档
```

`core` 和 `protocol` 被编进 CLI 的 bundle，所以 npm 包是自包含的。桌面端把同一个 server 嵌在一个 utility 进程里。

## 开发

```bash
pnpm install
pnpm run build        # turbo：先 packages 后 apps，按依赖顺序
pnpm run lint         # 边界检查 + 类型检查 + eslint，每个包都跑
pnpm test             # 单测，每个包都跑
pnpm run test:e2e     # 构建 + 端到端场景
pnpm run cli          # 从源码跑 CLI，对着本仓库（用本地的 .env.local / config.local.json）
pnpm run desktop      # 以开发模式跑桌面端
```

- Node.js >= 20；pnpm（版本钉在 `package.json` 里）。
- CI 在每次 push 和 pull request 上跑 lint、单测、构建和 e2e。
- 包边界由脚本强制：apps 按包名用 `@wayang-ai/*`，desktop 的 renderer 不 import core，CLI 和桌面端互不 import。
- 发版：改动落在 `release/x.y.z` 分支上，一个 PR 把分支带回 `main`，在 `main` 上推 `vX.Y.Z` tag 即发布到 npm。完整流程和 agent 在本仓库里要遵守的规则见 [AGENTS.md](../AGENTS.md)。

## 文档

- [配置指南](guides/configuration.md) —— 每个字段、各类 Worker、权限、排错
- [Monorepo 设计](develop/monorepo-design.md) —— 包模型、构建与发布链路
- [桌面端设计](develop/desktop-app-design.md) —— 桌面端的架构与现状
- [Server / RPC 设计](develop/v0.5-server-rpc-design.md) —— 无头 server 与它的协议
- [ACP 设计](develop/design/acp) —— ACP Worker 适配层：协议、骨架、providers、权限、配置
- [权限策略](develop/design/permission-policy-0.8.1.md)与 [Worker 适配](develop/design/worker-adapter-0.9.0.md)
- [更新日志](../CHANGELOG.md)

## 路线图

是方向，不是排期——范围随真实使用的反馈调整。已交付：无头 server + RPC、ACP Worker、桌面端。还在前面的：

- **协作核心** —— 结构化规划（`plan` / `replan`）、任务组与依赖（拓扑派发）、人类可读的任务编号（`WAY-N`）、git worktree 隔离（多个 Worker 并行改同一个仓库）、Worker 之间的通道、跨会话待办池
- **执行增强** —— MCP 工具挂载、更多内置工具（git / 代码导航 / web fetch）、按 Worker 的工具 allowlist 与技能包
- **常驻与远程** —— daemon 常驻 + 定时跑 backlog（默认人在环）、远程安全接入、任务通知
- **记忆与质量闭环** —— workspace 知识库、任务归档检索、review Worker、以测试通过为完成标准
- **生态** —— Worker 插件协议与脚手架、社区技能目录、沙箱

## License

MIT
