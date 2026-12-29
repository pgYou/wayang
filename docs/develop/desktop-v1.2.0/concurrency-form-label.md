# #163 「最大并发」移入高级页 · 运行参数，高级页文案整理

Issue #163 · Desktop 1.2.0 · 已实现（feat/163-concurrency-form，待合入 release）· 基线 6ccc2a0

路径缩写：`R/` = `apps/desktop/src/renderer/main-window`，`S/` = `apps/desktop/src/shared`。

## 决定

1. 「最大并发」从 Puppet 卡 / 「编辑 Puppet 默认参数」弹窗移走，放进设置「高级」→「运行参数」分区（它本来就是全局 `worker.maxConcurrency`，所有 worker 类型共用）。
2. 高级页文案整理：「Tavily api key」→「网页搜索 API Key」，placeholder「请输入 Tavily API Key」；字段级 label「最大并发」「空闲超时」「信号窗口大小」「单文件上限」「保留文件数」各加 circle help icon + hover tooltip，label 一律不带代码字段名。**分区标题（运行参数 / 日志滚动）不加**——标题自己要说清是什么，说不清就改文案（维护者定，实施中修订）。
3. 需重启才生效的 toast：不漏代码字段名，不叫「重启 server」，叫「重启应用内核」。模板：「{label}」修改已保存，需要重启应用内核生效。
4. 文档精简、重点清晰。

## 现状

| 位置 | 现文案 / 现状 | 问题 |
| --- | --- | --- |
| `R/components/settings/puppet-defaults-form.tsx:8`、`:59-61` | 表单一行「最大并发」，注释称「puppet worker 默认参数」 | 它不是 puppet 专属，是全局 `worker.maxConcurrency` |
| `R/components/settings/agent-group.tsx:170-174` | PuppetRow「最大并发」（无重启徽标） | 放错卡；用户以为只影响 Puppet |
| `R/components/settings/agent-group.tsx:190` | 弹窗描述「puppet worker 的并发数、轮数上限与工具调用模式。」 | 「并发数」语义错 |
| `R/pages/settings/parts/advanced-group.tsx:64`、`:72` | label「空闲超时（idleTimeoutMs）」「信号窗口大小（signalWindowSize）」 | 看不懂；label 带代码字段名 |
| `R/pages/settings/parts/advanced-group.tsx:81`、`:86`、`:97` | 分区「日志滚动」；label「单文件最大字节（maxFileSizeBytes）」「保留文件数（maxFiles）」 | 分区无解释；label 带代码字段名 |
| `R/pages/settings/parts/advanced-group.tsx:55`、`:56` | label「Tavily API Key」，password 输入框无 placeholder | 用户不知道是什么 |
| `R/pages/settings/parts/advanced-group.tsx:60` | `<SettingsSection title="运行参数" restart>`：整区挂「重启生效」徽标 | 「最大并发」是热生效的，不能混在整区重启徽标下 |
| `R/pages/settings/config-save-notice.ts:21-23` | toast「已保存，需重启生效」+「以下设置重启后生效：{restartRequired.join('、')}」 | 不说改了哪个设置；字段名夹杂在括号里 |
| `R/pages/settings/config-save-notice.ts:54`、`:57` | 「server 正在以新配置启动」「server 已重启」 | 「server」是底层概念 |
| `S/config-update-plan.ts:198-211` | `restartRequired` 里直接塞 `idleTimeoutMs（需重启生效）`、`logging（日志配置）` 等字符串 | 字符串拼好了给 toast 直接 join，没有 label / 字段名分离 |

字段真实语义（tooltip 据此写）：

| 字段 | 干什么 | 单位 / 默认 | 改后 |
| --- | --- | --- | --- |
| `worker.maxConcurrency` | 同时占用并发槽位的 worker 上限（运行中 + 空闲等待的都算），所有 worker 类型共用 | 个；配置必填，草稿初始 3 | **热生效**：`update_worker_settings` 白名单（`S/config-update-plan.ts:191`），下次派发按新值，运行中的 worker 不受影响 |
| `idleTimeoutMs` | 多阶段任务里 worker 完成当前阶段后空等多久被回收（`packages/core/src/services/task-execute-engine/engine-base.ts:120`、`worker-tracking.ts:298-303`） | 毫秒；默认 30 分钟 = 1800000 | 重启生效 |
| `signalWindowSize` | 已处理（已读 / 已弃）信号在内存热窗口里最多保留多少条，未读信号不受限（`packages/protocol/src/types/config.ts:385-388`） | 条；默认 2000 | 重启生效 |
| `logging.maxFileSizeBytes` / `maxFiles` | 会话日志 `wayang.log` 写到上限即转存 `.1…N`，最旧删除，总占用约 `size × (files + 1)`（`packages/protocol/src/types/config.ts:292-303`） | 字节 / 个；默认 10 MiB / 3 | 重启生效 |
| `tavilyApiKey` | `web_search` 工具的 Tavily 密钥，未设则工具返回错误（`packages/core/src/services/tools/web-search.ts:4-15`） | — | 重启生效（`S/config-update-plan.ts:206`） |

Tooltip 基建：**已有** `apps/desktop/src/renderer/shared/components/ui/tooltip.tsx`（自写，hover / focus 显示，Portal 到 body，150ms 延迟，无需 Provider）；仓库无 `CircleHelp` 用法，`lucide-react` 已装（`CircleHelpIcon` 可直接用）。`FormField` 只有 `hint`（控件下方一行字，`R/components/settings/form-field.tsx:13`），`FieldLabel` / `SettingsSection` 无 help 槽位。

## 改动清单

| 文件 | 改动要点 |
| --- | --- |
| `R/components/settings/field-controls.tsx` | **新增** `HelpHint({ content })`：`CircleHelpIcon`（size-3.5，muted）包一层现有 `Tooltip`；不改 Tooltip 本身 |
| `R/components/settings/settings-section.tsx` | `FieldLabel` 加可选 `help?: string`，有则在文字后渲染 `<HelpHint>`；`SettingsSection` 不加（分区标题不放说明入口） |
| `R/components/settings/form-field.tsx` | 加可选 `help?: string`，同上（日志滚动两个字段走这里） |
| `R/pages/settings/parts/draft-row.tsx` | 加可选 `help?: string` 透传给 `FieldLabel` |
| `R/pages/settings/parts/advanced-group.tsx` | 「集成」Tavily 行改 label + placeholder；「运行参数」去掉整区 `restart`，新增「最大并发」`DraftRow`（热生效，不挂徽标；正整数必填，留空 / 非法报「最大并发需为正整数」；`setWorkerMaxConcurrency(config, n)` 写 `config.worker`），空闲超时 / 信号窗口两行加 `restart` + `help`，label 去字段名；「日志滚动」加 `help`，两 `FormField` 加 `help`、去字段名；文件头注释「全部重启后生效」改掉 |
| `R/shared/lib/config-draft.ts` | **新增** `setWorkerMaxConcurrency(config, n)`（与 `setIdleTimeoutMs` 同形，写在「高级」段） |
| `R/components/settings/puppet-defaults-form.tsx` | 删 `maxConcurrency` 字段：values / problem / apply / `FormField` 行；`applyPuppetDefaultsForm` 以 `{ ...config.worker }` 为底，不动 `maxConcurrency`；文件头注释改「轮数 / 工具选择」 |
| `R/components/settings/agent-group.tsx` | 删 `PuppetRow testId="puppet-max-concurrency"`；弹窗描述改「puppet worker 的轮数上限与工具调用模式。」；「默认参数三项」注释改两项 |
| `R/pages/settings/config-save-notice.ts` | 按下文「Toast」改模板；「server」三处改「应用内核」 |
| `S/config-update-plan.ts` | **不动**：`restartRequired` 字符串保持，由 toast 层解析 |

## 文案表

| 字段 | 新 label | tooltip 原文 | placeholder | 备注 |
| --- | --- | --- | --- | --- |
| 集成 · `tavilyApiKey` | 网页搜索 API Key | —（不加） | 请输入 Tavily API Key | 分区名「集成」不变；重启生效徽标留在分区标题 |
| 运行参数 · 分区标题 | 运行参数 | —（不加） | — | 分区**不再**挂整区重启徽标（混合分区，徽标下沉到行） |
| 运行参数 · `worker.maxConcurrency` | 最大并发 | 同一时刻最多有多少个 worker 占用并发槽位，所有 worker 类型共用；空闲等待中的 worker 也占槽位。保存后立即生效：下次派发任务按新值，运行中的 worker 不受影响。 | 如 3 | 不挂徽标（热生效）；必填——留空 / 非正整数报「最大并发需为正整数」（沿用现有校验）；输入框 `inputMode="numeric"` `fieldSize="md"`，与下两行一致 |
| 运行参数 · `idleTimeoutMs` | 空闲超时 | 多阶段任务里，worker 完成当前阶段后空等超过这个时长就被回收，后续阶段到来时再重新拉起。单位毫秒，默认 30 分钟（1800000）。 | 留空表示使用默认值 | 挂重启徽标；problem 文案「空闲超时必须是正整数，留空表示使用默认值」 |
| 运行参数 · `signalWindowSize` | 信号窗口大小 | 已处理（已读或已丢弃）的信号最多保留多少条在内存里，超出后最旧的被清理；未读信号不受此限。默认 2000。 | 留空表示使用默认值 | 挂重启徽标；problem 文案「信号窗口大小必须是正整数，留空表示使用默认值」 |
| 日志滚动 · 分区标题 | 日志滚动 | —（不加） | — | 挂重启徽标（整区重启） |
| 日志滚动 · `logging.maxFileSizeBytes` | 单文件上限 | 单个日志文件写到多少字节就转存。默认 10 MiB（10485760）。 | 默认 10MiB | 挂在 `FormField help`；problem 文案「单文件上限必须是正整数，留空表示使用默认值」 |
| 日志滚动 · `logging.maxFiles` | 保留文件数 | 转存后保留多少个旧日志文件。默认 3。 | 默认 3 | 同上；problem 文案「保留文件数必须是正整数，留空表示使用默认值」 |

`positiveIntField(name)` 的 `name` 参数改传中文 label（用于 problem 文案），代码字段名只留在 toast。

## Toast

`notifyConfigSaved(result)`（`config-save-notice.ts`）：

- `restartRequired.length === 1`：标题 `「{label}」修改已保存，需要重启应用内核生效。`，description `配置项：{字段路径}`。
- `> 1` 项：标题 `{n} 项设置修改已保存，需要重启应用内核生效。`，description `配置项：{label}（{字段路径}）、{label}（{字段路径}）…`，按 `restartRequired` 顺序。
- label 由字段路径查表得到（新常量 `RESTART_LABELS`，放 `config-save-notice.ts`）：`idleTimeoutMs`→空闲超时、`signalWindowSize`→信号窗口大小、`logging`→日志滚动、`tavilyApiKey`→网页搜索 API Key、`worker.maxTurns`→最大轮数、`controller.prompt`→Controller 提示词、`worker.prompt`→Puppet 提示词、`permission`→权限配置、`skillsDirs`→Skills 目录、`workers`→第三方 Worker。查不到的（`models.*`、`providers.*`、`controller.model` 等）label 直接用字段路径，不漏字段名。
- 字段路径 = `restartRequired` 每项去掉末尾「（…）」后的前缀（如 `idleTimeoutMs（需重启生效）`→`idleTimeoutMs`；`worker.maxTurns` 去括号即得）。
- 按钮文字不变（「重启」「重试」）；loading 描述「应用内核正在以新配置启动」，成功「应用内核已重启」+「需要重启的设置已生效」。
- 热生效项（`applied` 非空且 `restartRequired` 为空）：维持「已保存并生效」短提示，不走重启提示——`worker.maxConcurrency`、模型绑定、provider / model 增改都属此类。
- 顺带替换的其他「server」字样（用户可见）：`apps/desktop/src/main/session-service.ts:278` 抛错文案「server 正在自愈（phase: …）」→「应用内核正在自愈（phase: …）」（经保存失败 toast 透出）。`R/pages/chat/parts/context-ring.tsx:90` 仅注释，不改。

## 测试

| 文件 | 用例 |
| --- | --- |
| `R/components/settings/__tests__/settings-forms.test.tsx:411-414` | 删去对 `maxConcurrency` 的 problem / apply 断言（不再校验该字段） |
| 同上 `:626-636` `PuppetDefaultsForm` | labels 改为 `['最大轮数', '工具选择']`；value 去掉 `maxConcurrency` |
| `R/pages/settings/__tests__/settings-page.test.tsx:306`、`:321` | 只读行循环去掉 `puppet-max-concurrency`；新增断言 `puppet-max-concurrency` 不存在 |
| 同上 `:313-340` 弹窗用例 | 改为改「最大轮数」：填 `2.5`→就近出现「最大轮数需为正整数，留空表示不限」且保存不点亮；填 `20` 提交→`lastSaved().worker.maxTurns === 20`、`maxConcurrency` 保持 3 |
| 同上 `:781-800` toast 用例 | mock `restartRequired: ['idleTimeoutMs（需重启生效）']`，断言标题 `「空闲超时」修改已保存，需要重启应用内核生效。`、description 含 `idleTimeoutMs`；两项时标题 `2 项设置修改已保存，需要重启应用内核生效。`；`toast.loading` 描述含「应用内核」、不含「server」 |
| 同上 `:955` | `Tavily API Key`→`网页搜索 API Key`，并断言 password 输入框 `placeholder === '请输入 Tavily API Key'` |
| 同上，新增「高级页运行参数」 | 切到 `nav-advanced`：`最大并发` 输入框值为 `3`，输入 `5` 保存→`lastSaved().worker.maxConcurrency === 5`；清空→就近出现「最大并发需为正整数」且保存不点亮；该行无「重启生效」徽标，「空闲超时」行有 |
| 同上，新增「高级页 help tooltip」 | 悬停「空闲超时」旁 help icon→`role="tooltip"` 文本含「默认 30 分钟」；页面文本不含 `（idleTimeoutMs` `（signalWindowSize` `（maxFileSizeBytes` `（maxFiles` |
| 同上，新增 `HelpHint` 单测（`field-controls` 或新建 `help-hint.test.tsx`） | hover / focus 打开、Esc 关闭、`content` 原样渲染 |

## 验收

- [ ] Puppet 卡与「编辑 Puppet 默认参数」弹窗不再出现「最大并发」；高级 → 运行参数里有，默认 3，改后保存 toast 为「已保存并生效」，不挂重启徽标
- [ ] 高级页四个标题 / 六个 label 均无代码字段名；Tavily 行为「网页搜索 API Key」+ 指定 placeholder
- [ ] 「最大并发」「空闲超时」「信号窗口大小」「单文件上限」「保留文件数」旁有 circle help icon，hover / focus 出 tooltip，内容与「文案表」一致；分区标题旁没有
- [ ] 改空闲超时 → toast 标题「「空闲超时」修改已保存，需要重启应用内核生效。」，description 含 `idleTimeoutMs`；重启过程 toast 不出现「server」
- [ ] `settings-forms.test.tsx`、`settings-page.test.tsx` 全绿；文档 ≤ 150 行

## 实施备注（对照方案）

- 说明浮层两行排版：第一行「是干什么的」，第二行次要色写单位 / 默认值 / 生效方式；`HelpHint` 按此写 `helpText(main, note)`。
- 分区标题不加说明入口（维护者 review 真机截图后定）：「运行参数」「日志滚动」标题旁的问号去掉，`SettingsSection` 不保留 `help` 槽位；说明只给字段。
- 方案外同批修复：`DraftRow` 在草稿不合法时把 `dirty` 传成 false，导致「取消」也被灰掉、没法一键还原；改为 `dirty` 照常传、`saveDisabled={liveProblem !== null}`（与 `SaveCancelBar` 的注释约定一致）。
- 为测试加了锚点：`DraftRow` 新增 `testId`，高级页五行分别 `advanced-tavily` / `advanced-max-concurrency` / `advanced-idle-timeout` / `advanced-signal-window` / `advanced-logging`；`HelpHint` 外层 `data-slot="help-hint"`。
- 注释里写 issue 编号不带井号（`ui-discipline` 会把 `#[0-9a-fA-F]{3,8}` 当色值字面量；带 `test` / `aria-` / `data-slot` 的文件被豁免，其余文件按此约定写）。
- 真机自测（dev 应用）：高级页三个分区 / 悬浮说明 / 热生效与重启两条 toast / Puppet 卡与弹窗 / 清空必填后的就近报错与取消还原，均符合验收。

## 范围扩展（维护者定，2026-12-29）

实施中维护者追加两项，都归入本 issue：

### 1. 各面板 label 与说明（原则：label 说人话，说不清就改文案，不加代码字段名）

- 去掉 label / 下拉项里缀着的配置字段名与代码值：权限页「始终允许（allowedDirs）」等四个、「询问（ask）」「同任务内记住（task）」；worker 表单权限模式「client（…）」「agent（…）」；Puppet「工具选择」的裸值 `auto / required / none` 改「模型自行决定 / 必须调用工具 / 不调用工具」（`TOOL_CHOICE_LABELS`，卡上只读行与弹窗下拉共用）。「敏感目录命中时」改「访问敏感目录时」，和下拉项读成一句话。
- 不好懂的字段旁加 `HelpHint`，文案一两句：思考强度、额外请求参数、最大轮数、工具选择、能力标签、权限模式、审批记忆与各目录行；模型弹窗的上下文窗口 / 最大输出加说明，推理档位 / 推理参数映射的长 hint 收进说明。自解释的不加——模型 / 名称 / API Key，以及「提示词」（文本域 placeholder 已写明「追加在内置提示词之后」，真机看过是重复解释）；分区标题不加（见上）。
- 高级页五条说明按维护者句式改简洁：第一句是什么，第二句单位 / 默认值 / 怎么生效。
- 权限页三条目录说明几易其稿：不说「不审批」（放行的只是路径维，bash 命令照常按命令判断）；我写的两版（"规则和工作区一样"、"不想让 worker 乱碰的目录…"）维护者都否了，最终 label 与 help 由维护者亲自定——「共享访问目录：所有worker在工作区外，额外可以读写的目录（读写触发自动审计）。」「敏感目录：所有worker只要访问敏感，必定触发由Controller判定的工具调用审批（自动审计不触发）。」「额外可用工作区：Controller 和 Worker默认只能在用户目录以及子目录下工作。」——代码注释与测试钉住原文，占位示例按行给。

### 2. `permission.allowedDirs` / `autoAllowRoots` 合并为 `globalAllowedDirs`

- 查证：两个键在 `policy.ts` 里是紧挨的两条规则，同一个 `findContaining`、都是 `allow`、读写都放行，只差审计里的 `matchedRule`；配置加载也只检查是字符串数组。效果完全等价，历史遗留。
- protocol：`PermissionConfig` 只留 `globalAllowedDirs`；`normalizeConfig` 把两个旧键折叠进去（现键优先，去重、保序；非字符串项与不是列表的值不悄悄丢，交给 `validateConfig` 按新键报错）；`findLegacyConfigKeys` 把两个旧键计入废弃键，core 准入照旧拒绝。
- core：`decideAccess` 删掉 `autoAllowRoots` 规则，输入字段改 `globalAllowedDirs`；`matchedRule` 去掉 `'auto-allow-root'`（`'config-allowed'` 保留，审计连续）。add_task 描述、注释同步。
- desktop：`parseConfigEnvelope` 拆出 `readConfigEnvelope`——桌面 ≤1.1 自己写进 envelope 的这两个键在读取时迁移（且仅当它们是仅有的废弃键；混着 CLI 旧写法的文件照旧拒绝），`ConfigStore.load` 迁移后立刻写回（best effort）。权限页两行合为「共享访问目录」。
- 文档：配置指南、README 中英、AGENTS.md 的 `autoAllowRoots` 改为新键；`docs/develop/design/permission-policy-0.8.1.md` 是历史设计记录，不改。
- 验收补充：旧 envelope（含两个旧键）启动后正常加载、设置页显示「共享访问目录」一行且值为两键合并、文件写回后不再含旧键；只含旧键与含 CLI 旧写法混着的文件仍被拒；protocol / core / desktop 测试全绿。

### 3. 设置页重组（维护者在真机上一边看一边定，2026-12-29）

- 原「权限」页整个并入「工作区」页，导航去掉「权限」（`permission-group.tsx` → `directory-section.tsx`，只剩「目录」一节；`WorkspaceGroup` = 工作区一节 + 目录一节）。
- 「默认工作区」一节改名「工作区」：里面是带标签的「默认工作区」（说明走 circleHelp：「无明确工作区任务的默认工作目录。」）与从「目录」挪过来的「额外可用工作区」。
- 「目录」一节从上到下：共享访问目录 / 敏感目录 / 敏感目录策略 / Skills 目录（原独立的「Skills 目录」一节并进来，行标签就叫「Skills 目录」）。敏感目录不加说明；「敏感目录策略」（原「访问敏感目录时」）紧跟它、中间不画分割线（两项包进一个 div，卡片的 `divide-y` 只落在直接子元素之间）。
- 「策略」（审批记忆）挪到「高级」页最顶端。
- 三条目录 help 的原文由维护者亲自定；我写的两版都被否。
- 返回按钮文案「返回 agent」→「返回应用」。
