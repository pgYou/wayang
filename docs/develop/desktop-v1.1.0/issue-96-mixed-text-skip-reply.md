# issue #96 方案：「文本 + skip_reply 混合输出」导致消息闪没并重复作答

> 状态：正式方案，待实施（未改代码）。行号基线 release/desktop/1.1.0 @ 9afa306。

## 0. 方案

- 根因是两处「含 skip_reply 即整条丢弃」的防御逻辑叠加：展示层隐藏造成闪没，回放层剥离正文造成失忆和重复作答。模型违约输出只是触发条件。
- 做法：把「正文非空 + skip_reply」定义为合法输入。正文照常展示、照常进上下文；skip_reply 仍作终止工具，其工具段不渲染；纯 skip_reply（无正文）维持现状。规格见第 2 节。
- 新建共享包 `@wayang-ai/shared`（3.1）：两端重复的 display 逻辑和工具名常量都放这里，工程配置逐项照 protocol。展示侧的改动因此只落在共享包一处（3.2），两端不再各改一份。
- 配套修订提示词与工具描述（3.6）：理由陈述改成真实口径，并补一条正面规则「要说话就只输出正文、不调 skip_reply」。实测的 3 条混合输出都是模型在非用户信号上决定说话（见 1.4），而提示词从没说过「只输出正文也能结束回合」，模型说完只能再配一个 skip_reply。
- 顺带抽取常量 `SKIP_REPLY_TOOL_NAME`（3.7）：`'skip_reply'` 现在是散落的字面量，收成共享包里的一个常量。
- 改动面：新建 `packages/shared`；接线 5 个配置与脚本文件，同步 2 份文档；改行为的源文件 2 个（共享包的 `display.ts`、回放），只改文案的 2 个（提示词、工具描述），另有 5 个文件只把字面量换成常量。不动持久化格式，不动 wire 形态，不动回合循环。
- 合流方式：改动横跨 shared、core、CLI、桌面，还动了 CI 与边界脚本，属跨产品变更。按 AGENTS.md 从 main 切 `feat/xxx`，向 main 开 PR（`Fixes #96`），合入后桌面线 `git rebase main` 同步。
- 取舍：频率很低（正式版会话 6 天里 3 / 1,307，见 1.4），行为修复本身很小；建包是为了结束两端各改一份的局面，不只服务这一个 issue。

## 1. 现状与实测

### 1.1 路径勘误（读码确认）

issue 正文里的 `src/...` 与前置核查里的 `apps/cli/src/services/agents/...` 都是旧路径，agents 代码现已迁到 `packages/core/src/services/agents/`。桌面 `display.ts` 的隐藏逻辑在 main 上是 :84-86（注释、判定、return），比前置核查多一行。

### 1.2 三处代码防御与提示词约束

三处防御都来自 `bb46318`（2026-04-11，feat: first version），没有专门的说明；回放层剥离的唯一依据是 `:97` 那行注释「strip fabricated content」。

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

### 1.4 实测数据

来源：正式版 1.0.1 的 dogfooding 会话 `20261205-110426-k0hu`，controller 模型 GLM-5.3-flash，2026-12-05 至 12-11 共 6 天。数字取自 12-11 11:02 的快照，会话仍在运行，会继续变。

skip_reply 条目共 1,307 条：纯 skip_reply 1,040 条，仅 reasoning 264 条，混合 3 条（0.2%）。三条都出现在 12-05 和 12-06，之后没有再出现。

| 行号 | 时间 | 触发信号 | 信号后第几步 | 正文 |
| --- | --- | --- | --- | --- |
| L2133 | 12-05 20:33 | worker_progress | 1 | 第 2 轮成功：PR 已建为 #117，worker 正在做回读校验（base/head/标题/正文），完成了我汇报。 |
| L2963 | 12-06 09:57 | permission_request | 2 | 已让注册表任务停止图标深挖——按你的要求，这轮新登记条目全部用单一默认图标（已验证可用的 Wrench），精力集中到全量工具的中文命名、字段映射（read_worker_conversation / query_signals 优先）和测试上。 |
| L2975 | 12-06 10:03 | heartbeat | 1 | 它刚返回了——最后一个 bash 已结束（41 秒前有新动作），应该也读到了我让它收窄范围的消息。不取消，继续观察。 |

从这三条能确定的：

- 全是模型在非用户信号上主动播报状态，没有一条是 issue 里「回答用户插问」的形态。
- 没有一条是对未完成结果的抢跑结论：L2133 转述的是 worker 刚报告的里程碑，并写明还在回读校验；L2963 报告的是自己刚发出的干预；L2975 是一条观察。
- 后续没有信号触发的重复作答。L2133 之后紧接一条用户消息（L2134，同一秒），下一回合 L2135 把同一条消息换了个说法重述。
- L2975 是提示词自己诱导的：HEARTBEAT 条目（`controller-prompt.ts:272`）要求「inform the user proactively」，却没说这样说话时该怎么收尾。

样本只有 3 条，只能说明形态，不能说明分布。

## 2. 行为规格

术语：
- 正文：`entry.message.content`，`trim()` 后非空才算（与 `entryToDisplayItem` 里既有的正文判定、`conversation-to-sdk-messages.ts:124` 一致）。
- skip_reply 条目：`entry.toolCalls` 含 `toolName === 'skip_reply'`。
- 纯 skip_reply 条目：skip_reply 条目且正文为空，包括仅 reasoning 和仅空白。
- 混合条目：skip_reply 条目且正文非空。

| 条目形态 | a) 展示（`entryToDisplayItem`） | b) 上下文（`conversationToSdkMessages`） | 回合终止 |
| --- | --- | --- | --- |
| 纯 skip_reply | 返回 `null`，维持现状 | 无 text part，tool-call-only，维持现状 | 是 |
| 混合 | 返回 assistant 条目：`content` 为原文，`sections` 含 reasoning（非空时）和正文；skip_reply 的 tool_call 段及其 tool_result 段不进 `sections` | parts = reasoning? + text + tool-call skip_reply；tool message 照常跟随 | 是（不变） |
| 普通条目 | 不变 | 不变 | 按原逻辑 |

混合条目始终是一条 entry：不拆条，不改持久化格式。展示成一条消息，回放成一个步骤。

补充约束：
- S1 展示判定只看正文，不看 reasoning。仅 reasoning + skip_reply 仍隐藏。
- S2 `interrupted`、`thinkingMs` 等既有字段透传不变。
- S3 skip_reply 仍是 `stopTools`，`turn-run.ts` 的逻辑不改。
- S4 混合条目回放后，tool-call 与 tool-result 仍然成对，不产生孤儿 tool result。
- S5 提示词继续禁止混合输出，约束不变；改的是理由陈述，外加一条「要说话时怎么收尾」的正面规则（见 3.6）。

## 3. 改动清单（文件级）

### 3.1 新建共享包 `@wayang-ai/shared`

**为什么建包。** CLI 的 `tui/types/display-item.ts` 和桌面的 `renderer/shared/lib/display.ts` 是同一份代码，函数体逐字节比对只差两处：桌面多了 `thinkingMs`（`display.ts:53`、`:129`）和 `inquiry_timeout` 分支（`:220-234`）。这段逻辑没有现成的落点：protocol 的纪律是零业务逻辑，桌面 renderer 禁止 import core，两个 app 互不 import。

**定位。** 两个 app 共用的、与宿主无关的展示逻辑，以及 core 与宿主共用的工具名常量。纪律同 protocol：只依赖 protocol，零 Node 内建依赖、零文件系统访问、不依赖 React / Ink / Electron。core 只从它取常量，不取展示逻辑，由边界脚本强制。

**内容。**

| 模块 | 内容 | 来源 |
| --- | --- | --- |
| `src/tool-names.ts` | `SKIP_REPLY_TOOL_NAME = 'skip_reply'` | 新增 |
| `src/display.ts` | `DisplaySection`、`DisplayItem`、`entryToDisplayItem`、`signalSubtypeMap`、`signalToDisplayItem` | 从两端搬入，以桌面版为准（它是 CLI 版的超集） |

**工程配置，逐项照 `packages/protocol`。**

| 文件 | 内容 |
| --- | --- |
| `package.json` | `private`、`type: module`、`exports`（`./*` → `dist/*`）、各个 script，与 protocol 相同；`dependencies` 只有 `@wayang-ai/protocol` |
| `tsup.config.ts` | fast-glob 收 `src/**/*.ts`、`preserveModules`、esm、node20、`splitting`、sourcemap、clean；protocol 保持 external |
| `tsconfig.json`、`tsconfig.build.json` | 同 protocol：`@/*` 指向 `src`；build 产 d.ts，排除测试 |
| `vitest.config.ts` | 同 protocol：`@` 别名、`globals`、`src/**/*.test.ts` |

**接线清单。**

| 文件 | 改动 |
| --- | --- |
| `scripts/check-boundaries.mjs` | `PACKAGES` 加 shared。`ALLOWED_EDGES`：shared → protocol；core → protocol、shared；两个 app → protocol、core、shared。新增规则：core 只允许 import `@wayang-ai/shared/tool-names` |
| `.github/workflows/release.yml` | :44 的防空跑检查加 `packages/shared`，:31、:46 的文案同步。不加的话，只改新包的 CLI 发版会被判成没有变更 |
| `apps/cli/package.json` | devDependencies 加 `@wayang-ai/shared`。`tsup.config.ts:25` 的 `noExternal: [/^@wayang-ai\//]` 已经覆盖内联 |
| `apps/desktop/package.json` | devDependencies 加 `@wayang-ai/shared`。必须是 devDependency：`packaging.test.ts:132` 钉死 `dependencies` 只有 ajv 一族 |
| `apps/desktop/electron.vite.config.ts` | :18 的 `exclude` 加 `@wayang-ai/shared`，和 core、protocol 一样内联。外置会重演 #132：包没有随包分发，运行时报 `ERR_MODULE_NOT_FOUND` |
| `docs/develop/monorepo-design.md` | 2.1 目录树、2.2 包清单、3.5 依赖图与规则表各加一项，新增 shared 小节写定位与纪律；:118 的渲染层纪律补上 shared |
| `AGENTS.md` | :13、:14、:19、:27、:31、:83 六处的目录清单加上 `packages/shared`，归 CLI 版本组 |

根配置不用动：`pnpm-workspace.yaml` 的 `packages/*`、根 `vitest.config.ts` 的 `packages/*/vitest.config.ts`、根 `eslint.config.js` 的 `packages/*/src/**` 都是通配。

**包名。** `@wayang-ai/shared` 是跨 app 的 npm 包，import 写法 `@wayang-ai/shared/…`；桌面自己的 `src/shared` 是 desktop 包内的目录（跨上下文代码），import 写法 `@/shared/…`。两者不是一回事。

### 3.2 展示侧：`packages/shared/src/display.ts`

本 issue 的展示改动只改这一处，即 `entryToDisplayItem` 的 Assistant 分支：

```ts
import { SKIP_REPLY_TOOL_NAME } from './tool-names';

// Hide a skip_reply entry that has no text; a mixed entry (text +
// skip_reply) renders its text (issue #96).
const hasSkipReply = entry.toolCalls?.some(tc => tc.toolName === SKIP_REPLY_TOOL_NAME);
if (hasSkipReply && !entry.message.content?.trim()) return null;
// …tool-call / tool-result 循环内：
if (tc.toolName === SKIP_REPLY_TOOL_NAME) continue;
```

对应原 CLI `display-item.ts` 的 :67-69（条件）和 :85-104（两个循环），注释 :54 同步。

### 3.3 两端 display 模块

- `apps/cli/src/tui/types/display-item.ts` 与 `apps/desktop/src/renderer/shared/lib/display.ts` 改成纯 re-export：`DisplayItem`、`DisplaySection`、`entryToDisplayItem`、`signalToDisplayItem`。原路径保留，两端的引用方都不用改 import。
- 桌面文件头注释（`display.ts:1-5`）写的是「展示层各自持有，不下沉到共享层」，已不成立，删掉。

### 3.4 回放：`packages/core/src/services/agents/utils/conversation-to-sdk-messages.ts`

- 删除 :97-98 的注释和 `hasSkipReply`。
- :99 改为直接取 `entry.message.content`（:124-131 的 textPart 逻辑不动）。
- 这是整个方案里唯一改变模型输入的改动。

### 3.5 测试同步

| 测试文件 | 改动 |
| --- | --- |
| `packages/shared/src/__tests__/display.test.ts` | CLI 的 `display-item.test.ts` 搬入，展示规则的用例只在这里维护。原 :90-95 的用例改名「with no text」。新增：混合条目非 null、`content` 为原文、`sections` 不含 skip_reply 段；仅 reasoning + skip_reply 为 null；空白正文为 null；`inquiry_timeout` 实时信号带问题正文和 `inquiryMeta` |
| `packages/shared/src/__tests__/tool-names.test.ts`（新建） | 断言取值是 `'skip_reply'`。旧会话落盘里就是这个字符串，改名等于读不出历史 |
| `apps/cli/src/tui/types/__tests__/display-item.test.ts` | 用例随实现搬走后删除 |
| `apps/cli/src/tui/components/chat-area/__tests__/summary-rows.test.ts:275` | 不变。它自己构造 DisplayItem，不经 `signalToDisplayItem` |
| `apps/desktop/src/renderer/main-window/pages/chat/rows/__tests__/assistant-row.test.tsx:34` | 不变。它经桌面的 display 模块取 `entryToDisplayItem` |
| `packages/core/src/services/agents/utils/__tests__/utils.test.ts:386-412` | 改写为「keeps content alongside the skip_reply tool call」：断言同时含 text part 和 tool-call。新增纯 skip_reply 仍无 text part。:513-520 的 `ensureUserTurn` 用例不变 |
| `packages/core/src/services/agents/__tests__/context-manager.test.ts:507-540` | 断言改为 `[text 正文, tool-call skip_reply]`；`bd.assistant` 改为 `estimateTokens(正文)`；toolCalls / toolResults 断言不变。不变量保留：breakdown 与 `getMessages()` 实际输出一致 |
| `packages/core/src/services/agents/__tests__/summarizer-input.test.ts:56` | 回归运行，预期不变（混合条目的正文本来就保留在摘要输入里）。新增一条把这点钉住：混合条目的正文保留，skip_reply 工具调用被过滤 |
| 回归运行（预期不受影响） | `controller-agent.test.ts:457-470`（compaction verbatim zone 的 skip_reply fixture） |

注释同步（断言不变）：
- `apps/desktop/src/renderer/main-window/pages/chat/rows/tool-renderers/index.ts:33`
- `.../tool-renderers/__tests__/registry.test.ts:38`

两处的「含它的整条 entry 不渲染」改为「有正文的 entry 照常渲染，skip_reply 自身的工具段被 display 层过滤」。`EXCLUDED` 列表里的 skip_reply 保持不登记。`pages/chat/signal-groups.ts:143` 的 `case` 可保留为防御分支。

### 3.6 提示词与工具描述

只改文案，不动逻辑，分三处：

**(a) 理由陈述改成真实口径。** `controller-prompt.ts:246` 的 WHY 说同响应里的文字「会以残缺消息展示」，`tools/skip-reply.ts:10` 的工具描述里是同一句话（「leak to the user as a broken message」）。工具描述随 schema 一起发给模型，两处要一起改。改动落地后的真实口径：同响应里的正文会作为正式回复展示并留在上下文；任务还在跑的时候，这等于提前宣布一个还没有的结果。

**(b) 补一条正面规则：要说话就不调 skip_reply。** 现在的提示词只写了禁止（:244 的 ONLY action、:284 的 TERMINAL），在允许说话的地方（:240 STARTED、:256 PROGRESS 例外、:272 HEARTBEAT）没说该怎么收尾。纯正文回复同样会结束回合：`base-agent.ts:229-235` 给出的停止条件只有步数上限和 `hasToolCall('skip_reply')`，而 SDK 只在一步有已执行的客户端工具调用时才继续循环（`ai` 6.0.218 的 `generateText` 与 `streamText` 同一条件）；实测会话里纯正文回合的 finishReason 是 `stop`，之后就在等下一个信号。把这点写进去：

- :284 的 TERMINAL 规则补半句，意思是「有话告诉用户时只输出正文、不要调 skip_reply，纯正文回复同样结束回合」。
- :240、:256、:272 三处各补「只输出正文，不调 skip_reply」。
- :248-254 的示例加一条正确写法（要说话：只有正文），两条「文字 + skip_reply」的反例保留。
- `skip-reply.ts:10` 的工具描述同步这条规则。
- :244 的 ONLY action 不动。

**(c) 注释同步。** `skip-reply.ts:6` 的「UI skips rendering these entries」改成只跳过无正文的条目。

测试：`controller-rules.test.ts`、`controller-prompt-workers.test.ts`、`prompt-workspace.test.ts` 都调用 `buildControllerSystemPrompt`，断言的是其它段落，没有一条落在这一段，预期不受影响。没有测试钉住这几行文案。

### 3.7 常量 `SKIP_REPLY_TOOL_NAME`

定义在 `packages/shared/src/tool-names.ts`。它是 core 与两个宿主共用的词汇：既不属于 protocol 的类型与 RPC 契约，也不该散在三处。

替换字面量的 6 个源文件：

| 包 | 文件 | 位置 |
| --- | --- | --- |
| core | `services/tools/skip-reply.ts` | :12 `safeExecute(SKIP_REPLY_TOOL_NAME, …)` |
| core | `services/tools/index.ts` | :223 注册表键改为计算属性 `[SKIP_REPLY_TOOL_NAME]` |
| core | `services/agents/controller-agent/turn-run.ts` | :96 `stopTools: [SKIP_REPLY_TOOL_NAME]` |
| core | `services/agents/utils/summarizer-input.ts` | :38 `NOISE_TOOLS` |
| shared | `src/display.ts` | 判定与两个循环（3.2） |
| desktop | `renderer/main-window/pages/chat/signal-groups.ts` | :143 `case` |

不替换：提示词正文里的 `skip_reply()`（散文里拼常量反而难读）、注释、测试夹具里的落盘数据。

### 3.8 提交拆分

一个 feat 分支，三个提交，每个提交之后门槛都是绿的：

1. **建包与纯搬移，不改行为。** 3.1 的全部接线；把两端相同的部分（类型、`entryToDisplayItem`）搬进共享包，用例随实现搬；3.7 的常量替换。CLI 的 `DisplayItem` 因此多一个可选字段 `thinkingMs`，CLI 不消费它。
2. **对齐 `signalToDisplayItem`。** 以桌面版为准搬入共享包，两端模块成为纯 re-export。CLI 有两处 additive 变化：实时的 `inquiry_timeout` 信号，正文从空变成问题文本，并带上 `inquiryMeta`，与桌面的现状一致。落盘条目的路径不受影响。
3. **#96 的行为修复。** 3.2、3.4、3.6 及对应测试。

## 4. 桌面 / CLI 两端一致性

- 展示规则只在 `@wayang-ai/shared/display.ts` 一处，两端经各自的 display 模块 re-export（3.3），不再有两份实现。
- 两端模块的公开导出面不变，引用方都不用改 import。
- 宿主自己的部分不动：桌面消费 `thinkingMs`（`rows/assistant-row.tsx:65`），两端各有自己的行组件。
- 测试文件：
  - 规则主体：`packages/shared/src/__tests__/display.test.ts`
  - 回放（core）：`utils/__tests__/utils.test.ts`、`__tests__/context-manager.test.ts`
  - 桌面关联：`rows/tool-renderers/__tests__/registry.test.ts`
- 消费方（不变）：
  - CLI：`tui/pages/controller-page.tsx:73,85`
  - 桌面：`shared/lib/store.ts:310,319`、`pages/chat/workers/worker-conversation.tsx:29`、`pages/chat/signal-groups.ts:143`

## 5. 验收

issue #96 没有独立的「验收标准」小节，按其「建议」的两条加现象映射：

| 验收点 | 规格 | 由哪些测试保证 |
| --- | --- | --- |
| V1 条目同时含非空正文与 skip_reply 时保留正文：正常展示 | 2-a | shared `display.test.ts` |
| V1 上下文回放不剥离 | 2-b | `utils.test.ts:386-412` 改写、`context-manager.test.ts:507-540` 改写 |
| V1 skip_reply 仍按终止回合处理 | S3 | `turn-run.ts:96` 逻辑不改，现有 controller-agent 测试 |
| V2 纯 skip_reply 维持现有隐藏 | 2-a | shared `display.test.ts`（原 `display-item.test.ts:90-95`） |
| V2 纯 skip_reply 维持现有剥离 | 2-b | `utils.test.ts` 新增纯 skip_reply 用例、`ensureUserTurn` 用例 |
| 现象 1：流式结束后消息不消失、不回到 loading | 2-a | 手工验证（CLI 与桌面各一次） |
| 现象 2：后续信号触发的回合不重复生成第二版回答 | 2-b | 手工验证（对照原会话 `20261109-120342-2gr8` 的场景） |
| 提示词与工具描述：不再把正文说成「残缺消息」，写明要说话时不调 skip_reply | S5、3.6 | 无自动化测试，合入前人工看 diff |
| `skip_reply` 收敛为一个常量，取值不变 | 3.7 | `tool-names.test.ts` |
| 新包边界：shared 不依赖 core，core 只从 shared 取常量，renderer 不 import core | 3.1 | `pnpm run check:boundaries`；临时加一条违规 import，确认脚本报错 |
| 两端产物里没有指向 `@wayang-ai/shared` 的裸 import | 3.1 | 构建后扫描 `apps/cli/dist` 与桌面 `out/main` |
| 搬移与对齐不改既有行为 | 3.8 | 提交 1、2 之后 `pnpm exec vitest run` 全绿 |

门槛：`pnpm run lint`、`pnpm exec vitest run`、`pnpm run build`。
