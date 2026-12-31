# Changelog — CLI

CLI（`apps/cli`，npm 包 `@wayang-ai/cli`，tag `v*`；`packages/core` / `packages/protocol` 内联进 bundle，随 CLI 一起发）的版本记录。

当前 CLI 版本 1.0.0；自工作流按产品拆分起（AGENTS.md「版本迭代流程」），CLI 发版记录在本文件顶部追加——每个 tag 一个 `## vX.Y.Z (日期)` 段落，`release.yml` 以该段落存在为发版前置条件。

下方 ≤1.0.0 的段落为桌面与 CLI 的合并记录，以 CLI 为主：当时两者同一条版本线、同一个 tag。更早的版本（0.2.0 – 0.7.2）见归档 [docs/changelog/CHANGELOG-0.2-0.7.md](../../docs/changelog/CHANGELOG-0.2-0.7.md)。桌面端自 1.0.1 起独立记录，见 [apps/desktop/CHANGELOG.md](../desktop/CHANGELOG.md)。

## Unreleased

尚未发版。以下为随桌面端 1.2.0（`desktop-v1.2.0`）内联生效的 core / protocol 变更，条目抄自 [apps/desktop/CHANGELOG.md](../desktop/CHANGELOG.md) 的 v1.2.0 段；CLI 收口时按实际 diff 校准，补上版本号与日期。

### 体验优化

- **controller 派工指引补 worktree 场景**：controller 系统提示词的 add_task 指引补充 worktree 兄弟目录的正确姿势（workspace 指向 worktree 或显式 allowedDirs），避免实施类任务在 worktree 里逐文件触发权限审批。

### 功能迭代

- **Server 分阶段启动，客户端连接时主动查询就绪状态**。桌面端和 CLI 通过 `hello` 获取协议版本、服务实例、可用能力与启动进度。配置和工作区就绪后即可通过 `list_skills` 查询与 Agent 共用的技能列表；新装技能或更改技能目录后，重启 Server 生效。Server 可停在配置就绪，会话列表与最近消息预览可通过 RPC 浏览；空白对话首次发送时才创建会话，打开历史对话时按需恢复，两者复用同一进程和连接。
- **Controller 和 Puppet 可分别设置思考强度**。`models` 条目按模型列出可选档位，改档或恢复「模型厂商默认」无需重启；Controller 下一轮生效，Puppet 下次派发生效。切换到别的型号时，思考强度换成那个型号上次的设置。回放记录保留当步使用的档位。本版不支持 Anthropic 扩展思考。
- **补全思考强度预设**。GLM-5.3-Flash 和 FlashX 可选 low、high、max，GLM-5.2 可选 none、high、max；补充 Kimi、阶跃、千问、豆包、DeepSeek 等模型和托管版本的档位，修正早期千问快照错误显示思考开关的问题。
- **思考强度支持更多模型，没登记的模型可以自己写参数**：内置型号表新增 Kimi K3 系、MiniMax M3.1 / M4 系、阶跃 Step 5 系、xAI Grok 4.3–4.7、Qwen4 与 Qwen3.8 系。Controller / Puppet 各新增「额外请求参数」：一段 JSON，原样发给厂商，两个角色绑同一个模型也可以各带各的参数；与温度、最大输出、思考强度重名时以额外请求参数为准。角色换绑模型时，这两项恢复新型号上次用的设置，没有则清空，切回原型号自动还原。
- **模型高级配置：推理档位与参数映射可以按模型设置**：模型条目可定义和排序该模型的推理档位、写每个档位发给厂商的请求字段（一段 JSON）；不写就用内置推荐，留空即沿用、写了即覆盖，定义一次两个角色共用。内置推荐补上腾讯混元、豆包 Seed 2.x、MiniMax-M3、小米 MiMo、讯飞星火与 Qwen 混合思考系列。行为变化：档位发给厂商的字段跟着模型走，对该角色的所有请求生效，包括上下文压缩等内部调用（以前只有主循环带）。

## v1.0.0 (2026-12-02)

1.0.0 是一次结构性版本：代码拆成 monorepo，发布物迁到新包名 `@wayang-ai/cli`，配置收敛为一种规范写法；桌面端从无到有。CLI 的使用方式不变——命令仍是 `wayang` / `waya`。

> npm 上的 `@wayang-ai/cli@1.0.0-alpha.1` 是打通自动发布流水线时手动发的占位包，不含代码，不是正式版本。

### 升级须知

- **安装命令变了**：npm 包从 `wayang-ai`（停在 0.9.9）迁到 `@wayang-ai/cli`——`npm install -g @wayang-ai/cli`。
- **配置收敛为一种规范写法**：provider 只写连接信息（`baseURL` / `apiKey`），模型写成顶层 `models` 的命名条目，controller、worker 与第三方 worker 用 `model` 引用；权限只有 `sensitiveDirs`。1.0 之前的写法（provider 上的 `modelName`、`controller.provider` / `worker.provider` 绑定、`permission.deniedDirs`、`workerRunTimeoutMs`、worker 类型的旧拼写）在 CLI 加载时自动翻译一次——不改写配置文件，启动时逐条说明翻译了什么。
- **桌面端只认规范写法**：导入 CLI 配置时由桌面端翻译；桌面端自己保存的配置里出现旧写法会报错，并提示重新配置。
- **K / M 统一按 1024 算**：上下文窗口的默认值从 256000 改为 262144（256 × 1024）。
- **停用的第三方 worker 不再校验**：`enable: false` 的行可以不合法（例如还没填完），启用时才检查；controller 的可用 worker 列表里不再有停用的行。

### 桌面端（新）

Wayang 有了 macOS 桌面应用（Apple Silicon），和 CLI 共用同一个 server、同一份配置。

- **首启配置**：欢迎页 →「模型」「Agent」两步 → 确认页，确认页上每张卡片都能原地修改，整份配置合法才能进入应用。磁盘上已有 CLI 配置（`~/.wayang.config.json`）时可以一键导入，不合法的第三方 worker 行会被置为停用并逐条说明原因。配置不完整时再次启动，欢迎页提供「修改现有配置」，直接落到没填完的那一步。
- **会话页**：与 Controller 对话。思考过程逐字流式显示并带耗时；Controller 的提问换成回答面板——一次多题、每题可跳过、选项末尾固定有「其他（自行输入）」。时间线把背景事件（worker 信号、只有工具调用或只有思考的步骤）折成一行概要，点开平铺、组头吸顶；worker 的提问 / 权限申请与 Controller 的回应成对显示，可互相跳转；向用户的提问与回答收成一张可折叠的「问 → 答」卡。左侧的轮次导航条跳到任意一轮提问；输入区带连接状态、任务与 worker 计数、上下文占用圆环。
- **Worker 面板**：右上角常驻「N Worker 运行中」指示器——hover 出一张磨砂玻璃卡片面板（任务名 / 类型与已运行时长 / 最新进展与时间），点击固定成对话区旁的一栏（对话区宽度平滑变化），再点收起。点卡片在侧边页里读这个 Worker 的会话：一个 Worker 一个 tab、宽度可拖、顶部是默认收起的任务详情；运行中可取消任务，结束后显示结果横幅；会话只读，停在底部时自动跟随。
- **设置页**：模型 / Agent / 权限 / 工作区 / 高级 / 关于 六个分组。provider 与模型在弹窗里增改、卡片保持只读；输入类字段有改动才出现保存 / 取消，校验就近显示；保存后能热更的立即生效，需要重启的项常驻提示并列出是哪些、带「重启」按钮；「关于」分组显示当前版本与仓库地址。
- **会话切换**：右上角【…】菜单——新会话 / 历史会话（按时间与摘要列出），切换后界面重放目标会话。
- **稳定性**：server 进程意外退出后自动重连并恢复会话；同一时间只允许一个应用实例。
- **装包**：`electron-builder` 打出 `Wayang-<version>-arm64.dmg`，应用图标按 Apple 图标网格生成；dev 模式的数据与日志收在仓库目录（`.wayang-desktop/`），多份 checkout 可以同时跑。推 `desktop-v<version>` 的 tag 即由 GitHub 的 arm64 macOS runner 自动构建并发布 GitHub Release，与 npm 发布的 `v*` tag 靠前缀分流、互不触发。

### CLI 与核心

- **思考过程流式显示**：推理增量实时进入会话（原来要等整段流结束才一次性出现）；长思考计入空闲看门狗的进度，不再可能撞上 5 分钟的空闲超时。
- **中断时保留输出**：停止（终端按 ESC / 桌面端点「停止」）时，已经输出的思考与正文留在会话里并标「已被中断」，不再整条丢弃；残缺的思考不回放给模型。
- **提问工具改名**：controller 问用户 `inquire` → `ask_user_question`，worker 问 controller `ask_controller` → `ask_question`。`ask_user_question` 一次可问 1–5 题，结果是问题与答案成对的列表；用户跳过的题回 `[SKIPPED]`，controller 按稳妥的默认决定、不再追问。终端版逐题弹出、Esc 跳过当前题；重启后不再残留没人能答的提问。
- **忙碌时可继续发送**：controller 忙碌时 Enter 照常发送，消息进入时间线末尾的待处理段（置灰、带「待处理」分界线与计数），被处理后移回时间线。
- **中止不再留错误行**：流式调用被中止后，会话里不再落一条「This operation was aborted」；空闲超时的中止如实报「LLM call idle timeout」。
- **controller 能增量读 worker 的会话**：新增只读 RPC `worker_conversation`——worker 在跑读内存、结束后读落盘记录，按条目偏移量增量读取；桌面端的 Worker 侧边页走这条通道。
- **claude-code worker 的 `cliPath` 支持裸命令名**：在 PATH 与常见安装目录里解析，也可写绝对路径或留空（等价于 `claude`）。

### 仓库与工程

- **monorepo**：`apps/{cli,desktop}` + `packages/{core,protocol}`，子包前缀 `@wayang-ai/*`；turborepo 编排构建 / lint / 测试；`check:boundaries` 检查依赖方向与跨包 import。
- **发布链路**：对外唯一发布物 `@wayang-ai/cli`，`core` / `protocol` 内联进 bundle、自包含。tarball 含三个入口——`cli.js`（TUI）、`server-entry.js`（无头 server）、`mcp-bridge-entry.js`（ACP worker 用的 MCP 桥，版本与发布物一致）。release workflow 对 prerelease 版本按首段打 dist-tag（alpha / beta / rc），不顶掉 latest。
- **文档**：README（英文 + 中文）按拆包后的现状重写；配置指南只讲规范写法；desktop 设计文档与 monorepo 设计文档按落地现状重写。

### 已知限制

- 桌面端 dmg 是 ad-hoc 签名、未公证：本机可直接运行，别的 Mac 上下载来的会被 Gatekeeper 拦——对外分发要等 Developer ID 证书。

## v0.9.9 (2026-11-24)

### 修复

- controller compact 后消息序列无 user 角色、MaaS 网关 400（#95）：compaction 改为「全量摘要 + 保留区」——summarizer 仍压缩全部条目，但摘要不再拼进 system prompt，而是以 user 条目（`[Conversation Summary]` 开头）追加在会话末尾；保留区按 token 预算回退（预算随窗口缩放：max=clamp(窗口×25%, 4k, 16k)、min=max/2，窗口 ≥64k 时才与旧行为 16k/8k 一致，更小的窗口按比例缩小——8k 窗口下 4k 地板已等于窗口一半；累计到 ≥min，或再加一条会超 max 时停，entry 边界优先于预算——只在条目之间停、工具调用与其结果同条目不拆开，没有更大的 turn 对齐边界），近期消息在摘要与保留区各存一份原文；compact 标记以 System 条目（`compactMeta.summaryEntryUuid` 指向摘要条目）插在保留区与摘要之间，转换器只回放新格式标记，旧格式标记（`content` 即摘要）不重复进消息流；保留区覆盖全部条目时跳过本次 compaction；旧会话恢复仍走 system prompt 注入摘要（`compactSummary` 只服务 legacy 恢复），新 compaction 不再写该字段。「无摘要」路径（summarizer 失败降级半截断等）的首条 user 角色由两套并列逻辑保证：worker 重建请求时前置自己的 `seedContent`（压缩续跑说明 + 当前任务），controller 侧由 `ensureUserTurn` 注入，两边以注释约定保持同步。
- compaction 期间 ESC 误判（#95）：`dynamicState.compacting` 在 `performCompaction` 期间置位（finally 复位），状态栏显示 `compacting…`；`resolveEscapeAction` 在 compacting 时返回 `none`（不触发 abort）——compaction 不可取消，避免「按了 ESC 但 compact 仍完成」的界面与实际状态不一致。

### 变更

- 配置协议升级（#88）：provider 只保留连接信息（type / baseURL / apiKey），模型下沉为顶层 `models` 命名条目；controller / worker / workers.<id> 通过 `model` 引用。`SystemContext` 以 `ResolvedModel` 把解析后的模型传给各 agent 与请求参数：`temperature` / `maxOutputTokens` 仅在 `models` 条目 / 内联对象显式声明时随请求发送——`provider/model` 组合串无处声明、一律不发送，models 条目与组合串也不继承 provider 上的这两个废弃值（provider 上仅记录、不进请求，legacy 直连同样如此）；claude-code worker 把模型名传给 SDK，ACP 行记录「配置的模型未使用」后忽略。旧的 provider.modelName / contextWindowTokens 标为废弃但保持向后兼容（作为该 provider 的默认模型；窗口预算仍生效——models 条目未声明窗口时继承 provider 的值），旧配置行为完全不变。文档：configuration.md 新增「models 与 model 引用」章节与旧→新配置迁移表，README / zh-CN 示例迁移到 models + model 引用；另新增一套 parallel-stream W logo（SVG / PNG / banner / favicon）。
- puppet worker 上下文压缩（#90）：worker 接入 ContextManager，按 `contextWindowTokens` 的 60% 阈值在每步之后（下一步请求之前）压缩，压缩不计入 `maxTurns` 步数；token 估算（压缩预算判定共用同一 helper）改为 ASCII 约 4 字符/token、非 ASCII（CJK/全角等）每字符 1 token——原 chars/4 对中文低估约 4 倍，压缩会触发过晚；每步真实 usage 写入 `dynamicState.contextUsage`（与 controller 同结构）；压缩条目带 `compactMeta` 写入 worker conversation.jsonl，`read_worker_conversation` 把它压成一行；摘要失败降级半截断并记日志，同一 run 最多压缩 5 次，超限只截断并 warn；摘要/标记/降级流程抽成 agent 无关的 `context/compaction.ts`，controller 复用同一实现。
- bash 能力表补齐（#86）：新增 23 个命令分类（校验和类 `sha256sum` / `md5sum` / `shasum` / `cksum`、`gh` 的 list / view / auth status 只读子命令、`git` 扩展只读子命令与 list-only 标志、`node` / `python` / `npm` 的纯版本探测、只读 `awk` 脚本等），并拆解 9 类包装器 / 复合形态（字面量赋值前缀、`timeout` / `watch` 启动器、`xargs`、`cd` 链含 `;`、字面量 `for` 循环、命令替换、进程替换等），共 115 条表驱动用例；拆解只给 gate 一个更明确的命令，解析不了仍 ask，破坏性 / 可执行任意代码的形态保持人工确认。
- 新增 worker 工具 inspect_json 与 run_process：inspect_json 以 RFC 6901 JSON Pointer 结构化读取 JSON 字段（默认脱敏 apiKey/token/secret/password/authorization/cookie——read_file 的 redact 与 inspect_json 共用同一敏感键名单，凭据写进 headers 的常规做法也覆盖、默认 4000 字符截断、invalid JSON / 无效 pointer 返回结构化错误；路径校验复用 read_file 同一套，workspace 内不审批、workspace 外 ask；不支持 JSONL）；run_process 以 argv 数组直接 spawn（不经 shell、默认 120s 超时 SIGTERM→3s 后 SIGKILL、stdout/stderr 各自按 maxOutputChars 截断、background 模式写 `.agents/tmp/run-process-<ts>.log` 并立即返回 pid），执行任意代码一律 ask 且 reason 带 argv 原文、不参与审批记忆复用；worker 提示词同步引导：结构化读 JSON 用 inspect_json、常驻/长进程用 run_process 而非 bash 后台命令。

## v0.9.8 (2026-11-20)

### 修复

- ACP worker 收尾契约自相矛盾（#83）：提示词不再禁止输出最终摘要，改为要求回合结束前最后一条消息即交付物（改了什么 / 验证结果 / 遗留），并写明该 worker 没有 done/fail、回合结束即表达完成；end_turn 分支与本回合 trim 后正文 ≥8 字符的有效正文要求对齐，正文不足时归入 agent_ended_unexpectedly 并给出可区分的错误文案「ACP worker ended the turn without a final summary」，不再出现「completed 但 summary 为空」；cancelled 残留规则（按回合隔离、≥8 字符、cancelFact 优先）保持不变。
- controller 提示词对第三方 worker 工具面的描述与实际不符（#84）：ACP 一行改为按真实注入工具面描述（update_progress + ask_controller，无 done/fail，完成由回合结束表达）；claude-code 一行按实际补上「只有 ask_controller」的说明。

## v0.9.7 (2026-11-10)

### 修复

- add_task 的 workspace 参数补边界校验（#77）：realpath 归一后必须在 home 内、命中敏感路径拒绝、软链按真实路径判定、先校验后 mkdir；新增 permission.extraWorkspaceRoots 显式放行并在会话日志审计
- controller 拒绝权限后 ACP worker 不再终止：拒绝以系统提示重投给 agent，仅重投预算耗尽或真取消时终止；agent 正常 end_turn 不再被 denial 覆盖，被拒后的合规收尾不再被判失败（判据：本轮为重投回合且本回合有 trim 后 ≥8 字符的有效正文且非外部取消，三条件同时满足才把残留的 cancelled 判为 completed；重投证据与正文长度按回合隔离，不沿用 run 级累计）
- 修复（安全）：bash 能力判定含未分析内层命令时不再携带 askPaths，避免审批记忆静默复用导致内层危险命令被执行（回归用例：src/services/tools/permission-rules/__tests__/permission-askpaths-reuse.test.ts）

### 变更

- 移除 worker 运行时长限制：删除墙钟判定、RunWallWatchdog、硬编码的 12 轮上限；交互类超时（审批、inquiry、LLM idle、握手）保留
- maxTurns 语义统一：未配置或非法值即不限制（非法值打一条 warn），合法正整数生效；puppet 改为读配置，claude-code 共用同一解析；ACP 不消费该配置
- puppet 步数耗尽不再报 completed，改为失败并注明 Reached step limit
- worker 提示词补收尾契约：完成必须调 done 附结论摘要（改了什么、验证结果、遗留），无法完成必须调 fail 附原因与已完成部分；最终答复且本轮无工具调用时先自检该调哪个，禁止只输出文本静默结束、禁止用 done 掩盖未完成，长任务按可验收步骤 update_progress，减少 puppet 无结论收尾
- 上下文压缩触发阈值从 90% 调整为 60%：上下文用到 60% 即压缩，更早释放上下文

### 重构

- 权限层收敛：八张命令表合并为 command-tables 单一来源；三套传输层（middleware / ACP bridge / claude-code）统一到 PermissionTransport；home 读收窄改为校验入参；复用 isPathWithin；内层命令 fail-closed 并入 unknown 能力

## v0.9.6 (2026-11-10)

### 修复

- bash 权限门由"无路径即放行"改为能力判定（#51）：每条命令按 read / write / inert / exec / network / unknown 分类；工作区内读写放行；无副作用命令（sleep / true / false / : / pwd / whoami / id / date / test / [ / exit / which / command -v / echo / printf，且整段无重定向、无 `$` / 反引号动态构造、无以 `/` 或 `~` 开头的路径参数）按 inert 静默放行，`date` 带 `-s` / `--set`（设置时钟）例外，按 read-only-unverified 升级审批；越界写、解释器与脚本内联、launcher 内层、动态构造（$ 命令位、here-doc/here-string 接 shell、进程替换、source）一律要求审批；新增 matchedRule：exec-capability / network-capability / dynamic-shell / unknown-capability / write-scope，审批记录可直接看出拦截原因。

## v0.9.5 (2026-11-09)

### 修复

- 并发审批响应失效导致 worker 挂起（#69）：`respond_permission` 不再把一切未命中折叠成单一的 false，而是区分 `resolved` / `already-resolved` / `expired` / `worker-closed` / `not-found` 五种结果回给 Controller，worker 不再陷入无解的等待；审批请求 id 改为防碰撞分配并校验重复登记（重复 id 不再静默覆盖待决条目而丢掉首个等待者），worker 重新接线时先结算并清理旧的 resolver 再登记新的。

- opencode 权限闸四处缺口（#62）：注入失败的任务结果透传具体原因（`agent-error` 文案回退链补 `reason`，不再显示「未知错误」）；继承的 `OPENCODE_CONFIG` 由静默告警改为 fail-closed 校验——ruleset 含 ask-all 规则且 `allow` 规则仅限显式只读豁免表（`read`/`grep`/`glob`/`list`，精确匹配、不接受前缀/子串）才放行，否则拒绝启动（无匹配规则即默认拒绝）；门禁文件移入 worker 专属目录（`workers/<workerId>/`），不再与并发 worker 共享、也不再有清理竞态，run 结束统一删除；`permissionMode:'agent'`（优先级高于 `gatePermissions`）会跳过权限闸注入这一行为，在设计文档（04/05 分册、冻结页）、README 与配置指南中补齐说明。

- wayang 自家 MCP 工具白名单漏判真实工具名：deferred-executor 包装层把真实工具名放在 `rawInput.params.toolName`，白名单原先只读外层 `name` 与 `rawInput.toolName`，导致 `update_progress` / `ask_controller` 被当成普通工具走审批。现按 `params.toolName` → `rawInput.toolName` → `name` 顺序解析并规范化，白名单仍是 `update_progress` / `ask_controller` 的精确枚举；解析不出身份、仿冒服务器名或未列出的自家工具一律 fail-closed 转审批。

### 改进

- `/tasks` 与 `/workers` 展示信息补齐（#49，展示层范围）：每行改用短 id（`#尾号`，重号回退全 id）与任务标题（缺失回退描述首行摘要），标题/结果/错误按面板宽度自适应分配列宽，80 列下每任务仍为单行不溢出；新增 `/tasks <id>`（全 id / 前缀 / `#尾号`，歧义时列出候选）按需详情视图：完整描述、错误与结果换行展示并封顶，worker 会话与 transcript id、时间戳、workspace；`/workers` 每行补充 worker 类型、所属任务标题与运行/空闲时长（多阶段 worker 显示上阶段摘要）；斜杠面板从单个 Text 块改为逐行渲染并以 `wrap="truncate"` 兜底；`/cancel` 同样支持 id 引用解析。

### 文档

- worker 通用行为规范并入 prompts（#71）：把 0.9.4 期间 Controller 反复纠正的问题收敛成一份共享的 Work discipline 段落，注入 puppet prompt 与第三方 worker 的 `<Rules>` 块，覆盖改动边界（只改任务范围内文件）、Git 与工作区卫生（不丢弃他人改动、只暂存自己的变更）、取证效率（先定位再读文件、不做全仓扫描、预算与卡住的调用如实上报）、敏感数据脱敏、以证据支撑的验收报告。Controller 侧同步补齐归因规范：任务描述固定写明排除项与工具预算，`respond_permission` 只批准具体操作而不再按类别或「自家工具」整类放行，输出根因前必须有第一手证据，二次复验失败时回到最初假设。

## v0.9.4 (2026-11-09)

### 新增

- ACP worker 注入 `wayang` MCP server，暴露 `update_progress` 与 `ask_controller` 两个工具（仅文本进度、无百分比）；`update_progress` 为进度上报主路径，`session/update` 文本降为降级路径。
- 进度兜底：连续 60s 无 `update_progress` 上报时，自动播报最新一条完整回复（上限 20000 字符）；最终回合的回复只进任务结果，不重复播报。
- agent 不接受 `mcpServers` 时只重试一次并 fail-soft 降级，任务不失败。

### 修复

- ACP 降级进度只播报最后一个消息片段、丢失前面的内容（#64）：改为播报 transcript 最新一条完整回复原文，不重复播报。
- wayang 自身 MCP 工具（`update_progress` / `ask_controller`）此前未命中白名单、落入 fail-closed 审批：改为按精确枚举豁免；仿冒服务器名与未列出的工具仍需审批。

## v0.9.3 (2026-11-07)

### 新增

- 新增通用 ACP worker 类型 `acp`：由 `workers.<id>` 的 `command`（必填）/ `args` / `env` / `permissionMode` / `protocol` / `trustUpdatesAfterCancel` 声明式驱动，无需为每个 ACP CLI 新增子类；就绪判定沿用基类默认（`protocolVersion === 1`），取消后更新默认丢弃（`trustUpdatesAfterCancel` 可改为信任）。
- 类型改名：`codebuddy-acp` → `codebuddy`，`opencode-acp` → `opencode`。旧值仍可用：配置解析出口（`loadConfig`）将其规范化为新值并输出弃用告警，存量配置无需改动。

### 改进

- `BaseAcpWorker` 的 `buildLaunch` / `isReady` / `stopPolicy` 由 abstract 改为带默认实现的可选 override（通用启动透传、`protocolVersion === 1` 就绪检查、中性保守停止策略 5000/2000/取消后不信任），codebuddy / opencode 两个专用类的实测覆写保持不变。

## v0.9.2 (2026-11-06)

### 修复

- ACP worker 区分权限拒绝来源：policy 硬拒绝与审批超时不再统一映射为 `Aborted`，分别报 `Permission denied by policy: <tool>` 与 `Permission request timed out: <tool>`；真取消与 abort 清理路径保持不变（#56）。
- ACP 回合循环重构：按「我们是否发过 session/cancel」而不是 agent 返回的 stopReason 归因回合结束，新增 `our_timeout` 类别区分协议超时与用户取消；policy / timeout 拒绝不再一次即终止，改为把脱敏后的拒绝原因以 `[SYSTEM NOTICE]` 注入下一轮 prompt 继续执行（同一 key 最多 1 次、每次 run 最多 3 次）；新增六个护栏：单 run 最多 12 回合、连续 2 个拒绝回合熔断、连续 2 回合无进展终止、墙钟 30 分钟上限、拒绝补发配额、同 key 配额。用户主动拒绝与 `permissionMode=agent` 的协议级拒绝不注入、不补发（#56）。
- claude-code worker 接入任务级审批记忆与 grant：`canUseTool` 消费与 puppet 相同的 `reusableGrantKeys`，同一任务内同一 key 不再重复询问，任务结束统一失效（#58）。

### 改进

- `/tasks` 每行补充 worker 类型、耗时与结果/错误摘要，失败任务显示 error 摘要；`list_tasks` 对 `result` / `error` 统一按工具输出上限（默认 20000 字符）截断并标注省略（#49）。
- bash 判定兜底：`xargs`、`find -exec/-execdir/-ok`、`eval`、`cd <dir> && ...`、脚本文件（`bash script.sh`）、复合关键字（`for/do/then` 等）这些含内层命令但未递归解析的形态，由 `allow(no-path)` 升级为 `ask`，reason 指明形态；只读命令与带显式路径的普通命令行为不变（#51）；同一 issue 的行为细化：开头仅以 `&&` 相连的单段字面量 `cd <dir>` 链不再一律 ask，而是以 workspace 为基准 cwd 用逐段推进的局部游标做绝对化与规范化（realpath 最深已存在祖先 + 补齐不存在尾部），再按敏感清单与边界判定放行，越界或命中敏感仍 ask 并在 reason 中指明 cd 目标与解析出的绝对路径，变量 cd（`cd $X`）、子 shell（`(cd …)`）、`cd -`、pushd/popd 与 `;` 相连形态维持 ask。注：0.8.4 曾冻结该范围，本版恢复。

## v0.9.1 (2026-11-05)

### 文档

- README 增加 ACP worker 接入说明：codebuddy / opencode 的安装前置、workers 配置示例、默认启动命令与覆盖方式、权限闸（含 opencode 默认注入 ask-all 的 OPENCODE_CONFIG 与 `protocol.gatePermissions` 开关）、能力与限制、设计文档索引（#59）。
- 修正 v0.9.0 段落中日志轮转的表述，与实现一致（单文件 10MB 上限、保留 3 份历史）（#60）。

## v0.9.0 (2026-11-05)

### ACP worker 适配层（Refs #25）

- 新增协议层 `src/services/acp/`：自实现 ndjson 分帧与 JSON-RPC（零新增依赖）、超时矩阵、错误分类、取消时序（session/cancel → 宽限 → SIGTERM → SIGKILL）、pending 请求收敛。
- 新增 worker 层 `src/services/agents/acp/`：BaseAcpWorker 骨架 + codebuddy-acp / opencode-acp 两个 provider 薄类；事件映射按 toolCallId 合并，兼容 codebuddy 的「空首事件三段式」与 opencode 的「首事件即全量」；回合内 transcript 写入与信号通道复用既有实现。
- 权限：ACP request_permission 接入既有 decideToolAccess 与任务级审批记忆；optionId 按 kind 选择（不依赖顺序与字面值），未知形态 fail-closed；审计新增 allowed / granted-by-memory 决策与 transport/provider 字段。
- 接线：`WORKER_TYPES` 增加两种类型；WorkerConfig 支持 command/args/env/protocol/permissionMode；引擎 worker 分发与接线改用能力探测替代 instanceof；controller prompt 标注 `[acp:<provider>]`；provider 默认 emoji。
- 实测：codebuddy 2.180.0 与 opencode 2.2.5 的 initialize / session/new / prompt / cancel 全链路跑通（耗时基线见设计文档 07 分册）。
- opencode 权限闸：其默认权限为全放行，不注入配置时 bash 与文件写完全不经 wayang 审批。本版在 opencode provider 默认注入 ask-all 的 `OPENCODE_CONFIG`；可用 `protocol.gatePermissions=false` 关闭（会告警），父进程已有 `OPENCODE_CONFIG` 时不覆盖（会告警），闸文件写入失败则直接失败，绝不无闸启动。
- 拒绝语义：agent 被拒后以 stopReason cancelled 收尾，本版按「本回合拒绝次数」区分——拒绝映射为 `failed("Permission denied by user: <tool>")`，真取消仍为 `Aborted`。
- 真机验收测试为 opt-in（`ACP_REAL_CODEBUDDY=1` / `ACP_REAL_OPENCODE=1`），另含受控 PATH 的 opencode CLI 缺失 fail-fast 用例（默认常跑）。

### 大文件拆分（Refs #50）

- 拆分 7 个超过 500 行的源文件（permission-rules 1832 / task-execute-engine 1488 / claude-code-worker 1186 / controller-agent 924 / shell-lexer 606 / worker-transcript 573 / input-area 530），纯搬移并保留原路径门面；src 下已无 >500 行源文件。

### 日志与缓冲（Fixes #52, #53）

- DEBUG 级 LLM 调用日志默认只记元数据（model / 消息数 / token 估算）；全量 prompt 需 `WAYANG_LOG_PROMPTS=1` 且强制脱敏，单条日志从约 286KB 降到百字节量级。
- 日志按大小轮转（单文件 10MB 上限，保留 3 份历史），总量有界；resume 不读日志，行为不变。
- 工具结果写入 transcript 增加统一上限（`WAYANG_TOOL_OUTPUT_MAX_CHARS`，默认 20000，保留头尾并标注省略）。

### 修复

- `resolveAcpTimeouts` 不再把 protocol 中的非超时键（capabilities、gatePermissions）当作超时值校验；此前用户一旦配置 `protocol.capabilities` 该 worker 必然启动失败。

### 文档

- ACP 设计文档改为 v3：索引页 + `docs/design/acp/` 分册（协议、骨架、providers、权限、配置、测试、就绪）+ 冻结页「实测勘误」；codex 不在本版范围。

### 已知限制

- 权限策略硬拒绝（`sensitiveMode: 'deny'`）与权限超时引发的 cancelled 仍映射为 Aborted（Refs #56）。
- 冻结页原规划的 fake-acp-agent e2e 夹具未交付，暂以 worker 层 fake + 协议层真子进程 + 真机 opt-in 测试替代。
- claude-code worker 的 `setSignalContext` 尚不接收 grants/approvalMemory，任务级审批记忆对 claude-code 不生效。

## v0.8.4 (2026-11-05)

### 路径语义与 CLI

- `~` 展开与读策略边界拆分（#47）：`~` / `$HOME` 的展开结果恒与 shell 一致（锚定进程 `$HOME`），权限边界（敏感列表与 read-within-home 的锚点）是另一个概念——生产环境二者同为用户主目录，但策略锚点可注入（测试），展开绝不跟随它。此前二者共用「策略 homeDir」展开，当锚点偏离进程 `$HOME` 时，`read_file('~/x')` 打开的文件与 `cat ~/x` 不同，权限门裁决的也是另一条路径。
- 删除「从 sessionDir 反推用户主目录」的逻辑（#47）：engine、controller agent 与 Claude Code worker 三处均改为直接取进程 `$HOME`。此前 `--home-dir` 指向自定义目录时，反推出的「用户主目录」等于该目录，读边界与敏感列表全部锚在错误的位置。
- 统一 `~` 展开器：read_file / write_file / edit_file / search_files / search_content / add_task 的 workspace 声明全部走同一个 `expandHome`（锚定进程 `$HOME`），`$HOME` / `${HOME}` 前缀同样展开，`~user` 仍不展开（无法安全解析，门按 `home-other-user` 询问）。bash 侧 `$HOME` 替换与候选展开同样改锚进程 `$HOME`，`cat ~/x` 与 `cat $HOME/x` 在裁决上等价。
- CLI：`--home-dir` 更名 `--wayang-root`（默认 `~`，即 `$HOME`），语义不变——它是 wayang 运行时状态的根目录（数据在 `<root>/.wayang`，配置在 `<root>/.wayang.config.json`），从来不是操作系统用户主目录。`--home-dir` 保留为弃用别名，使用时警告一次；两者同时给出时 `--wayang-root` 优先。
- 全局技能目录跟随 wayang 数据目录（`<wayang-root>/.wayang/skills`，默认 `~/.wayang/skills`），不再硬编码进程主目录。
- Claude Code worker 自动放行 wayang 自家 MCP server 的工具（`mcp__wayang__*`，如 ask_controller）：它们是面向 controller 的工具而非文件 IO，若被「未识别工具」分支拦下，需要 controller 审批才能调用的 ask_controller 会死锁。其它 server 的 MCP 工具（`mcp__other__*`）仍按未识别工具询问。

### 权限

- bash 只读命令分类（#47）：引入显式只读命令表，段首命令命中即判 read，命令替换内部与顶层共用同一张表。判定前剥离 sudo / env / nohup / time / nice / ionice / command / exec / builtin 等前缀与前导变量赋值；git 只放行 status、log、diff、show、rev-parse、ls-files、blame、grep、describe、shortlog 与 branch -a / remote -v。写动词、写 flag、真实重定向仍优先判写；不在表内一律 unknown。这里的 fail-closed 是**方向口径**上的，不产生审批：unknown 只表示「方向未知」——它不吃 read-within-home、敏感命中仍按读判，本身既不是 ask 也不是 deny；没有任何路径候选的命令（`ls -la`、`npm test`、`git status`）照旧默认 `allow`（`matchedRule: 'no-path'`）。唯一会因此升级成 ask 的是「命中只读表、但该表声明的延迟条件无法验证」（`sed -f`、脚本里可执行或可写），记 `read-only-unverified`。
- 危险命令 tier 与路径判定口径统一：危险关键词（rm / sudo / chmod / chown / mkfs / dd / shutdown / reboot / kill -9）改为在「命令位置」判定，不再用行首正则。此前 `rm -rf x` 走 `ask(dangerous-bash)`，而 `nohup rm -rf x` / `nice rm -rf x` / `env FOO=1 rm -rf x` 因为正则不认 wrapper 前缀落到 `allow(no-path)`——现在两条路径读同一个命令词，`sudo rm -rf x` 仍 `ask`。
- `bash -c` / `sh -c` 内层命令递归判定：识别 bash / sh / dash / zsh 的 `-c`（含 `-lc` / `-ic` 组合与 `--command`），取脚本文本递归走同一套规则，结果按更严格者合并（deny > ask > allow）并保留内层命中条目与方向：`bash -c "cat ~/.ssh/id_rsa"` → `ask(sensitive-list)`、`bash -c "rm -rf /"` → `ask(dangerous-bash)`、`bash -c "cat /etc/hostname"` → `ask(outside-all)`、`bash -c "ls -la"` → `allow`。深度上限与命令替换共用（5 层），超限、引号不闭合、脚本由变量或命令替换拼成一律 ask；`bash script.sh`（无 `-c`）行为不变。剩余绕过面（xargs / find -exec / eval / cd 跟踪）见 #51。
- 审批 description 显示真实解析路径：`~` / `$HOME` 与权限门使用同一个 `expandHome`，并优先复用门已确认的 `resolvedPath`。此前 `read_file ~/.wayang.config.json` 在审批与 TUI 里显示成 `<workspace>/~/.wayang.config.json`；`~user` 无法解析时保留原文并标注。
- allow 决策写审计：审计枚举新增 `allowed`，在 allow 快路径执行前落一条记录（matchedRule / access / resolvedPath / operation / taskId / workerId / toolName / ts）。不记命令原文，与既有立场一致：决策可观测，内容不可观测。
- 收紧 sed 的只读准入：脚本按白名单校验，`e` / `w` / `W` / `r` / `R` 命令与 `s///e` 等 flag 一律不判只读，`-f script.sed` 因无法在判定期确认同样不判只读。
- 敏感写改为审批：敏感命中不再是「不可审批」，而是「不可静默」——敏感列表仍压过所有 allow 规则，命中只可能是 ask 或 deny。默认 `sensitiveMode: 'ask'` 时读写都走审批（请求带命中条目、来源、路径与方向），`sensitiveMode: 'deny'` 时读写都直接拒。`matchedRule` 统一为 `sensitive-list`，方向由审计的 `access` 字段承载，旧的 `sensitive-list-write` 移除。
- 任务级审批记忆（#46）：同一任务内，同一路径的读方向批准一次后不再重复询问；key 为「方向 + 规范化路径」，文件工具与 bash 共享；敏感命中、写方向、deny 结果永不记忆；任务进入 completed / failed / cancelled 即清除，不跨任务、不跨 session、不持久化。新增 `permission.approvalMemory: 'task' | 'off'`（默认 `task`）。审计新增 `granted-by-memory` 决策与 `grantId` 字段。

### 说明

- 本版尚未发布到 npm；发布由 `v0.8.4` tag 触发。
- 权限改造在 0.8.x 收口，后续版本不再扩展该范围。

## v0.8.3 (2026-11-04)

### 权限

- `~/.wayang` 与 `~/.wayang.config.json` 移出敏感列表：它们属于 wayang 自身的运行时数据（会话、审计、worker 临时文件）与配置，不再按敏感条目判定。第三方凭据（`.ssh`、`.aws`、`.npmrc`、`.docker/config.json` 等）保持敏感，读仍审批、写仍硬拒。`SENSITIVE_FILENAMES` 表随之删除。

### 工作区

- 新增通用工作区 `~/.wayang/workspace`：不关联代码库、或用户未指定目录的任务（调研、资料整理、起草文档）在它下面执行，首次使用时自动创建。
- `add_task` 的 workspace 支持 `~` / `$HOME` 展开，声明的绝对路径不存在时自动创建；无法解析或创建时任务不创建，不再静默回落到默认工作区。
- worker 与 controller 的提示词统一临时文件约定：中间产物放任务 workspace 内的 `.agents/tmp/`，不用 `/tmp`、不写用户主目录或仓库根；controller 派发任务时在描述里交代这一点。

### 文档

- AGENTS.md 增加临时文件约定小节；权限设计文档同步 0.8.3 的放行范围。

### 说明

- 本版尚未发布到 npm；发布由 `v0.8.3` tag 触发。

## v0.8.2 (2026-11-04)

### 构建与发布

- 新增 GitHub Actions 发布流水线（.github/workflows/release.yml）：推送 v* tag 时自动执行 lint、全量测试与构建，校验 tag 与 package.json 版本一致、目标版本尚未发布，再以 npm Trusted Publishing（OIDC）发布，无需长期 token，自动生成 provenance。手动 dispatch 默认 dry-run。
- 本版本无功能变更，仅用于打通自动发布链路。

## v0.8.1 (2026-11-04)

### Features

- **敏感列表命中改为审批并留审计（#24、#35 的一部分）**：denylist 更名为 sensitiveList；读方向的命中不再直接拒绝，转为 controller 审批（请求里带命中条目、命中来源 segment/filename/pair/home-default/config-dir、规则与读写方向，批准后可读原文，拒绝不泄露内容）；写方向仍硬拒且不可被 allowedDirs / task allowedDirs / workspace 覆盖。批准、拒绝、硬拒三种情况都写结构化审计（pino，字段限定为路径、命中条目、taskId、workerId、时间、读写方向、决策、来源，不含文件内容）。新增 permission.sensitiveDirs；旧的 permission.deniedDirs 保留为 deprecated 别名（与 sensitiveDirs 合并去重，首次使用打一次 warn）；新增 permission.sensitiveMode: ask | deny，默认 ask，可用于回到旧行为。
- **bash 丢弃型重定向与只读命令替换豁免（#24）**：新增最小 shell 词法器（不认识构造一律视为无法解析）。输出重定向目标为 /dev/null、/dev/stdout、/dev/stderr 及 fd 复制（2>&1、&>）不再触发审批；真实文件重定向仍按写判定。$(...) 与反引号内为只读白名单命令（cat/ls/grep/head/tail/wc/stat/file/which/command/readlink/echo/printf/date/pwd）时递归判定其路径，嵌套上限 5 层；无法解析一律转审批。
- **TUI 展示任务 workspace 与 /projects（#36）**：/tasks 仅对非默认 workspace 的任务追加 slug 标记，默认任务输出不变；controller 对话流中 add_task 行显示该任务声明的工作区 slug（默认工作区不显示，未知 slug 回退目录名）；新增 /projects 列出本 session 使用过的工作区（slug 与绝对路径一一对应，默认工作区标 *，无数据输出 No projects，长路径按显示宽度中间省略）。
- **controller 启动时加载 AGENTS.md（#38）**：home 目录的 AGENTS.md 作为基线、启动目录的作为补充（冲突以工作目录为准，提示中明确说明），启动时计算一次注入 controller 系统提示；同文件按 realpath 去重，缺失静默跳过，总量上限 32KB 按 UTF-8 字节截断并在字符边界切分、末尾标注。worker 侧按任务 workspace 加载规则的行为不变。

### Fixes

- **/tasks 不再渲染完整任务描述（#39）**：描述按显示宽度截断为单行（80 列上限，CJK/emoji 双宽），列表设 20 条预算且优先保留 pending/running，超出时提示真实总数与未显示的历史条数。修复任务描述很长时 /tasks 导致 TUI 卡死。
- **直接启动时恢复最后活跃的 session（#40）**：默认自动恢复改为按最近活动时间选取（conversation.jsonl 最新条目时间与 meta.lastActiveAt 取较大者，缺失回退 createdAt，再缺失回退索引快照），时间相同按 sessionId 字节序降序做确定性 tie-break。显式 --resume <id> 与交互选择器语义不变。

### Breaking

- **sensitiveList 的读命中由硬拒改为审批**：原先命中即拒绝、无审批通道；现在读方向会向 controller 发起审批，批准后可读原文（密钥等内容可能进入模型上下文，这是有意的取舍）。写方向仍是硬拒。
- **permission.deniedDirs 标记为 deprecated**：仍然生效（与 sensitiveDirs 合并），但首次使用会打印一次迁移提示；后续版本将移除。

### 未纳入本版本

- #24 的后续项：bash 只读命令分类、审批记忆/任务级授权、审批可观测性统计，留待后续版本（设计见 docs/design/permission-policy-0.8.1.md）。

### 验证

- lint（tsc --noEmit + eslint）通过；全量测试 102 文件 / 1685 用例通过；build 成功（dist/cli.js 约 542 KB）。

## v0.8.0 (未发布)

### Features

**任务级 workspace 作用域（#14）** — The workspace is demoted from a process-level argument to a per-task scope, so one resident controller can dispatch workers into several projects. `add_task` accepts an optional `workspace` path (omitted → the current directory); the value is canonicalized and stamped on the task together with its registry slug — a handle assigned once and never reused — so a task really runs where it says it does: worker creation, the puppet tool cwd, the permission boundary, the project-rules lookup and the prompt's `WorkspaceDir` all come from `task.workspace.path` rather than the process workspace, and legacy tasks without a stamp still fall back to it. Workspace identity is also persisted on the session meta, the worker runtime state and the turn envelope. A session accumulates every workspace it dispatches work into (idempotent by canonical path) and is matched — by restore, the interactive session picker and `--resume` — against ANY of them, while legacy single-valued `meta.workspace` and unstamped tasks keep reading as before and are backfilled in memory only. The CLI picker shows each session's workspace handle (one slug, or "first + N" for several), the TUI's status bar tags each worker row with its task's workspace slug (dropped first when the line is short) and the session banner summarizes the same list

**worker 身份补齐与启动信号（#30）** — Every worker signal header now identifies the worker: `[WORKER PROGRESS SIGNAL: TYPE task=<id> worker=<id>]` carries the task and worker segments whenever known (previously only the task id survived rendering, so progress/completed/failed/task_cancelled were anonymous to the controller), and the worker id no longer appears in three different body templates. Two new lifecycle signals make the dispatch states distinguishable: `TASK_QUEUED` (all concurrency slots busy — the task waits, exactly once per task) and `WORKER STARTED` (a worker actually spawned or an idle multi-stage worker was reused, marked `reused`); spawn failures keep the existing FAILED signal. `add_task` returns the started worker's id in its result (or says the task is queued), and `list_tasks` shows each task's worker id, with an explicit "none" while queued. The controller prompt now documents that header format — including the `worker=` segment and its absence while a task is queued — and the queued / started / failed lifecycle

**三层路径允许 + denylist（权限模型）** — Path access is decided by one shared, side-effect-free policy instead of per-tool regexes. Allows come in three tiers — the user's config (`allowedDirs` / `autoAllowRoots` / `deniedDirs`), the task's own `allowedDirs` (declared at `add_task` time, validated against the home boundary and the denylist, stored normalized and deduped, never inherited by another task) and a single approval for everything else — and the built-in denylist outranks all of them. The denylist gained a rule that does not depend on the injected home anchor: sensitive path segments (`.ssh` / `.gnupg` / `.aws` / `.azure` / `.gcloud` / `.kube` / `.netrc` / `.git-credentials` / `.npmrc` / `.pypirc` / `.wayang`, plus `.wayang.config.json` and `.docker/config.json`) are matched as whole segments against every absolute path and denied outright, with no approval prompt, so a credential directory under another root or behind a symlink can no longer fall through to "ask". Paths are canonicalized to their deepest existing ancestor before judging, which closes the symlinked-ancestor bypass, and targets that cannot be determined statically (`~user`, command substitution, output redirection) escalate to approval instead of being allowed silently. Workers are auto-allowed only inside their task workspace, the task's `allowedDirs` and the configured roots — reading the rest of home still asks, because the denylist only covers credentials and tool config, not `.env` files or other projects' sources — and writes are never justified by "inside home" alone. The controller's own `search_files` is read-only and bounded by home (`ask` becomes a hard refusal, since the controller has no approval channel), and the claude-code worker's `canUseTool` routes through the same policy, closing the gap where its regex-only gate let denylisted paths through

**会话独占锁（同一 session 只允许一个实例）** — Two wayang processes resuming the same session used to append to the same `conversation.jsonl` concurrently and interleave unrelated turns. Each session directory now carries an atomic `.owner.json` (`pid` / `hostname` / `startedAt` / `heartbeatAt` / `token`) that the owning process refreshes every 20s and deletes on shutdown; a second process is refused with an explicit error naming the holder's pid and start time, and the client prints next steps (`--resume` to pick another session, `--new` to start a new one) instead of "server exited". A lock whose heartbeat expired (60s) or whose pid is gone is treated as a zombie and taken over, so SIGKILL/crash needs no manual cleanup. Sessions remain independent: different sessions still run in parallel — there is no global single-instance restriction

**add_task 附带目标 workspace 的规则摘要** — The controller's system prompt is built once and shared by every task, so a project's rules file could never live in it — with several workspaces that would leak one project's conventions into another project's work. The rules now travel with the dispatch: `add_task` appends a summary of the TARGET workspace's rules file to its own result, read fresh on every call (nothing cached) and looked up shallowly in that directory only, AGENTS.md before CLAUDE.md. The summary is capped at 40 lines / 2000 characters and its header names the source file, so it is always clear which project's rules were summarized. The read goes through the same permission policy: a file that exists but is denied or unapproved is reported as "unavailable" instead of being silently treated as missing

### Fixes

**窄终端状态栏按显示列排版** — Worker rows in the status bar were fitted by string length, so a double-width (CJK / fullwidth / emoji) task title counted as half its real width and a long row overflowed the terminal, pushing the elapsed time onto a second line. Row fitting now measures display columns (CJK = 2, combining marks = 0), the per-row label is capped by columns rather than code units, and under pressure the workspace slug is dropped first, then the label truncated, while the status and elapsed suffix is always preserved

### Breaking

**`--fresh` 改名为 `--new`** — `-n` and the behavior are unchanged; `--fresh` still parses and means the same thing, but it is no longer advertised in the help text's Options block (a "Deprecated" footer lists it instead). A duplicate `--new` in any spelling (`--new`, `--fresh`, `-n`, also inside a short group) is rejected

**权限命中 denylist 直接拒绝，不再弹审批** — A denylisted path used to reach the controller as an approval request; it is now refused outright, for workers and for the controller's `search_files`. Refusal messages name only the path the caller supplied — never which denylist entry matched, nor where a symlink points — so a refusal discloses nothing new. The claude-code worker's permission verdicts now come from the same policy as the puppet worker's, so its previously silent allowances for denylisted paths are gone

**跨 workspace 复用 idle worker 被拒绝** — A worker's workspace, cwd, permission boundary and the relative-path assumptions in its accumulated context are fixed at construction, so `add_task(assignToWorker=…)` into a different workspace now fails with an explicit "create a new worker instead" message rather than silently re-pointing the run at another directory. Multi-stage reuse within the same workspace is unaffected

**`--resume` 的失败条件变严格** — Resuming a session whose startup directory has since been moved or deleted now fails fast with a message (instead of adopting a nonexistent workspace and failing opaquely on the first restore dispatch), and resuming a session owned by another live process fails with the holder's pid and start time. Both cases print the next steps (`--resume` for another session, `--new` for a fresh one)

