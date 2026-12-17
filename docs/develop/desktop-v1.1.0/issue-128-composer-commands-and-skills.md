# issue #128 方案：桌面 composer 支持 skill 引用，指令改用按钮承载

> 状态：方案，待评审。基线 release/desktop/1.1.0 @ 8b71ec8。
> 路径约定：desktop 的路径省略 `apps/desktop/src/` 前缀；`prompt-editor/` 指 `renderer/main-window/pages/chat/prompt-editor/`。
> 修订一：初版按「textarea + 手写文本标记」设计。评审后定为 Lexical 编辑器基座，引用是输入框里的原子块。参考实现是 ZCode（`zai-org/ZCode`，Apache-2.0）：只借鉴设计，代码自己写，出处在第 6 节。
> 修订二：范围收窄。CLI 的 `/` 命令是程序命令，不是给模型的；桌面不在输入框里做指令，缺的入口用按钮补（2.7）。

## 0. 方案

- 目的：composer 里能用触发符选出 skill，选中的是一个引用块，随消息发出去后 controller 能加载；普通文本输入不受影响。
- 指令不进 composer：CLI 的 `/compact`、`/tasks` 这些是程序命令，由程序消费，不发给模型。桌面用按钮承载，已有入口的不再做，只补一个缺的：上下文圆环的悬浮面板里加「压缩上下文」（2.7）。
- 基座：输入区从 textarea 换成 Lexical 编辑器，用它的纯文本模式，只注册一个自定义节点（2.1）。textarea 里的内容只能是纯文本，放不了「整体选中、整体删除、带图标」的块。
- 引用块：skill 是输入框里的原子块。块上显示名字，发送时换成 `$名字`（2.2、2.4）。
- 触发：`/` 唤出候选面板，键盘和鼠标都能选（2.3）。
- 数据：skill 列表由主进程用 core 的同一套代码算出来，经一个新 IPC 给渲染层（2.6）。
- 下游：`$名字` 由现有的 `use_skill` 执行，桌面给 controller 的宿主提示词里加一句说明（2.5）。
- 会话里：用户气泡把 `$名字` 画回引用块，外观和 composer 里一致；存储和发送的字符串不变（2.11）。
- 分两步实施：P1 换基座并做 skill 引用（含气泡）；P2 加压缩按钮。
- 合流方式：只改桌面端，core、protocol、shared 都不动，随 `release/desktop/1.1.0` 合流，合入 commit 引 `Fixes #128`。

## 1. 现状

### 1.1 composer

- `pages/chat/parts/composer.tsx` 是外壳：悬浮卡片、状态条、上下文圆环、`overlayTop` 插槽。输入区是 `renderer/shared/components/ui/sender.tsx` 里的 `AutoResizeTextarea`：Enter 发送、Shift+Enter 换行，忙碌时 Enter 被吞掉，开了 `submitWhileLoading` 才照常发送，忙碌时 Esc 是停止（`sender.tsx:186-218`）。
- 草稿是 MobX UI store 里的一个字符串 `SessionViewStore.composerDraft`。composer 被卸载（切到设置页、被 AskPanel 顶替）后草稿还在，换会话整组重置（`stores/session-view-store.ts:21-59`）。
- `Sender` 只有 composer 一个调用方，`AutoResizeTextarea` 只有 `Sender` 一个调用方。
- 现有测试：`ui/__tests__/sender.test.tsx` 钉忙碌时的 Enter 与 Esc；`parts/__tests__/composer.test.tsx` 钉卡片高度写回、草稿存在 store、提交先清空再上交、换会话清空。
- `overlayTop` 是锚在卡片上缘的浮层（`absolute bottom-full`），现在挂回底按钮。候选面板也挂这里。

### 1.2 发送链路

- `chat-page.tsx:86` 的 `onSubmit(text)` → `renderer/shared/lib/session-lazy.ts:38` 的 `submitInput(text)` → `wayang.sendInput(text)`。消息是一个字符串，会话条目里存的也是它（`packages/protocol/src/types/conversation.ts:172`）。
- 新会话是懒创建的：点「新会话」只清本地视图，server 要等首条消息发出才建（`session-lazy.ts:18-27`）。所以在一个还没发过消息的新会话里，要么没有 server，要么 server 还是上一个会话。

### 1.3 skill 体系

- 目录由 `packages/core/src/services/skills/skill-dir.ts` 的 `resolveSkillDirs(dataDir, workspaceDir, configDirs)` 决定：全局 `<dataDir>/skills`、项目 `<workspace>/.wayang/skills`、`config.skillsDirs`，同名后者覆盖。
- `Supervisor` 每次启动扫一遍目录建一个 `SkillRegistry`（`packages/core/src/services/supervisor.ts:182`），整个会话不变。`list()` 给名字与描述，`get(name)` 按需读正文。
- controller 与内置 worker 都有 `use_skill(name)` 工具，未命中时报错并列出可用名单。第三方 worker 没有这个工具，靠提示词里的目录自己读 `SKILL.md`。
- 桌面现在枚举不了 skill：protocol 没有列 skill 的 RPC，渲染层也不读目录。

### 1.4 「指令」是什么

- CLI 的 `/` 命令共九个：`/tasks`、`/workers`、`/projects`、`/cancel`、`/context`、`/compact`、`/exit`、`/help`、`/shortcut`（`apps/cli/src/tui/hooks/use-slash-commands.ts:154-163`）。它们都是终端里的程序动作，没有一条会发给模型。
- 桌面上 `/context` 对应上下文圆环的悬浮面板（`parts/context-ring.tsx:184-212`），面板里只有数字，没有操作。
- `/compact` 在桌面上没有入口，桌面没有任何地方调它。core 的 RPC `perform_compaction` 是现成的（`packages/core/src/server/wayang-server.ts:187`），主进程用的客户端上也有对应的方法（`packages/core/src/client/remote-supervisor.ts:70`）。

### 1.5 初版方案的问题

- 基座：在 textarea 里插 `[[skill:名称]]` 这样的手写标记。标记只是文字，不能整体选中，用户手打同样的文字也会生效。
- 数据源：给 `serverMain` 加 `skills.list` RPC。懒新会话下发首条消息之前，server 是上一个会话或不存在，工作区还可能不同，列出来的是错的。
- 指令：把「指令」当成给模型的提示词片段，写成「依赖 #120 的配置存储加 snippets」。CLI 的指令是程序命令，桌面不需要在输入框里打。
- 交互：没有定义触发位置、面板打开时 Enter / Esc 与发送 / 停止的冲突、输入法。
- 形态：两档对比、风险清单、待确认项，不是可以直接实施的方案。

## 2. 规格

### 2.1 编辑器基座

- 用 Lexical 的纯文本模式：`LexicalComposer` + `PlainTextPlugin` + `HistoryPlugin` + `ContentEditable`，注册的节点只有 `SkillMentionNode` 一个。
- 依赖：`lexical` 与 `@lexical/react`，都是 `^0.54.0`，进 `apps/desktop` 的 `devDependencies`。渲染层是打包进产物的，`dependencies` 不动（`main/__tests__/packaging.test.ts` 把它钉在两个 ajv 包）。核心压缩后约 74KB（gzip）。
- 已验证 Lexical 0.54 在 React 19.3、happy-dom 21 下能挂载、能读写，桌面单测环境不用换。
- 外壳不动：`Sender` 保留状态条、圆环、发送与停止按钮、禁用态和焦点样式，输入区改成必填的 `input` 插槽，composer 把编辑器放进去。textarea 路径与 `AutoResizeTextarea` 删掉。
- 行为对齐现在的输入框：两个占位文字照旧；禁用时不可编辑；发送后清空并保持焦点；点击外壳的空白处把焦点交回编辑器。

### 2.2 引用块节点

`prompt-editor/SkillMentionNode.ts`，继承 Lexical 的 `TextNode`，设成 token 模式：

- 行为：光标与选区把它当一个字，整体选中，两头都不能往里打字（`isTextEntity()`、`canInsertTextBefore/After()` 返回 false）。
- 数据：`name`（skill 的目录名，也是 `use_skill` 的入参）与 `description`。节点自己的文字是 `name`。
- DOM：一个 `span`，类名 `wayang-mention`，带 `data-mention-skill`。图标用 CSS 蒙版画在 `::before` 上，颜色取 `currentColor`。图标不进 DOM：文本节点的第一个子节点必须是文字，否则光标位置会错。
- 序列化：`exportJSON` / `importJSON` 带 `version: 1`，草稿靠它原样恢复。

### 2.3 触发与面板

| 项 | 规则 |
| --- | --- |
| 触发符 | `/` |
| 触发位置 | 输入的开头，或空白字符（空格、换行）之后。`src/index.ts`、`http://x` 里的 `/` 不触发 |
| 过滤词 | 触发符到光标之间的非空白字符 |
| 面板内容 | 按 skill 的名字和描述做不区分大小写的子串匹配；没有过滤词时全列 |
| 按键 | ↑ ↓ 循环移动；Enter、Tab 选中；Esc 只关面板 |
| 关闭 | Esc；过滤词后出现空白；光标移出过滤词；失焦；发送 |
| 鼠标 | 悬停高亮，点击选中 |
| 无匹配 | 面板显示「没有匹配的 skill」 |

- 选中之后：删掉「触发符 + 过滤词」，插入引用块和一个空格，光标落在空格后面，焦点回到编辑器。
- 退格：光标紧跟在引用块后面的空格后面时，一次退格同时删掉空格和引用块。
- 面板挂在 `overlayTop`，是编辑器上方的浮层，不挤动布局。无障碍：编辑器 `role="combobox"`，面板 `role="listbox"`，选项 `role="option"`。
- 触发位置的判断是纯函数（`prompt-editor/trigger.ts`）；面板的开关与按键在 `TriggerMenuPlugin.tsx`；面板的界面在 `TriggerMenu.tsx`。

### 2.4 发送文本

发送时遍历编辑器：引用块发成 `$名字`，其余取文字（`prompt-editor/serialize.ts`）。段落之间记作 `\n`，首尾去空白。`$名字` 的写法只有一份定义，在 `prompt-editor/skill-token.ts`，composer 序列化和用户气泡解析共用。

例：输入框里是「按 [release-check] 检查」，发送的是「按 $release-check 检查」。

- skill 的正文不随消息发：controller 用 `use_skill` 按名字取。
- 手打的 `$名字` 是普通文字，不会变成块；发出去的文本和选中插入的一样。

### 2.5 下游

- core 不改。`$名字` 由现有的 `use_skill` 执行，入口是桌面给 controller 的宿主提示词（#120 的 `utility/host-prompts.ts`）加一句：``A `$name` token in a user message names a skill: call use_skill with that name before acting on the message, and name the skill in any task you delegate so the worker loads it too.``
- 名字不存在时，`use_skill` 报错并列出可用的 skill（现有行为）。
- 会话条目里存的是、发给模型的是同一份字符串，消息协议不变。气泡怎么显示见 2.11。

### 2.6 skill 列表

- 新增 IPC `listSkills`，无参数，返回 `{ skills: { name: string; description: string }[] }`，按名字排序。
- 主进程计算：`new SkillRegistry(resolveSkillDirs(options.dataDir, options.workspaceDir, config.skillsDirs)).list()`。和 `Supervisor` 建注册表用的是同一个函数、同一组入参，列出来的就是 agent 能加载的。
- 不走 server 的 RPC：懒新会话下发首条消息之前没有对应的 server；主进程算只需要一个 IPC，不用动 protocol、core、utility 进程。
- 时机：面板打开时请求，结果缓存到换会话或保存配置。

### 2.7 压缩上下文的按钮（P2）

- 上下文圆环的悬浮面板底部加一个「压缩上下文」按钮。点下去走新 IPC `performCompaction`，主进程调现成的 `controllerAgent.performCompaction()`，再到 core 的 `perform_compaction`。
- 进行中按钮禁用并显示「压缩中…」；完成后 toast「上下文已压缩」，失败时 toast 显示原因。
- controller 忙碌时按钮禁用：压缩会改写历史，不在一轮进行到一半时做。

### 2.8 草稿

- `SessionViewStore` 的 `composerDraft` 换成两个字段：`composerText`（发送文本）与 `composerState`（编辑器状态的 JSON，没有内容时为 `null`）。写入走一个 action `setComposerDraft({ text, state })`。
- 编辑器内容一变就写 store，输入法组合期间不写。重挂载时先按 `composerState` 恢复，没有再按 `composerText`。
- 换会话整组重置，不落盘，与现在一致。

### 2.9 按键优先级与输入法

- 命令优先级从高到低：面板的按键（CRITICAL）→ 发送与停止（HIGH）→ 编辑器默认（EDITOR）。
- Enter：面板开着是选中。面板关着时，没有 Shift、Ctrl、Meta 且文本非空就发送；忙碌时按 `submitWhileLoading` 决定。Shift+Enter 换行。
- Esc：面板开着只关面板，忙碌时也不停止。面板关着且忙碌才停止。
- 输入法三道保护：Lexical 0.54 在组合期间不派发按键命令（核心自带）；Enter 处理里再判 `event.isComposing`；组合期间不发布内容变化、面板不重算。

### 2.10 布局与样式

```
悬浮卡片（不变）
├─ overlayTop：候选面板
└─ Sender 外壳（不变）
   ├─ 状态条 · 上下文圆环 · 发送 / 停止（不变）
   └─ 编辑器：可编辑区，文字与引用块混排
```

- 可编辑区最少两行高，随内容长高，八行封顶后框内滚动，与现在的输入框一致。不再需要用 JS 量高度。
- 引用块：圆角底色、中等字重，底色与字色走 token；图标是 CSS 蒙版。样式在 `prompt-editor.scss`。

### 2.11 会话里的显示

- 用户气泡现在把消息当纯文本渲染（`rows/user-row.tsx:106`）。改成：按 `prompt-editor/skill-token.ts` 的规则把 `$名字` 切出来，名字在 skill 列表里的画成只读的块，其余按原文显示。composer 序列化和气泡解析共用这一个模块，两边不会漂移。
- 只画认识的名字：`$HOME`、`$5`、用户随手的 `$path` 不在列表里，照原文显示，不会被误画成块。
- 外观一致：气泡里的块（新增 `rows/mention-chip.tsx`）和编辑器里的块用同一组类名、同一份样式，只是不可编辑。用户气泡的底色是 sky-soft，块的底色换成在它上面有对比的 token。
- skill 列表经一个 context 给到用户行，和候选面板共用同一份缓存。
- 复制仍是原文；长消息的折叠、导航预览、问答记录卡都不变，后两处继续显示纯文本。
- worker 会话页的「任务说明」气泡是同一个组件。按 2.5 的说明，controller 会在任务里写 `$名字`，那里同样画成块。

## 3. 改动清单

### 3.1 P1：基座与 skill 引用

- `apps/desktop/package.json`：`lexical`、`@lexical/react` 两个 devDependencies。
- 新增 `prompt-editor/`：`SkillMentionNode.ts`、`trigger.ts`、`skill-token.ts`（`$名字` 的规则，composer 与用户行共用）、`serialize.ts`、`key-handling.ts`（纯函数：是否发送、Esc 的去向）、`PromptEditor.tsx`、`TriggerMenuPlugin.tsx`、`TriggerMenu.tsx`、`use-skill-catalog.ts`、`prompt-editor.scss`，各自的 `__tests__/`。
- `renderer/shared/components/ui/sender.tsx`：`input` 插槽必填；删 textarea 路径与 `AutoResizeTextarea`。
- `pages/chat/parts/composer.tsx`：放入编辑器，把面板容器接到 `overlayTop`。
- `pages/chat/chat-page.tsx`、`rows/user-row.tsx`，新增 `rows/mention-chip.tsx`：提供 skill 列表的 context；用户气泡按 2.11 画引用块。
- `stores/session-view-store.ts`、`stores/ui-store.ts`：草稿的两个字段与对应的 action、accessor。
- `shared/ipc-contract.ts`、`preload/`、`renderer/shared/lib/wayang-api.ts`、`main/session-service.ts`：`listSkills`。
- `utility/host-prompts.ts`：controller 那句追加 2.5 的说明。

### 3.2 P2：压缩按钮

- `pages/chat/parts/context-ring.tsx`：悬浮面板底部加按钮。
- `shared/ipc-contract.ts`、`preload/`、`renderer/shared/lib/wayang-api.ts`、`main/session-service.ts`：`performCompaction`。

## 4. 测试

- 纯函数：`trigger.ts`（开头触发、空白后触发、`src/x.ts` 与 `http://` 不触发、过滤词的起止）；`key-handling.ts`（Enter 在面板开关、忙碌与否、是否允许排队发送各种组合下的去向；Esc 在三种状态下的去向；组合中不发送）；`skill-token.ts`（切分、大小写、数字开头的不是引用）。
- 节点与序列化（无头编辑器，不需要 DOM）：引用块的 token 行为；显示文本与发送文本；JSON 导出导入往返；段落与换行。
- 编辑器组件（happy-dom）：挂载、输入、Shift+Enter 换行、发送文本、忙碌时的 Enter 与 Esc；草稿经 store 在卸载重挂载后恢复，引用块还在；换会话清空。
- 面板组件：`/` 唤出、过滤、↑ ↓、Enter 与 Tab 选中而不是发送、Esc 只关面板（忙碌时也不停止）、点击选中；选中后块、空格、光标的位置；退格一次删掉空格和块。
- `Sender`：原 `sender.test.tsx` 里忙碌时的四条迁到编辑器组件的用例里；`composer.test.tsx` 的用例按新草稿模型改写。
- 用户气泡：`$名字` 在列表里画成块，不在列表里的照原文显示；复制得到的是原文；一条消息里文字与块的前后顺序不变。
- 主进程：`listSkills` 在临时目录下按三级目录与覆盖顺序列出结果，缺 `description` 的跳过。
- IPC：`ipc-contract.test.ts` 加 `listSkills` 与 `performCompaction` 的参数校验。
- P2：按钮触发 IPC；进行中禁用；controller 忙碌时禁用；成功与失败各弹一次提示。
- 手动：在真实应用里用中文输入法走一遍「输入中文 → 打 `/` → 选 skill → 发送」，确认组合期间不弹面板、不误发送；点一次压缩，确认圆环的占用随之下降。

## 5. 验收

| issue 验收标准 | 对应 |
| --- | --- |
| 触发符唤出列表且支持过滤 | 2.3、2.6；面板组件用例 |
| 选中后消息含引用且下游可解析执行 | 2.2–2.5；序列化用例，加真实会话里 controller 调 `use_skill` |
| 不选 / 取消无副作用 | 2.3 的关闭规则；Esc、失焦、移出过滤词三条用例 |
| 有交互测试 | 第 4 节 |
| 普通文本输入完全不受影响 | 基座迁移前后行为一致：Enter 发送、Shift+Enter 换行、忙碌时的 Enter 与 Esc、草稿跨页保留 |
| 指令在桌面有入口 | 2.7；`/context` 已是圆环的悬浮面板，`/compact` 是面板里的按钮 |

- issue 里的「指令」按程序命令理解：桌面不提供在输入框里打指令，这一半由按钮承载。
- 会话里的用户消息把引用画成块，外观与 composer 一致：用户气泡用例，加离屏截图核对。
- 真实会话：桌面里选一个 skill 发一条消息，会话记录里 controller 调了 `use_skill`，名字与选中的一致。

## 6. 参考实现

ZCode 的输入框，都在它的 `packages/ui/src/` 下：

| 主题 | 文件 |
| --- | --- |
| 编辑器 | `LexicalChatInput.tsx` |
| 引用块节点 | `mentions/nodes/PromptMentionNode.ts` |
| 触发与面板 | `mentions/MentionPlugin.tsx`、`lib/promptInputTriggers.ts` |
| 发送文本 | `mentions/promptSerialization.ts`、`mentions/mentionMarkdown.ts` |
| 面板位置 | `prompt-editor/ChatPromptEditor.tsx` |
| 设计文档 | `docs/ui/mention-editor-selection.md`、`docs/ui/mention-node-tokens.md` |
