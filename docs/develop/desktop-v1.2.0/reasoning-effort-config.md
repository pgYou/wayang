# 方案：模型配置支持配置思考强度（#153）

> 状态：方案稿，待维护者评审。评审通过前不进入编码。
> 线：`release/desktop/1.2.0`（core 改动随桌面包内联生效，CLI 不因此发版）。
> 规模：M 级（core 调用链 + protocol/core/desktop 三层 schema + 设置页）。
> 分支建议：`feat/153-reasoning-effort`，从 `release/desktop/1.2.0` 切，独立 worktree。

---

## 1. 诉求摘要（gh issue view 153）

- controller 与 puppet 的模型配置支持配置思考强度：OpenAI 系映射 `reasoning_effort`；Anthropic 系映射 `thinking.budget_tokens`；不支持的模型 / 供应商留空即不发送、不报错。
- 验收：schema 支持字段（建议命名 `reasoningEffort`，枚举，`undefined` = 不发送）、非法值清晰报错；两条调用链按解析结果携带；桌面设置页 Controller / Puppet 两处可选、保存后下次调用生效；单测覆盖 model-resolution / config-update / base-agent / turn-run / worker-agent。
- issue 无评论，无标签。

## 2. 现状梳理（已核实）

### 2.1 配置 schema：三层白名单，均无思考字段

| 层 | 位置 | 现状 |
| --- | --- | --- |
| 类型 | `packages/protocol/src/types/config.ts:23-38` `ModelConfig` | 仅 `provider / name / contextWindowTokens? / maxOutputTokens? / temperature?` |
| 加载校验 | `packages/protocol/src/types/config.ts:559-576` | `models.<key>` 逐项校验，`contextWindowTokens` 正整数（572-575）；**未知键不拒绝**（无 `additionalProperties`），所以 CLI 的 `config.json` 写了新键在补校验前也不会被拒 |
| 热更 wire 校验 | `packages/protocol/src/types/config-update.ts:26-31`（`ModelPatch`）、`47-54`（`ModelDefinition`）、`223-232`（`update_model` 白名单）、`244-256`（`add_model` 白名单） | 白名单由 `pickWhitelist`（180-195）执行，不在表内的键直接 `INVALID_PARAMS`；`undefined` 值跳过（188） |
| core 热更落盘 | `packages/core/src/services/config/config-update.ts:113` `MODEL_PATCH_KEYS`，`applyWhitelist`（117-121） | 同样只复制非 `undefined` 键 → **热更通道只能改不能清** |
| desktop 热更计划 | `apps/desktop/src/shared/config-update-plan.ts:53` `MODEL_PATCH_KEYS`，`patchOf`（65-80） | 清空字段走 `restartRequired`（75-77）；`models.<key>.name` 改名也走重启（146-149） |

### 2.2 模型解析与调用链（temperature 的同一条路）

- 解析：`packages/core/src/services/config/model-resolution.ts:78-102` `fromModelConfig` 把条目自带的 `maxOutputTokens / temperature` 原样塞进 `ResolvedModel`（97-99）；**不继承任何东西**（注释 94-96：the entry's own settings, nothing inherited）。composite 引用（133-139）没有声明面，永远不带请求参数。
- 绑定取值：`packages/core/src/infra/system-context.ts:110-116` `controllerModel` / `workerModel` 都是 getter，每次取都重新 `resolveModelRef`。
- 构造模型：`packages/core/src/services/agents/model-factory.ts:13-20` 固定用 `@ai-sdk/openai-compatible` 的 `createOpenAICompatible(...).chatModel(name)`，仓库内**没有任何 `providerOptions` 用法**（grep 为空）。
- 发请求：`packages/core/src/services/agents/base-agent.ts:287-288` 在 `streamText` 参数里按 `resolvedModel` 条件展开 `temperature / maxOutputTokens`。controller（`controller-agent/turn-run.ts:108-131`）与 puppet（`worker-agent.ts:284-297`）都走 `base-agent.stream`，**自身不构造 provider 参数**，只把 `temperature / maxOutputTokens` 传给 `buildAssistantEntry` 的 extras（turn-run 130-131、worker-agent 296-297）用于回放。
- 回放元数据：`packages/core/src/services/agents/utils/build-assistant-entry.ts:178-189` 把 extras 写进 `entry.model`；类型在 `packages/protocol/src/types/conversation.ts:223-228`（`provider / model / temperature / maxOutputTokens`）。

### 2.3 热更生效时机（现有契约，本方案沿用）

- controller：每轮开始 `refreshModel(this.ctx.controllerModel)`（`turn-run.ts:38`）→ **下一轮生效**，进行中的轮次不受影响。
- puppet：每次派发都 `new WorkerAgent(this.workerModel, ...)`（`worker-dispatch.ts:156-157`）→ **下次 spawn 生效**。
- 影响清单：`config-update.ts:58` `effective: next-turn / next-spawn`，desktop 直接展示。

### 2.4 SDK 能力（关键发现）

`@ai-sdk/openai-compatible@2.0.87`（`ai@6.0.218`）：

- 原生支持 `providerOptions.openaiCompatible.reasoningEffort` → 请求体 `reasoning_effort`（`dist/index.mjs:334` schema，`:544` 写入）。
- **未知键透传**：providerOptions 里不在 schema 内的键会原样 spread 进请求体（`dist/index.mjs:531-543`）。因此 `providerOptions.openaiCompatible.thinking = { type: 'enabled', budget_tokens }` 也能直达 body，不需要自定义 fetch。

### 2.5 桌面设置页

- 模型表单：`apps/desktop/src/renderer/main-window/components/settings/model-form.tsx`（`ModelFormValues` 12-22、`modelFromForm` 51-60、`modelFormProblem` 62-81、UI 96-159）——设置页与 **onboard 向导共用**（文件头注释 8-11）。
- 模型小卡：`model-card.tsx:60-69` 以「标签 值」列出模型 ID / 上下文窗口 / 最大输出 / 温度。
- Agent 分组：`agent-group.tsx:65-66`（Controller）、`115-116`（Puppet）只有 `ModelBindingSelect`；下拉项是 `models` 的键（`model-binding-select.tsx:63-82`），**UI 不产生 inline 引用**。
- 保存路径：`commit.ts` → `apps/desktop/src/main/session-service.ts:293-302` `planConfigUpdates` → 逐 op 发 `config-update` RPC → core `wayang-server.ts:436` `applyConfigUpdate`。

### 2.6 CLI

`apps/cli` 没有任何模型参数展示（grep `temperature|maxOutputTokens` 为空）；config.json 走同一份 protocol `normalizeConfig / validateConfig`。core 一改，CLI 的 `models.<key>.reasoningEffort` 直接生效，**CLI 零改动**。

---

## 3. 方案设计

### 3.1 字段命名与取值

- 字段：`ModelConfig.reasoningEffort?: ReasoningEffort`（与 issue 建议一致，和 SDK 的 providerOption 同名，省一次映射）。
- 枚举：`export type ReasoningEffort = 'minimal' | 'low' | 'medium' | 'high'`，与 OpenAI `reasoning_effort` 的字符串值一一对应。
- `undefined` = 不发送任何思考相关参数（默认）。**不设 `off` 值**：对 OpenAI 推理模型「不发送」≠「关闭」（gpt-5 默认 medium，o 系列不收 `none`），对非推理模型「关闭」无意义；若要显式关闭，由用户留空即可。清空走现有热更「只能改不能清」契约（见 §5.4）。
- 非法值：加载期与热更期都报清晰错误（§3.4）。

### 3.2 provider 映射（决策点 D1，需评审拍板）

所有 provider 都是 `openai-compatible`（`config-update.ts:22`、`config-normalize.ts:53` 只认这一个 type），仓库无法区分 OpenAI / Anthropic / DeepSeek / GLM——只有 `baseURL`。

**方案 A（推荐）：统一只发 `reasoning_effort`，由 Anthropic 兼容端点自行换算 budget_tokens。**
Anthropic 的 OpenAI SDK 兼容层（`/v1/chat/completions`）文档承诺把 `reasoning_effort` 映射为 thinking budget（既有知识：low ≈ 1024 / medium ≈ 8192 / high ≈ 32768 tokens；`minimal` 是否支持需确认）。core 只加一行：

```ts
// base-agent.ts:287 附近
...(this.resolvedModel.reasoningEffort !== undefined && {
  providerOptions: { openaiCompatible: { reasoningEffort: this.resolvedModel.reasoningEffort } },
}),
```

- 优点：零 provider 探测、零 schema 扩展、一条调用链；DeepSeek / GLM 这类端点对未知 / 已知枚举值要么忽略要么原样处理。
- 风险：Anthropic 兼容层对 `reasoning_effort` 的映射若不存在 / 与预算不符，Claude 侧不生效。
- **前置 spike（实施前 30 分钟）**：对 Anthropic 兼容端点 curl 一次 `reasoning_effort: "high"`，看响应 / 文档是否转为 thinking。通过 → 按 A 实施；不通过 → 转 B。

**方案 B（备选）：provider 级显式声明 `reasoningFormat`。**
`ProviderConfig.reasoningFormat?: 'openai' | 'anthropic'`（默认 `openai`）；为 `anthropic` 时 core 通过 SDK 的未知键透传（§2.4）发 `thinking: { type: 'enabled', budget_tokens }`，预算表 `minimal 1024 / low 4096 / medium 16384 / high 32768`（常量表集中在一个文件）。
- 代价：`ProviderConfig`、`PROVIDER_PATCH_KEYS`（`config-update.ts:112`）、protocol `ProviderPatch / update_provider` 白名单（`config-update.ts:215-222`）、`normalizeConfig`、设置页 provider 表单都要加字段，规模升到 M+。
- 结论：仅当 A 的 spike 失败才启用。

### 3.3 粒度：per-model（决策点 D2）

- schema 只放 `models.<key>.reasoningEffort`（含 inline 条目）。一个模型条目一份，所有引用它的绑定共享——与 `temperature / maxOutputTokens` 完全同一口径（issue 第 2 点「role 级覆盖与 temperature 一致」：现无 role 级 temperature 覆盖，inline 引用自带值、不继承）。
- 不加 `controller.reasoningEffort / worker.reasoningEffort`：会新增 `update_controller_settings` 方法、`update_worker_settings` 白名单、`ResolvedModel` 合并逻辑，与 M 级预算不符；有需要时作后续 issue。

### 3.4 校验与报错

| 位置 | 改动 | 失败路径 |
| --- | --- | --- |
| `config.ts:572` 后 | `models.<key>.reasoningEffort` 不在枚举 → `models.<key>.reasoningEffort must be one of minimal, low, medium, high (got "xhigh")` | 加载 / 热更 candidate 校验（`config-update.ts:141` `validateCanonicalConfig`）都拦 |
| `config-update.ts:201` 附近 | 新增 `isReasoningEffort` 谓词；`update_model`（224-229）与 `add_model`（245-251）白名单各加 `reasoningEffort` | wire 层 `INVALID_PARAMS`，沿用 186/190 的报错格式 |
| `config-update.ts:113` core `MODEL_PATCH_KEYS` | 加 `'reasoningEffort'` | — |
| `config-update-plan.ts:53` desktop `MODEL_PATCH_KEYS` | 加 `'reasoningEffort'` | 清空 → `restartRequired`（75-77） |

### 3.5 调用链透传点（逐处）

1. `model-resolution.ts`：`ResolvedModel` 加 `reasoningEffort?: ReasoningEffort`（32-33 旁），`fromModelConfig` 透传（99 旁）。composite 分支不动。
2. `base-agent.ts:287-288`：加 §3.2 的 `providerOptions` 展开——**controller 与 puppet 共用这一处**。
3. `turn-run.ts:130-131`、`worker-agent.ts:296-297`：extras 加 `reasoningEffort: this.resolvedModel.reasoningEffort`。
4. `build-assistant-entry.ts:178-189`：`model` 对象加 `...(extras?.reasoningEffort !== undefined && { reasoningEffort })`，条件链同步。
5. `conversation.ts:223-228`：类型加 `reasoningEffort?: string`。
   - 3-5 是回放 / 调试口径，issue 第 4 点问「是否同步记录」；建议记录：否则回放看不到某一步为什么慢，与 `reasoningTokens`（`build-assistant-entry.ts:174`）正好对上。

### 3.6 设置页 UI

- **模型表单**（`model-form.tsx`）：`ModelFormValues` 加 `reasoningEffort: string`（空串 = 不设置）；在「温度」下方加一个 `Select`（复用 `provider` 下拉的 `Select` 组件，110-122 的样式）：`默认（不发送）/ minimal / low / medium / high`。`modelFromForm` 空串不写键；`modelFormProblem` 校验值在枚举内（理论上 Select 不会产生非法值，仍保留兜底，与 temperature 一致）。onboard 向导自动获得。
- **模型小卡**（`model-card.tsx:68` 后）：加 `<ModelFact label="思考强度" value={model.reasoningEffort} unset="默认" />`。
- **Agent 分组 Controller / Puppet 两卡**（`agent-group.tsx`）：在 `ModelBindingSelect` 下方加「思考强度」`Select`，**直接编辑绑定到的 models 条目**（`commit` 一个只含 `reasoningEffort` 的 `update_model` 计划），hint 写明「改的是模型条目，所有引用它的绑定一起变」；绑定为 inline / composite（`currentRef === undefined` 且非键）或未绑定时禁用，hint「请先绑定一个 models 条目」。这样满足 issue「两处可选」又不新增 role 级 schema。
- 保存仍走 `config-update` RPC；改档 → `applied: ['update_model']`、affected 为引用该键的绑定（controller `next-turn`、worker `next-spawn`）；清空 → 现有「需重启生效」提示，与温度一致。

### 3.7 CLI 连带效果

- core / protocol 改动随 `release/desktop/1.2.0` 合流；CLI **不 bump、不发版、不写 `apps/cli/CHANGELOG.md`**（AGENTS.md「需求开发与合流」：跨产品改动随 desktop 线合流，不发 CLI 版本）。
- CLI 用户在 `config.json` 的 `models.<key>` 手写 `"reasoningEffort": "high"` 即生效（启动时校验；写错报 §3.4 的错误）。
- CHANGELOG：桌面 `apps/desktop/CHANGELOG.md` v1.2.0 段落记一条并标「随桌面包内联生效」；CLI 下次发版再补记。

---

## 4. 边界与行为

| 场景 | 行为 |
| --- | --- |
| 非推理模型 / 不支持 `reasoning_effort` 的端点 | 留空 → 不发送，零影响（issue 要求）。**设置了**且端点拒绝（OpenAI 对 gpt-4o 回 400「Unsupported parameter」）：错误原样经 `onStreamError` 冒泡（`turn-run.ts:122-128` / `worker-agent.ts:289-291`），**不静默降级**——静默会掩盖配置错误；core 没有模型能力表，不做预判 |
| `minimal` 用在不支持它的模型（o 系列 / 旧 gpt-5 之前） | 同上，端点 400；设置页 hint 提示「部分模型不支持 minimal」 |
| Anthropic：budget 必须 < `max_tokens`（Messages API 约束） | 方案 A 下由兼容层处理；若用户同时设了很小的 `maxOutputTokens` 导致 400，错误信息里会写明。设置页 hint 提示「思考强度与最大输出 tokens 同时设置时，Anthropic 要求 budget < max_tokens」。方案 B 下 core 预算表取 `min(档位预算, maxOutputTokens - 1024)`，不够 1024 则不发 thinking 并 `logger.warn` |
| Anthropic：thinking 与 `temperature` 不兼容（扩展思考下改温度可能被拒） | core 不做互斥校验（没有 provider 信息），设置页 hint 一句话；错误由端点返回 |
| 老 Claude（3.x 系 budget 上限 8k / 32k） | 方案 A 由兼容层裁剪；方案 B 的 high 32768 对 3.5 系会 400 → 文档注明 |
| composite 引用（`provider/name`） | 没有声明面，永远不带思考强度（与 temperature 一致，`model-resolution.ts:131-132`）；设置页 Agent 卡的选择器对其禁用 |
| 配置热更新生效时机 | controller：下一轮（`turn-run.ts:38`）；puppet：下次 spawn（`worker-dispatch.ts:156-157`）；进行中的流不受影响；清空字段：热更通道不能删 → 提示重启（`config-update-plan.ts:75-77`）；onboard 首次启动直接加载 |
| 回放 | `entry.model.reasoningEffort` 记录当步使用的档位；老会话无该字段 → 省略，渲染端不显示（与 temperature 相同） |
| `claude-code` / ACP worker 的 `model` | `worker-dispatch.ts:177` 解析后只把 `modelName` 交给 SDK，新字段自然被忽略，无需处理 |

---

## 5. 决策点（评审请拍板）

- **D1** provider 映射走 A（只发 `reasoning_effort`）还是 B（provider 级 `reasoningFormat`）。建议 A + spike 验证。
- **D2** 粒度 per-model，Agent 卡的选择器直接改绑定的 models 条目；不加 role 级字段。
- **D3** 枚举是否含 `minimal`（OpenAI gpt-5 专有；Anthropic 兼容层是否接受待确认）。建议保留，hint 提示兼容性。
- **D4** 回放 `entry.model.reasoningEffort` 是否记录。建议记录（改动极小，调试价值高）。

## 6. 测试计划

> 按 CLAUDE.md「先问再加测试」：以下清单随方案评审一并确认，评审定了再写。全部对齐现有 temperature / maxOutputTokens 用例风格，**每项都含失败路径**。

**protocol**
- `config.test`（现有 `validateConfig` 用例文件）：枚举内通过；`"xhigh"` / `7` → 报错文案含 `models.<key>.reasoningEffort must be one of …`。
- `__tests__/config-update.test.ts`：`update_model` / `add_model` 带 `reasoningEffort: 'high'` 通过；`'off'` → `INVALID_PARAMS`，文案沿用 `"patch.reasoningEffort" has an invalid value`。

**core**
- `__tests__/model-resolution.test.ts`：models 键与 inline 两种来源透传 `reasoningEffort`；composite 不带。
- `__tests__/config-update.test.ts`：`updateModel` 写入 `reasoningEffort`，candidate 非法值被 `validateCanonicalConfig` 拦下且 live config 未被写坏（`apply` 的原子性，`config-update.ts:139-146`）。
- `__tests__/base-agent.test.ts`（对齐 104-115 两例）：声明时 `streamText` 收到 `providerOptions.openaiCompatible.reasoningEffort`；未声明时 `providerOptions` 为 `undefined`；与 `temperature / maxOutputTokens` 同时声明互不覆盖。
- `controller-agent.test.ts` / `worker-agent.test.ts`：extras 透传到 `buildAssistantEntry` → `entry.model.reasoningEffort === 'high'`；未声明时 `entry.model` 无该键。

**desktop**
- `__tests__/settings-forms.test.tsx`：`modelFromForm` 空串不写键、`'low'` 写入；`modelFormProblem` 对非法值返回文案。
- `__tests__/config-update-plan.test.ts`：改档 → `update_model` op；清空 → `restartRequired` 含 `models.<key>.reasoningEffort`。
- 手验：设置页改档后对话页下一轮请求带参数（日志 / 端点侧确认）；onboard 向导出现下拉。

**门槛**：`pnpm run lint`、`pnpm exec vitest run`、`pnpm run build`（AGENTS.md 合入前要求）。

## 7. 预估改动面

| 包 | 文件 | 改动 | 量级 |
| --- | --- | --- | --- |
| protocol | `types/config.ts`、`types/config-update.ts`、`types/conversation.ts` | 类型 + 1 个枚举校验 + 2 处白名单 + 回放类型 | S |
| core | `config/model-resolution.ts`、`config/config-update.ts`、`agents/base-agent.ts`、`controller-agent/turn-run.ts`、`worker-agent.ts`、`utils/build-assistant-entry.ts` | 1 个字段透传 + 1 行 providerOptions + 2 处 extras | S |
| desktop | `settings/model-form.tsx`、`model-card.tsx`、`agent-group.tsx`、`shared/config-update-plan.ts` | 下拉 + 小卡一行 + 两张 Agent 卡选择器 + 白名单 | S–M |
| 测试 | 上述 7 个测试文件 | 新增约 10 个用例 | M |
| 文档 / CHANGELOG | `apps/desktop/CHANGELOG.md` v1.2.0「功能迭代」 | 1 条 | XS |

合计 M 级；若 D1 选 B，provider schema 连带 +4 文件，升为 M+。

## 8. 实施顺序（评审通过后）

1. spike：验证 Anthropic 兼容端点对 `reasoning_effort` 的映射（D1）。
2. protocol：类型 + 校验 + wire 白名单（单测先红后绿）。
3. core：解析透传 → base-agent providerOptions → extras 回放（单测）。
4. desktop：模型表单 / 小卡 / Agent 卡选择器 / 热更白名单（单测 + 手验）。
5. CHANGELOG 草稿落 v1.2.0 段落，门槛全绿后本地合入 `release/desktop/1.2.0`。

---

## 建议 CHANGELOG 条目草稿（`apps/desktop/CHANGELOG.md` › v1.2.0 › 桌面端 › 功能迭代）

- **模型配置支持思考强度（controller / puppet）**：`models` 条目新增 `reasoningEffort`（`minimal / low / medium / high`，留空不发送），设置页的模型弹窗、模型小卡与 Controller / Puppet 两张卡的「思考强度」下拉都能选；保存走现有配置热更，controller 下一轮、puppet 下次派发生效，清空仍按现有「需重启」提示。core 按条目解析结果向 OpenAI 兼容端点发 `reasoning_effort`（Anthropic 兼容层据此换算 thinking 预算），不支持的模型留空即可、不会被拒；回放条目记录当步使用的档位。CLI 的 `config.json` 同一 schema、写即生效，不随本版发版。此为 core 行为，随桌面包内联生效，CLI 下次发版再记进它的 CHANGELOG（方案：`docs/develop/desktop-v1.2.0/`；#153）
