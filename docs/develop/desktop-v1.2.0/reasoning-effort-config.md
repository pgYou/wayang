# 方案（修订 v3）：#153 模型配置支持配置思考强度（controller / puppet）

- 线：`release/desktop/1.2.0`。
- 规模：M 级（protocol 类型 / 校验 / 热更 wire + core 调用链 + 内置型号表 + 设置页两张卡）。
- 分支建议：`feat/153-reasoning-effort`，从 `release/desktop/1.2.0` 切，独立 worktree。
- **状态**：功能分支已实现。v3 补充清空协议、切换型号确认与跨次保存的生效规则。
- **修订说明**（v1 → v3）：
  1. **不兼容 Anthropic**（维护者拍板）。v1 推荐的「只发 `reasoning_effort`，由 Anthropic 兼容层换算 thinking 预算」前提不成立——官方文档写明兼容层忽略该参数。v1 的方案 B（provider 级 `reasoningFormat`）随之作废。
  2. **强度放 role 级**（维护者拍板）：`controller.reasoningEffort` / `worker.reasoningEffort`，不是 v1 的 `models.<key>.reasoningEffort`。
  3. **档位由内置型号表拦截**（维护者拍板）：按模型 ID 查表，表里没有的型号在桌面端不可选，接受这个程度的不兼容。
  4. v1 §2.4「未知键透传」有误：透传读的是 provider name（本仓库是 `wayang`），不是 `openaiCompatible`。本方案不依赖透传，该条已删；`reasoningEffort → reasoning_effort` 改为用假 fetch 截获真实请求体核实（§2.4）。
  5. 枚举从四值扩到七值全集，依据三家官方文档（§2.5）；v1 的 D3「是否含 minimal」不再成立。
  6. controller 的热更通道定为**扩展现有 `update_controller_model`**（`{model?, reasoningEffort?}` 至少一项），不新增第九个方法。两个角色都使用原有方法设置和清空档位，详见 §3.4。

---

## 0. 结论先行

| # | 诉求（issue） | 结论 |
| --- | --- | --- |
| 1 | OpenAI 系映射 `reasoning_effort` | 设了就发 `providerOptions.openaiCompatible.reasoningEffort`；controller / puppet 共用 `base-agent` 一处 |
| 2 | Anthropic 系映射 `thinking.budget_tokens` | **不做**。兼容层忽略 `reasoning_effort`，设置后不生效、不报错 |
| 3 | 不支持思考的模型留空、不报错 | 留空 = 不发送。桌面端按内置型号表给出可选档位，未登记型号只能保留或清空已有档位 |
| 4 | schema 字段、非法值清晰报错 | role 级字段 + 七值封闭枚举，加载期与热更期都校验 |
| 5 | 设置页 Controller / Puppet 两处可选，保存后下次调用生效 | 两张卡各一个下拉、互相独立；controller 下一轮、puppet 下次派发 |
| 6 | 单测覆盖 | §6，含一条假 fetch 的线上请求体断言 |

## 1. 诉求摘要（gh issue view 153）

- controller 与 puppet 的模型调用支持配置思考强度：OpenAI 系映射 `reasoning_effort`；不支持的模型留空即不发送、不报错。
- 验收：schema 支持字段、非法值清晰报错；两条调用链按解析结果携带；桌面设置页 Controller / Puppet 两处可选；单测覆盖 model-resolution / config-update / base-agent / turn-run / worker-agent。
- issue 的「Anthropic 系映射 `thinking.budget_tokens`」与「模型弹窗也加选择」两处，本方案不做（见修订说明 1、2）。评审通过后把结论回填到 issue。

## 2. 实施前的基线与调研

### 2.1 配置 schema 与热更通道（role 级要走的路）

| 层 | 位置 | 现状 |
| --- | --- | --- |
| 类型 | `packages/protocol/src/types/config.ts:312-322`（`controller`：`model` / `prompt`）、`323-344`（`worker`：`model` / `maxConcurrency` / `prompt` / `toolChoice` / `maxTurns`） | 两段都没有思考相关字段 |
| 加载校验 | `config.ts:626-634` | 逐段校验 `prompt`；role 级枚举校验加在这个循环里。未知键不拒绝 |
| 热更 wire | `packages/protocol/src/types/config-update.ts:56-61`（`WorkerSettingsPatch`）、`260-264`（`update_controller_model`，只收 `model` 且必填）、`265-274`（`update_worker_settings` 白名单） | `pickWhitelist`（176-195）跳过 `undefined`（188），原有字段只能设置。思考强度的清空语义见 §3.4 |
| core 落盘 | `packages/core/src/services/config/config-update.ts:114` `WORKER_SETTINGS_KEYS`、`applyWhitelist`（117-121）、`updateControllerModel`（263-276）、`updateWorkerSettings`（278-292） | `apply` 先在 candidate 上过 `validateCanonicalConfig`（141），失败不写 live config |
| 方法集 | `packages/protocol/src/types/__tests__/config-update.test.ts:17-36`（编译期锁）；`docs/develop/monorepo-design.md:148-157`（4.1 方法表）、`desktop-app-design.md:15`、`:92` | 本仓库自己的检查清单：加了方法而不补分发分支，`tsc` 失败。不是禁令，加方法时连表一起改 |
| desktop 计划 | `apps/desktop/src/shared/config-update-plan.ts:154-193`（两个绑定与 worker 设置）、`patchOf`（65-82） | 清空 → `restartRequired`；`controller.prompt` 没有热更通道（207） |

### 2.2 模型解析与调用链（temperature 的同一条路）

- 解析：`packages/core/src/services/config/model-resolution.ts:78-102` `fromModelConfig` 把条目自带的 `maxOutputTokens / temperature` 塞进 `ResolvedModel`（97-99）；组合引用（133-139）没有声明面，不带请求参数。
- 取值：`packages/core/src/infra/system-context.ts:110-116` `controllerModel` / `workerModel` 都是 getter，每次重新 `resolveModelRef`——role 级字段在这一层叠加。
- 发请求：`packages/core/src/services/agents/base-agent.ts:287-288` 在 `streamText` 参数里按 `resolvedModel` 条件展开 `temperature / maxOutputTokens`；controller（`controller-agent/turn-run.ts:108-131`）与 puppet（`worker-agent.ts:284-297`）都走 `base-agent.stream`，自身不构造 provider 参数，只把这两个值交给 `buildAssistantEntry` 的 extras 用于回放。
- 回放元数据：`packages/core/src/services/agents/utils/build-assistant-entry.ts:178-189`；类型在 `packages/protocol/src/types/conversation.ts:223-228`。
- 旁路调用：`context/compaction.ts:114`（压缩摘要）、`controller-agent/tool-call-repair.ts:152`（标题与工具修复）直接调 `generateText({ model, system, prompt, abortSignal })`，不带任何 per-model 参数。
- 错误与看门狗：provider 的错误会原样抛给调用方（`base-agent.ts:365` 起），不吞；空闲看门狗 300 秒（`:59`），只在 reasoning / text 增量与 step 结束时重置，未暴露为配置。

### 2.3 热更生效时机（现有契约，本方案沿用）

- controller：每轮开始 `refreshModel(this.ctx.controllerModel)`（`turn-run.ts:38`）→ **下一轮生效**，进行中的轮次不受影响。
- puppet：每次派发都 `new WorkerAgent(this.workerModel, ...)`（`worker-dispatch.ts:156-157`）→ **下次 spawn 生效**。

### 2.4 SDK 请求体（用假 fetch 截获真实 HTTP body 核实，`ai@6.0.218` / `openai-compatible@2.0.87`）

| 传法 | 线上 body |
| --- | --- |
| `providerOptions: { openaiCompatible: { reasoningEffort: 'high' } }` | `{"reasoning_effort":"high"}` ✅ 本方案唯一用到的 |
| `providerOptions: { openaiCompatible: { reasoningEffort: 7 } }` | SDK 抛 `InvalidArgumentError: invalid openaiCompatible provider options` → 类型错误必须在加载期拦下 |

未知键不会从 `openaiCompatible.*` 透传进请求体（透传读的是 `createOpenAICompatible({ name })` 的 name，本仓库是 `wayang`）。本方案不依赖透传。

### 2.5 各家 `reasoning_effort` 现状（官方文档，DeepSeek 于 2026-12-26 复核）

| 端点 | 取值 | 备注 |
| --- | --- | --- |
| OpenAI | none / minimal / low / medium / high / xhigh / max，按模型 | gpt-6.3-astra 在 Chat Completions 为 low / medium / high / xhigh，`max` 可能 400；gpt-5.4、GPT-6.1 Sol 拒 `minimal`；默认 medium；Chat Completions **不支持** GPT-6 Astra / 6.1 Sol 的函数调用 |
| DeepSeek | none / low / high / max | [Chat Completions](https://api-docs.deepseek.com/zh-cn/api/create-chat-completion) 支持显式发送 `none` 关闭思考。省略参数使用服务端默认设置 |
| GLM-5.3 / 5.4 | low / high / max，默认 max | 思考常开，`thinking.type` 只收 `enabled` |
| Anthropic 兼容层 | 忽略 | 不兼容（修订说明 1） |

### 2.6 桌面设置页

- `settings/agent-group.tsx`：Controller 卡一个 `ModelRow`（59-71）；Puppet 卡 `ModelRow` 加三个只读行（73-154）。`ModelRow`（157-180）选了即提交，失败就近显示。文件已 302 行。
- `ModelBindingSelect`（`model-binding-select.tsx:55-93`）：当前值不是 models 条目时保留一项「保持现状」，不因为选不了就悄悄丢掉——新行沿用这个做法。
- 枚举下拉的既有写法：`puppet-defaults-form.tsx` 的「工具选择」用哨兵值表示未设置（Radix Select 不接受空串选项）。
- 保存：`commit.ts` → `apps/desktop/src/main/session-service.ts:293-302` `planConfigUpdates` → 逐项预校验并按序发送 RPC → core `wayang-server.ts:424-438`。需重启的项由 `config-save-notice.ts` 弹常驻提示，带重启按钮。

### 2.7 CLI 与文档

`apps/cli` 没有模型参数展示；config.json 走同一份 `normalizeConfig / validateConfig`。`docs/guides/configuration.md:89-101` 有 `models.<key>` 字段表、`:324-327` 有报错表，role 级字段要补进去。

---

## 3. 方案设计

### 3.1 字段：role 级

```ts
// packages/protocol/src/types/config.ts
controller: { model?: ModelRef; prompt?: string; reasoningEffort?: ReasoningEffort };
worker: { /* … */ reasoningEffort?: ReasoningEffort };
```

- 强度是「谁在用」的调参，不是模型条目的属性；controller 与 puppet 绑同一个条目时可以各选各的。
- 只有 role 级一处，不设 `models.<key>.reasoningEffort`，也就没有优先级问题。组合引用（`provider/name`）同样能带强度——v1 里「组合引用永远不带」的限制不存在了。
- 第三方 worker 不涉及：`worker-dispatch.ts:177` 解析后只把模型名交给 SDK。

### 3.2 枚举与内置型号表

- 全集：`export type ReasoningEffort = 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'`，`undefined` = 不发送。七值是 §2.5 三家取值的并集。
- 新文件 `packages/protocol/src/types/reasoning-effort.ts`（从 `types/index.ts` 导出）：
  - `REASONING_EFFORTS`（常量数组，单一来源）、`ReasoningEffort`、`isReasoningEffort`
  - `REASONING_EFFORT_MODELS`：模型 ID（小写）→ 已登记档位
  - `reasoningEffortsFor(modelId)`：`trim()` 转小写、去掉结尾的日期快照后缀（`-\d{4}-\d{2}-\d{2}`）后**精确匹配**；未命中返回 `undefined`
- 初始表只收核对过官方文档的型号：

  | 模型 ID | 档位 | 依据 |
  | --- | --- | --- |
  | `glm-5.3`、`glm-5.4` | low, high, max | 智谱模型页：5.4「文本参数与 GLM-5.3 保持一致」 |
  | `deepseek-flash`、`deepseek-v4-pro`、`deepseek-v4-flash` | none, low, high, max | [模型列表](https://api-docs.deepseek.com/zh-cn/quick_start/pricing/)中 Flash 已更名，兼容旧 ID |

  OpenAI 型号等 §8 的 spike（必须带 tools）通过后入库。
- 写成 TS 数据模块而不是 JSON 文件：桌面端打包与 CLI 内联都不用处理额外的文件加载。
- **表的定位：桌面端的选择器按表拦截**，未登记型号只能保留或清空已有档位。协议层与 core 不读表——校验只看枚举全集，发出去之后由端点决定。表会过时、模型 ID 也可能被网关改写，拿它做校验会让一次更新把原本能用的配置判成非法。

### 3.3 校验与报错

| 位置 | 改动 | 失败路径 |
| --- | --- | --- |
| `config.ts:626-634` 的分段循环 | 两段的 `reasoningEffort` 不在全集 → `controller.reasoningEffort must be one of none, minimal, low, medium, high, xhigh, max (got "ultra")` | 加载与热更 candidate 校验都拦 |
| `config-update.ts:201` 附近 | RPC 的 `isEffortUpdate` 接受合法枚举或 `null` | — |
| `config-update.ts:260-264` `update_controller_model` | `model` 改为可选，新增可选 `reasoningEffort`（含 `null`），两者至少一项 | 非法值或两者皆缺 → `INVALID_PARAMS`，沿用 272 的报错格式 |
| `config-update.ts:265-274` `update_worker_settings` | 白名单加 `reasoningEffort`（含 `null`） | 非法值 → `INVALID_PARAMS`，沿用 190 的报错格式 |

### 3.4 热更通道

两个角色共用 `RoleModelPatch`。Controller 继续使用 `update_controller_model`，Puppet 继续使用 `update_worker_settings` 的 `patch`。同一角色的模型和档位同时变化时只发一次 RPC。Core 先在候选副本上校验，失败时两项均不生效。

| RPC 中的 `reasoningEffort` | 配置与模型请求 |
| --- | --- |
| 未传 | 保留原值 |
| 合法枚举（包括 `"none"`） | 保存该值，模型请求带 `reasoning_effort` |
| `null` | 删除该字段，模型请求省略 `reasoning_effort` |

`null` 仅用于 RPC。配置文件仍拒绝 `null`，其余字段的更新语义保持不变。

桌面主进程分开维护磁盘配置和运行中配置。每次 RPC 成功后用同一套 Core 更新逻辑同步运行中配置，切会话或自愈时沿用它。若模型尚未登记或修改后的模型 ID 需要重启才能生效，后续保存也会推迟该绑定的新档位，避免把新值发给旧型号。清空无需等待，其他独立字段可以照常热更。显式重启时重新读取磁盘配置。

### 3.5 调用链透传（逐处）

1. `model-resolution.ts`：`ResolvedModel` 加 `reasoningEffort?: ReasoningEffort`（注明来自 role 绑定，不是模型条目）；新增 `withReasoningEffort(model, effort)`。`fromModelConfig` 不动。
2. `system-context.ts:110-116`：两个 getter 在 `resolveModelRef` 之后叠加 `this.config.controller.reasoningEffort` / `this.config.worker.reasoningEffort`。
3. `base-agent.ts:287-288`：

   ```ts
   ...(this.resolvedModel.reasoningEffort !== undefined && {
     providerOptions: { openaiCompatible: { reasoningEffort: this.resolvedModel.reasoningEffort } },
   }),
   ```

4. `turn-run.ts:130-131`、`worker-agent.ts:296-297`：extras 加 `reasoningEffort`；`build-assistant-entry.ts:178-189` 条件链同步；`conversation.ts:223-228` 类型加 `reasoningEffort?: ReasoningEffort`（D4：记录，调试时与 `reasoningTokens` 对得上）。

### 3.6 设置页

- 新组件 `settings/reasoning-effort-row.tsx`；Controller / Puppet 两张卡各一行，紧跟模型行，选了即提交。
- 取模型 ID：models 条目 → `models.<key>.name`；组合引用 → 第一个 `/` 之后；内联对象 → `.name`。
- 三种状态：

  | 情况 | 表现 |
  | --- | --- |
  | 型号已登记 | 下拉：默认（不发送）+ 该型号的档位 |
  | 未登记 | 无旧值时禁用。已有值可保持现状或恢复默认 |
  | 未绑定模型 | 禁用，hint「请先选择模型」 |

- 导入配置或型号表更新导致档位不匹配时，保留「保持现状」和「默认（不发送）」。主动改绑到未登记当前档位的型号时，确认后再提交绑定和清空操作。编辑共享模型 ID 时，在保存前列出需要恢复默认的角色。仅修改条目显示名不触发清空。
- 选「默认（不发送）」时删除配置字段，热更新发 `null`。
- 模型弹窗与小卡不加字段（强度不在模型条目上）。onboard 向导复用 `AgentGroup`，自动获得。

### 3.7 CLI 与文档

- CLI 零代码改动；`config.json` 手写 role 级字段即生效（随 CLI 下次发版），不受型号表限制。
- `docs/guides/configuration.md`：字段表加两行、报错表加一行，说明型号表只影响桌面端下拉。
- `docs/develop/monorepo-design.md`：4.1 表的 `updateControllerModel` 行改为 `{model?, reasoningEffort?}`；方法数仍为 8，`desktop-app-design.md` 不动。
- CHANGELOG 只写 `apps/desktop/CHANGELOG.md`；CLI 下次发版再记。

---

## 4. 边界与行为

| 场景 | 行为 |
| --- | --- |
| Anthropic 兼容端点 | 忽略 `reasoning_effort`：设置了不生效、不报错。本版不支持，型号表不收 Claude |
| 未登记的型号 | 桌面端可清除旧值，无法新增档位。CLI 与手写配置不受表限制 |
| 选了端点不认的档位（表过时、网关改写了 ID） | 端点的 400 原样冒泡到调用方，不静默降级 |
| 想关闭思考 | 只有 `none`，且仅对登记了 `none` 的型号可选。DeepSeek 可选 `none`，GLM-5.3 / 5.4 保持开启 |
| 高档位长时间没有输出 | GLM / DeepSeek 流式回传 `reasoning_content`，会重置看门狗。不回传推理增量的端点（OpenAI）在高档位下可能撞上 300 秒空闲看门狗 → §8 spike 项 |
| 旁路调用 | 压缩摘要、工具修复、标题修复不带强度（与 temperature 现状一致） |
| 生效时机 | 设置与清空都在 Controller 下一轮、Puppet 下次派发生效 |
| 回放 | `entry.model.reasoningEffort` 记录当步档位；老会话无该字段 → 省略 |

## 5. 决策记录

| # | 决策 | 结论 |
| --- | --- | --- |
| D1 | Anthropic | 不兼容（维护者拍板） |
| D2 | 粒度 | role 级（维护者拍板） |
| D3 | 档位取值 | 七值全集；桌面端按内置型号表拦截（维护者拍板） |
| D4 | 回放是否记录 | 记录 |
| D5 | controller 的热更通道 | 扩展 `update_controller_model`（`{model?, reasoningEffort?}` 至少一项），不新增第九个方法。**已确认，随实现落地** |
| D6 | 清空 | 两条 RPC 共用 `RoleModelPatch`，仅 `reasoningEffort` 可传 `null`。不增加方法 |

## 6. 测试计划

全部对齐现有 temperature / maxOutputTokens 用例风格，每项都含失败路径。

**protocol**
- `packages/core/src/__tests__/config-models.test.ts`（现有 `validateConfig` 用例）：两段枚举内通过；`"ultra"`、`7`、`null` → 报错文案含 `must be one of`。
- `types/__tests__/config-update.test.ts`：编译期锁保持八个方法；`update_controller_model` 单带 `reasoningEffort` 或与绑定同带都通过，`{}`（两者皆缺）与 `"off"` → `INVALID_PARAMS`。`update_worker_settings` 带 `reasoningEffort` 通过。
- 新 `types/__tests__/reasoning-effort.test.ts`：精确匹配、大小写与空白、日期后缀、未命中返回 `undefined`；表里每个档位都在全集内。

**core**
- `services/config/__tests__/model-resolution.test.ts`：`withReasoningEffort` 叠加与不叠加。
- `services/config/__tests__/config-update.test.ts`：`updateControllerModel({reasoningEffort})` 写入强度且绑定不变；`updateWorkerSettings` 写入强度；candidate 非法值被拦且 live config 未写坏。`server/__tests__/config-update-rpc.test.ts` 用本地假端点验证设置后带参数、清空后省略参数。
- `services/agents/__tests__/base-agent.test.ts`（对齐 104-115 两例）：声明时 `streamText` 收到 `providerOptions`；未声明时为 `undefined`。
- **新用例（假 fetch）**：`createOpenAICompatible({ fetch })` 截获真实请求体，断言 `reasoning_effort` 等于配置值。mock `streamText` 抓不到键名写错这类问题，这条才钉得住线上行为。
- `controller-agent` / `worker-agent`：extras → `entry.model.reasoningEffort`。两个现有测试文件已超 800 行（1793 / 841），新用例另起文件。

**desktop**
- `shared/__tests__/config-update-plan.test.ts`：controller 改档 → `update_controller_model {reasoningEffort}`；worker 改档 → `update_worker_settings`；清空发 `null`。绑定与档位共用一次请求。模型 ID 需要重启时允许清空，推迟设置新档位。
- `session-service.test.ts`：连续保存新 ID、强度和并发数，重启前仅并发数生效，重启后验证清空。
- 新 `reasoning-effort-row.test.tsx`：已登记 / 未登记 / 未绑定 / 档位不在表内 四种状态；选择后提交到 `controller.reasoningEffort` 或 `worker.reasoningEffort`。
- 手验：GLM-5.4 改档后下一轮请求带参数、`reasoning_content` 正常流式；onboard 出现下拉。

**门槛**：`pnpm run lint`、`pnpm exec vitest run`、`pnpm run build`。

## 7. 预估改动面

| 包 | 文件 | 改动 | 量级 |
| --- | --- | --- | --- |
| protocol | 新 `types/reasoning-effort.ts`；`types/config.ts`、`types/config-update.ts`、`types/conversation.ts`、`types/index.ts`、`rpc/protocol.ts` | 类型 + 枚举校验 + `update_controller_model` 参数扩展（`model` 可选、加 `reasoningEffort`）+ 一处 wire 白名单 + 型号表 + 回放类型；方法数不变 | S |
| core | `infra/system-context.ts`、`config/model-resolution.ts`、`config/config-update.ts`、`agents/base-agent.ts`、`controller-agent/turn-run.ts`、`worker-agent.ts`、`utils/build-assistant-entry.ts` | role 叠加 + 一处 providerOptions + `updateControllerModel` 扩展；`server/wayang-server.ts` 路由表不动 | S |
| desktop | 新 `settings/reasoning-effort-row.tsx`、`settings/agent-group.tsx`、`shared/lib/config-draft.ts`、`shared/config-update-plan.ts` | 两个下拉 + 草稿函数 + 计划 | S–M |
| 文档 | `docs/guides/configuration.md`、`docs/develop/monorepo-design.md` | 字段表、报错表、4.1 方法表改 `updateControllerModel` 一行 | XS |
| 测试 | §6 | 新增约 15 个用例 | M |
| CHANGELOG | `apps/desktop/CHANGELOG.md` v1.2.0 › 桌面端 › 功能迭代 | 1 条（已按 v3 改写） | XS |

文件规模：`config.ts`（658 行）、`worker-agent.ts`（682 行）、`conversation.ts`（519 行）已超 500 行硬上限，本次只做最小增量，类型与表放新文件；是否登记拆分 issue 由维护者定。

## 8. 验收与实施顺序

1. spike（需 API key，由维护者执行或授权）：
   - GLM-5.4：带 tools、带流式，确认 low / high / max 各自生效、`reasoning_content` 正常回传。顺手记录 `medium` 的端点行为（拒绝还是忽略），只记录、不进表。
   - OpenAI：同样带 tools 测一轮，能用的型号才入库。候选：`gpt-6.3-astra` → low / medium / high / xhigh；`gpt-5.4`、`gpt-5.5` → none / low / medium / high。
2. protocol：新文件 + 类型 + 校验 + wire（单测先红后绿）。
3. core：role 叠加 → base-agent → extras 回放 → 热更（单测，含假 fetch）。
4. desktop：新行组件 + 两张卡 + 草稿函数 + 计划（单测 + 手验）。
5. 文档与 CHANGELOG 校准，门槛全绿后本地合入 `release/desktop/1.2.0`。

---

## CHANGELOG 条目（`apps/desktop/CHANGELOG.md` › v1.2.0 › 桌面端 › 功能迭代）

- **Controller 和 Puppet 可分别设置思考强度**。设置页按模型列出可选档位，改档或恢复「默认（不发送）」无需重启。Controller 下一轮生效，Puppet 下次派发生效。切换到未登记当前档位的型号时会提示恢复默认。回放记录保留当步使用的档位。此功能随桌面包内联生效，本版不支持 Anthropic 扩展思考。（方案：`docs/develop/desktop-v1.2.0/reasoning-effort-config.md`，#153）
