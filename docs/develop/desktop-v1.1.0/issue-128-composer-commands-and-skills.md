issue #128 调研与方案：桌面 composer 支持指令与 skill 引用

基线：main @ 7b4ae8a（实测，git log -1 确认，工作区 clean、当前分支 main，2026-12-10）。正文来自 gh issue view 128。
标注约定：结论分「实测」（有 file:line 证据）与「推断」（结构推断或未逐行读的验证点）。

一、现状

1.1 composer 输入组件（实测）
- 组件为编排层 composer.tsx，真正输入框是 Sender（shared/components/ui/sender.tsx），提交回调签名 onSubmit(text: string)（composer.tsx:30），忙碌时可继续发送 submitWhileLoading（composer.tsx:96-98）。
- 关键预留：composer 已有 overlayTop 插槽——「浮在卡片上缘之上」的统一挂载层，注释明确写了「未来的指令输入浮层等」（composer.tsx:18-21、32-33、90-94）；chat-page.tsx:88-90 同样预告。本方案 UI 挂载点在现有架构已预留：层容器 pointer-events-none、悬浮元素自行 pointer-events-auto。
- 现有测试：parts/__tests__/composer.test.tsx、ui/__tests__/sender.test.tsx 已存在。
- 注意互斥：pendingInquiry 时输入栏被 AskPanel 替换，composer 不在渲染树（chat-page.tsx:77-79）。

1.2 发送链路与消息编码（实测，除标注外）
- 桌面链路：chat-page.tsx:86 onSubmit → session-lazy.ts:38-51 submitInput()（懒新会话先 newSession + rehydrate）→ wayang.sendInput(text)（session-lazy.ts:50）。消息是纯字符串，无任何结构化字段。
- controller → worker：任务以文本描述（TaskDetail.description）下发，无引用标记概念（推断）。
- 结论：今天不存在可复用的结构化标记，引用编码需从零定义。

1.3 skill 体系（实测）
- 存放与发现：resolveSkillDirs（packages/core/src/services/skills/skill-dir.ts:28-48）三级目录、同名后者覆盖：1) 全局 <dataDir>/skills（默认 ~/.wayang/skills）；2) 项目 <workspace>/.wayang/skills；3) config.skillsDirs（最高优先）。目录不存在则静默跳过。
- 注册表：SkillRegistry（registry.ts:116-205）构造时一次性扫描；skill = 目录 + SKILL.md + frontmatter.description，缺 description 跳过并告警（:195-198）；正文按需 get() 读取并缓存（:145-173）；list() 返回 name+description（:132-134）。
- 工具：use_skill（use-skill.ts:28-48）参数仅 name，返回格式化全文；未命中报错并列出可用 skill（:41-43）——天然是悬挂引用的运行时兜底。
- 谁能用：controller 与 puppet worker 都接了 use_skill（tools/index.ts:237、257）；第三方 worker 无 wayang 工具，靠 prompt 目录 + 自读 SKILL.md（third-party-prompt.ts:34-36）。
- 目录注入：buildSkillCatalog（prompt-utils.ts:92-102）把「- name — description」清单注入 controller prompt（controller-prompt.ts:452）与 worker prompt（worker-prompt.ts:203）。即 controller 本来就知道全部 skill 名单。
- 桌面能否枚举：不能。protocol 无 skill 列表类 RPC（实测搜索）；需新增枚举 RPC。

二、方案设计（两档对比）

方案 A：触发符补全 + 引用标记（推荐）
- 交互：输入 / 唤出浮层（挂 overlayTop 预留锚点），列出 skill 与自定义指令片段，键入即过滤（名字 + 描述前缀匹配），上下键选择、Enter 插入、Esc / 删除触发符关闭；浮层纯受控 UI，不选/取消零副作用。@ 保留给未来其他引用。
- 选中后插入引用标记：[[skill:名称]] / [[cmd:片段名]]。双层方括号 + 冒号前缀，自由文本撞上概率远低于 [skill:xxx]。对话流后续可把标记渲染成 chip（P1 先纯文本）。
- 下游解析两个子档：
  - A1 提示词指引（P1 推荐）：controller 系统提示词加一节「用户消息中 [[skill:名]] 表示点名加载该 skill，收到即调用 use_skill 取全文并遵循」。controller 已有 use_skill 且 prompt 已含 skill 目录，core 无需新解析器，改动最小。
  - A2 框架自动展开（P1.5/P2 视效果）：core 在 user 消息注入 controller 上下文前解析标记：命中则内联全文（复用 registry.get）；未命中保留原文并附提示。确定性强、省一轮工具调用。
  - 取舍：先 A1、视实测效果决定是否上 A2；两档用户可见行为一致。引用在 controller 层消化、不透传到 worker 任务描述——与 worker 类型无关。
- 列表数据源：需新增枚举 RPC skills.list（server 侧 registry.list() 就绪）→ protocol 类型 → 桌面 main 转发 → ipc-contract → renderer。不推荐桌面自行扫目录：绕过 server 的 skillsDirs / workspace 上下文与优先级，重复实现易漂移。自定义指令片段（P2）数据来自 #120 配置存储。

方案 B：引用即展开（全文进输入框）
- 选中后把全文直接插入 composer。最简单：无标记、无解析、无悬挂引用。但 skill 正文动辄数百行，输入框不可读、每次发送重复携带全文浪费 token、无法 chip 渲染、消息历史膨胀。不作为 skill 主路径，仅作对比档；P2 短片段可考虑混合，但为一致性建议统一走 A。

三、改动清单（文件级）

P1（skill 引用，方案 A + A1）：
- 新增 parts/slash-menu.tsx：触发符浮层（过滤、键盘导航、受控开关）。
- chat-page.tsx / composer.tsx：输入值与光标状态上提，浮层挂 overlayTop。
- shared/components/ui/sender.tsx：暴露输入值/光标位置（推断需小改，P1 时确认）。
- shared/lib/wayang-api.ts：新增 listSkills()。
- shared/ipc-contract.ts：新增 IPC 方法。
- desktop main（server 连接模块，文件待定位）：转发 skills.list。
- packages/protocol/src/：skills.list 请求/响应类型（SkillSummary { name, description }）。
- packages/core/src/：server handler 暴露 registry.list()；controller-prompt.ts 增加 [[skill:]] 指引一节。
- 测试：slash-menu.test.tsx（新增）、composer.test.tsx 扩展、core 提示词单测、端到端交互测试。

P2（自定义指令片段，依赖 #120 存储）：
- #120 配置存储增加 snippets（名字 + 内容）；skills.list 扩展或 snippets 并入；slash-menu 列表合并两类；标记 [[cmd:]]；指引/解析器同时处理两种前缀。

四、验收映射（对应 issue #128 四条）

1 触发符唤出列表且支持过滤 → slash-menu + skills.list RPC；测试断言唤出与过滤。
2 选中后消息含引用且下游可解析执行 → 插入 [[skill:名]]，sendInput 原文携带；controller 指引 + use_skill 执行；交互测试断言。
3 不选 / 取消无副作用 → Esc、blur、删除触发符三路径；测试断言文本与发送内容不含标记。
4 有交互测试 → __tests__/slash-menu.test.tsx 等，沿用 sender.test.tsx 的 DOM 交互模式。

五、风险

1 引用语法与自由文本冲突：手打 [[skill:xxx]] 意外生效。双层方括号降低概率；未知名保留原文（A2）或 use_skill 报错列可用名单（兜底实测已存在）。
2 skill 改名/删除 → 悬挂引用：发送前 UI 可校验标红（列表在手）；运行时 not-found 报错带可用列表（实测）。
3 IME：中文输入法下 / 需确认候选才上屏，触发判断须在 composition 结束后（推断，交互测试覆盖）。
4 与 AskPanel 互斥：composer 不在渲染树时浮层不出现，无需额外处理（实测）。
5 新增 RPC 触 protocol/core/desktop 三层：加法接口，向后兼容风险低；桌面内嵌 core 同步发版（推断）。
6 A1 档 LLM 不遵循指引：预期低；实测不达标则升级 A2 确定性展开。
