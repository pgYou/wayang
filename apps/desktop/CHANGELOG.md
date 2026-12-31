# Changelog — Desktop

桌面端（`apps/desktop`，tag `desktop-v*`）版本自 1.0.1 起独立记录；≤1.0.0 为桌面与 CLI 的合并记录，见 [apps/cli/CHANGELOG.md](../cli/CHANGELOG.md)。

## v1.2.0 (未发布)

1.2.0 规划九项，scope 已定：发送消息即时回显并按 UUID 去重（#158）；Server 分阶段启动、连接握手和 Skills 查询（#145）；controller 对话页时间线虚拟列表（#146）。规划方案见 [docs/develop/desktop-v1.2.0/](../../docs/develop/desktop-v1.2.0/)；本段为规划草稿，收口时按实际交付校准。标了「随桌面包内联生效」的条目是 core 行为，CLI 下次发版再记进它的 CHANGELOG。

### 进度总表

| 事项 | 方案文档 | Issue | 状态 |
|---|---|---|---|
| Server 分阶段启动、连接握手、list_skills | [server-lifecycle-stages.md](../../docs/develop/desktop-v1.2.0/server-lifecycle-stages.md) | [#145](https://github.com/pgYou/wayang/issues/145) | 已合入 release（PR #186，dfc2e8d） |
| 自定义思考档位与失效提示 | [reasoning-model-settings.md](../../docs/develop/desktop-v1.2.0/reasoning-model-settings.md) | #153 | 已合入 release（PR #185，e9bd5f2） |
| controller 对话页时间线虚拟列表 | [chat-virtualization.md](../../docs/develop/desktop-v1.2.0/chat-virtualization.md) | [#146](https://github.com/pgYou/wayang/issues/146) | 已合入 release（PR #184，3163d33） |
| 「最大并发」移入高级页「运行参数」+ 高级页文案整理 | [concurrency-form-label.md](../../docs/develop/desktop-v1.2.0/concurrency-form-label.md) | [#163](https://github.com/pgYou/wayang/issues/163) | 已合入 release（PR #182，8f8e9f1） |
| 发送消息即时回显并按 UUID 去重 | [state-event-coalescing.md](../../docs/develop/desktop-v1.2.0/state-event-coalescing.md) | [#158](https://github.com/pgYou/wayang/issues/158) | 已合入 release（PR #177，72bee44） |
| 会话里的 Markdown 表格单元格换行（含 host-prompts 顺带） | [markdown-table-wrap.md](../../docs/develop/desktop-v1.2.0/markdown-table-wrap.md) | [#143](https://github.com/pgYou/wayang/issues/143) | 已合入 release（PR #167，5a601e8） |
| 设置页提示词：弹框草稿共享、关闭不丢稿、保存保尾部换行、弹框留白放宽 | [prompt-editor-ux.md](../../docs/develop/desktop-v1.2.0/prompt-editor-ux.md) | [#161](https://github.com/pgYou/wayang/issues/161) | 已合入 release（PR #168，55a290b） |
| 对话正文字重 500 / 代码 400 / 标题 700 | [list-font-weight-500.md](../../docs/develop/desktop-v1.2.0/list-font-weight-500.md) | — | 已合入 release（PR #166，56b4383） |
| controller 派工指引补 worktree 场景 | — | — | 已合入 release（671a0df，直合无 PR） |
| Controller / Puppet 思考强度 | [reasoning-effort-config.md](../../docs/develop/desktop-v1.2.0/reasoning-effort-config.md) | [#153](https://github.com/pgYou/wayang/issues/153) | 已合入 release（PR #165，063625b） |
| 思考强度支持更多模型 + 额外请求参数 | [reasoning-effort-model-coverage.md](../../docs/develop/desktop-v1.2.0/reasoning-effort-model-coverage.md) | [#169](https://github.com/pgYou/wayang/pull/169)（延续 #153） | 已合入 release（PR #169，cc3c00f） |
| 模型高级配置：推理档位与参数映射按模型设置 | [reasoning-model-settings.md](../../docs/develop/desktop-v1.2.0/reasoning-model-settings.md) | [#170](https://github.com/pgYou/wayang/pull/170)（延续 #153） | 已合入 release（PR #170，5453a8b） |
| release 包删除 reload / forceReload 菜单项 | [release-shortcut-blocking.md](../../docs/develop/desktop-v1.2.0/release-shortcut-blocking.md) | [#164](https://github.com/pgYou/wayang/issues/164) | 已合入 release（daf6f67，直合无 PR） |

总表与〔进展〕标记同为规划期元数据，收口校准时一并移除；状态变化先改总表。

各条目末尾的〔进展：…〕为规划期元数据，收口校准时统一移除。

### 桌面端

#### 问题修复

- **发送后立即显示消息正文**。桌面端提前生成消息 UUID，排队和正式入库时更新同一行。Server 在入队前按会话和 UUID 去重，断线或重启后先核对已接收的消息，再用原 UUID 重试。详见 [#158 方案](../../docs/develop/desktop-v1.2.0/state-event-coalescing.md)〔进展：已完成合入release〕
- **会话里的 Markdown 表格不再截断**：assistant 正文（含 ask 面板）的表格长单元格改为换行完整显示，表格宽度仍封顶在正文列、装不下时横向滚动；短单元格外观不变。宿主提示词同步把「小表格」列进允许的基础 Markdown 语法（方案：[docs/develop/desktop-v1.2.0/markdown-table-wrap.md](../../docs/develop/desktop-v1.2.0/markdown-table-wrap.md)；#143）〔进展：已完成合入release〕
- **提示词放大编辑与输入框共享草稿，关闭弹框不再丢失未保存内容**：设置页 Controller / Puppet 卡与第三方 worker 表单的「提示词」放大弹框，此前「取消」、右上角 ×、Esc、点遮罩关闭都会把文字回滚到打开时的样子，弹框里改的内容随之丢失；现在弹框与输入框编辑的是同一份草稿，关闭只是关闭，改动原样留在输入框里（保存条随之出现）。「保存」仍提交到配置并在成功后自动关窗，失败时错误留在弹框、草稿不丢；弹框主按钮旁的「取消」改名为「关闭」（方案：[docs/develop/desktop-v1.2.0/prompt-editor-ux.md](../../docs/develop/desktop-v1.2.0/prompt-editor-ux.md)；#161）〔进展：已完成合入release〕
- **提示词末尾可以回车，保存不再去掉首尾换行**：设置页 Controller / Puppet 的提示词，此前在末尾敲的空行一敲就被还原（草稿与已保存值只差首尾空白时会被立刻对齐回去），保存时还会去掉首尾空白，所以底部加不了空行；现在所见即所存，首尾换行按得出来、留得住，原样写入配置，只含空白的提示词仍等于清空（恢复默认）。模型实际收到的注入文本不变（Wayang 在注入时仍会去掉首尾空白）；已保存的旧提示词不受影响（方案：[docs/develop/desktop-v1.2.0/prompt-editor-ux.md](../../docs/develop/desktop-v1.2.0/prompt-editor-ux.md)；#161）〔进展：已完成合入release〕

#### 体验优化

- **对话正文默认字重调为 500**：controller 会话页与 worker 会话页的用户消息与 assistant 正文改为 medium（500），长段落更易读；markdown 标题 h1–h3 相应由 500 加重至 700 保持层级，代码与表格保持原字重（方案：[docs/develop/desktop-v1.2.0/list-font-weight-500.md](../../docs/develop/desktop-v1.2.0/list-font-weight-500.md)）〔进展：已完成合入release〕
- **controller 派工指引补 worktree 场景**：controller 系统提示词的 add_task 指引补充 worktree 兄弟目录的正确姿势（workspace 指向 worktree 或显式 allowedDirs），避免实施类任务在 worktree 里逐文件触发权限审批。此为 core 行为，随桌面包内联生效，CLI 下次发版再记进它的 CHANGELOG〔进展：已完成合入release〕
- **设置页「最大并发」移入高级页「运行参数」，各面板 label 与说明整理**：「最大并发」从 Puppet 卡与「编辑 Puppet 默认参数」弹窗移到设置「高级」→「运行参数」（它是所有 worker 类型共用的全局并发槽位，保存即热生效，下次派发按新值）；高级页的「Tavily API Key」改名「网页搜索 API Key」；各面板 label 不再缀代码字段名（权限页「始终允许（allowedDirs）」等、下拉项「询问（ask）」等），下拉项改为人话（工具选择、权限模式、敏感目录策略、审批记忆）；不好懂的字段旁加 help 图标、悬停出一两句解释（高级页五个、额外请求参数、最大轮数、工具选择、能力标签、权限模式、审批记忆与目录、模型弹窗的上下文窗口 / 最大输出 / 推理档位 / 推理参数映射），自解释的（模型、名称、API Key、提示词——placeholder 已说明）和分区标题不加。设置页重组：原「权限」页整个并入「工作区」页（导航去掉「权限」）——「默认工作区」一节改名「工作区」，里面是带标签的「默认工作区」与「额外可用工作区」；「共享访问目录」「敏感目录」「敏感目录策略」「Skills 目录」同在「目录」一节（策略紧跟敏感目录、中间无分割线，两项不加说明）；「策略」（审批记忆）挪到「高级」页最顶端；返回按钮改「返回应用」。需重启生效的 toast 改为「「{label}」修改已保存，需要重启应用内核生效。」并在描述里列出配置项字段名（方案：[docs/develop/desktop-v1.2.0/concurrency-form-label.md](../../docs/develop/desktop-v1.2.0/concurrency-form-label.md)；#163）〔进展：已完成合入release〕
- **权限配置 `allowedDirs` / `autoAllowRoots` 合并为 `globalAllowedDirs`**：两个键在 core 里是同一条规则（同一种包含判断、读写都放行），合并成一个；设置页由「始终允许」「自动允许根目录」两行合为「共享访问目录」一行。protocol / core 同步：旧键由 `normalizeConfig` 在配置入口折叠进新键，core 只认新键；桌面 ≤1.1 自己写下的旧键在读取时自动迁移并写回，CLI 配置文件不必手改（#163）〔进展：已完成合入release〕
- **设置页提示词输入框留白放宽**：Controller / Puppet / 第三方 worker 的「提示词」放大弹窗编辑面，内边距由 12/4px 放宽到 16/12px；页内四行文本域左边距由 12px 放宽到 16px。行高、四行高度、字节数与放大按钮位置不变（方案：[docs/develop/desktop-v1.2.0/prompt-editor-ux.md](../../docs/develop/desktop-v1.2.0/prompt-editor-ux.md)；#161）〔进展：已完成合入release〕

#### 功能迭代

- **Server 分阶段启动，客户端连接时主动查询就绪状态**。桌面端和 CLI 通过 `hello` 获取协议版本、服务实例、可用能力与启动进度。配置和工作区就绪后，桌面端即可通过 `list_skills` 查询与 Agent 共用的技能列表。新装技能或更改技能目录后，重启 Server 生效。Server 可停在配置就绪，桌面通过 RPC 浏览会话列表与最近消息预览。空白对话首次发送时才创建会话，打开历史对话时按需恢复，两者复用同一进程和连接。此为 core 行为，随桌面包内联生效。详见 [#145 方案](../../docs/develop/desktop-v1.2.0/server-lifecycle-stages.md)〔进展：已完成合入release〕
- **对话页时间线虚拟列表**：已加载的会话内容只渲染视口附近的块（一条消息或一组连续信号），视口外只留按真实高度 / 同类中位数占位的撑高层，DOM 数量不再随已加载条数增长（默认窗口 1000 条、上翻继续加载都适用）。滚动行为不变：生成中贴底、上滚停止跟随、回底恢复、往上加载更早一页后正在看的内容不动；正在输出的那一轮始终渲染、不进虚拟列表。轮次导航与成对事件回跳改为先把目标块滚入挂载再定位，目标在远处也能跳。（方案：[docs/develop/desktop-v1.2.0/chat-virtualization.md](../../docs/develop/desktop-v1.2.0/chat-virtualization.md)；#146）〔进展：已合入 release（PR #184，3163d33）〕
- **Controller 和 Puppet 可分别设置思考强度**。设置页按模型列出可选档位，改档或恢复「模型厂商默认」无需重启。Controller 下一轮生效，Puppet 下次派发生效。切换到别的型号时，思考强度换成那个型号上次的设置（见下一条）。回放记录保留当步使用的档位。此功能随桌面包内联生效，本版不支持 Anthropic 扩展思考。（方案：[docs/develop/desktop-v1.2.0/reasoning-effort-config.md](../../docs/develop/desktop-v1.2.0/reasoning-effort-config.md)；#153）〔进展：已完成合入release〕
- **补全思考强度预设**。GLM-5.3-Flash 和 FlashX 可选 low、high、max，GLM-5.2 可选 none、high、max。补充 Kimi、阶跃、千问、豆包、DeepSeek 等模型和托管版本的档位，修正早期千问快照错误显示思考开关的问题。随桌面包内联生效。（#153）
- **思考强度支持更多模型，没登记的模型可以自己写参数**：内置型号表新增 Kimi K3 系、MiniMax M3.1 / M4 系、阶跃 Step 5 系、xAI Grok 4.3–4.7、Qwen4 与 Qwen3.8 系，这些模型可以直接在 Controller / Puppet 卡上下拉选思考强度。同时两张卡各新增「额外请求参数」：一段 JSON，原样发给厂商，两个角色绑同一个模型也可以各带各的参数，内置推荐覆盖不到的参数用它自己写。额外请求参数与温度、最大输出、思考强度重名时，以额外请求参数为准，设置页会提示哪些项被覆盖。角色换绑模型时，这两项不再沿用到新型号，改为恢复新型号上次用的设置，没有则清空，切回原型号自动还原；改绑不再弹确认框。此为 core / protocol 行为，随桌面包内联生效，CLI 下次发版再记进它的 CHANGELOG（方案：[docs/develop/desktop-v1.2.0/reasoning-effort-model-coverage.md](../../docs/develop/desktop-v1.2.0/reasoning-effort-model-coverage.md)；延续 #153）〔进展：已完成合入release〕
- **自定义思考档位**：模型 ID 失焦后恢复上次编辑的档位和映射，弹窗内可以滚动。已删除的模型或档位在内置 Agent 设置中显示错误，重新选择后即可继续发送或派发。〔进展：已合入 release（PR #185，e9bd5f2）〕
- **模型高级配置：推理档位与参数映射可以按模型设置**：模型的编辑弹窗新增可折叠的「高级配置」，可以添加和排序这个模型的推理档位、写每个档位发给厂商的请求字段（一段 JSON）；不写就用内置推荐，留空即沿用、写了即覆盖，定义一次两个角色共用。内置推荐补上腾讯混元、豆包 Seed 2.x、MiniMax-M3、小米 MiMo、讯飞星火与 Qwen 混合思考系列，这些模型现在可以直接在 Controller / Puppet 卡上选档位（关闭 / 开启），不必再手写额外请求参数。行为变化：档位发给厂商的字段现在跟着模型走，对该角色的所有请求生效，包括上下文压缩等内部调用（以前只有主循环带）。此为 core / protocol 行为，随桌面包内联生效，CLI 下次发版再记进它的 CHANGELOG（方案：[docs/develop/desktop-v1.2.0/reasoning-model-settings.md](../../docs/develop/desktop-v1.2.0/reasoning-model-settings.md)；延续 #153）〔进展：已完成合入release〕
- **release 包显式屏蔽开发者快捷键**：release 包由应用自身显式移除 Reload（⌘R / ⇧⌘R）、Toggle Developer Tools（⌥⌘I）等开发者快捷键与对应菜单项，并在主进程拦截 F5 / F12 等按键，不再依赖 Electron 的默认菜单行为；复制粘贴、缩放、全屏等常规快捷键不受影响，开发模式行为不变（方案：[docs/develop/desktop-v1.2.0/release-shortcut-blocking.md](../../docs/develop/desktop-v1.2.0/release-shortcut-blocking.md)；#164）〔进展：已完成合入release〕

## v1.1.1 (2026-12-22)

1.1.1 是桌面端的一次修复版本：手动压缩改成排队到本轮结束后执行，压缩按钮给出可点 / 「本轮结束后压缩」/ 「压缩中…」三种可见状态；压缩期间对话列表有「压缩中」标识、新消息不再阻塞，压缩完成后 Context% 与压缩行实时更新；「中间过程」分组的历时在轮次进行中实时走表；会话窗口分批扩容到 1000 条；对话页 markdown 链接交给系统浏览器打开；另有一批测试基建修复（e2e 断言跟进、CI 用例超时放宽）。标了「随桌面包内联生效」的条目是 core 行为，CLI 下次发版再记进它的 CHANGELOG。

### 桌面端

#### 问题修复

- **上下文压缩 UX 与状态同步修复**：压缩中的对话列表给出「压缩中」标识、期间新消息阻塞 / 排队，压缩完成后 Context% 与压缩行实时更新；`runCompaction` 补入口日志。手动压缩改为「排队到本轮结束后执行」：一轮进行中按压缩按钮 / CLI `/compact` 只记标记（按钮三态：可点 / 「本轮结束后压缩」/ 「压缩中…」，不再因忙碌禁用），本轮结束后、处理下一条消息前才压缩；压缩按钮 IPC 发出即返回，成败由列表压缩行 / 系统提示行说明；对话列表尾部加压缩生命周期临时行（等待压缩→压缩中走表→标记行接管，ephemeral 不落盘），标记行加图标与「已压缩上下文」标题；`contextUsage.lastUsage` 补同源用量防御。core 行为随桌面包内联生效（方案：[docs/develop/desktop-v1.1.1/compaction-ux-and-state.md](../../docs/develop/desktop-v1.1.1/compaction-ux-and-state.md)、[compaction-queue-mid-turn.md](../../docs/develop/desktop-v1.1.1/compaction-queue-mid-turn.md)；无 issue）
- **对话页 markdown 链接点击无反应**：AI 输出里的链接（`[文字](https://…)`）渲染成链接样式但点了没动静——x-markdown 把它渲成 `target="_blank"`，这条路在 Electron 里走的是主进程 `setWindowOpenHandler` 而不是 `will-navigate`，而守卫对前者一律拒绝、静默丢掉。改为：主进程守卫把 http(s) 链接交给系统浏览器（macOS 上 `openExternal` 默认 `activate`，浏览器会切到前台），仍然不开新窗口；协议门改用 URL 解析，`javascript:`、`file:`、自定义 scheme、非法 URL 一律丢弃，不碰 `shell.openExternal`；`will-navigate` 走同一道门。主会话与 worker 侧边页同一窗口、同一处守卫，一并生效；renderer 零改动（方案：[docs/develop/desktop-v1.1.1/markdown-link-open-external.md](../../docs/develop/desktop-v1.1.1/markdown-link-open-external.md)；#154）

#### 体验优化

- **「中间过程」分组历时实时计时**：折叠「中间过程」分组的「历时」在轮次进行中实时走表（首行→当前），轮次结束后回到「末行−首行」的静态值——不是定格在停表时刻，数字可能小幅回跳（方案：[docs/develop/desktop-v1.1.1/elapsed-timer-realtime.md](../../docs/develop/desktop-v1.1.1/elapsed-timer-realtime.md)；无 issue）
- **会话窗口分批扩容**：主对话窗口默认加载 200→1000 条，首屏仍是尾部 200 条、随后后台每批 200 条错峰补齐（`useBackgroundFill`：尾部页落地后 300ms 起、批间 200ms、硬上限 8 批；切会话 / 卸载 / 懒新会话 / 批失败或游标不动即停，用户上滚不取消）。时间线不加虚拟化；1000 条 DOM 真机成本与每批全量重渲染两项待真机 profiling 验证（方案：[docs/develop/desktop-v1.1.1/conversation-window-fill.md](../../docs/develop/desktop-v1.1.1/conversation-window-fill.md)；无 issue）

## v1.1.0 (2026-12-20)

1.1.0 是桌面端的一次功能版本：会话改成活满会话的持久化对象（重启后能读到压缩前的全部历史，往上翻按页加载），并行 worker 不再卡住 core，恢复大会话时的冷启动压缩不再挡住就绪；系统提示词分层、可按角色追加，controller 能读文件、查文件，composer 支持 skill 引用，另有一批渲染、权限和设置页上的修复。标了「随桌面包内联生效」的条目是 core 行为，CLI 下次发版再记进它的 CHANGELOG。

### 桌面端

#### 问题修复

- **对话改成活满会话的持久化对象**：对话是一份只能往后追加的列表，跟会话走，页面和 LLM 都从它读、按游标取。重启后 controller 页能读到压缩前的全部历史，往上翻按页加载（顶部「加载更早」），压缩、截断上下文不再缩短页面上的历史；worker 页改成订阅推送，不再每秒轮询；正在输出的那一条转正时原位替换，不再先消失再出现。底层持久化按形状分成追加列表和快照对象两种接口，由 ctx.persistence 管实例，state 只留运行时状态。压缩摘要不再显示成用户消息：压缩标记是一行标签（「上下文已压缩 · N tokens」），悬停看摘要；居中的系统提示一律单行、最宽占列表宽度的 60%，超出显示省略号，悬停看全文。压缩摘要也不再作为一条用户消息落盘：摘要存在压缩标记上，发请求时拼成第一条 user 消息、排在保留的最近记录之前，窗口里有多个标记时只认最后一个；再次压缩时上一份摘要整份带上（此前只带 600 字）。此为 core 行为，随桌面包内联生效 (#124)
- **并行 worker 时 core 卡顿**：定位到的瓶颈是 `bash` 工具同步执行命令——worker 每跑一条命令，server 就整段停住，并行时几条命令串行叠加（8 个 worker 各跑一条 3 秒的命令，连续卡 18 秒）。`bash` 改成异步执行：命令跑着的时候 server 照常响应，几条命令真正并行（同一场景最长卡 0.3 秒）；超时从 30 秒放宽到 120 秒，任务取消时命令跟着停，超时和取消都连子进程一起杀，输出超过 1 MB 截断而不是报错。「消息完成后不立刻出现在列表」已随 #124 解决。此为 core 行为，随桌面包内联生效 (#121)
- **文本与 skip_reply 混合输出**：混合条目正文照常展示并进入回放上下文，不再闪没、不再重复作答；skip_reply 仍是终止工具，纯 skip_reply 条目维持隐藏与剥离不变 (#96)
- **会话恢复冷启动压缩阻塞 NOTIFY.READY**：恢复超阈值的会话时，server 原来要等冷启动压缩跑完才发就绪通知；压缩是一次 LLM 调用（40–90 秒），客户端等 30 秒就强杀，压缩没做完不落盘，下次启动原样再来，这个会话就再也恢复不了。现在就绪通知不等压缩，压缩挪到 controller 循环的第一轮在后台做：实测 30 万 token 的会话，到就绪从 45 秒降到 38 毫秒，连启三次都正常挂接（原来三次都被杀）。压缩期间输入照旧排队、压缩后处理，server 照常应答。桌面上自动触发和手动触发的压缩一视同仁：状态行显示「压缩中」，上下文圆环里的按钮禁用并显示「压缩中…」，压缩完不再弹成功提示（列表里的「上下文已压缩」那一行就是提示）；server 判定不需要压缩时没有那一行，会提示一句「上下文还不需要压缩」（CLI 的 /compact 同样留一行说明）。同时补上压缩的重入保护，循环、圆环按钮、CLI 的 /compact 撞在一起时共用同一次压缩；CLI 新增 `--ready-timeout <ms>`（环境变量 `WAYANG_READY_TIMEOUT_MS`）可以调就绪超时，默认仍 30 秒。此为 core 行为，随桌面包内联生效 (#101)
- **server 关闭偶发挂住**：关闭日志文件的那一步和日志美化库内部都会去结束同一个文件流，后者先走完时，前者等的「已关闭」事件在它开始等之前就发过了，于是永远不返回——server 收到 SHUTDOWN 或 SIGTERM 都不退出，靠宿主「等 5 秒再强杀」收场（集成测试 13 个真实会话里出现 1 次）。改成等「流已结束」这个状态，谁先谁后都能返回。此为 core 行为，随桌面包内联生效
- **落盘失败后 agent 不再卡到重启**：一步转正时磁盘写入失败（磁盘满、没有权限），这一步照常收掉，下一轮可以接着跑；此前这一步会一直挂着，之后每一轮都报「上一步还没收」，直到重启。此为 core 行为，随桌面包内联生效
- **工具面板的检索范围显示完整路径**：工具面板的检索范围显示完整路径，不再只显示截断后的片段 (#130)
- **打包版的 claude-code worker 无法启动**：claude-agent-sdk 被外置但没有随包，修复为随包内联 (#132)
- **add_task 漏传 title**：title 漏传失败率 31%，修复为 repairToolCall 兜底自动补全并瘦身校验报错 (#133)
- **轮次导航不显示滚动条、层级在输入卡片之上**：轮次导航 rail 溢出时不再画滚动条；层级由 z-10 抬到 z-30，高于输入卡片浮层，两者重叠时不被盖住
- **输出时列表尾部不再抖动**：流式条目或已提交的步骤只有空白、没有工具调用时不再留一个空行，loading 圆点上方的空白不再在 12px 与 24px 之间来回跳

#### 体验优化

- **puppet 系统提示词重组**：按「一次运行怎么走」重排成七节，规则逐条保留、每条只说一遍；进度上报的要求写得更硬，`done` / `fail` 的工具描述写明总结该包含什么。实测 GLM-5.4 的显式进度上报没有因此变多，后续在代码层兜底。此为 core 行为，随桌面包内联生效
- **composer 输入草稿跨页面保留**：主窗口状态层重构为 MobX store（UiStore / SessionViewStore，实例经 StoreProvider 注入），composer 改为受控组件、草稿存入 store，切换设置页后返回不丢失；sender.tsx 未动
- **设置页的几处收拾**（真机走查后）：切换分组时回到顶部，原先带着上一个分组的滚动位置、新分组一打开顶部就被切掉；提示词这类要手动保存的输入，没保存就点返回会先问一句，原先直接丢；Skills 目录从「高级」挪到「工作区」，默认工作区那行补一句说明；用词统一——页面标题「模型服务」（原 Providers）、「最大轮数」「工具选择」（原 Max turns / Tool choice），模型弹窗里的两个字段叫「显示名称」「模型 ID」（原「名称」「模型名」）；高级页运行参数、日志滚动的四个输入框加宽，占位文字「留空表示使用默认值」不再被截断

#### 功能迭代

- **系统提示词分层**：core 只保留公共的、系统通用的内置提示词并精简（controller 339 行降到 247 行）；只属于某个宿主的要求由 CLI 和桌面各自注入（桌面只给 controller 注入：允许克制地用基础语法、不用标题；CLI 给三个角色注入纯文本要求），用户可以按角色追加，第三方 worker 可以单独追加。设置页的 Agent 分组收成 Controller、Puppet 两张卡，提示词在各自的卡里改 (#120)
- **controller 支持读文件 / 查文件**：controller 多了 read_file、search_files、search_content 三个工具，配套提示词引导它做简单验证与信息收集——派任务前自己看一眼文件，任务做完后核对结果 (#122)
- **桌面 composer 支持 skill 引用**：输入框从 textarea 换成 Lexical 编辑器，打 `/` 唤出候选面板（顶部是类目 tab，现在只有 Skill 一类；↑ ↓ 选条目，← → 切类目；候选多时七行封顶、只有列表滚动，上下沿有渐变提示还有内容），选中的是一个引用块，发出去写作 `@skill 名字`，controller 照名字加载 skill；用户消息气泡里把引用画回同样的块。CLI 的斜杠命令是程序命令，桌面用按钮承载：上下文圆环的悬浮面板里加了「压缩上下文」 (#128)
- **任务详情展示 workspace 与 allowedDirs**：worker 侧边页的任务详情多出「工作区」和「授权目录」两栏 (#129)
- **puppet 自然收尾兜底**：未调 done 但自然收尾时兜底判 completed，以最后一步文本作为结果 (#131)
- **controller 系统提示词重组**：系统提示词从按话题分节改成按「一轮收到什么 → 做什么」分节，规则逐条保留、每条只说一遍。行为上补了五条：一轮收到多个事件时每个都处理；没列出的信号按内容点名的工具作答，否则当通知；worker 提问（INQUIRY）必须回答；什么时候问用户按「能不能撤回」判断；写明上下文会自动压缩、不因此提前收尾。另按代码机制改正两处说法：一轮以文字或 skip_reply 结束、其余工具调用是轮内的步骤；权限请求必须回答。此为 core 行为，随桌面包内联生效

## v1.0.1 (2026-12-05)

1.0.1 是桌面端的一次修补版本：会话页与 Worker 面板的显示与滚动改进（面板动画、行头与工具行、任务详情、自动滚底与滚动锁），外加随桌面包内联生效的进度上报机制统一。

### 桌面端

#### 问题修复

- **问答行折叠箭头紧跟文字**：修复问答行折叠箭头跑到行尾的问题，箭头改为紧跟文字
- **任务详情不再撑起整页**：修复 worker 侧边页超长任务详情撑起整页高度的问题——详情卡限高滚动、详情区可收缩、会话列表保底可见，展开 / 收起增加缓动
- **自动滚底让位于手动滚动**：修复输出 / Thinking 期间自动滚底与手动滚动冲突的问题——向上滚动即停止跟随，滚回底部附近自动恢复
- **滚动锁加固**：修复思考框正文、展开的详情、代码块这些行内可滚动块上的滚动误把自动滚底停掉的问题——块自己还能滚就归块，到顶才交给列表；触控板小步上滚不再被紧跟的输出拽回底部（#112）
- **点导航跳转不再被输出拽回底部**：点轮次导航圆点、成对事件的「查看提问 / 查看申请」回跳时，与手动上滚一样停止自动滚底并亮出回底按钮，跳转之后到达的输出不再把列表拽回底部

#### 体验优化

- **面板固定 / 收起时右留白同曲线过渡**：修复运行中 worker 面板固定 / 收起时对话列右留白瞬变的问题——留白与面板动画同曲线过渡，并补充 `prefers-reduced-motion` 降级
- **composer 去掉左右白光**：移除 composer 左右两侧的白光，保留顶部柔光与底部遮蔽
- **时间线行头 hover 改字色**：行头 hover 从灰底改为字色变化（五类行头统一），错误工具行 hover 保持红色
- **思考框行头 hover 与时间线行头统一**：思考框折叠行头的 hover 从灰底改为字色变化，与工具行、成对事件行等行头一致；主会话与 worker 侧边页同步生效
- **用户气泡折叠态约 4 行**：减小用户消息气泡折叠态的高度（约 4 行），且不再截断未达到折叠阈值的消息
- **底部留白跟随 composer 实际高度**：对话列表底部留白随 composer 的实际高度变化，不再写死
- **进度行百分比的防御**：进度上报行只显示 0–100 的百分比——旧会话记录里未经校验的数值会被夹取到范围内，非法数值不再显示百分比片段；针对的是下方「进度上报机制统一」所述的旧记录

#### 功能迭代

- **进度上报专属显示**：进度上报工具行改为专属的蓝色信封图标、固定标签「进度上报」与可读文案（内容 + 百分比）——信封表达「上报」语义，蓝色与常规工具行区分开，仅调用出错时转红；不再展示原始 JSON 与工具名，展开仍可查看原始参数
- **claude-code / ACP worker 的进度上报行同样使用专属样式**：这两个通道的工具名带 MCP 服务器前缀（`mcp__wayang__update_progress`），此前匹配不上而落到通用工具行、显示原始工具名与 JSON；现在同样分流到专属进度行并显示为 update_progress，transcript 里的真实工具名保持不变
- **进度上报机制统一**：puppet / claude-code / ACP 三类 worker 的 `update_progress` 统一为同一套规则——只传 message（不再有 percent），超过 200 字返回统一错误且不上报，3 分钟无上报时用最新文本兜底一次；claude-code 新增 `update_progress` 工具。此为 core 行为，随桌面包内联生效。旧记录中的百分比显示见上方「进度行百分比的防御」条目
- **工具行按工具名注册结构化面板**：执行命令 / 读取 / 编辑 / 查找文件 / 更新笔记 / 添加任务这些常见工具行按工具名注册专属 renderer，展开为结构化面板（专属图标、中文标签与可读的字段摘要），未登记工具保持原样
- **翻页键也能停住自动滚底**：焦点不在输入框时按 PageUp / ↑ / Home 翻页，与滚轮上滚同样被识别为「离开底部」的意图（原先只在焦点落在列表内的按钮上时才生效），worker 侧边页的会话列表同一套；输入框内的按键仍按编辑处理
