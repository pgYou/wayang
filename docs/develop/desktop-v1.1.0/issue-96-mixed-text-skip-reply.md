# issue #96 方案：「文本 + skip_reply 混合输出」导致消息闪没并重复作答

> 状态：方案（只读调研产出，未改代码）。基线 main @ 7b4ae8a，调研日期 2026-12-10，行号均指该基线。

## 0. 结论

- 根因是两处「含 skip_reply 即整条丢弃」的防御逻辑叠加：展示层隐藏造成闪没，回放层剥离正文造成失忆和重复作答。模型违约输出只是触发条件。
- 推荐方案 A：把「正文非空 + skip_reply」定义为合法输入。正文照常展示、照常进上下文；skip_reply 仍作终止工具，其工具段不渲染；纯 skip_reply（无正文）维持现状。
- 改动面是 3 个源文件各约 10 行，加 3 个测试文件和 1 个新建测试文件。不动持久化格式，不动 wire 形态，不动回合循环。
- 提示词的硬约束保留，只同步 WHY 的事实口径。

## 1. 现状语义（读码确认）

### 1.1 路径勘误

issue 正文里的 `src/...` 与前置核查里的 `apps/cli/src/services/agents/...` 都是旧路径，agents 代码现已迁到 `packages/core/src/services/agents/`。桌面 `display.ts` 的隐藏逻辑在 main 上是 :84-86（注释、判定、return），比前置核查多一行。

### 1.2 三处防御逻辑

| 位置 | 现有逻辑 | 后果 |
| --- | --- | --- |
| `apps/cli/src/tui/types/display-item.ts:67-69` | toolCalls 含 skip_reply 即 `return null`，不看正文 | 落盘后整条消息从列表消失（`tui/pages/controller-page.tsx:73,85` 过滤掉 null） |
| `apps/desktop/src/renderer/shared/lib/display.ts:84-86` | 与 CLI 同构 | 桌面端同样隐藏（`shared/lib/store.ts:310,319`、`pages/chat/workers/worker-conversation.tsx:29`） |
| `packages/core/src/services/agents/utils/conversation-to-sdk-messages.ts:97-99` | `effectiveContent = hasSkipReply ? '' : entry.message.content` | 下一回合模型看不到自己已答内容 |
| `packages/core/src/services/agents/prompts/controller-prompt.ts:244-252`、`:284` | 硬约束：skip_reply 必须是唯一动作 | 只是提示词，glm-5.3-flash 仍然违约 |

### 1.3 hasSkipReply 分支的完整语义

1. 该特判只做一件事：把 `effectiveContent` 置空（:99）。
2. 它不剥离 reasoning（:116 只在 `interrupted` 时丢弃），也不剥离 tool-call（:133-142）和 tool-result（:152-162）。
3. 所以混合条目现在回放为 `[reasoning 占位]? + tool-call skip_reply`，后跟 tool message（结果占位文本，测试夹具里是 `(skipped)`），正文丢失。
4. 除正文之外没有别的剥离项。改法就是删除这一个特判，混合条目会落入普通「正文 + 工具调用」步骤的既有路径（:145-149 的 array parts 形态）。
5. 回合终止不依赖这两处：`controller-agent/turn-run.ts:96` 的 `stopTools: ['skip_reply']` 负责终止。

## 2. 行为规格定义

术语：
- 正文：`entry.message.content`，`trim()` 后非空才算（与 display-item.ts:81、conversation-to-sdk-messages.ts:124 的既有判定一致）。
- skip_reply 条目：`entry.toolCalls` 含 `toolName === 'skip_reply'`。
- 纯 skip_reply 条目：skip_reply 条目且正文为空，包括仅 reasoning 和仅空白。
- 混合条目：skip_reply 条目且正文非空。

| 条目形态 | a) 展示（两端 `entryToDisplayItem`） | b) 上下文（`conversationToSdkMessages`） | 回合终止 |
| --- | --- | --- | --- |
| 纯 skip_reply | 返回 `null`，维持现状 | 无 text part，tool-call-only，维持现状 | 是 |
| 混合 | 返回 assistant 条目：`content` 为原文，`sections` 含 reasoning（非空时）和正文；skip_reply 的 tool_call 段及其 tool_result 段不进 `sections` | parts = reasoning? + text + tool-call skip_reply；tool message 照常跟随 | 是（不变） |
| 普通条目 | 不变 | 不变 | 按原逻辑 |

补充约束：
- S1 展示判定只看正文，不看 reasoning。仅 reasoning + skip_reply 仍隐藏。
- S2 `interrupted`、`thinkingMs`（桌面）等既有字段透传不变。
- S3 skip_reply 仍是 `stopTools`，`turn-run.ts` 不改。
- S4 混合条目回放后，tool-call 与 tool-result 仍然成对，不产生孤儿 tool result。
- S5 提示词继续禁止混合输出，不改约束，只改理由陈述（见 3.5）。

## 3. 改动清单（文件级）

### 3.1 `apps/cli/src/tui/types/display-item.ts`

- :54 注释改为「a skip_reply entry with no text」。
- :67-69 条件改为「无正文才隐藏」。
- :85-104 两个循环跳过 `toolName === 'skip_reply'` 的 tool_call 和 tool_result。

```ts
// Hide a skip_reply entry that has no text; a mixed entry (text +
// skip_reply) renders its text (issue #96).
const hasSkipReply = entry.toolCalls?.some(tc => tc.toolName === 'skip_reply');
if (hasSkipReply && !entry.message.content?.trim()) return null;
// …tool-call / tool-result 循环内：
if (tc.toolName === 'skip_reply') continue;
```

### 3.2 `apps/desktop/src/renderer/shared/lib/display.ts`

- :71 注释、:84-86 条件、:102-121 两个循环，与 3.1 逐行同构。

### 3.3 `packages/core/src/services/agents/utils/conversation-to-sdk-messages.ts`

- 删除 :97-98 的注释和 `hasSkipReply`。
- :99 改为直接取 `entry.message.content`（:124-131 的 textPart 逻辑不动）。
- 这是整个方案里唯一改变模型输入的改动。

### 3.4 测试同步

| 测试文件 | 改动 |
| --- | --- |
| `apps/cli/src/tui/types/__tests__/display-item.test.ts:90-95` | 保留（空正文 + skip_reply 仍为 null），用例名点明「with no text」。新增三条：混合条目非 null、`content` 为原文、`sections` 不含 skip_reply 工具段；仅 reasoning + skip_reply 为 null；空白正文 + skip_reply 为 null |
| `apps/desktop/src/renderer/shared/lib/__tests__/display.test.ts`（新建） | 桌面端目前没有 display 的单测。补同一组用例，保证两端同构 |
| `packages/core/src/services/agents/utils/__tests__/utils.test.ts:386-412` | 改写为「keeps content alongside the skip_reply tool call」：断言同时含 text part 和 tool-call。新增纯 skip_reply 仍无 text part。:513-520 的 `ensureUserTurn` 用例不变 |
| `packages/core/src/services/agents/__tests__/context-manager.test.ts:507-540` | 断言改为 `[text 正文, tool-call skip_reply]`；`bd.assistant` 改为 `estimateTokens(正文)`；toolCalls / toolResults 断言不变。不变量保留：breakdown 与 `getMessages()` 实际输出一致 |
| 回归运行（预期不受影响，未逐行核实） | `controller-agent.test.ts:457-470`（compaction verbatim zone 的 skip_reply fixture）、`summarizer-input.test.ts:56` |

注释同步（断言不变）：
- `apps/desktop/src/renderer/main-window/pages/chat/rows/tool-renderers/index.ts:33`
- `.../tool-renderers/__tests__/registry.test.ts:38`

两处的「含它的整条 entry 不渲染」改为「有正文的 entry 照常渲染，skip_reply 自身的工具段被 display 层过滤」。`EXCLUDED` 列表里的 skip_reply 保持不登记。`pages/chat/signal-groups.ts:143` 的 `case 'skip_reply': break;` 可保留为防御分支。

### 3.5 提示词 `controller-prompt.ts:244-252`

需要同步，但只是文案改动。:246 的 WHY 写的是「同响应里的文字会以残缺消息展示」，方案 A 落地后这句不再成立。建议改成真实口径，例如「同响应里的正文会作为你的正式回复展示并留在上下文；任务仍在进行时，这等于提前宣布未完成的结果」。:244 的 ONLY action、:248-254 的示例、:284 的 TERMINAL 硬约束都不动。这项可以单独提交。

## 4. 方案选项对比

| 方案 | 内容 | 评估 |
| --- | --- | --- |
| A（推荐） | 改显示条件 + 回放保留正文（第 3 节 3.1–3.4），可选同步提示词口径 | 直接消除闪没和重复作答两个现象。改动小，无格式变化。代价是放弃「fabricated content」防御：PROGRESS 场景下模型抢跑的结论性文字会被展示并留在上下文，由提示词作第一道防线 |
| B（不推荐） | 回合循环里检测混合输出，自动拆成两条 entry（文本条 + skip_reply 条） | 历史会话仍是单条混合，新旧两种形态并存，A 的兼容逻辑不能省。还要处理 uuid/parentUuid 链、时间戳、tool result 归属、`interrupted`、compaction verbatim zone、token 计量，改动横跨 core 和两端。必要性低：混合条目的回放形态本来就是普通「正文 + 工具调用」步骤的既有 wire 形态，没有 provider 兼容问题要靠拆分解决。只有 provider 拒收该形态，或产品要把两条消息拆开独立引用时再评估 |
| C（不推荐） | 仅提示词 | 这就是现状，:244 和 :284 已有硬约束，模型仍然违约，不能作为修复。只能作为 A 的配套 |

推荐 A 加 3.5 的口径同步。

## 5. 桌面 / CLI 两端一致性核对

- 两端 `entryToDisplayItem` 的 Assistant 分支逐行同构：CLI :66-113 对应桌面 :83-131，唯一差异是桌面多一个 `thinkingMs`。判定条件和 skip_reply 段过滤必须逐行一致。
- `display.ts:1-5` 的头注释说明展示层各自持有、可随交互分叉，但这条规则不属于可分叉的部分。
- 测试文件：
  - CLI：`apps/cli/src/tui/types/__tests__/display-item.test.ts`
  - 桌面：`apps/desktop/src/renderer/shared/lib/__tests__/display.test.ts`（新增）
  - 两端共用（core）：`utils/__tests__/utils.test.ts`、`__tests__/context-manager.test.ts`
  - 桌面关联：`rows/tool-renderers/__tests__/registry.test.ts`
- 消费方：
  - CLI：`tui/pages/controller-page.tsx:73,85`
  - 桌面：`shared/lib/store.ts:310,319`、`pages/chat/workers/worker-conversation.tsx:29`、`pages/chat/signal-groups.ts:143`

## 6. 验收映射

issue #96 没有独立的「验收标准」小节，按其「建议」的两条加现象映射：

| 验收点 | 规格 | 由哪些测试保证 |
| --- | --- | --- |
| V1 条目同时含非空正文与 skip_reply 时保留正文：正常展示 | 2-a | `display-item.test.ts` 新增用例、桌面 `display.test.ts` |
| V1 上下文回放不剥离 | 2-b | `utils.test.ts:386-412` 改写、`context-manager.test.ts:507-540` 改写 |
| V1 skip_reply 仍按终止回合处理 | S3 | `turn-run.ts:96` 不改，现有 controller-agent 测试 |
| V2 纯 skip_reply 维持现有隐藏 | 2-a | `display-item.test.ts:90-95` 保留 |
| V2 纯 skip_reply 维持现有剥离 | 2-b | `utils.test.ts` 新增纯 skip_reply 用例、`ensureUserTurn` 用例 |
| 现象 1：流式结束后消息不消失、不回到 loading | 2-a | 手工验证（CLI 与桌面各一次） |
| 现象 2：后续信号触发的回合不重复生成第二版回答 | 2-b | 手工验证（对照原会话 `20261109-120342-2gr8` 的场景） |

门槛：`pnpm run lint`、`pnpm exec vitest run`、`pnpm run build`。

## 7. 风险与未核实项

- R1 历史会话回放：已有的混合条目过去被剥离，升级后下一回合会把正文注入上下文，而这些文字用户当时并没有看到。影响一次性、条目数有限，压缩后会被摘要取代。建议接受并在合入说明里写明，不建议加版本门控。
- R2 放弃 fabricated 防御：见第 4 节 A 的代价。
- R3 token 计量：`context-manager.ts:249-255` 说明 breakdown 按 `getMessages()` 的实际输出分类，天然一致，只需更新 `context-manager.test.ts:537-539` 的断言。
- R4 摘要输入：`summarizer-input.ts:38` 的 `NOISE_TOOLS` 已把 skip_reply 工具调用当噪声。混合条目的正文应该保留，这是按 `summarizer-input.test.ts:56` 的用例标题推断的，未逐行核实。建议补一条用例。
- 未核实：
  - CLI TUI 对未注册工具的渲染兜底（3.1 过滤后不会触发）。
  - 是否存在提示词快照测试（3.5 改文案前需确认）。
- 不在本次范围：抽取 `'skip_reply'` 字面量常量、把 display 逻辑下沉到共享层。
