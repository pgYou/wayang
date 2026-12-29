# #163 「最大并发」移入高级页 · 运行参数，高级页文案整理

Issue #163 · Desktop 1.2.0 · 方案draft（待维护者确认）· 基线 6ccc2a0

路径缩写：`R/` = `apps/desktop/src/renderer/main-window`，`S/` = `apps/desktop/src/shared`。

## 决定

1. 「最大并发」从 Puppet 卡 / 「编辑 Puppet 默认参数」弹窗移走，放进设置「高级」→「运行参数」分区（它本来就是全局 `worker.maxConcurrency`，所有 worker 类型共用）。
2. 高级页文案整理：「Tavily api key」→「网页搜索 API Key」，placeholder「请输入 Tavily API Key」；「运行参数」「空闲超时」「信号窗口大小」「日志滚动」各加 circle help icon + hover tooltip，label 一律不带代码字段名。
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
| `R/components/settings/settings-section.tsx` | `FieldLabel`、`SettingsSection` 各加可选 `help?: string`，有则在文字后渲染 `<HelpHint>` |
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
| 运行参数 · 分区标题 | 运行参数 | 任务派发与 worker 回收的全局参数，对所有 worker 类型生效。 | — | 分区**不再**挂整区重启徽标（混合分区，徽标下沉到行） |
| 运行参数 · `worker.maxConcurrency` | 最大并发 | 同一时刻最多有多少个 worker 占用并发槽位，所有 worker 类型共用；空闲等待中的 worker 也占槽位。保存后立即生效：下次派发任务按新值，运行中的 worker 不受影响。 | 如 3 | 不挂徽标（热生效）；必填——留空 / 非正整数报「最大并发需为正整数」（沿用现有校验）；输入框 `inputMode="numeric"` `fieldSize="md"`，与下两行一致 |
| 运行参数 · `idleTimeoutMs` | 空闲超时 | 多阶段任务里，worker 完成当前阶段后空等超过这个时长就被回收，后续阶段到来时再重新拉起。单位毫秒，默认 30 分钟（1800000）。 | 留空表示使用默认值 | 挂重启徽标；problem 文案「空闲超时必须是正整数，留空表示使用默认值」 |
| 运行参数 · `signalWindowSize` | 信号窗口大小 | 已处理（已读或已丢弃）的信号最多保留多少条在内存里，超出后最旧的被清理；未读信号不受此限。默认 2000。 | 留空表示使用默认值 | 挂重启徽标；problem 文案「信号窗口大小必须是正整数，留空表示使用默认值」 |
| 日志滚动 · 分区标题 | 日志滚动 | 会话日志文件（wayang.log）写满单个文件上限就转存为 wayang.log.1…N，超出保留数的旧文件删除；磁盘占用约为单文件上限 ×（保留文件数 + 1）。 | — | 挂重启徽标（整区重启） |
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
- [ ] 「运行参数」「空闲超时」「信号窗口大小」「日志滚动」旁有 circle help icon，hover / focus 出 tooltip，内容与「文案表」一致
- [ ] 改空闲超时 → toast 标题「「空闲超时」修改已保存，需要重启应用内核生效。」，description 含 `idleTimeoutMs`；重启过程 toast 不出现「server」
- [ ] `settings-forms.test.tsx`、`settings-page.test.tsx` 全绿；文档 ≤ 150 行
