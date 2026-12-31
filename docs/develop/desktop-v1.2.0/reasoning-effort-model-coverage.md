# 方案：思考强度——内置型号走下拉，其余走角色的额外请求参数

- 线：`release/desktop/1.2.0`；只读调研，未改代码。
- 类型：功能迭代。规模 **S**。
- 前置：#153 已合入 release（PR #165）：role 级 `reasoningEffort`、七值枚举、内置型号表、按表拦截的下拉。
- **状态**：方案稿 v5（2026-12-26），待维护者评审。评审通过前不进入编码。
- **修订说明**：本版替代同名的上一版「型号表配置化」。上一版要重定义档位、加六种参数写法、登记四十多行，维护者认为太重，改为「内置的走下拉 + 额外请求参数兜底」。
- **v3 改动**（评审意见）：重名时改为**额外请求参数优先**（D3）。
- **v4 改动**（评审意见）：额外请求参数改挂在**角色**上（`controller` / `worker`），不挂模型条目——两个角色绑同一个模型时各带各的参数，不必建两个条目（D6）。
- **v5 改动**（评审意见）：模型条目不带默认值，已定（D7）。角色换绑模型时清掉思考强度和额外请求参数，前端按型号记住每个角色上次的设置，切回来还原（§3.7，D8、D9）。

---

## 0. 结论先行

| 诉求 | 结论 |
| --- | --- |
| 内置的常见模型能下拉选思考强度 | 保留 #153 的下拉和型号表，只往表里补行。补的都是「参数名和档位名一样」的型号，纯数据，不改代码 |
| 没匹配到的模型也能兼容 | Controller、Puppet 各有一个 `requestParams`（额外请求参数），内容原样并入请求体。下拉不可选时走这里 |
| 两者关系 | 两张卡上「额外请求参数」始终存在，是兜底。匹配到的模型两个都能用；重名时额外请求参数优先 |
| 两个角色绑同一个模型要不同设置 | 下拉和额外请求参数都在角色上，各选各的、各写各的 |
| 角色从模型 A 换到模型 B | A 上的思考强度和额外请求参数不带到 B：换成 B 上次用的设置，没有就清空。前端按型号记住每个角色的设置，切回 A 时还原 |

---

## 1. 竞品怎么做（2026-12-26 调研）

| 产品 | 哪个模型支持什么，放在哪 | 用户能不能自己传参数 |
| --- | --- | --- |
| ZCode（本机安装包） | 厂商登记表：每个模型声明允许的档位，以及每个档位往请求里合并什么字段 | 能，OpenAI 兼容厂商支持额外请求体 |
| OpenAI Codex（源码） | 一份模型目录，每个模型写明支持的档位；档位值是开放字符串 | 只能配地址、请求头、协议 |
| OpenCode | 直接用社区目录 models.dev | 能，配置里按模型覆盖 |
| Aider | 一张 YAML 表，按模型名匹配 | 能，`extra_params` |
| Continue | 内置模型信息 | 能，`extraBodyProperties` |
| Open WebUI | 没有登记表 | 能，「高级参数」逐个加 |
| Cherry Studio、LobeChat、Roo Code | 登记表 + 各家的发送写法写在代码里 | 不能或没查到 |

ZCode、Codex、OpenCode、models.dev 是我从安装包、源码、官方文档、公开 JSON 里直接读到的。其余来自调研摘要，带原文引用，没有逐条复核。

两点结论：

- **没有哪家靠「每家厂商写一个适配」来兼容。** 都是两层：一份描述模型能力的数据，加一个让用户自己传参数的口。
- **各家的控制方式归一后只有三种**：档位（`reasoning_effort: "high"`）、开关（`enable_thinking: false` 或 `thinking.type`）、预算（`thinking_budget`）。models.dev 就是按这三种登记的。

本方案取最轻的组合：数据层只保留现有的型号表并适度补行，其余全部交给用户传参。

---

## 2. 现状（已核实，行号为 #165 合入后）

思考强度已经是角色级的，配置、热更、生效、设置页四段通道都是现成的，额外请求参数原样复用。

| 东西 | 位置 |
| --- | --- |
| 角色上的现有字段：`controller.model` / `controller.reasoningEffort`，`worker.model` / `worker.reasoningEffort` | `packages/protocol/src/types/config.ts:313-338` |
| 加载期校验（角色两段共用一个循环） | `config.ts:640-651` |
| 热更线格式：`RoleModelPatch`（省略保留，`null` 清空） | `packages/protocol/src/types/config-update.ts:62-65`；解析 `:270-282`（`update_controller_model`）、`:283-293`（`update_worker_settings`） |
| core 落盘：`applyRoleModel`；每个热更候选都先过一遍 `validateCanonicalConfig` | `packages/core/src/services/config/config-update.ts:117-121`、`:154`、`:277`、`:289` |
| core 把角色字段叠加到模型上 | `packages/core/src/infra/system-context.ts:110-120`；叠加函数 `packages/core/src/services/config/model-resolution.ts:49` |
| core 建模型实例；全仓只有这一处 | `packages/core/src/services/agents/model-factory.ts:13`，调用点 `base-agent.ts:147`、`:157` |
| 何时生效 | Controller 每轮开始时重取（`controller-agent/turn-run.ts:38`）；Puppet 每次派发时取（`task-execute-engine/worker-dispatch.ts:157`） |
| 桌面端热更计划：每个角色一次请求，绑定和强度一起发 | `apps/desktop/src/shared/config-update-plan.ts:156-176` |
| 桌面端草稿：`setReasoningEffort`、`boundModelId`、`planModelChange`（改绑时只有新型号不支持当前档位才提议清空） | `apps/desktop/src/renderer/shared/lib/config-draft.ts:101`、`:115`、`:132-144` |
| 改绑的两个入口：卡片上的模型下拉（带确认框）、模型条目改模型名 | `settings/agent-group.tsx:164-212`；`settings/provider-card.tsx:129`、`:273`、`:281-284` |
| renderer 现在没有任何 localStorage / sessionStorage 用法 | 全仓搜索无命中 |
| 设置页两张卡的思考强度行；对未登记型号的提示 | `apps/desktop/src/renderer/main-window/components/settings/agent-group.tsx:65`、`:118`；`reasoning-effort-row.tsx:49` |
| 输入类字段的现成草稿：`useDraftSection`（干净时才跟随已提交值） | `settings/draft-section.ts:27` |
| 内置型号表 | `packages/protocol/src/types/reasoning-effort.ts:45-51`：`glm-5.3`、`glm-5.4`、`deepseek-flash`、`deepseek-v4-flash`、`deepseek-v4-pro` |

旁路调用用的是同一个模型实例：压缩摘要（`packages/core/src/services/agents/context/compaction.ts:45`、`:115`）与工具修复、任务标题（`controller-agent/tool-call-repair.ts:144`、`:153`）直接拿 agent 的实例发。

发送通道已实测（`ai@6.0.218` / `openai-compatible@2.0.87`，假 `fetch` 截获流式与非流式路径的真实请求体）：`createOpenAICompatible` 的 `transformRequestBody` 钩子拿到的是已含 `temperature`、`max_tokens`、`reasoning_effort` 的完整请求体，在它上面铺的字段既能加非标准字段（`enable_thinking`、`thinking`），也能覆盖这几个已有字段。这个钩子是 SDK 的正式配置项。

---

## 3. 方案

### 3.1 新字段：`controller.requestParams` / `worker.requestParams`

```json
"controller": { "model": "qwen-max",  "reasoningEffort": "high" },
"worker":    { "model": "qwen-plus", "requestParams": { "enable_thinking": false } }
```

- 类型：`Record<string, JSON 值>`，可选。不写就不发任何东西。
- 校验（加载期与热更期同一个循环拦，`config.ts:640-651`）：
  - 必须是对象，不是数组或字符串。
  - 键不能是 Wayang 自己发的结构字段：`model`、`messages`、`tools`、`tool_choice`、`stream`、`stream_options`。写了报 `controller.requestParams must not override "messages"`。
- 挂在角色上，和 `reasoningEffort` 同一个位置。两个角色绑同一个模型条目，各带各的参数，不用建两个条目。
- 角色换绑模型时不带到新型号：这些设置是给原来那个型号用的，换了型号可能不适用。前端按型号记住每个角色上次的设置，切回来还原（§3.7）。

### 3.2 内置型号表补行（只改数据）

补的都是「发 `reasoning_effort`、档位名原样」的型号。七值枚举已经覆盖，不需要新档位名、不需要新写法。

| 厂商 | 模型 ID | 档位 |
| --- | --- | --- |
| Kimi | `kimi-k3`、`kimi-k3.1-pro`、`kimi-k3.1-pro-highspeed` | low / high / max |
| MiniMax | `minimax-m4`、`minimax-m4-highspeed`、`minimax-m3.1-flash` | low / medium / high / xhigh / max |
| StepFun | `step-5` | low / medium / high / xhigh / max |
| StepFun | `step-5-preview`、`step-3.7-flash` | low / medium / high |
| xAI | `grok-4.7`、`grok-4.6` | low / medium / high / xhigh |
| xAI | `grok-4.5` | low / medium / high |
| xAI | `grok-4.3` | none / low / medium |
| Qwen | `qwen4-max`、`qwen4-35b-a3b` | none / low / high / xhigh |
| Qwen | `qwen3.8-max`、`qwen3.8-flash`、`qwen3.8-27b`、`qwen3.6-flash`、`qwen3.8-omni-flash` | none / low / medium / xhigh |
| Qwen | `qwen3.8-2.4t-a95b` | low / medium / xhigh（仅思考模式） |

取值均核对过官方文档，来源见文末。Qwen 只登记有实际区别的档位：文档里被映射掉的取值不列，如 `qwen4-max` 的 `medium` 实际跑 high。

现有测试只钉了已有的 GLM、DeepSeek 行和「枚举恰好七值」，加行不用改测试。

### 3.3 两者怎么配合

| 情况 | 行为 |
| --- | --- |
| 型号在内置表里 | 下拉可选，和现在一样。额外请求参数也能填 |
| 两者都设了，字段不重名 | 都发。例：下拉选「高」+ `{"thinking": {"type": "enabled"}}` |
| 两者都设了，字段重名 | **额外请求参数优先**：温度、最大输出、思考强度（发为 `reasoning_effort`）与它重名时，以额外请求参数为准。两处提示：额外请求参数下方「将覆盖：思考强度、温度」；思考强度行下「已被额外请求参数覆盖」 |
| 型号不在内置表里 | 下拉不可新设（现状不变）。提示改为指向同一张卡下方的额外请求参数：「该模型未登记思考强度档位，可在下方『额外请求参数』里设置」；已经写了 `reasoning_effort` 的，提示改为「由额外请求参数设置（reasoning_effort: low）」 |
| 两个角色绑同一个模型 | 下拉各选各的，额外请求参数各发各的，互不影响 |
| 厂商不认某个参数 | 端点的报错原样显示，不悄悄吞掉 |

为什么重名时让额外请求参数优先（评审意见）：它是手写的最后一道口子。典型场景是内置表的档位和用户的端点对不上——表里登记的是 low / high，用户的网关其实收 xhigh，或者下拉的值被网关改写。这时用户只能靠额外请求参数纠正，如果它反而输给下拉，就只剩「把下拉清空」一条路。代价是下拉显示的值可能不是实际发出去的，所以思考强度行必须提示「已被覆盖」，不能静默。

### 3.4 core 怎么发

- `ResolvedModel` 加 `requestParams`。在 `system-context.ts:115`、`:119` 两处，照 `withReasoningEffort` 的写法把角色的 `requestParams` 也叠加到解析结果上。`fromModelConfig` 不动。
- `model-factory.ts` 的 `createModel` 给 SDK 传 `transformRequestBody`：请求体是 SDK 生成的完整字段，把 `requestParams` 铺在它上面，同名键以 `requestParams` 为准（§2 的实测）。`requestParams` 为空时不传这个钩子，请求体与现在逐字节相同。
- `base-agent.ts` 不动。

作用范围与「思考强度」下拉不同，需要知道：

- 思考强度在 `base-agent.stream` 里发，只作用于主循环。
- 额外请求参数挂在模型实例上，**这个角色的 agent 发出的每个请求都带**，包括压缩摘要、工具修复、任务标题这些旁路调用。这是对的：「Puppet 不要思考」说的是这个角色，不是它的某一次调用。副作用是开了思考的角色，压缩摘要时也会思考。

### 3.5 热更

搭现成的角色通道，不新增方法：

- `RoleModelPatch` 加 `requestParams`，语义与 `reasoningEffort` 相同：省略保留，`null` 清空，对象整体替换（不深合并）。
- 桌面端热更计划里和模型绑定、思考强度放进同一次请求，绑定和参数不会分开生效。清空即时生效，不需要重启。
- 绑定要等重启时（新模型还没到 server），参数也一并等重启，与思考强度同规则（`config-update-plan.ts:167-174`）。
- 生效时机：Controller 下一轮，Puppet 下一次派发。

### 3.6 设置页

- Controller、Puppet 两张卡各加一行「额外请求参数」，紧跟思考强度。**始终显示**：一个 JSON 文本框，提示「原样发给厂商，留空不发送」，下面是保存 / 取消。草稿用现成的 `useDraftSection`，只有干净时才跟随已提交值，不会有 #161 那种打字被回弹的问题。
- 保存时解析：不是合法 JSON 对象就地报错、保存不可点；清空后保存等于删除字段。
- 重名提示：解析出的键里有 `reasoning_effort`、`temperature`、`max_tokens` / `max_completion_tokens` 时，文本框下方列出「将覆盖：思考强度、温度、最大输出」中命中的项。
- 思考强度行（`reasoning-effort-row.tsx`）读同一个角色的 `requestParams`，按 §3.3 改提示文案。
- onboard 向导不摆这一行，做法同 `showPrompts`。
- 模型弹窗、模型小卡不改。
- 改绑模型时不再弹「切换模型并恢复默认思考强度？」的确认框：设置不会丢，结果就在同一张卡紧挨着的两行上。模型条目改模型名的那个弹窗里，原来的「保存后恢复默认强度」提示改成说明换成了什么（D9）。

### 3.7 换模型时：按型号记住每个角色的设置

配置里始终只有角色当前型号的那一份思考强度和额外请求参数。记忆是前端的一份缓存，只负责换模型时填回去，不参与发送。

- **规则**：角色绑定的型号变了（下拉改绑、改条目的模型名、解绑），该角色的思考强度和额外请求参数换成新型号记住的那一份，没有就清空。同一个型号、只换了条目或平台，不算换型号。
- **记住的时机**：离开一个型号的那一刻，把这个角色当时的两项设置记到它名下；两项都空就不留条目。手写配置、导入配置里带进来的设置因此也能被记住，不需要在每次保存时另挂一个钩子。
- **两个入口共用一个函数**：卡片上的模型下拉和模型条目改模型名，现在都调 `planModelChange`（`config-draft.ts:132-144`）。给它多传一份记忆：输入是旧配置、新配置、记忆，输出是要提交的配置和更新后的记忆；提交前把记忆落盘。
- **存储**：renderer 的 localStorage，键 `wayang.roleModelMemory.v1`，内容是「角色 → 型号 ID → 设置」。读不出来或写不进去时退回内存，行为等同只在本次运行内有效。这是 renderer 第一次用 web storage（D8）。
- **和 #153 现状的区别**：现在改绑时，只要新型号也支持当前档位，思考强度会原样留着；改后一律换成新型号自己的设置。

---

## 4. 没内置的厂商怎么写

以下写在 Controller / Puppet 卡片的「额外请求参数」里。写法都核对过官方文档，放进 `docs/guides/configuration.md`，设置页的提示文字也指向那里。

| 厂商 / 型号 | 额外请求参数 | 说明 |
| --- | --- | --- |
| Qwen 混合思考：`qwen3.7-max` / `-plus` / `-flash`、`qwen3.6-plus`、`qwen3.5-plus` / `-flash`、`qwen-plus`、`qwen-flash` | `{"enable_thinking": false}` | 只有开关，没有档位 |
| Qwen 预算：`qwen4-max`、`qwen3.8` 系等 | `{"thinking_budget": 8192}` | 文档写明不能与 `reasoning_effort` 同时设置，所以预算和思考强度下拉二选一 |
| 腾讯混元：`hy4`、`hy4-flash` | `{"reasoning_effort": "no_think"}` | 默认 high。关闭写作 `no_think` |
| 腾讯混元：`hy3` | `{"reasoning_effort": "low"}` / `"high"` / `"no_think"` | 同上 |
| 豆包 Seed 2.2：`doubao-seed-2-2-turbo-261215` | `{"reasoning_effort": "minimal"}` 关闭；`"low"` / `"high"` / `"max"` | 关闭写作 `minimal` |
| 豆包 Seed 2.1 / 2.0：`doubao-seed-2-1-pro-260915`、`doubao-seed-2-0-pro-260215` 等 | `{"reasoning_effort": "none"}` 关闭；`"low"` / `"medium"` / `"high"` | 标准写法，只是 ID 带日期没登记进表 |
| MiniMax：`minimax-m3` | `{"thinking": {"type": "disabled"}}` | 没有档位 |
| 小米 MiMo：`mimo-v2.6-flash` / `-pro` / `-pro-ultraspeed` | `{"thinking": {"type": "disabled"}}` | 没有档位 |
| 讯飞星火：`spark-x` | `{"thinking": {"type": "disabled"}}` 或 `"auto"` | 默认开启 |

混元的旧平台（`api.hunyuan.cloud.tencent.com` 上的 `hunyuan-*` 型号）2026-06-22 起已下线，现在是 TokenHub 上的 `hy4` / `hy4-flash` / `hy3`，端点 `https://tokenhub.tencentmaas.com/v1`。

---

## 5. 边界

| 场景 | 行为 |
| --- | --- |
| 想覆盖 `messages`、`tools`、`stream` 等结构字段 | 校验期拒绝，报错指明是哪个键 |
| 写了厂商不认的参数 | 端点的报错原样显示 |
| 角色换绑模型 | 思考强度和 `requestParams` 换成新型号记住的设置，没有就清空；旧型号的设置记在前端，切回来还原（§3.7） |
| 记忆的适用范围 | 按型号 ID 记，不分条目、不分平台：同一型号在两个条目上共用一份记忆。只存在于桌面端设置页，CLI 和手改配置不经过它 |
| 记住的参数后来厂商不认了 | 端点的报错原样显示，用户改掉即可 |
| 两个角色要同一份参数 | 各填一次。只有两个角色，最多多贴一次 |
| 同名型号在不同平台取值不同（如 `deepseek-v4-pro`） | 内置表按模型 ID 登记，不分平台，维持 #153 的现状。额外请求参数不分平台，用户自己保证 |
| 第三方 worker（`workers.<id>`） | 不涉及。它们不经 `createModel` 发请求（`worker-dispatch.ts:174-190`），没有可加的地方 |
| Anthropic 兼容端点 | 不支持（同 #153） |
| OpenAI | 仍等带 tools 的 spike（同 #153） |

---

## 6. 决策点

| # | 决策 | 建议 |
| --- | --- | --- |
| D1 | 字段叫什么 | `requestParams`。业界也叫 `extra_body`，但那个名字对不看英文文档的用户不直观 |
| D2 | 这一行怎么摆 | 始终展开的 JSON 文本框（如 §3.6）。备选：平时只显示「未设置 / N 项」，点「编辑」才展开——卡片更矮，多一个展开状态。都是 JSON 文本框，不做逐行「参数名 / 值」（嵌套值它要多处理） |
| D3 | 与 Wayang 字段重名时谁优先 | 额外请求参数优先（评审意见），理由见 §3.3 |
| D4 | 额外请求参数是否作用于压缩摘要等旁路调用 | 是。它是角色的要求，不是某一次调用的要求 |
| D5 | 是否给内置表补 §3.2 的行 | 补。纯数据，不改代码，常见的型号就能直接下拉 |
| D6 | 挂在哪一层 | **角色**（已定）。备选见下 |
| D7 | 模型条目是否也带一份默认值，角色覆盖 | 不做（已定）。备选见下 |
| D8 | 按型号的记忆存多久 | 存 localStorage，重启后还在。序列化只有十几行，而「这个型号上次的设置」隔几天切回来还能用才符合直觉。备选：只放内存，重启即忘，省掉序列化 |
| D9 | 换模型时还弹不弹确认框 | 不弹。设置不会丢，卡片上紧挨着就能看到结果；两个模型来回切时每次都弹很烦。备选：值有变化时弹一个说明框 |

**D6 备选：挂模型条目。** 和温度同级，「模型条目 = 怎么调这个端点」。但两个角色要不同参数就得建两个条目，维护者已否掉。

**D7：模型也带一份，角色覆盖。** 维护者已决定不做。记下取舍，以后要用可以再加：

- 收益小。Wayang 只有两个角色，「绑同一个不常见模型、两个角色要同一份参数」最多多贴一次。
- 每个旋钮变成两个出处。角色行要区分「继承自模型」和「角色覆盖」，模型弹窗多两项，用户得知道先看哪、后看哪。
- 改动面最大。模型条目、`ModelPatch`、`ModelDefinition` 两处白名单、模型表单都要动；模型那一份经 `update_model` 只能设不能清，清空要重启。

以后要加也不返工：角色这边的字段、通道、表单原样保留，只在底下垫一层模型默认值。

---

## 7. 测试与验收

**protocol**

- `controller.requestParams` / `worker.requestParams` 校验：合法对象通过；数组、字符串、`null` 报错；含保留键报错且文案指明键名。
- `update_controller_model` / `update_worker_settings` 带 `requestParams` 对象通过；`null` 通过；非法形状 → `INVALID_PARAMS`。

**core**

- 叠加：同一模型条目，controller 带 A、worker 带 B，`ctx.controllerModel.requestParams` 与 `ctx.workerModel.requestParams` 各是各的。
- 假 `fetch` 截获请求体：
  - 只设 `requestParams` → `{"enable_thinking":false}` 在请求体里；
  - 下拉「高」+ `{"thinking":{"type":"enabled"}}` → 两个字段都在；
  - 下拉「高」+ `{"reasoning_effort":"low"}` → 请求体里是 `"low"`（额外请求参数优先）；
  - 温度 0.3 + `{"temperature":0.9}` → 请求体里是 `0.9`；
  - `requestParams` 为空 → 请求体与改前相同。
- 热更：`update_controller_model({ requestParams: null })` 后 `ctx.controllerModel.requestParams` 为空；带保留键 → 拒绝，live config 不变。
- 旁路调用：用同一个模型实例发摘要请求，请求体带 `requestParams`。

**desktop**

- 行：填合法 JSON 保存后 config 里是对象；非法 JSON、非对象就近报错且保存不可点；清空保存后字段删除；有未保存改动时外部刷新不冲掉草稿。
- 热更计划：设置 → `update_controller_model` 的 `requestParams` 为对象；清空 → `null`，不进 `restartRequired`；绑定要等重启时参数一并进 `restartRequired`。
- 提示：额外参数含 `reasoning_effort` 时思考强度行显示「已被覆盖」；未登记型号显示新文案。
- 换模型（`planModelChange` + 记忆）：A 上有设置 → 换到 B，配置里两项清空、记忆里有 A；B → A 还原；在 B 上另设后切回 A，A 是 A 的、B 记着 B 的；解绑后清空，重新绑回还原；两边都没设置时不写记忆。
- 条目改模型名走同一规则；两个角色绑同一个条目各记各的；型号 ID 只差大小写不算换型号。
- 存储：内容损坏按空处理；写入失败不抛错。
- 改绑后的一次热更：同一个角色请求里带 `model`、`reasoningEffort`（值或 `null`）、`requestParams`（值或 `null`）。
- 改绑不再出现确认框；`model-effort-reset-dialog` 相关测试改为断言两行的值。

**手验**

- 两个角色绑同一个未登记的型号，各写不同的强度参数，各发一轮，抓到的请求体不同且与厂商文档一致。
- 绑一个内置表里的型号，下拉选一档，再在额外请求参数里写一个不重名的参数，两个字段都出现在请求体里。

**门槛**：`pnpm run lint`、`pnpm exec vitest run`、`pnpm run build`。

实施顺序：① protocol 字段、校验、热更线格式 → ② core 叠加与 `transformRequestBody` → ③ 设置页的行与提示 → ④ 换模型记忆 → ⑤ 内置表补行 → ⑥ 配置指南。

---

## 附：CHANGELOG 条目草稿（`apps/desktop/CHANGELOG.md` › v1.2.0 › 桌面端 › 功能迭代）

- **思考强度支持更多模型**：内置型号表新增 Kimi K3 系、MiniMax M3.1 / M4 系、阶跃 Step 5 系、xAI Grok 4.3–4.7、Qwen4 与 Qwen3.8 系，这些模型可以直接在 Controller / Puppet 卡上下拉选思考强度。同时两张卡各新增「额外请求参数」：一段 JSON，原样发给厂商，两个角色绑同一个模型也可以各带各的参数。没登记进内置表的模型（如 Qwen 的开关型型号、腾讯混元、豆包、MiniMax-M3、小米 MiMo、讯飞星火）用它自己写思考开关，各家写法见配置指南。额外请求参数与温度、最大输出、思考强度重名时，以额外请求参数为准，设置页会提示哪些项被覆盖。角色换绑模型时，这两项不再沿用到新型号，改为恢复新型号上次用的设置，没有则清空；切回原型号自动还原。此为 core / protocol 行为，随桌面包内联生效，CLI 下次发版再记进它的 CHANGELOG（方案：`docs/develop/desktop-v1.2.0/reasoning-effort-model-coverage.md`；延续 #153）

---

## 来源（厂商取值，2026-12-26 核对）

- Qwen：[API 参考](https://help.aliyun.com/zh/model-studio/qwen-api-via-openai-chat-completions)、[深度思考](https://help.aliyun.com/zh/model-studio/deep-thinking)
- Kimi：[Chat API](https://platform.moonshot.cn/docs/api/chat)
- MiniMax：[OpenAI 兼容 API](https://platform.minimax.io/docs/api-reference/text-openai-api)、[模型对比](https://platform.minimax.io/docs/guides/text-models-matrix)
- 混元：[TokenHub 深度思考](https://cloud.tencent.com/document/product/1823/131208)、[迁移公告](https://cloud.tencent.com/document/product/1729/131925)
- StepFun：[Chat Completions](https://platform.stepfun.ai/docs/en/api-reference/chat/chat-completion-create)
- xAI：[Reasoning](https://docs.x.ai/docs/guides/reasoning)
- 豆包：[深度思考](https://docs.volcengine.com/docs/ark/deep-thinking)
- MiMo：[OpenAI API](https://mimo.mi.com/docs/en-US/api/chat/openai-api-post)
- 讯飞：[HTTP 协议](https://www.xfyun.cn/doc/spark/X1http.html)
- models.dev：[models.dev](https://models.dev)

## 2026-12-30 预设复核（#153）

内置表按模型 ID 精确匹配。48 个原有 ID 保留，新增 52 个 ID，其中包括托管平台的独立名称和快照。同一模型的不同服务可能接受不同参数，使用未列出的别名或自定义网关时，仍以模型高级配置为准。

- [智谱深度思考](https://docs.bigmodel.cn/cn/guide/capabilities/thinking)明确列出 GLM-5.3-Flash / FlashX 的 API 三档 `low / high / max`。标准 API 不接受 `medium`。GLM-5.2 只列实际有区别的 `none / high / max`，更早的混合思考模型用 `thinking.type`。
- [Kimi](https://platform.kimi.com/docs/api/chat) K3.2 Flash 支持五档，K3 和 K3.1 Pro 仍为三档。K2.6 用 `thinking.type`，K2.7 Code 不允许关闭。[阶跃](https://platform.stepfun.ai/docs/en/api-reference/chat/chat-completion-create) Step 3.5 Flash 2603 只有 low / high。
- [百炼 Chat Completions](https://help.aliyun.com/zh/model-studio/qwen-api-via-openai-chat-completions)和[深度思考](https://help.aliyun.com/zh/model-studio/deep-thinking)列出了带前缀的直供 ID、千问开源版、快照及开关支持范围。Qwen3.7 Max 在 2026-05-20、Qwen Plus 在 2025-04-28、Qwen Flash 在 2025-07-28 前的日期快照不继承当前开关。Qwen3.8 2.4T 仅支持思考模式，保留原三档。
- [火山方舟](https://docs.volcengine.com/docs/ark/deep-thinking)按平台 ID 登记豆包、GLM、Kimi 和 DeepSeek。[DeepSeek 原生 API](https://api-docs.deepseek.com/api/create-chat-completion)明确接受 `reasoning_effort: none`，保留现有四档。百炼的部分版本只列三档，按独立 ID 登记。
- 复核上方来源中的 MiniMax、xAI、混元、MiMo、星火，未调整已有 ID 的档位。OpenAI 仍遵循原定的带工具调用验证要求，未启用未经验证的预设。
