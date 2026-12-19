# Changelog — Desktop

桌面端（`apps/desktop`，tag `desktop-v*`）版本自 1.0.1 起独立记录；≤1.0.0 为桌面与 CLI 的合并记录，见 [apps/cli/CHANGELOG.md](../cli/CHANGELOG.md)。

## v1.1.0 (规划中)

1.1.0 是桌面端的一次功能版本，当前为规划稿：范围共十五项——系统提示词调优与 controller 读文件能力，加上会话查看、并行 worker、消息渲染等问题的修复；发版前按实际交付校准。本段兼作进度记录，各条目以「状态 / 方案」标注完成情况与方案文档地址，随开发推进更新。

### 桌面端

#### 问题修复

- **对话改成活满会话的持久化对象**：对话是一份只能往后追加的列表，跟会话走，页面和 LLM 都从它读、按游标取。重启后 controller 页能读到压缩前的全部历史，往上翻按页加载（顶部「加载更早」），压缩、截断上下文不再缩短页面上的历史；worker 页改成订阅推送，不再每秒轮询；正在输出的那一条转正时原位替换，不再先消失再出现。底层持久化按形状分成追加列表和快照对象两种接口，由 ctx.persistence 管实例，state 只留运行时状态。压缩摘要不再显示成用户消息：压缩标记是一行标签（「上下文已压缩 · N tokens」），悬停看摘要；居中的系统提示一律单行、最宽占列表宽度的 60%，超出显示省略号，悬停看全文。压缩摘要也不再作为一条用户消息落盘：摘要存在压缩标记上，发请求时拼成第一条 user 消息、排在保留的最近记录之前，窗口里有多个标记时只认最后一个；再次压缩时上一份摘要整份带上（此前只带 600 字）。此为 core 行为，随桌面包内联生效 (#124)
  - 状态：已完成；方案：docs/develop/desktop-v1.1.0/issue-124-conversation-store.md
- **并行 worker 时 core 卡顿**：定位到的瓶颈是 `bash` 工具同步执行命令——worker 每跑一条命令，server 就整段停住，并行时几条命令串行叠加（8 个 worker 各跑一条 3 秒的命令，连续卡 18 秒）。`bash` 改成异步执行：命令跑着的时候 server 照常响应，几条命令真正并行（同一场景最长卡 0.3 秒）；超时从 30 秒放宽到 120 秒，任务取消时命令跟着停，超时和取消都连子进程一起杀，输出超过 1 MB 截断而不是报错。「消息完成后不立刻出现在列表」已随 #124 解决。此为 core 行为，随桌面包内联生效 (#121)
  - 状态：未完成；方案：docs/develop/desktop-v1.1.0/issue-121-parallel-worker-lag-investigation.md
- **文本与 skip_reply 混合输出**：混合条目正文照常展示并进入回放上下文，不再闪没、不再重复作答；skip_reply 仍是终止工具，纯 skip_reply 条目维持隐藏与剥离不变 (#96)
  - 状态：已完成；方案：docs/develop/desktop-v1.1.0/issue-96-mixed-text-skip-reply.md
- **会话恢复冷启动压缩阻塞 NOTIFY.READY**：修复会话恢复时冷启动压缩阻塞 NOTIFY.READY、客户端超时强杀的问题 (#101)
  - 状态：未完成；方案：docs/develop/desktop-v1.1.0/issue-101-cold-start-compaction-blocks-ready.md
- **工具面板的检索范围显示完整路径**：工具面板的检索范围显示完整路径，不再只显示截断后的片段 (#130)
  - 状态：已完成；方案：docs/develop/desktop-v1.1.0/issue-130-tool-scope-full-path.md
- **打包版的 claude-code worker 无法启动**：claude-agent-sdk 被外置但没有随包，修复为随包内联 (#132)
  - 状态：已完成；方案：docs/develop/desktop-v1.1.0/issue-132-claude-sdk-bundle.md
- **add_task 漏传 title**：title 漏传失败率 31%，修复为 repairToolCall 兜底自动补全并瘦身校验报错 (#133)
  - 状态：已完成；方案：docs/develop/desktop-v1.1.0/add-task-title-missing-research.md、docs/develop/desktop-v1.1.0/add-task-title-repair-plan.md
- **轮次导航不显示滚动条、层级在输入卡片之上**：轮次导航 rail 溢出时不再画滚动条；层级由 z-10 抬到 z-30，高于输入卡片浮层，两者重叠时不被盖住
  - 状态：已完成
- **输出时列表尾部不再抖动**：流式条目或已提交的步骤只有空白、没有工具调用时不再留一个空行，loading 圆点上方的空白不再在 12px 与 24px 之间来回跳
  - 状态：已完成

#### 体验优化

- **composer 输入草稿跨页面保留**：主窗口状态层重构为 MobX store（UiStore / SessionViewStore，实例经 StoreProvider 注入），composer 改为受控组件、草稿存入 store，切换设置页后返回不丢失；sender.tsx 未动
  - 状态：已完成；方案：docs/develop/desktop-v1.1.0/main-window-ui-store-plan.md

#### 功能迭代

- **系统提示词分层**：core 只保留公共的、系统通用的内置提示词并精简（controller 339 行降到 247 行）；只属于某个宿主的要求由 CLI 和桌面各自注入（桌面只给 controller 注入：允许克制地用基础语法、不用标题；CLI 给三个角色注入纯文本要求），用户可以按角色追加，第三方 worker 可以单独追加。设置页的 Agent 分组收成 Controller、Puppet 两张卡，提示词在各自的卡里改 (#120)
  - 状态：已完成；方案：docs/develop/desktop-v1.1.0/prompt-injection-research.md
- **controller 支持读文件 / 查文件**：controller 支持读文件 / 查文件，配套提示词引导其做简单验证与信息收集 (#122)
  - 状态：已完成；方案：docs/develop/desktop-v1.1.0/issue-122-controller-read-file-search.md
- **桌面 composer 支持 skill 引用**：输入框从 textarea 换成 Lexical 编辑器，打 `/` 唤出候选面板（顶部是类目 tab，现在只有 Skill 一类；↑ ↓ 选条目，← → 切类目；候选多时七行封顶、只有列表滚动，上下沿有渐变提示还有内容），选中的是一个引用块，发出去写作 `@skill 名字`，controller 照名字加载 skill；用户消息气泡里把引用画回同样的块。CLI 的斜杠命令是程序命令，桌面用按钮承载：上下文圆环的悬浮面板里加了「压缩上下文」 (#128)
  - 状态：已完成；方案：docs/develop/desktop-v1.1.0/issue-128-composer-commands-and-skills.md
- **任务详情展示 workspace 与 allowedDirs**：任务详情展示 workspace 与 allowedDirs (#129)
  - 状态：已完成；方案：docs/develop/desktop-v1.1.0/issue-129-task-detail-workspace-alloweddirs.md
- **puppet 自然收尾兜底**：未调 done 但自然收尾时兜底判 completed，以最后一步文本作为结果 (#131)
  - 状态：已完成；方案：docs/develop/desktop-v1.1.0/issue-131-natural-finish-fallback.md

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
