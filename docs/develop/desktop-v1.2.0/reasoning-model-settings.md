# 方案：模型高级配置——推理档位与参数映射挂到模型上

## 体验修订（实施中）

以下为 #153 后续变更，后文保留已合入版本的设计依据。

- Controller 和 Puppet 的「思考强度」移除帮助图标，默认项改为「模型厂商默认」。额外请求参数帮助为「发起LLM Api 请求的额外参数，优先级高于其他设置项。」占位为「请输入合法JSON」。保留字段覆盖提示。
- 新增和编辑模型共用稳定高度的弹窗，受窗口可用高度限制。标题与取消、保存固定，中间区域独立滚动。展开高级配置时滚到首个新增字段，保持面板尺寸。
- 「可选推理档位」帮助为「输入档位名后按回车添加。这里的顺序就是 Agent 下拉列表的顺序。」只显示当前标签，支持删除、拖动及键盘排序，拒绝空白和重复。调整顺序不改变映射。删除再添加同名标签可找回本次编辑的映射。
- 「推理参数映射」帮助为「选中一个档位时，模型服务会收到哪些请求字段？每个档位对应一个 JSON 对象。留空使用推荐映射。」旁边放[查看填写示例](https://github.com/pgYou/wayang/blob/main/docs/guide/reasoning.md)。展示有效预设，允许直接编辑。新增档位如缺少必需映射，指明缺失项并阻止保存，保留未完成的 JSON。
- 复用 protocol 内置预设，按模型 ID（配置 name）匹配。只改显示名称时同步引用。仅在模型 ID 失焦且值改变时切换草稿、记忆或推荐，输入期间保持原值。首次手改后按模型 ID 保存弹窗内草稿，切回自动恢复。显式删空表示无档位，单独提供恢复预设。
- 切换时优先恢复弹窗草稿、其次读取已保存的型号记忆，最后使用推荐。提供「沿用上一型号的高级配置」，取消不写入。已保存的旧配置按模型条目和旧 ID 持久保留，改回可恢复，随条目重命名迁移，删除条目时清理。配置提交失败不得丢失旧配置。
- 允许修改已绑定模型。档位消失时保留原引用，Agent 下拉显示空选与红字。提交输入或派发 Puppet 时按角色拒绝，用户重选或恢复档位后解除。删除被内置角色使用的模型时，以带 removedModelKey 的失效内联引用保留原型号，启动后仍能打开设置修复。第三方 Worker 仍需先改绑。
- 协议、配置读取、热更新、角色记忆、下拉及请求构造统一支持自定义字符串，保留旧档位及显示名。校验使用自有键，拒绝原型链保留键。兼容历史配置，避免主动清掉历史未识别值。
- 验收覆盖小窗口展开、键盘录入和排序、改 ID 再改回、保存后重开、两角色共用同档、无预设、空列表与恢复推荐、覆盖优先级及真实请求体。

## 已合入版本


- 线：`release/desktop/1.2.0`。
- 类型：功能迭代。规模 **M**。
- 前置：#153（role 级思考强度 + 内置型号表，PR #165）及其续篇（角色级额外请求参数 + 按型号记忆，PR #169）已合入。
- **状态**：方案稿 v1（2026-12-27），维护者确认方向后随实现一并提 PR。
- **来源**：维护者提出对齐 ZCode 的「编辑模型配置 → 高级配置」。ZCode 的做法调研于 2026-12-26：安装包（`app.asar`、`zcode.cjs`）与公开仓库 `zai-org/zcode`（Apache-2.0）的设计文档、`config/provider/zcode-builtin.json`。

---

## 0. 结论先行

| 诉求 | 结论 |
| --- | --- |
| 像 ZCode 一样在模型上设「推理等级 + 参数映射」 | 模型条目加 `reasoning: { levels, map }`：档位列表，以及每个档位发什么请求字段 |
| 常见模型开箱即用 | 内置表补上映射。条目里不写就用内置推荐；写了就覆盖。没有「智能配置」开关，留空即推荐 |
| 开关型模型也能下拉选 | 词表加 `disabled` / `enabled` 两个档位名，Qwen 混合思考、混元、MiniMax-M3、MiMo、讯飞登记进内置表 |
| 不改代码就能支持新模型 | 在模型弹窗里勾档位、写映射，或手改配置 |

不做（ZCode 有、我们不迁）：远程更新的推荐配置中心、推荐上下文窗口 / 输入类型 / 能力、多协议映射、会话级选档。等级仍然选在角色上。

---

## 1. ZCode 的做法与取舍

| 组成 | ZCode | 本方案 |
| --- | --- | --- |
| 数据 | `optionSpecs.reasoningLevel = { values, map }`，`maxOutputTokens` 也有 `map` | `models.<key>.reasoning = { levels, map }` |
| 映射语言 | 受限 CEL 表达式，返回 JSON 合并补丁 | **JSON 表**：`{ "档位": { 请求字段 } }` |
| 并入请求 | SDK 序列化后在原始请求体上打补丁 | 同一位置：`createModel` 的 `transformRequestBody`（#169 已有） |
| 默认值来源 | 内置规则按模型 ID 正则（可加 API 类型、Base URL）命中，远程发布，第 53 版共 612 条 | 内置表按模型 ID 精确匹配，随包发 |
| 继承 | 显式「智能配置」开关 + 逐字段稀疏覆盖 | 写了即覆盖，留空即推荐 |
| 等级在哪选 | 每个会话在聊天框选，必选一档 | 角色（Controller / Puppet）各选，可选「默认（不发送）」 |

选 JSON 表不选 CEL 的依据：ZCode 内置的 39 种映射表达式没有一种用到算术，全部是「一个档位对应一个 JSON 对象」，JSON 表能完整表达；而不用引入表达式解析器。

---

## 2. 现状（#169 合入后）

| 东西 | 位置 |
| --- | --- |
| 词表七值、内置型号表（26 行，只记档位）、精确匹配 | `packages/protocol/src/types/reasoning-effort.ts` |
| 思考强度只会发成 `reasoning_effort` | `packages/core/src/services/agents/base-agent.ts:292-294`（`providerOptions`） |
| 请求体钩子（角色级 `requestParams` 铺在最上面） | `packages/core/src/services/agents/model-factory.ts` |
| 角色卡的下拉直接查内置表 | `apps/desktop/.../settings/reasoning-effort-row.tsx:41` |
| 模型表单只有 ID、窗口、最大输出、温度 | `settings/model-form.tsx` |

三个缺口：档位列表不可改，新模型要等发版；映射写死，开关型模型进不了下拉，只能在额外请求参数里手写，而且两个角色各写一遍；厂商知识没有放在模型上的位置。

---

## 3. 方案

### 3.1 配置

```json
"qwen-plus": { "provider": "bailian", "name": "qwen-plus",
               "reasoning": { "levels": ["disabled", "enabled"] } }
"my-model": { "provider": "hub", "name": "my-model",
              "reasoning": { "levels": ["none", "low", "high"],
                             "map": { "none": { "thinking": { "type": "disabled" } },
                                      "low":  { "reasoning_effort": "low" },
                                      "high": { "reasoning_effort": "high" } } } }
```

- `levels`（可选）：可选档位，按强度从低到高。省略 = 用内置表里这个模型 ID 的档位；`[]` = 明确关掉。
- `map`（可选）：档位 → 请求字段。省略 = 用内置映射；内置也没有 = 默认发 `{"reasoning_effort": 档位}`。
- 两项各自独立覆盖：只改档位、沿用推荐映射，或只改映射、沿用推荐档位，都可以。
- 组合引用（`provider/name`）没有声明面，只能用内置推荐，与温度一致。

### 3.2 词表

`REASONING_EFFORTS` 从七值扩到九值，追加 `disabled`、`enabled`。档位名只是标签，发什么由映射决定，所以混元的关闭写作 `none` 映射到 `no_think`。已知的厂商档位名都在这九个里。

### 3.3 内置表补行（只改数据）

`REASONING_EFFORT_MODELS`（档位）加行，新增 `REASONING_EFFORT_MAPS`（非透传的映射）。取值 2026-12-27 重新核对官方文档。

| 厂商 | 模型 ID | 档位 | 映射 |
| --- | --- | --- | --- |
| 腾讯混元（TokenHub） | `hy4`、`hy4-flash` | none / high | none → `reasoning_effort: "no_think"` |
| 腾讯混元 | `hy3` | none / low / high | 同上，low / high 透传 |
| 豆包 Seed 2.2 | `doubao-seed-2-2-turbo-261215` | minimal / low / high / max | 透传（minimal 即关闭） |
| 豆包 Seed 2.1 / 2.0 | `doubao-seed-2-1-pro-260915`、`doubao-seed-2-0-pro-260215`、`doubao-seed-2-0-lite-260428` | minimal / low / medium / high | 透传 |
| MiniMax | `minimax-m3` | disabled / enabled | `thinking.type`：disabled / adaptive |
| 小米 MiMo | `mimo-v2.6-flash`、`-pro`、`-pro-ultraspeed` | disabled / enabled | `thinking.type`：disabled / enabled |
| 讯飞星火 | `spark-x` | disabled / enabled | `thinking.type`：disabled / enabled |
| Qwen 混合思考 | `qwen3.7-max`、`-plus`、`-flash`、`qwen3.6-plus`、`qwen3.5-plus`、`-flash`、`qwen-plus`、`-plus-latest`、`qwen-flash`、`-flash-latest` | disabled / enabled | `enable_thinking`：false / true |

### 3.4 校验（加载期与热更期同一处）

`models.<key>.reasoning`：

- 必须是对象。`levels` 是数组，元素只能取自词表，不重复。
- `map` 是对象；键必须是档位名，且在生效档位里；值是对象，不能含 `model`、`messages`、`tools`、`tool_choice`、`stream`、`stream_options`（同 `requestParams` 的保留键）。
- **映射必须覆盖每个生效档位**。条目自己写的映射要全覆盖；只改档位、沿用推荐映射时，新增的档位也必须被推荐映射覆盖，否则报错指名档位。不做「缺了就透传」的静默兜底：开关型模型漏一档会悄悄发出错误的字段。
- `levels: []` 时不能写 `map`；没有档位的模型（ID 没登记、也没写 `levels`）不能只写 `map`。

### 3.5 core 怎么发

- `ResolvedModel` 带上解析结果 `resolveReasoning(model.name, model.reasoning)`：档位 + 每档的请求字段 + 来源。
- `createModel` 的钩子按顺序铺：请求体 → 当前档位的字段 → 角色级 `requestParams`（同名时以它为准，与 #169 一致）。合并改成深合并，嵌套对象（`thinking.type`）不会被整个替掉。
- `base-agent` 不再发 `providerOptions.openaiCompatible.reasoningEffort`。内置表原有的 26 行走默认映射，发出的 `reasoning_effort` 与现在逐字节相同。
- 角色选的档位不在该模型档位里（改过绑定或表更新后）：按 `reasoning_effort` 透传，与现在一致。

行为变化：档位的字段现在跟着模型实例走，**压缩摘要、工具修复、任务标题这些内部调用也带**。以前只有主循环带。这是对的——「Puppet 关闭思考」说的是这个角色，不是某一次调用；开关型模型以前在压缩时仍然会思考。

### 3.6 设置页

- 模型弹窗加可折叠的「高级配置」：
  - 「推理档位」：九个词表值的开关按钮，按强度排列。勾选的是生效档位；旁边注明「来自内置推荐」或「手动设置」，手动时可一键恢复推荐。勾选即时按词表顺序排序。
  - 「推理参数映射」：JSON 文本框。推荐映射做占位符，没有推荐时占位符是按当前档位生成的透传写法；留空即沿用。勾选档位时，已写的映射自动补上或去掉对应键。
- 模型小卡加一行「推理档位」。
- 角色卡的思考强度行改读模型条目的生效档位；被额外请求参数覆盖的判断改为「额外参数写了当前档位要发的任一字段」。
- onboard 向导共用模型弹窗，自然带上高级配置。
- 热更：`reasoning` 进 `update_model` 与 `add_model` 的白名单，设置即热更；清空按模型字段的既有规则需重启。

### 3.7 与角色级额外请求参数的关系

厂商知识从此放在模型上，定义一次、两个角色共用。角色级 `requestParams` 降为兜底，保留不动：同名时它优先，提示文字照旧。

---

## 4. 边界

| 场景 | 行为 |
| --- | --- |
| 模型 ID 改了 | 推荐随之变化：手写的档位 / 映射保留，校验在新 ID 上重跑 |
| 同名型号在不同平台取值不同 | 内置表不分平台，维持现状；用户在自己的条目里覆盖 |
| 只想关掉某个已登记模型的档位 | `levels: []` |
| 手写配置绕过设置页 | 同一套校验在加载期拦；core 的解析函数对不完整映射仍按透传兜底，不发错字段 |
| `maxOutputTokens` 的字段名（如 `max_completion_tokens`） | 不在本方案；需要时用角色级 `requestParams` |

---

## 5. 决策点

| # | 决策 | 结论 |
| --- | --- | --- |
| D1 | 映射用 JSON 表还是 CEL 表达式 | **JSON 表**，理由见 §1 |
| D2 | 档位名用固定词表还是任意字符串 | **固定**，九值。校验与回放记录不用改，代价是比 ZCode 少一点自由度 |
| D3 | 等级选在角色上还是会话上 | **角色**，维持 #153 |
| D4 | 映射不全时是否静默透传 | **不**，校验期报错指名档位 |
| D5 | 要不要「智能配置」开关 | **不做**。写了即覆盖、留空即推荐；开关是为远程更新推荐时保护手改值，我们的推荐随包发 |
| D6 | 档位字段是否作用于内部调用 | **是**，理由见 §3.5 |

---

## 6. 测试与验收

**protocol**

- 词表恰为九值；两张表自洽：有推荐映射的型号都登记了档位，映射恰好覆盖档位。
- 解析函数：未登记 → 无；透传型号；开关型号；条目覆盖档位 / 映射；`levels: []`；日期后缀与大小写。
- 校验：形状、词表、重复、键不在档位、保留键、映射不全、无档位却写映射。

**core**

- 解析结果随模型条目 / 组合引用 / 内联对象给出。
- 真实 SDK 加假端点截获请求体：内置透传行与改前逐字节相同；开关型号只发开关字段、不发 `reasoning_effort`；深合并保留 SDK 的其他字段；角色级 `requestParams` 同名优先；不在档位里的档位按透传发；`generateText` 的内部调用也带。

**desktop**

- 模型表单：勾选档位、恢复推荐、映射占位符随模型 ID 变、非法映射就地报错且不可保存、保存后条目只含手写的部分。
- 小卡显示档位；思考强度行列出模型的档位；覆盖提示。
- 热更计划：`reasoning` 进 `update_model` / `add_model`。

**手验**

- 添加一个未登记的模型，勾 `disabled` / `enabled` 并写 `enable_thinking` 映射，保存后两张角色卡能选；发一轮，抓到的请求体只有开关字段。
- 编辑一个内置表里的模型，只勾掉一个档位，保存后下拉少一项、映射仍是推荐的。

**门槛**：`pnpm run lint`、`pnpm exec vitest run`、`pnpm run build`。

实施顺序：① protocol → ② core → ③ 设置页 → ④ 文档。

---

## 附：CHANGELOG 条目草稿（`apps/desktop/CHANGELOG.md` › v1.2.0 › 桌面端 › 功能迭代）

- **模型高级配置：推理档位与参数映射可以按模型设置**：模型的编辑弹窗新增「高级配置」，可以勾选这个模型可选的推理档位、写每个档位发给厂商的请求字段；不写就用内置推荐。内置推荐补上腾讯混元、豆包 Seed 2.x、MiniMax-M3、小米 MiMo、讯飞星火与 Qwen 混合思考系列，这些模型现在可以直接在 Controller / Puppet 卡上选档位（关闭 / 开启）。思考强度现在对该角色的所有请求生效，包括上下文压缩等内部调用。此为 core / protocol 行为，随桌面包内联生效，CLI 下次发版再记进它的 CHANGELOG（方案：`docs/develop/desktop-v1.2.0/reasoning-model-settings.md`；延续 #153）

---

## 来源（厂商取值，2026-12-27 核对）

- Qwen：[深度思考](https://help.aliyun.com/zh/model-studio/deep-thinking)（混合思考型号清单与 `enable_thinking`）
- 腾讯混元：[TokenHub 深度思考](https://cloud.tencent.com/document/product/1823/131208)
- 豆包：[深度思考](https://docs.volcengine.com/docs/ark/deep-thinking)
- MiniMax：[OpenAI 兼容 API](https://platform.minimax.io/docs/api-reference/text-openai-api)（`thinking` 取值）
- MiMo：[OpenAI API](https://mimo.mi.com/docs/en-US/api/chat/openai-api-post)
- 讯飞：[HTTP 协议](https://www.xfyun.cn/doc/spark/X1http.html)
- ZCode：[zai-org/zcode](https://github.com/zai-org/zcode)（`docs/working-memory/provider-refactor/design/model/model-option-map.md`、`config/provider/zcode-builtin.json`）
