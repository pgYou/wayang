# Wayang 配置指南

面向已经装好 wayang、想配置自己的 provider、controller 和几个 worker 的用户。你只需要编辑 `~/.wayang.config.json` 这一个文件，不需要了解 wayang 内部如何实现。

## 配置文件放在哪、找不到时会怎样

全部配置放在一个 JSON 文件里，默认路径为 `~/.wayang.config.json`。可用 CLI 参数覆盖：

- `wayang -c /path/to/config.json`（或 `--config`）指定其他路径。
- `--wayang-root <path>` 会连带把配置路径变为 `<path>/.wayang.config.json`。

wayang 启动时按下面的顺序找配置：

1. 配置文件存在 → 直接使用，文件里写的值优先生效。
2. 配置文件不存在，且环境变量 `WAYANG_LLM_API_KEY`、`WAYANG_ENDPOINT`、`WAYANG_MODEL` 三者齐全 → 用它们构造一个名为 `default` 的隐式模型（provider `default` + `models.default`），照常运行。
3. 两者都不满足 → 进入交互式引导（首次运行 `wayang` 时看到的就是它），回答几个问题后结果会自动写回配置文件。

注意：JSON 不支持注释。下文示例中若出现 `//` 旁注，仅是解释文字，抄入配置文件前必须删除该行。

## 最小可用示例

保存为 `~/.wayang.config.json` 即可直接运行。provider 只写连接信息，模型在顶层 `models` 里命名，controller/worker 通过 `model` 引用：

```json
{
  "providers": {
    "default": {
      "baseURL": "https://api.anthropic.com",
      "apiKey": "sk-xxx"
    }
  },
  "models": {
    "sonnet": {
      "provider": "default",
      "name": "claude-sonnet-4-20250514",
      "contextWindowTokens": 200000
    }
  },
  "controller": { "model": "sonnet" },
  "worker": { "model": "sonnet", "maxConcurrency": 3 },
  "workers": {
    "codebuddy": {
      "type": "codebuddy",
      "description": "Tencent CodeBuddy Code (ACP)",
      "capabilities": ["code", "refactor", "shell"]
    }
  }
}
```

## 字段参考

### 顶层字段

| 字段 | 类型 | 必填 | 默认 | 说明 |
| --- | --- | --- | --- | --- |
| `providers` | 对象 | 是 | — | LLM 连接定义（baseURL / apiKey），键为自定义名字 |
| `models` | 对象 | 否 | 无 | 命名模型条目，键为自定义模型名，供 `model` 引用 |
| `controller` | 对象 | 是 | — | controller 绑定的模型（`model`）、思考强度（`reasoningEffort`）与额外请求参数（`requestParams`） |
| `worker` | 对象 | 是 | — | puppet worker 默认绑定的模型与并发设置 |
| `workers` | 对象 | 否 | 无 | 各个 worker 的定义，键为 worker ID |
| `tavilyApiKey` | 字符串 | 否 | — | 网页搜索工具的 Tavily key，未设置时该工具返回错误 |
| `skillsDirs` | 字符串数组 | 否 | — | 额外的技能扫描目录（全局与工作区之外） |
| `idleTimeoutMs` | 数字 | 否 | 1800000 | 常驻 worker 空闲多久后被回收（默认 30 分钟） |
| `signalWindowSize` | 数字 | 否 | 2000 | 已处理消息保留的热窗口大小 |
| `permission` | 对象 | 否 | 默认策略 | 路径权限策略，见下 |
| `logging` | 对象 | 否 | 默认策略 | 会话日志滚动策略 |

`controller` 子字段：

- `model`（模型引用）：controller 使用的模型，见下面的《models 与 model 引用》。
- `reasoningEffort`（可选，`'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'disabled' | 'enabled'`，默认不发送）：controller 使用的推理档位。档位只是个名字，真正发给 OpenAI 兼容端点的是**绑定模型**为这一档定义的请求字段（模型的 `reasoning`，见《models 与 model 引用》）：多数模型是 `reasoning_effort`，开关型模型是 `enable_thinking` 或 `thinking.type`；模型没有另行定义时默认发 `reasoning_effort: 档位`。`disabled` / `enabled` 是给只有开关的模型用的「关闭 / 开启」。强度挂在 role 上而不是模型条目上——controller 与 worker 绑同一个模型时可以各选各的；留空即不发送，不支持的模型留空就好、不报错。端点不认的档位由端点自己报错（如 400），不静默降级。

桌面端选择「默认（不发送）」会移除已设置的档位，下一次请求由模型服务决定默认行为。设置和清空都无需重启，Controller 从下一轮生效，Puppet 从下次派发生效。若更改模型 ID 本身需要重启，为该型号选择的新档位会在重启后一起生效。档位的字段跟着模型走：这个角色发出的每个请求都带，包括上下文压缩等内部调用。

桌面端改绑模型时，这个角色的思考强度和额外请求参数不沿用到新型号：换成新型号上次用的设置，没有就清空，切回原型号自动还原（设置页按型号记住每个角色的设置）。没有可选档位的模型，下拉里不可新设：在模型的「高级配置」里勾选（见 `models.<key>.reasoning`），或走下面的 `requestParams`。

- `requestParams`（可选，JSON 对象，默认不发送）：原样并入 controller 发给 OpenAI 兼容端点的请求体，是个兜底口子——模型的推理档位覆盖不到的参数写在这里（写法见《常见配置任务》）。和 `reasoningEffort` 一样挂在 role 上。与温度、最大输出、思考强度要发的字段同名时以这里为准；这个角色发出的每个请求都带，包括上下文压缩等内部调用。不能写 `model`、`messages`、`tools`、`tool_choice`、`stream`、`stream_options`——这些是 wayang 自己要发的请求结构。

`worker` 子字段：

- `model`（模型引用）：puppet worker 默认使用的模型，见下面的《models 与 model 引用》。
- `reasoningEffort`（可选，取值与语义同 `controller.reasoningEffort`）：puppet worker 的推理档位；与 controller 的设置互相独立。桌面端设置页的下拉列出绑定模型的档位：模型条目里写了 `reasoning.levels` 就是它，否则按模型 ID 查内置推荐（型号清单见 `models.<key>.reasoning`）。手写 config.json 的 `reasoningEffort` 只校验是不是这九个值之一。
- `requestParams`（可选，语义同 `controller.requestParams`）：puppet worker 的额外请求参数；与 controller 的设置互相独立。
- `maxConcurrency`（必填，数字）：最多同时运行几个 worker。建议 1–10 之间；wayang 不校验这个值，请自己填 ≥1 的整数。
- `toolChoice`（可选，`'auto' | 'required' | 'none'`，默认 `'auto'`）：worker 调用工具的模式。部分模型服务（DeepSeek/GLM）会拒绝 `required`；仅当端点支持时用 `required` 强制每步都调用工具以保证收尾。
- `maxTurns`（可选，正整数，默认不限）：puppet worker 的 LLM 步数上限。未配置即不限制；非法值（非正整数、超过 1000000）视为不限并 warn 一次。达到上限仍未调用 done/fail 时按失败收尾。仅对 puppet 生效——claude-code 用 `workers.<id>.maxTurns`，ACP 类型不消费该键。

`providers.<name>` 子字段（provider 只写“怎么连”，模型一律写在 `models` 里）：

- `baseURL`（必填，字符串）：OpenAI 兼容 base URL。
- `apiKey`（必填，字符串）：可留空，留空时由环境变量 `WAYANG_LLM_API_KEY` 补齐。

### models 与 model 引用

`providers` 只描述“怎么连”（baseURL / apiKey），模型（用哪个模型、窗口多大、温度多少）下沉到顶层 `models`，再由 `controller.model` / `worker.model` / `workers.<id>.model` 引用。三种引用写法：

1. **命名条目**（推荐）：`"model": "sonnet"`，`sonnet` 是顶层 `models` 的键。
2. **组合写法**：`"model": "provider名/模型名"`，例如 `"openai/gpt-4o"`，不需要在 `models` 里登记；按第一个 `/` 切分，模型名本身可以含 `/`。
3. **内联对象**：`"model": { "provider": "openai", "name": "gpt-4o" }`，等价于一个匿名的 `models` 条目。

`models.<key>` 子字段：

| 字段 | 类型 | 必填 | 默认 | 说明 |
| --- | --- | --- | --- | --- |
| `provider` | 字符串 | 是 | — | 所属 provider 名，必须存在于 `providers` |
| `name` | 字符串 | 是 | — | 发给 provider 的模型名（OpenAI 协议的 `model` 字段） |
| `contextWindowTokens` | 正整数 | 否 | 262144 | 上下文窗口（输入侧预算），不是输出上限；controller 与 puppet worker 都在用到 60% 时压缩。未声明时兜底 262144（256K）。K / M 一律按 1024 算 |
| `maxOutputTokens` | 数字 | 否 | — | 单次请求的最大输出 token；写在 `models` 条目（或内联对象）上才会随请求发送 |
| `temperature` | 数字 | 否 | — | 采样温度；写在 `models` 条目（或内联对象）上才会随请求发送 |
| `reasoning` | 对象 | 否 | 内置推荐 | 这个模型可选的推理档位，以及每个档位发什么请求字段；见下 |

`reasoning` 子字段——每个模型「能选哪些档位、每个档位发什么」。两项都可以省略，省略即用内置推荐（按模型 ID 精确匹配，不分平台）；写了就覆盖：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `levels` | 档位数组 | 可选档位，从低到高，取值只能是 `none / minimal / low / medium / high / xhigh / max / disabled / enabled` 且不重复。省略 = 用内置推荐的档位；`[]` = 这个模型不提供档位 |
| `map` | 对象 | 键是档位，值是发给厂商的请求字段（JSON 对象）。省略 = 用内置推荐的映射；推荐也没有时默认发 `{"reasoning_effort": "档位"}` |

映射必须覆盖每一个生效的档位：自己写的映射要写全；只改了档位、沿用推荐映射时，新增的档位也得被推荐映射覆盖。校验会报错指名缺的是哪一档——不做「缺了就透传」的静默兜底，开关型模型漏一档会悄悄发错字段。`map` 的值和 `requestParams` 一样不能写 `model`、`messages`、`tools`、`tool_choice`、`stream`、`stream_options`。

内置推荐（随版本更新，核对日期 2026-12-27）：

| 厂商 | 模型 ID | 档位 | 每档发什么 |
| --- | --- | --- | --- |
| GLM（智谱） | `glm-5.3`、`glm-5.4` | low / high / max | `reasoning_effort` |
| [DeepSeek](https://api-docs.deepseek.com/zh-cn/api/create-chat-completion) | `deepseek-flash`、`deepseek-v4-flash`、`deepseek-v4-pro` | none / low / high / max | `reasoning_effort` |
| Kimi | `kimi-k3`、`kimi-k3.1-pro`、`kimi-k3.1-pro-highspeed` | low / high / max | `reasoning_effort` |
| MiniMax | `minimax-m4`、`minimax-m4-highspeed`、`minimax-m3.1-flash` | low / medium / high / xhigh / max | `reasoning_effort` |
| 阶跃 | `step-5` | low / medium / high / xhigh / max | `reasoning_effort` |
| 阶跃 | `step-5-preview`、`step-3.7-flash` | low / medium / high | `reasoning_effort` |
| xAI | `grok-4.7`、`grok-4.6` | low / medium / high / xhigh | `reasoning_effort` |
| xAI | `grok-4.5` | low / medium / high | `reasoning_effort` |
| xAI | `grok-4.3` | none / low / medium | `reasoning_effort` |
| Qwen | `qwen4-max`、`qwen4-35b-a3b` | none / low / high / xhigh | `reasoning_effort` |
| Qwen | `qwen3.8-max`、`qwen3.8-flash`、`qwen3.8-27b`、`qwen3.6-flash`、`qwen3.8-omni-flash` | none / low / medium / xhigh | `reasoning_effort` |
| Qwen | `qwen3.8-2.4t-a95b` | low / medium / xhigh | `reasoning_effort`（仅思考模式） |
| 豆包 | `doubao-seed-2-2-turbo-261215` | minimal / low / high / max | `reasoning_effort`（minimal 即关闭） |
| 豆包 | `doubao-seed-2-1-pro-260915`、`doubao-seed-2-0-pro-260215`、`doubao-seed-2-0-lite-260428` | minimal / low / medium / high | `reasoning_effort`（minimal 即关闭） |
| 腾讯混元（TokenHub） | `hy4`、`hy4-flash` | none / high | `reasoning_effort`，关闭写作 `no_think` |
| 腾讯混元 | `hy3` | none / low / high | 同上 |
| MiniMax | `minimax-m3` | disabled / enabled | `thinking.type`：disabled / adaptive |
| 小米 MiMo | `mimo-v2.6-flash`、`mimo-v2.6-pro`、`mimo-v2.6-pro-ultraspeed` | disabled / enabled | `thinking.type`：disabled / enabled |
| 讯飞星火 | `spark-x` | disabled / enabled | `thinking.type`：disabled / enabled |
| Qwen 混合思考 | `qwen3.7-max`、`qwen3.7-plus`、`qwen3.7-flash`、`qwen3.6-plus`、`qwen3.5-plus`、`qwen3.5-flash`、`qwen-plus`、`qwen-plus-latest`、`qwen-flash`、`qwen-flash-latest` | disabled / enabled | `enable_thinking`：false / true |

不在表里的模型，在设置页模型弹窗的「高级配置」里勾档位、写映射（或在配置里写 `reasoning`）：

```json
"my-model": {
  "provider": "hub",
  "name": "my-model",
  "reasoning": {
    "levels": ["none", "low", "high"],
    "map": {
      "none": { "thinking": { "type": "disabled" } },
      "low":  { "reasoning_effort": "low" },
      "high": { "reasoning_effort": "high" }
    }
  }
}
```

没写映射时默认透传（`reasoning_effort` = 档位），所以发 `reasoning_effort` 的模型只要一行：`"reasoning": { "levels": ["low", "high"] }`。组合写法（`provider名/模型名`）没有地方声明 `reasoning`，只能用内置推荐，与温度一致。

未配置时，请求里不携带 `temperature` / `maxOutputTokens`；组合写法（`provider名/模型名`）没有地方声明这两个参数，需要它们时请改用 `models` 条目或内联对象。

解析规则：`model` 引用是唯一的解析入口，引用的 `models` 条目 / 内联对象 / 组合串自己声明什么就解析什么——`contextWindowTokens` 只取条目上声明的值（未声明兜底 262144，即 256K），`temperature` / `maxOutputTokens` 仅模型级显式声明生效，`reasoning` 同理（未声明时只剩按模型 ID 匹配的内置推荐）。

`workers.<id>.model`（可选）：给第三方 worker 指定模型。`claude-code` 会把它解析后传给 Claude Agent SDK 的 `model` 选项；ACP 类 worker（`acp` / `codebuddy` / `opencode`）的协议没有模型字段，配置了只会在启动时记录一条「配置的模型 X 未被该 provider 消费」，不会伪造能力。

完整示例（controller 与 worker 用不同模型，claude-code 单独指定模型，并配置请求参数）：

```json
{
  "providers": {
    "anthropic": { "baseURL": "https://api.anthropic.com", "apiKey": "sk-a" },
    "deepseek": { "baseURL": "https://api.deepseek.com/v1", "apiKey": "sk-b" }
  },
  "models": {
    "sonnet": {
      "provider": "anthropic",
      "name": "claude-sonnet-4-20250514",
      "contextWindowTokens": 200000,
      "temperature": 0.3,
      "maxOutputTokens": 8192
    },
    "deepseek-chat": {
      "provider": "deepseek",
      "name": "deepseek-chat",
      "contextWindowTokens": 128000
    }
  },
  "controller": { "model": "sonnet" },
  "worker": { "model": "deepseek-chat", "maxConcurrency": 3 },
  "workers": {
    "claude-code": {
      "type": "claude-code",
      "description": "Coding assistant powered by Claude Code",
      "model": "sonnet"
    }
  }
}
```

### permission

`permission` 子字段（全部可选，相对路径以你的 home 目录解析）：

- `globalAllowedDirs: string[]`：所有 worker、所有任务读写都免审批的目录（桌面设置页「权限 → 共享访问目录」）。只是路径维的放行——命令本身做什么（跑解释器、联网、危险命令）照常审批，和工作区一样。它是 add_task `allowedDirs` 的全局版：那个只给单个任务。由等价的旧键 `allowedDirs` / `autoAllowRoots` 合并而来（issue #163）：两个旧键在加载时自动折叠进这个键，配置文件不必手改。
- `sensitiveDirs: string[]`：追加到内置敏感目录列表（内置项不可移除），命中时按 `sensitiveMode` 处理。
- `sensitiveMode`：`'ask'`（默认，命中即请求 controller 审批）或 `'deny'`（直接拒绝，从不询问）。
- `approvalMemory`：`'task'`（默认，同一任务内已批准的读路径不再重复询问）或 `'off'`。
- `extraWorkspaceRoots: string[]`：add_task 声明的工作区（`workspace` 参数）允许落在 home 之外的根目录，默认空（仅 home 内）。给仓库统一放在 home 之外的部署用（如 `/codev`）。生效时启动会提示一次，且每次经由它放行的工作区都会写入会话审计日志（`audit: "workspace"`）；敏感目录列表仍优先生效。

`workspace` 与任务级 `allowedDirs`（add_task 参数，不是上面的 `globalAllowedDirs`）的校验差异（两者都只收 home 内路径，`extraWorkspaceRoots` 是共同的例外出口）：

- `workspace` 是任务的执行根：归一化（含软链解析）后必须位于 home 内或某个 `extraWorkspaceRoots` 根下，且不得命中敏感目录列表；不在范围内时直接拒绝创建任务，也不会创建目录。任务工作区内的读写按"工作区内"放行。
- 任务级 `allowedDirs` 是任务工作区之外的补充授权，只给这一个任务：逐条校验（home 内、不碰敏感列表），一条非法即整单拒绝；授予的目录享受与工作区同级的放行，但敏感目录列表同样优先。
- 需要让某一个任务访问工作区以外的目录，用 add_task 的 `allowedDirs`，不要试图把工作区指到别处；要让所有任务都放行，配 `permission.globalAllowedDirs`。

### logging

`logging` 子字段：`maxFileSizeBytes`（默认 10485760）、`maxFiles`（默认 3），均为正整数。

### workers.<id> 字段

| 字段 | 类型 | 必填 | 默认 | 说明 |
| --- | --- | --- | --- | --- |
| `type` | 字符串 | 是 | — | `claude-code` / `acp` / `codebuddy` / `opencode` 四选一 |
| `model` | 模型引用 | 否 | 无 | 该 worker 使用的模型（`models` 键 / `"provider/name"` / 内联对象）。claude-code 传给 SDK 的 `model` 选项；ACP 类协议无模型字段，只在启动时记录未消费 |
| `description` | 字符串 | 是 | — | 给 controller 看的自然语言描述，非空 |
| `enable` | 布尔值 | 否 | `true` | 是否启用这个 worker。停用的行不做配置校验，启用时才校验——不合法的行可以留在配置里，修正后再启用 |
| `emoji` | 字符串 | 否 | 按类型 | 界面显示图标；缺省为 🤖（claude-code）/ 🧩（acp）/ 🐧（codebuddy）/ 🦉（opencode） |
| `capabilities` | 字符串数组 | 否 | — | 能力标签，供 controller 路由任务时参考 |
| `maxTurns` | 数字 | 否 | — | 单个任务的最大轮数；只对 claude-code 有意义（未配置即不限制），写在 ACP 类型上不生效（仅在 worker 运行时打一条 debug 日志） |
| `cliPath` | 字符串 | 否 | 留空按 `claude` 处理 | Claude Code CLI 可执行文件路径，仅 claude-code 使用。绝对路径（含 `/`）原样使用；裸命令名（不含 `/`）在 worker 进程 PATH 及常见安装目录（`~/.local/bin`、`/opt/homebrew/bin`、`/usr/local/bin`）中解析出绝对路径后使用，解析不到报错；留空等价于写 `claude`。前提：本机已安装 Claude Code CLI（官方原生安装器或 npm 安装均可）并自行完成登录/模型配置，wayang 不管理其认证，也不内置或分发 |
| `permissionMode` | `'client' \| 'agent'` | 否 | `'client'` | `client`：权限请求经 wayang 审批；`agent`：worker 自己管权限，漏过来的请求会被取消并记录，绝不静默放行 |

### ACP 类 worker 的额外字段（type 为 `acp` / `codebuddy` / `opencode`）

- `command`（字符串）：要启动的可执行文件名，需要能从 PATH 找到。**type 为 `acp` 时必填**（通用类型不知道该启动什么）；codebuddy 默认 `codebuddy`，opencode 默认 `opencode`。
- `args`（字符串数组）：启动参数。默认 codebuddy 为 `["--acp"]`、opencode 为 `["acp"]`。
- `env`（对象）：传给 worker 进程的额外环境变量。
- `trustUpdatesAfterCancel`（布尔值，默认 `false`）：仅 type `acp` 有效。任务取消之后才返回的结果是否仍写入记录；默认丢弃并计数。
- `protocol`（对象）：等待时间与行为开关，一般不用配，出现超时再调。
  - 等待时间字段（`promptMs` 允许 0 表示不限时，其余必须为正数）：`handshakeMs`（默认 15000，等 CLI 完成启动连接）、`sessionNewMs`（默认 30000，为任务开新会话）、`promptMs`（默认 0，等 CLI 完成单个任务）、`permissionMs`（默认 300000，等审批结果）、`cancelGraceMs`（默认 5000，取消后等 CLI 停下的缓冲）、`sigtermWaitMs`（默认 2000，关闭进程前的等待）。
  - `capabilities`：`{ permissionRequests?: boolean, toolCalls?: boolean }`，覆盖 wayang 观测到的该 worker 能力声明，只在观测值不准时用。
  - `gatePermissions`（布尔值，默认 `true`）：仅 opencode 有效。`true` 时 wayang 注入 ask-all 权限闸接管 opencode 的权限审批（门禁文件写在 worker 专属目录，run 结束自动删除）；`false` 则不注入，opencode 的工具操作不经 wayang 审批。`permissionMode: "agent"` 也会跳过注入（agent 自管权限，优先级更高）。父进程已有 `OPENCODE_CONFIG` 时 wayang 会校验其内容：含 ask-all 规则才放行，否则拒绝启动并在任务结果里说明原因。对 codebuddy 无效。

注意：`command` / `args` / `env` / `protocol` / `trustUpdatesAfterCancel` 写在 `claude-code` 行会导致启动校验失败。

### 环境变量

| 变量 | 作用 | 与配置文件的关系 |
| --- | --- | --- |
| `WAYANG_LLM_API_KEY` | provider API key | 文件存在时仅补齐留空的 `apiKey`，文件值优先；无文件时是构造来源之一 |
| `WAYANG_ENDPOINT` | endpoint | 无文件时是构造来源之一；文件存在但 `controller.model` / `worker.model` 未绑定时，与另外两个变量一起作为兜底模型补上。已绑定的值优先 |
| `WAYANG_MODEL` | 模型名 | 同上；等价于隐式 `models.default.name` |
| `WAYANG_CONTEXT_WINDOW_TOKENS` | 上下文窗口 | 仅环境变量兜底（无文件，或文件里有未绑定的 `model`）时使用；等价于隐式 `models.default.contextWindowTokens` |
| `WAYANG_TAVILY_API_KEY` | Tavily key | 配置文件的 `tavilyApiKey` 优先 |

## 上下文压缩

controller 与 puppet worker 共用同一套上下文压缩（0.9.9 的 #90 / #95 实现）。触发、预算与兜底行为如下，全部由 `contextWindowTokens`（窗口，输入侧预算）驱动：

- **触发阈值**：估算用量达到窗口的 60% 即压缩（controller 每轮、worker 每步之后）。估算取本地估算与最近一次 provider 实报 `inputTokens` 的较大者——本地估算对中文 / 工具 JSON 偏低，实报值优先。
- **保留区预算**（压缩后按原文保留的近期条目）：`max = clamp(窗口 × 25%, 4k, 16k)`，`min = max / 2`。从最新条目往回累计，到 ≥min 或再加一条会超 max 时停；只在条目边界停（工具调用与其结果同条目，不会拆开）。
- **恢复窗口**（会话恢复时随摘要保留的近期条目）：`clamp(窗口 × 25%, 4k, 20k)`。固定 20k 在 32k 窗口下会超过 60% 阈值，导致恢复后第一轮就多压一次，故随窗口缩放。
- **摘要存在哪、怎么进请求**：压缩只追加一条记录——compact 标记，摘要就是标记的正文，不单独追加摘要条目。发请求时把摘要拼成第一条 `user` 消息，顺序是「系统提示词 → 摘要 → 保留区 → 之后的内容」；标记本身不出消息。这一段里有多个标记时只认最后一个（新摘要已带上上一份）。0.9.9 – 1.0.1 的会话把摘要存成紧跟标记的一条 `user` 记录，读的时候同样拼到最前面。智谱网关要求请求里至少有一条 `user` 消息（位置不限），摘要在最前面已经满足。
- **跳过条件与后果**：条目数 < 4，或保留区覆盖全部条目时跳过本次压缩——不追加 compact 标记、状态不变，下一次请求仍合法（请求里一条 `user` 都没有时，controller 的 `ensureUserTurn` 和 worker 各补一条请求期的种子，不落盘）。
- **摘要调用**：单次 60s 超时，失败重试 2 次；仍失败则降级为内存半截断（磁盘 JSONL 不动）。再次压缩时，上一份摘要整份放进摘要器输入的 `[Previous Summary]`。
- **压缩次数上限 5**：worker 按单次 run 计、controller 按恢复后的会话计；超限不再调 summarizer，直接降级截断并打 warn。
- **压不下去的可见性**：controller 侧压缩后估算仍超阈值时打一条 warn（带估算值与窗口），提示该窗口对本会话可能太小。
- **最小支持窗口 32k**：更小的窗口（≤16k）下，保留区 4k 地板加摘要与静态提示词可能逼近甚至超过 60% 阈值，压缩无法把请求降回阈值以下（64k 及以上经核算不会出现该情形）。

## 四类 worker 怎么选

### claude-code

```json
{
  "workers": {
    "claude-code": {
      "type": "claude-code",
      "description": "Coding assistant powered by Claude Code",
      "capabilities": ["code", "debug", "refactor", "git"],
      "maxTurns": 1000,
      "cliPath": "/usr/local/bin/claude"
    }
  }
}
```

什么时候选它：需要强编码能力。前提：claude-code worker 依赖本机已安装的 Claude Code CLI（官方原生安装器或 npm 安装均可），且该 CLI 需要自行完成登录/模型配置——wayang 不管理其认证，也不会内置或分发 Claude Code。worker 所需的 claude-agent-sdk 驱动已随桌面包内联，打包版开箱可用，无需为其安装任何东西。`cliPath` 支持三种写法：

- 绝对路径（含 `/`）：原样使用，如 `/Users/you/.local/bin/claude`。SDK 对以 `.js`/`.mjs` 等后缀结尾的路径改用 node 执行，其余路径当作可执行命令直接启动。
- 裸命令名（不含 `/`，如 `claude`）：wayang 在 worker 进程的 PATH 及常见安装目录（`~/.local/bin`、`/opt/homebrew/bin`、`/usr/local/bin`）中解析出绝对路径后使用；解析不到时报明确错误。
- 留空：默认按裸命令名 `claude` 处理（等价于写 `claude`）。

不要写 `command`/`args`/`env`/`protocol`（会被拒绝）；想控制轮数用 `maxTurns`。

### acp（通用 ACP）

```json
{
  "workers": {
    "gemini": {
      "type": "acp",
      "command": "gemini",
      "args": ["--experimental-acp"],
      "description": "Gemini CLI via ACP",
      "capabilities": ["code", "shell"],
      "protocol": { "sessionNewMs": 60000 }
    }
  }
}
```

什么时候选它：手上的 agent CLI 支持 ACP（Agent Client Protocol），但 wayang 没有为它提供专用类型。`command` 必填——通用类型不内置任何可执行文件，由它决定启动什么；`args`/`env`/`protocol` 按需覆盖。如果该 CLI 已有专用类型（codebuddy/opencode），优先用专用类型：它们自带实测好的启动参数与策略。

### codebuddy

```json
{
  "workers": {
    "codebuddy": {
      "type": "codebuddy",
      "description": "Tencent CodeBuddy Code (ACP)",
      "capabilities": ["code", "refactor", "shell"]
    }
  }
}
```

什么时候选它：安装并登录腾讯 CodeBuddy CLI 之后（终端跑 `codebuddy --version` 确认）。默认以 `codebuddy --acp` 启动（仅 `cbc` 别名存在时会回退）。需要代理或额外环境变量时用 `env` 注入；工具调用会经 wayang 权限闸，敏感操作会弹审批。

### opencode

```json
{
  "workers": {
    "opencode": {
      "type": "opencode",
      "description": "OpenCode (ACP)",
      "capabilities": ["code", "refactor", "shell"],
      "env": { "HTTPS_PROXY": "http://127.0.0.1:7890" }
    }
  }
}
```

什么时候选它：安装并配置好 OpenCode CLI 之后（终端跑 `opencode --version` 确认）。默认以 `opencode acp` 启动。opencode 自身默认权限全放行，wayang 默认会接管它的权限审批（注入 ask-all `OPENCODE_CONFIG`，run 结束自动清理）。若你已在外层设置了 `OPENCODE_CONFIG`，wayang 会校验其内容：含 ask-all 规则（`{"action":"*","resource":"*","effect":"ask"}`）才放行，否则拒绝启动并提示修复。想完全不干预用 `"protocol": { "gatePermissions": false }` 或 `"permissionMode": "agent"`，但此后其工具操作不经 wayang 审批。

## 常见配置任务

- 定并发数：`worker.maxConcurrency` 是全局上限——最多同时跑几个 worker，与 worker 个数无关。受机器与 provider 限流约束，建议从 3 起，看到限流报错再调。
- 给 worker 加能力：把标签写进 `capabilities`（如 `"test"`、`"docs"`），并在 `description` 里说清楚，controller 按这些信息决定把任务分给谁。
- 限制可见目录：用 `permission.globalAllowedDirs`（所有任务读写免审批）与 `permission.sensitiveDirs`（命中需审批）。敏感目录列表优先级高于一切 allow 规则，只能选"问"或"拒"（`sensitiveMode`）。只给单个任务放行用 add_task 的 `allowedDirs`。
- 让 add_task 的工作区落在 home 外：`permission.extraWorkspaceRoots` 列出根目录（如 `/codev`），声明的 `workspace` 指向其内路径才放行；默认一律拒绝并提示改用 `allowedDirs`。
- controller 与 worker 用不同模型：定义两个 provider 与两个 `models` 条目，分别用 `controller.model` 与 `worker.model` 引用：

```json
{
  "providers": {
    "strong": { "baseURL": "https://api.anthropic.com", "apiKey": "sk-a" },
    "cheap": { "baseURL": "https://api.deepseek.com/v1", "apiKey": "sk-b" }
  },
  "models": {
    "sonnet": { "provider": "strong", "name": "claude-sonnet-4-20250514" },
    "deepseek-chat": { "provider": "cheap", "name": "deepseek-chat", "contextWindowTokens": 128000 }
  },
  "controller": { "model": "sonnet" },
  "worker": { "model": "deepseek-chat", "maxConcurrency": 3 }
}
```
- 调思考强度、开关思考：优先用模型的「高级配置」。登记进内置推荐的模型直接在 Controller / Puppet 卡上选档位（型号清单见 `models.<key>.reasoning`）；没登记的在模型弹窗的「高级配置」里勾档位、写映射，定义一次两个角色共用。
- 只调参数、不涉及档位的写法，放进 `controller.requestParams` / `worker.requestParams`，原样发给端点；桌面端设置页在 Controller / Puppet 两张卡上各有一行「额外请求参数」。例如 Qwen 的思考预算（文档写明不能与 `reasoning_effort` 同时设置，所以用了预算就把思考强度留空）：`{"thinking_budget": 8192}`。

## 常见报错与改法

配置有问题时，交互模式下启动会报错退出并提示 `Run \`wayang\` without arguments to configure.`；server 模式会抛出 `Invalid config: <错误>`。下表"你会看到"为程序打印的原文（`<id>` 是你配置里的 worker ID）：

| 你会看到 | 怎么改 |
| --- | --- |
| `workers.<id>.type "foo" is not supported (allowed: claude-code, acp, codebuddy, opencode)` | type 拼错了，改为四个合法值之一 |
| `workers.<id>.type is required (allowed: claude-code, acp, codebuddy, opencode)` | 缺少 type 字段，补上 |
| `workers.<id>.command is required for type "acp" (set workers.<id>.command to the ACP agent executable)` | 通用 acp 行必须写 `command`，填该 CLI 的可执行文件名 |
| `workers.<id>.<key> is not supported for type "claude-code" (claude-code uses cliPath)` | claude-code 行混入了 ACP 字段，删掉 `command`/`args`/`env`/`protocol`/`trustUpdatesAfterCancel` |
| `model reference is not configured (bind controller.model / worker.model / workers.<id>.model)` | `controller.model` / `worker.model` 没有绑定，且 `WAYANG_*` 环境变量不齐全；补上 `model` 绑定，或设齐三个环境变量 |
| `controller.model "foo" is not a known model (available: ...; or use "provider/model")` | `model` 既不是 `models` 的键，也不是 `"provider/model"` 组合；检查拼写或改成组合写法 |
| `models.<key>.provider "foo" not found` | `models` 条目指向的 provider 不存在，检查 `providers` 的键 |
| `providers.<name>.baseURL is required` | 该 provider 缺 base URL，填上 `baseURL` |
| `providers.<name>.apiKey is required (set WAYANG_LLM_API_KEY or configure in config file)` | key 缺失，填进文件或设环境变量 |
| `models.<key>.contextWindowTokens must be a positive integer (got ...)` | 该字段须为正整数 |
| `controller.reasoningEffort must be one of none, minimal, low, medium, high, xhigh, max, disabled, enabled (got ...)`（`worker.reasoningEffort` 同） | 推理档位只能是这九个值之一；不想设就删掉这个字段（留空不等于写 `null`） |
| `controller.requestParams must be an object (got ...)`（`worker.requestParams` 同） | 额外请求参数必须是一个 JSON 对象；数组、字符串、`null` 都不行，不想设就删掉这个字段 |
| `controller.requestParams must not override "messages"` | 额外请求参数里不能写 `model` / `messages` / `tools` / `tool_choice` / `stream` / `stream_options`，这些是 wayang 自己要发的请求结构；删掉报错指名的那个键 |
| `models.<key>.reasoning.levels may only contain none, minimal, low, medium, high, xhigh, max, disabled, enabled (got ...)` | 档位名只能取这九个值之一；厂商的特殊写法（如混元的 `no_think`）写在 `map` 里，不当作档位名 |
| `models.<key>.reasoning.map needs levels: set ...` | 没有档位不能只写映射：先写 `levels`（或把模型 ID 换成内置推荐里登记过的） |
| `models.<key>.reasoning: level ... has no entry in the reasoning map` | 映射要覆盖每一个档位：给报错指名的那一档补一项，或去掉这个档位 |
| `models.<key>.reasoning.map.<档位> must not override "messages"` | 映射的值和额外请求参数一样不能写 `model` / `messages` / `tools` / `tool_choice` / `stream` / `stream_options` |
| `permission.sensitiveMode must be 'ask' or 'deny' (got ...)` | 改为 `ask` 或 `deny` |

另外两处不会报错但要留意：`maxConcurrency` 填 0 或负数不会被拦截，请自行填 ≥1 的整数；`maxTurns`/`cliPath` 写在 ACP 类 worker 上无效，会各提示一次 no effect。

## 已知限制

通用 `acp` worker 只根据协议版本判断是否就绪；如果你的 CLI 还没登录，可能表现为启动后长时间无响应，而不是明确的"请先登录"提示。遇到这种情况，先在终端手动跑一次该 CLI 并完成登录，再回来用 wayang。
