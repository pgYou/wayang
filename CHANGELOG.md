# Changelog

## v1.0.0 (规划中，未发布)

> 架构定案见 docs/develop/monorepo-design.md（原 v1.0-monorepo-design.md 按落地现状重写并更名）；「100」为 1.0.0 版本简称，非 issue 引用。

### 已交付（feat/100-monorepo）

- monorepo 拆包：apps/{cli,desktop} 与 packages/{core,protocol} 双层目录；子包前缀统一 @wayang-ai/*；check:boundaries 边界检查覆盖依赖方向与跨包 import 规范
- 库产物模型：core/protocol 各编译恰好一次（tsup preserveModules + splitting），exports 指 dist + d.ts 转正为公开接口；包内 @/ 别名全部改写为相对导入（保证 d.ts 可移植）；apps 作为构建边缘内联消费库产物，npm 发布物仍为单一自包含 bundle
- 发布链路收敛：对外唯一发布物 @wayang-ai/cli（apps/cli，bin wayang / waya 不变）；tarball 含三个入口 —— cli.js（TUI）、server-entry.js（瘦 server 宿主）、mcp-bridge-entry.js（MCP 桥）；release workflow 对 prerelease 版本自动按首段打 dist-tag（alpha/beta/rc），不顶掉 latest
- 构建编排：turborepo（build / lint / test 管道，^build 拓扑与缓存）；tsconfig.base.json 语义项单点定义
- 客户端 SDK 下沉：RemoteSupervisor 迁入 core/client，cli 与未来 desktop 共用
- server 宿主拆分：TUI 进程 spawn 瘦 server-entry.js（server 进程不再携带 ink/react）；MCP bridge 由 apps/cli tsup 作为第三入口直出（读 core 源码构建，define 注入发布版本）
- macOS 本地存在 1 个既有环境性测试失败（permission-askpaths-reuse，BSD find 差异，main 上同样失败，ubuntu CI 通过），与拆包无关

### 包模型迁移（发布单元 wayang-ai → @wayang-ai/cli）

- 发布单元从根包 wayang-ai 迁至 apps/cli：公开发布名 @wayang-ai/cli、版本 1.0.0-alpha.1；bin wayang / waya 随迁（指向 dist/cli.js，命令名与用户体验不变），repository / homepage / keywords 等发布元数据与第三方运行时依赖（ai / ink / react / zod 等 13 个）迁入 apps/cli，files 收敛为 dist（排除 sourcemap）并补 README / LICENSE；根包退役为纯 private workspace 根——删除 bin / files / prepublishOnly / 发布元数据与运行时依赖，仅保留编排脚本与开发依赖；npm 上的旧包 wayang-ai 停在 0.9.9 不再演进
- 发布物自包含：@wayang-ai/core 与 @wayang-ai/protocol 经 tsup noExternal 内联进 apps/cli dist，发布包对 @wayang-ai/* 零运行时依赖；修复 mcp-bridge-entry.js 遗留的 @wayang-ai/protocol/rpc/transport 运行时引用——桥入口同样启用 noExternal，三个入口全部自包含（独立安装实测：tarball 在全新目录安装后 wayang / waya / MCP 桥均可用）
- MCP bridge 版本对齐：桥与 host 的 MCP initialize `serverInfo.version` 此前报 core 内部包版本（1.0.0-alpha.0），与发布物版本漂移；桥改由 apps/cli tsup 第三入口直出并经 define 烤入 @wayang-ai/cli 版本（无 define 的 core 侧运行回退 core 包版本），core 的桥 bundle 配置与 cli 构建脚本的复制步骤随之移除；bridge 测试断言「应答版本 = apps/cli package.json 的 version」而非硬编码，防下次发版再漂
- 安装指引对齐：根 README 与中文 README 的安装命令更新为 `npm install -g @wayang-ai/cli`，无残留旧包名 wayang-ai 安装指引（npx 示例不涉及，bin 名 wayang 未变）
- release workflow 随迁：tag 与 apps/cli 版本一致性校验、已发布检查对象改 @wayang-ai/cli、npm publish 工作目录改 apps/cli；dist-tag 按 prerelease 段通用派生——tag 去 v 前缀后含 '-' 取首段（1.0.0-alpha.1 → alpha、1.0.0-beta.2 → beta、1.0.0-rc.1 → rc），无 prerelease 段走 latest，派生名形如 semver 时提前失败（npm 会拒绝此类 dist-tag）
- Node 20 runner 已进入 deprecation 警告期：ci.yml 以注释记录（不修，升级与 engines 评估另行处理）

### 配置规范格式收敛（core 只认新写法，旧写法在入口翻译一次）

- protocol 新增 `normalizeConfig`：旧版配置写法 → 规范格式的唯一翻译点——provider `endpoint` 别名、provider 上的隐式模型（`modelName` + 窗口预算）、`controller.provider` / `worker.provider` 键绑定、`permission.deniedDirs`、worker type 旧拼写、已移除的 `workerRunTimeoutMs`。纯函数、不改入参、幂等；逐条对照旧解析规则保证行为等价（窗口预算下推到引用它的模型条目，provider 上的 `temperature` / `maxOutputTokens` 照旧不发送）
- 类型层收敛：`WayangConfig` 只描述规范格式（provider 仅连接信息、绑定只有 `model`、权限只有 `sensitiveDirs`），废弃字段不再是类型成员——core / cli 里任何对旧写法的引用在编译期即被拦下；`validateConfig` 只认规范格式，新增 `validateCanonicalConfig`（废弃键 + 结构校验）作为 core 准入检查；`collectProviderWarnings` / `normalizeWorkerTypes` 不再对外导出
- core 收紧：`serverMain` 准入拒绝仍带旧键或校验不过的配置（结构化 `CONFIG_INVALID`，server 不启动）；`resolveModelRef` 只解析 `model` 引用，删除旧绑定分支与 env 兜底、不再继承 provider 窗口；`deniedDirs` 合并逻辑移出 core；core 不再为配置读取 `process.env`
- CLI 入口承担全部差异：`loadConfig` 改为「normalize → env 模型兜底物化（真实的 provider + `models` 条目，绑定 > env > 报错）→ validate」，逐项打印翻译说明，不改写用户的配置文件
- desktop：CLI 配置导入经 `normalizeConfig` 翻译后再校验，桌面存储与 renderer 保存拒绝任何旧键（读 envelope 时先查旧键，报错指向重新 onboard），内部旧绑定兼容清除
- 测试：core 夹具迁到规范格式、旧格式行为测试移除（由 protocol 的 normalize 单测覆盖）；新增 core 准入、CLI env 物化用例；e2e 新增「旧格式配置文件照常启动并服务」场景，e2e 夹具迁到规范格式
- 文档：配置指南只讲新写法（旧写法说明与迁移对照移除）；monorepo-design、05-config、permission-policy 0.8.1 设计文档同步

### 停用的第三方 worker 行不校验（启用时才检查）

- protocol：`validateConfig` 跳过 `enable: false` 的 worker 行（只要求是对象）——一行不合法的配置可以原样留着、只是停用，不必因此拒绝整份配置；启用着的行照常校验。修订 ACP 配置设计 05 分册的规则 7（原为「停用也照常校验，配置错误不因禁用而隐藏」）。新增 `workerEntryProblem(config, id)`：单行的校验结果（形状 + 模型引用），宿主在启用一行之前先调它
- core：给 controller 的「可用 worker」列表不再列出停用的行（派发到停用的 worker 本来只会得到「已停用」；停用的行也不保证配置合法）
- 测试：停用行不校验、启用后照常报错、`workerEntryProblem` 单行校验、controller 列表不含停用行

### desktop：原子设置组件与分步 onboard 向导

- 原子设置组件：`renderer/main-window/components/settings/`——Provider / 模型 / 模型绑定 / 第三方 worker / puppet 默认参数的受控表单（`value` / `onChange`），表单值 ⇄ 配置的转换与校验随组件导出；只管表单不管持久化，设置页接后端提交、向导接本地草稿
- 设置页·模型分组：provider 收成可折叠卡片（头部只留名称，折叠时补地址与模型数），编辑 / 删除是图标按钮；新增 / 编辑 provider 与模型改为弹窗（卡片保持只读，回车即提交）；模型改成灰底小卡，补「最大输出 tokens / 温度」，上下文窗口给 256K / 512K / 1M 预设；重命名 models 条目时同步改写绑定（原实现会断绑定），provider 与 models 条目的名称都可改；删除被绑定的模型、或名下还有模型的 provider，提前拦下并说明原因（原来只在保存时弹英文校验错误）
- 设置页·Agent 分组（原「Worker」页改名）：模型绑定从模型页迁到最上面，下拉项带 provider 胶囊标签；Puppet 默认参数只读三行、点铅笔在弹窗里改；第三方 worker 一张可折叠卡片，头部只留 emoji + 名称 + 启用开关 + 删除，名称直接在卡片里改
- 设置页·通用：表单统一为「不合法不点亮、动过才显示原因」，名称类输入框可清空；输入类字段（权限、高级页与 worker 卡片）有改动才出现保存 / 取消，校验就近显示；保存反馈改为 sonner toast——全部热更生效是一条短提示，有需重启的项是常驻提示并列出是哪些，带「重启」按钮（点后原地变成「正在重启…」和结果）；只读字段的值加大并撑到输入框高度，密钥的眼睛固定在标签后；侧栏分组导航滚动时固定不动；卡片与 toast 用渐变曲率圆角
- 第三方 worker 表单按类型定制（原来一张表单通吃四类：ACP 类摆着不生效的模型引用，claude-code 摆着不生效的权限模式，ACP 真正能配的启动参数、环境变量又没处填）：类型、能力标签、描述四类共用；claude-code 只有 Max turns / CLI 路径（不提供模型引用——用 Claude Code 自己的默认模型）；ACP 类（`acp` / `codebuddy` / `opencode`）三种字段完全一样：可执行命令 / 权限模式 / 启动参数 / 环境变量，MCP 注入、进度空闲回退、取消后是否保留迟到的结果、opencode 的接管权限审批不再提供配置，一律用默认值。切换类型时清掉新类型不读的键；留空的可选字段不落盘；表单不展示的键（协议超时、`mcp`、`trustUpdatesAfterCancel`、claude-code 的 `model`）配置里已有的原样保留；表单字段的间距拉开（横向 16px、纵向 20px，原来都是 12px）
- 文本域（worker 描述 / 启动参数 / 环境变量、权限与高级页的目录列表）改为高度跟内容走：一行时与输入框等高，随内容长高，到 7 行封顶、超出在框内滚动，不再显示原生拖拽角（原来固定 64px 起、无限长高）
- 热更计划改按 server 的视角排指令（原来只对比保存前后的配置）：没声明上下文窗口的新增模型、改绑到这类模型的指令、被第三方 worker 行引用的模型、被清空的字段、server 上还有东西经过的 provider——这些发过去会被 server 拒绝，现在全部留给重启并在提示里说明；补报 `worker.maxTurns`、Tavily key、`skillsDirs`、`idleTimeoutMs`、`signalWindowSize` 的「需重启生效」（原来漏报，保存后没有任何反馈）
- onboard：向导改为「模型 → Agent」两步，与设置页的分组一一对应：各步直接渲染设置页的分组组件（provider 与模型在弹窗里新增 / 编辑，编辑 / 删除是图标按钮；卡片容器从 `pages/settings/parts/` 上提到 `components/settings/`，提交口抽成 `ConfigCommit`：设置页接后端保存，向导接本地草稿），不再另写一套「文字按钮 + 原地表单」；第三方 worker 不在 onboard 里添加（之后在设置页加）；进入「模型」一步且还没有 provider 时直接弹出「新增 provider」弹窗（取消后留一张虚线入口卡）；第一个模型自动作为 controller / worker 的默认模型；删除 provider 时它下面还有模型会先拦下，与设置页一致。确认页不再是一张只读清单：两步的卡片一起摆出来、可原地修改（只读的 `ConfigSummary` 删除），整份配置合法才能点「进入应用」（口径与保存一致：结构合法 + 必要核心齐备），底栏是「返回初始页 / 应用」。磁盘上已有「结构合法但必要核心不完整」的配置时，初始页增加「修改现有配置」（落在第一个没填好的步骤），保存时保留信封里已有的桌面偏好。欢迎页不再套卡片：W 形标（新组件 `WayangMark`：浅色底 / 深色底两版（light / dark）、有无渐变曲率圆角的底色方块、尺寸档位、可选律动；律动是三道折线位置不动、从底部依次亮起）、标题「Welcome to play with wayang」、副标题「完成基础配置，然后开始尽情使用~」与入口按钮整组居中（原来是卡片里一个占位的「W」方块加「欢迎使用 Wayang」）；首次启动不再显示「config.json 不存在」，配置文件读不出来、现有配置缺什么这类原因照旧显示；「导入 CLI 配置」入口只在磁盘上有 `~/.wayang.config.json` 时出现，文案去掉「只读」；导入不走向导，直接落到确认页（两步的卡片一起摆出，可原地修改），点「进入应用」才写入并启动；导入时不合法的第三方 worker 行置为停用，toast 逐条说明是哪一行、为什么（原来只要有一行不合法，整份导入就被拒绝）
- 通用 header：下沿去掉边框线，改成一条页面底色的渐隐遮罩（24px）——内容滚到 header 下面才看得出渐隐，没内容时和页面连成一片；遮罩颜色跟着 header 自己的底色走（设置页的灰底 header 即灰色渐隐）
- 聊天页空状态：改成与初始页同款的 W 形标（带律动）+ 标题「Welcome play with Wayang」+ 两行小字（原来是占位的「W」方块、「有什么可以交给 Wayang 编排？」和一句 Controller 说明）；下面的四张推荐指令卡片去掉，连带快捷指令入口一起移除
- 向导页：去掉最外层的卡片和「初始配置向导」标题（步骤自己的表单 / 条目卡片保留），步骤徽标换成横向 timeline（新组件 `ui/timeline`：居中排布，走过的节点实心带对勾、当前节点加粗描边、走过的线段是主色），步骤下面的说明文字去掉（界面自己说清楚这一步在做什么），步骤条与表单之间留出间距；向导和确认页从顶部排起，不再垂直居中（初始页仍然居中）；进入「模型」一步且还没有 provider 时直接弹出「新增 provider」弹窗；底栏右对齐，返回按钮排在主按钮左边；向导里复用的设置卡片换成细边框、不带投影（卡片的边框 / 投影原本按设置页的灰底调；分组组件新增 `cardClassName`，一路传到分组里的每张卡片）；「返回欢迎页」改名「回到初始页」。首启这一屏的内容比可用高度高时（窗口矮、条目多）靠顶，原来整组垂直居中会把上半截挤到滚动区之外、滚不回来
- 设置页·Agent：模型绑定的两个字段不再带说明文字；停用且配置不合法的第三方 worker 在卡片上标出原因；启用前先校验这一行，不合法就拦下并把原因写在头部下方（原来启用失败没有任何提示）
- K / M 统一按 1024 算：core 的默认上下文窗口从 256000 改为 256 × 1024，CLI 的 token 数格式化同步，配置文档与 README 更正
- 测试：原子组件、向导流程（接入设置页分组后的两步走查、Agent 步不摆第三方 worker、删除拦截）、确认页原地修改后「进入应用」才放行、导入直接落确认页的完整 / 不完整 / 带停用行三条路径、停用行启用前校验、欢迎页入口与导入入口显隐、`WayangMark` 属性映射与资源约定、`Timeline` 节点状态与线段、header 无下边框、设置页重命名 / 删除拦截 / 保存反馈用例；`ui-discipline` 扫描范围加入 `main-window/components`。renderer 测试里的元素定位统一改成 `data-testid` 锚点（辅助函数 `renderer/shared/lib/__tests__/anchors.ts`），不再按可见文案或 aria-label 找——onboard 页面的按钮、设置卡片的动作与弹窗、设置页导航、会话菜单、密钥显隐开关都加了锚点

### desktop dev：运行期数据与日志收进仓库目录

- `pnpm run dev`（`apps/desktop`）改经启动壳 `scripts/dev.mjs` 拉起 electron-vite：dev 的数据、日志与缓存不再写 Electron 默认目录（`~/Library/Application Support/@wayang-ai/desktop`、`~/Library/Logs/…`），收进仓库根的 `.wayang-desktop/`（`data` / `logs` / `caches`，已 gitignore）——每个 checkout 各一份，两份 worktree 可以同时跑 dev；启动时打印三个目录的位置，参数原样透传、退出码与信号跟随。已经设好的 `WAYANG_DESKTOP_*` 原样保留，绕过启动壳直接跑 `electron-vite dev` 仍是默认目录
- 平台配置模块：`WAYANG_DESKTOP_USER_DATA` 的覆盖经 `app.setPath` 落到 Electron 本身（Chromium 存储、单实例锁都在 userData 里），主进程启动时最先执行、先于单实例锁；env 覆盖值一律解析成绝对路径（server 经 argv 拿到的目录不依赖它自己的 cwd）。没设 env 时行为不变，装包应用不受影响
- 测试：userData 覆盖落 Electron 层且先建目录、先于单实例锁执行、相对覆盖值解析成绝对路径；启动壳的目录注入、参数透传、退出码跟随、已有覆盖保留、找不到 electron-vite 时的提示，以及 dev 目录已 gitignore

### desktop 交互：首启竞态、TurnNav 落点、Markdown 节奏

- 首启进不了欢迎页（4e3febb 引入）：创建窗口后要先等登录 shell 的 PATH 探测（实测 2–2.5 秒）才注册 IPC，renderer 一加载就调 `getOnboardState`，此时没有 handler 就失败，而这是通往欢迎页的唯一入口——没配置的首启会停在聊天页、没有 server（已有配置时只是多两行 WARN）。改成 IPC 面先于窗口注册，只有 server 启动等 PATH；renderer 查完状态在 `main.log` 记一行 `onboard state checked`，启动落在哪一页从日志看得出
- TurnNav 点击跳转：提问行锚点带 48px 的 `scroll-margin-top`，不再贴着 header、压进下沿的渐隐遮罩
- assistant 正文的 Markdown 纵向节奏：段落之间 12px（原来 4px），表格 / 代码块 / 引用块上下 12px，标题行高与上下留白统一，列表项行高 22px；代码块的双层边框、卡片底部的多余空白、24px 行高，以及列表标记把每项撑高 4px 一并修掉。块级间距统一走 x-markdown 基础层的变量——主题里原来那一大段元素规则特异度压不过基础层，从来没生效

### 提问：工具改名、一次多题、桌面回答面板

- 模型看到的两个提问工具改名：controller 问用户 `inquire` → `ask_user_question`，worker 问 controller `ask_controller` → `ask_question`。工具定义文件随改名（`tools/ask-user-question.ts`、`tools/ask-question.ts`），controller / worker 提示词、第三方 worker 看到的 MCP 工具名、权限放行名单、审计记录里的文字同步；worker 提示词里补明「问的是 controller」（新名字本身不再带这层意思）
- 不动的内部命名：`respond_inquiry`、`worker_inquiry` / `inquiry_timeout` 信号、RPC 方法、IPC 通道、`InquireQuestion` 类型、`askInquiry` / `resolveInquiry`——它们不影响模型看到的东西
- `ask_user_question` 支持一次问多题：入参是 1–5 个问题的 `questions` 数组（相关问题合并成一次调用，不再一题一调），逐题显示，结果是问题与答案成对的 JSON 列表。用户可以跳过某一题，跳过的答案回 `[SKIPPED]`，提示词告诉 controller「用户跳过 = 自己按稳妥的默认决定，不要再问」，并要求每个问题自包含。重启后不再残留没人能答的提问（resolver 只在内存里，restore 时清掉；旧会话落盘的单题旧形状在终端和桌面都当作没有待答的提问）
- 桌面端回答面板（原 InquiryCard 换成 AskPanel，占输入栏的位置、与输入栏同一套浮层）：选项竖排，select 末项固定是「其他（自行输入）」——协议里早就有 `buildSelectChoices` / `formatCustomAnswer`，桌面之前没用上，用户此前只能在预设选项里选；`default` 落实（指向的项灰底标出并获得焦点，Enter 即选；text 预填）；confirm 的「是 / 否」也竖排，回 `Yes` / `No`（原来是 `yes` / `no`，与终端版和 `default` 的约定不一致）；每题「跳过」、Esc 跳过当前题；右上角进度 n/m 与关闭，关闭 = 剩下的题全部跳过；问题文本按 Markdown 渲染；输入法组字时的 Enter 不提交
- assistant 行按步骤里真实发生的顺序排：思考 → 正文 → 工具（原来工具行固定画在正文之上，而模型是先写字再调工具；换成大块的提问卡之后，卡片排在了它自己的引子前面，看起来像先问后说）
- 时间线里的问与答：`ask_user_question` 不再是一条折叠的工具行（原来问题和回答都要点开才看得到），改成「问 → 答」卡，跳过的标「已跳过」，老会话里的 `inquire` 调用同样识别；卡片默认收起成一行「向用户提问 · n 题已回答，m 题跳过」，点开看明细。worker 提问 / 权限申请与 controller 的回应见下一节
- 终端版最小适配：逐题弹现有的提示组件，底下加一行「问题 n/m · Esc 跳过」（单题只显示跳过提示），Esc 跳过当前题
- 文档：根 AGENTS.md 的 controller 工具清单、ACP 设计分册 02 / 03、worker-adapter、desktop 设计文档同步

### desktop：成对事件行（worker 提问 / 权限申请 ⇄ controller 回应）

- worker 发起 ⇄ controller 回应的成对事件不再各画各的：worker 提问、提问超时、权限申请原来是有边框的通用信号卡（权限申请只有一行截断的摘要），`respond_inquiry` 是「已答复」行，`respond_permission` 是一条普通的工具行——一对事件在时间线上对不上号。现在统一在 `rows/paired-events.tsx` 定义，从信号行（`signal-row.tsx`）和工具行（`assistant-row.tsx`）两个入口分发
- 样式以 controller 工具行为母版：行头按钮、折叠、展开卡抽成共用件 `rows/line-parts.tsx`（工具行自己也改用它）。24px 的 hover 胶囊行，行头是「语义图标 + 胶囊标签 + 一句摘要」——图标成对（气泡问号 → 气泡回复是提问，盾牌感叹号 → 盾牌对勾 / 叉是权限），状态只用这个图标的颜色说：等待中 sky、办成 success、拒绝 / 失败 destructive、超时未答复灰。胶囊透明、只留一圈细边框，比正文小一档（16px 高、10px 字），写明是哪条消息（🧸 提问、回复 🧸 提问、🧸 权限申请、批准 / 拒绝 🧸 权限申请）；胶囊与其后的文字保持中性，失败 / 拒绝也不变红
- 两半互相找得到：ChatArea 从时间线建双向索引（`rows/paired-events-model.ts` 的 `buildPairLookups`，会话 → 流式 → 未读信号都收），回应行据此带出 worker 的 emoji，请求行的状态色跟着回应变，不会一直停在等待；重试的回应以最后一次送达的为准（重复答复回的 already-resolved 不覆盖已送达的），提问超时压过之后的任何回应
- 展开卡只摆这一行自己的正文：提问行是问题全文（背景默认折叠，底部一行小字是任务 · worker · `#短号`——沿用原提问卡的内容布局），权限申请行是申请说明（原始调用默认折叠），回复行只有答复本身，批准 / 拒绝行只有决定（拒绝带理由）；送达失败的报错直接显示。另一半的内容在它自己的行里，不重复——回应卡的「查看提问 / 查看申请」是一个跳转锚点，点一下回到被回应的那一行：那一行在视线外才滚动过去（居中，避开顶部的渐隐遮罩与底部悬浮的输入栏），行头底色闪一下作提示
- 普通信号行去掉前面的状态圆点，事件标签收到与胶囊同一档（16px 高、10px 字，完成 / 失败仍带语义色）；常规信号和工具调用照旧走原来的两种默认行，缺结构化数据的旧条目（没有 `permissionMeta` 的权限请求）也退回通用行

### 思考流式显示、忙碌时可发送

- 推理流式：core 的 `streamLoop` 原来只读 AI SDK 的 `textStream`，推理要等整段流结束 `await reasoningText`、随完整条目一次性出现——实测 GLM-5.3-flash 一轮 14 秒里推理占了 13 秒（1126 个 reasoning 增量全被丢弃），正文 1 秒涌完，界面上就是「思考中…很久，然后思考块和正文一起蹦出来」。现在改读 `fullStream`，reasoning-delta 也推进 `dynamicState.streamingEntries`（`message.reasoning`）；推理增量同时计入空闲看门狗的进度（长思考不再可能撞上 5 分钟的空闲超时），`firstTokenAt` 改记首个输出增量。CLI TUI 的实时区只渲染正文，显示不变
- 桌面思考框在推理阶段逐字显示（`ui/thinking.tsx`）：内容区限高 240px、超出在框内滚动；进行中跟着最新一行走，用户往上翻了就不打扰，结束后归零（下次展开从头看）
- 桌面待处理段（对齐 TUI 的 pending block）：controller 忙碌时 Enter 照常发送——`Sender` 新增 `submitWhileLoading`（Enter 提交，「停止」保留，写了内容时同时显示「发送」，占位文字提示消息会先进待处理区）；消息进 core 的信号队列，以未读 signal 的身份显示在时间线末尾的待处理段——分界线「待处理」（多于一条带计数）、整体置灰，被 controller 消费后移到线上恢复正常。此前未读 signal（含 worker 的）画得和已处理的一模一样。实时的忙碌指示换成 Thinking 组件的跳动圆点（`LoadingDots`，不带文案），排在分界线之上
- 顺带修掉一个既有问题：流式调用被中止时（点「停止」/ ESC），AI SDK 是以一个 `abort` part 正常关闭 `fullStream`，随后 `text` / `usage` 等结果 Promise 以裸的 `AbortError` 拒绝；原来的循环只在「循环内抛错」时识别中止，所以中止后会话里落一条系统错误行「This operation was aborted」。现在循环结束后先判定中止：有意中止 → 干净返回，由调用方记「已中断」；看门狗中止 → 抛「LLM call idle timeout」（此前同样被裸的 AbortError 盖住）。旧写法 `textStream` 在这点上行为相同，属于一直存在的问题
- 测试：core 6 个测试文件里的 `streamText` mock 从 `textStream` 改为 `fullStream`（`__tests__/stream-parts.ts`）；新增「推理增量进流式条目」「长思考不触发空闲超时」，以及按 SDK 真实行为写的两个中止用例（流正常关闭、结果 Promise 拒绝 → 有意中止干净返回 / 看门狗中止报 idle timeout）；「步骤结束重新武装看门狗」的用例原来没传 `onStep`、实际是空转的，补成真的。桌面新增 Sender 排队提交、ChatArea 待处理段、Thinking 限高滚动的测试

### 中断时保留 controller 的输出

原则：用户已经看到的输出不丢；中断本身作为一条事实记进历史；残缺的思考不当作完整结论喂回模型。

- 落盘（`controller-agent/turn-run.ts` 的 `recordUserAbort`）：原来只有「正在输出那一步有非空正文」才落盘成被中断的条目，思考阶段被中断时整条丢掉——推理模型大部分时间在思考，多数中断看起来就是全没了。现在只要有非空正文或非空思考就落盘成 `interrupted` 条目（带上已输出的思考，timing / startedAt / endedAt 照旧）；什么都没输出时仍然只写中断标记。已完成步骤的落盘、uuid 去重、`turnInterruptRecorded` 守卫不变
- 回放（`utils/conversation-to-sdk-messages.ts`）：被中断的条目回放时不带 reasoning（思考模型仍补原来的空格占位，网关要求每条 assistant 消息都带 reasoning_content）；被中断且正文为空的条目不再整条跳过，回放成占位文本 `[GENERATION INTERRUPTED] …`（社区常用的 `[Generation interrupted]`，写法沿用 `[USER INTERRUPT]`）。真实应用里验证过：思考阶段中断后紧接着发下一轮，GLM 网关接受请求并正常回答
- 界面：desktop 与 CLI 本来就按「推理非空画思考块、`interrupted` 带中断标识」渲染，不依赖正文——只有思考的被中断条目显示思考块（desktop 默认折叠）加「已被中断」/ `⏹ interrupted`，中断标记行不变。desktop 思考框默认折叠时补上 `aria-expanded="false"`（原来这个状态下属性整个没渲染）
- 测试：`controller-agent.test.ts` 新增「思考阶段中断保留思考」，正文阶段中断的用例补上「带上已输出的思考」；回放层新增「空正文的被中断条目回放成占位文本、不带 reasoning」「带正文的被中断条目只回放正文」；desktop、CLI 各补「只有思考的被中断条目」的显示用例

### desktop：打包链路收口（Apple Silicon macOS）与应用图标

- 应用图标：从品牌标 `assets/logo/wayang-mark-icon.svg` 生成 `wayang-app-icon.icns`（10 档 16 → 1024）与 1024 母版，留边到 Apple 图标网格（圆角方块占 824/1024），和 Dock 里的邻居等大；生成器是 `scripts/gen-app-icon.mjs`，产物入库，打包不依赖它。dev 的 Dock 图标此前一直是 Electron 的（dev 跑的是 node_modules 里的 `Electron.app`），现在启动时经 `app.dock.setIcon()` 显示带左上角 DEV 缎带的变体 `wayang-app-icon-dev-1024.png`（同一个生成器产出；仅 dev，和打包版同时开着时在 Dock 里分得清。macOS 上 `BrowserWindow` 的 icon 参数本就被忽略）
- 打包配置从 `package.json` 的 `build` 字段迁到 `electron-builder.config.ts`（带注释、tsc 类型检查）；目标锁定 Apple Silicon，只出 `Wayang-<version>-arm64.dmg`
- 签名：ad-hoc（本仓没有 Developer ID 证书）。electron-builder 26 找不到证书会整个跳过签名，而打包会改写 Info.plist；现在显式重签，`codesign --verify --deep --strict` 通过。Gatekeeper 不放行别的机器上下载来的包——对外分发要等证书（Developer ID + 公证）
- 构建入口：`dist` / `dist:dir` 去掉内嵌的 `npm run build`；仓库根新增 `pnpm run desktop:dist` / `desktop:dist:dir`（turbo 自动先构建 cli / core / protocol）；desktop 与 CLI 版本不一致时构建直接失败（发布 tag 以 CLI 版本为准）
- 实机验收（Apple Silicon macOS）：解包 `.app` 在隔离数据目录启动——欢迎页、server 连接、第二实例退出、退出无残留进程均通过；dmg 挂载核验通过（`Applications` 快捷方式、卷图标）。「发消息 → worker 跑 bash → 设置热更」的装包实测待人工验收
- 测试：`packaging.test.ts` 随配置重写（arm64 目标、ad-hoc 形态、icns 10 档、版本守卫、仓库根入口）；新增 dev Dock 图标单测

### desktop：时间线里的 signal 组折叠与思考框行头

- 时间线里连续的「非用户、非正文」行（worker 信号、只有工具调用或只有思考的 controller 步骤）收成一组，默认收起成一行概要：按事件类别计数（处理 N 次权限审批，添加 N 个任务，答复 N 次提问，N 次进度上报，N 个任务完成 / 失败……权限申请与它的回应算一件事）加「历时」。用户消息、有正文的输出、向用户提问的记录、系统错误行留在明面上并把前后切开；少于 2 条不成组。流式中的那一轮与待处理段永远在组外
- 组头与时间线的行头是同一个形式（Activity 图标、概要、箭头在后），展开后组内的行照常平铺、不套卡片不缩进；展开时组头吸顶（贴在 header 下沿渐隐遮罩之下）并带一条分隔线，贴顶后往上铺一条页面底色的阴影盖住会漏出的行；点一下收起。组内的行常驻 DOM，点开的工具卡不因收起而丢；「查看申请 / 查看提问」的跳转遇到收起的组先展开再定位
- 思考框（`ui/thinking.tsx`）行头统一：大脑图标在最前（进行中带进行色），文字，折叠箭头跟在文字后面；hover 与工具行一样是灰底胶囊
- 测试：`signal-groups.test.ts`（分组规则、概要、历时）、`parts/__tests__/signal-group.test.tsx`（组头、切换、贴顶检测、跳转展开）、`chat-area.test.tsx`（组与流式行 / 提问记录 / 错误行的边界）、`thinking.test.tsx`（行头形式）
- 贴顶后的遮盖改为不透明硬边阴影、偏移 24px（带模糊的边缘是半透明的，盖不严）；贴顶检测补上「刚贴顶」那一段：零高的哨兵在滚动容器顶部的内边距带里交集比例恒为 1，观察区加负 rootMargin 收到内容区上沿

### desktop：worker 会话查看（卡片面板 + 侧边页）

- 入口是 header 右上角恒展示的「N Worker 运行中」指示器：hover 出悬浮面板，点击固定、再点收起；没有 worker 时交互照样在（出的是空面板）。指示器右侧内嵌一个图标位、一直占位（宽度不变）：悬浮面板出来时是图钉，固定后换成「收起到顶」的箭头（一直可见，点了收起），其余时候隐形
- 卡片面板两种形态出同一套卡片：悬浮态是一张磨砂半透明的玻璃片（一层 backdrop-filter，不描边不投影），固定态是紧贴对话区右侧、占宽度的一栏；开合带宽度缓动，对话列表跟着平滑变窄，卡片钉在右缘不跳。卡片宽随窗口宽度分档（CSS 变量 + 媒体查询）：大于 1440px 时 260px，1440px 及以下 232px，固定栏的开合宽度读同一个变量（`reveal-column` 的 `widthVar`）。面板内容层的 z-index 压在 header 之上，不吃它下沿的渐隐带。卡片三行单行文字（任务名 / emoji 类型 · 已运行 / 更新时间 + 最新进展），换进展时向上推入；最新进展从进度信号推导（会话里的 + 队列里未读的，按时间取最新）
- 页面改为左右两块：左块 header + 对话区（对话列表 → 卡片面板），右块 worker 会话侧边页通到窗口顶，header 不延伸过去；侧边页的 tab 栏就是它这一块的标题栏（可拖动窗口，且只在展开到位后才是拖动区——Electron 按元素自身矩形算拖动区、不管祖先裁切，收起的内容若留着 drag 区会盖住 header 右端的按钮）。对话区的横向留白（阅读栏与输入卡片）统一成对话区容器上的几个变量维护（`chat-page.scss`），卡片比阅读栏每侧多出 4px；固定面板时右侧留白从 48px 收到 16px，两处一起变
- 侧边页一个 worker 一个 tab：任务详情卡（默认收起）→ worker 的会话（与 controller 会话页同一套行组件，停在底部时自动跟随）→ 底部状态条（运行中可取消任务 / 结束后的横幅）。宽度可拖拽。只读。第三方 worker（claude-code）收尾时写的「任务结果」系统条目，内容是整段结果摘要：渲染成左对齐的一块（一行小标题 + 正文；系统行新增 result 形态），不再塞进给短标记用的居中胶囊
- 数据通路（唯一动后端的地方）：新增只读 RPC `worker_conversation`——worker 在跑读内存里的会话，结束后读落盘的 transcript（按任务的 `workerTranscriptId` 定位），按条目偏移量分页并带回首条 uuid（客户端据此发现整份被压缩后重读）；`RemoteSupervisor.engine.readWorkerConversation` 与 IPC 通道 `wayang:readWorkerConversation`。渲染层 worker 在跑时每秒增量轮询一次
- 进行中指示统一在列表尾部：Thinking 组件自己不再画跳动圆点（只变标题与耗时），controller 列表在「忙且最后一行还没有可见输出」时画，worker 列表在 worker 运行期间画；思考计时改为每 500ms 刷新且对齐秒沿（原来按挂载时刻每秒跳，秒数翻转最多拖后近一秒，像卡住）
- 性能（每帧开销）：整个面板只有玻璃片带 backdrop-filter，卡片各自不带——它很吃 GPU，N 张卡片就是 N 层每帧重算
- 性能（流式期间的时间线）：成对事件索引改为引用稳定（`rows/use-pair-lookups`：只有索引真正读到的内容变了才重建——此前每来一个流式片段就重建一次，而它是每一行的 props，行的 memo 全部失效），时间线按块 memo（`parts/timeline-block`）。实测同一份 400 条的会话、40 次流式更新，每次更新到下一帧的中位数 39.6ms → 16.7ms（150 条时 16.3 → 16.0ms）：此前随会话变长线性变慢，现在恒定一帧
- 性能（worker 一侧）：会话条目按 uuid 缓存显示项（追加新条目时旧行不重渲染）；轮询没带回新内容不再触发渲染；卡片面板藏着时不订阅会话、不渲染卡片
- 用户气泡：长串无断点的英文（路径、commit hash）在任意处断行（`wrap-anywhere`），不再把气泡顶宽；省略号截断挪到文字块上，被截掉的那一行不再从底部留白里露出字头
- worker 会话里的任务说明（controller 对 worker 说的话）左对齐、淡灰底，超过 2 行折叠（折叠时并掉标题后的空行）；第一页读回来之前显示 wayang 标的律动动画
- 测试：`workers/__tests__/`（卡片与推入动画、进度推导、开关状态机、会话轮询、面板、侧边页）、`components/ui/__tests__/reveal-column.test.tsx`（宽度缓动栏）、`chat-page.test.tsx`（整页接线：左右两块、指示器恒展示与内嵌图钉、收起时 DOM 里没有侧边页的 tab 栏）；core 新增 `wayang-server-worker-conversation.test.ts`，`wayang-server.test.ts` 补真实 Supervisor 下的 found=false 断言；IPC 契约与 session-service 转发用例

### 阶段工作流（临时记录）

- desktop 第一版迭代确认还需改 core/cli：先完成一批改造作为阶段成果——① 配置解析上移（终端交互迁 apps/cli、App 层全权装载产出 WayangConfig 对象、protocol 新增 UPDATE_CONFIG 运行时热更新）② rootDir(dataDir) 与 controller-workspace 解耦（StoragePaths + WorkspacePolicy 双轨显式注入）；执行计划见 docs/develop/monorepo-design.md 第 4 节（待评审）。该批改造经 feat/core-app-decouple 分支实施、合回 release/1.0.0 并合入 main 后，发布 1.0.0-alpha.1；feat/desktop-m3 随后 rebase 到新基线推进 desktop 重构。

### 待办

- 桌面端：@wayang-ai/desktop Electron 壳 —— UtilityProcess 宿主、protocol 的 MessagePort transport、GUI PATH 修复、崩溃 resume；electron-builder 安装包分发（不走 npm）
- 1.0.0-alpha.1 发布（alpha.0 从未发布，直接 alpha.1）：PR #98 合入 main 后在 main 打 v1.0.0-alpha.1 tag，release workflow 发布 @wayang-ai/cli@1.0.0-alpha.1 至 dist-tag alpha——不触碰 latest（latest 仍指旧包 wayang-ai@0.9.9，@wayang-ai/cli 的 latest 自 1.0.0 正式版起接续）

## v0.9.9 (2026-11-24)

### 修复

- controller compact 后消息序列无 user 角色、MaaS 网关 400（#95）：compaction 改为「全量摘要 + 保留区」——summarizer 仍压缩全部条目，但摘要不再拼进 system prompt，而是以 user 条目（`[Conversation Summary]` 开头）追加在会话末尾；保留区按 token 预算回退（预算随窗口缩放：max=clamp(窗口×25%, 4k, 16k)、min=max/2，窗口 ≥64k 时才与旧行为 16k/8k 一致，更小的窗口按比例缩小——8k 窗口下 4k 地板已等于窗口一半；累计到 ≥min，或再加一条会超 max 时停，entry 边界优先于预算——只在条目之间停、工具调用与其结果同条目不拆开，没有更大的 turn 对齐边界），近期消息在摘要与保留区各存一份原文；compact 标记以 System 条目（`compactMeta.summaryEntryUuid` 指向摘要条目）插在保留区与摘要之间，转换器只回放新格式标记，旧格式标记（`content` 即摘要）不重复进消息流；保留区覆盖全部条目时跳过本次 compaction；旧会话恢复仍走 system prompt 注入摘要（`compactSummary` 只服务 legacy 恢复），新 compaction 不再写该字段。「无摘要」路径（summarizer 失败降级半截断等）的首条 user 角色由两套并列逻辑保证：worker 重建请求时前置自己的 `seedContent`（压缩续跑说明 + 当前任务），controller 侧由 `ensureUserTurn` 注入，两边以注释约定保持同步。
- compaction 期间 ESC 误判（#95）：`dynamicState.compacting` 在 `performCompaction` 期间置位（finally 复位），状态栏显示 `compacting…`；`resolveEscapeAction` 在 compacting 时返回 `none`（不触发 abort）——compaction 不可取消，避免「按了 ESC 但 compact 仍完成」的界面与实际状态不一致。

### 变更

- 配置协议升级（#88）：provider 只保留连接信息（type / baseURL / apiKey），模型下沉为顶层 `models` 命名条目；controller / worker / workers.<id> 通过 `model` 引用。`SystemContext` 以 `ResolvedModel` 把解析后的模型传给各 agent 与请求参数：`temperature` / `maxOutputTokens` 仅在 `models` 条目 / 内联对象显式声明时随请求发送——`provider/model` 组合串无处声明、一律不发送，models 条目与组合串也不继承 provider 上的这两个废弃值（provider 上仅记录、不进请求，legacy 直连同样如此）；claude-code worker 把模型名传给 SDK，ACP 行记录「配置的模型未使用」后忽略。旧的 provider.modelName / contextWindowTokens 标为废弃但保持向后兼容（作为该 provider 的默认模型；窗口预算仍生效——models 条目未声明窗口时继承 provider 的值），旧配置行为完全不变。文档：configuration.md 新增「models 与 model 引用」章节与旧→新配置迁移表，README / zh-CN 示例迁移到 models + model 引用；另新增一套 parallel-stream W logo（SVG / PNG / banner / favicon）。
- puppet worker 上下文压缩（#90）：worker 接入 ContextManager，按 `contextWindowTokens` 的 60% 阈值在每步之后（下一步请求之前）压缩，压缩不计入 `maxTurns` 步数；token 估算（压缩预算判定共用同一 helper）改为 ASCII 约 4 字符/token、非 ASCII（CJK/全角等）每字符 1 token——原 chars/4 对中文低估约 4 倍，压缩会触发过晚；每步真实 usage 写入 `dynamicState.contextUsage`（与 controller 同结构）；压缩条目带 `compactMeta` 写入 worker conversation.jsonl，`read_worker_conversation` 把它压成一行；摘要失败降级半截断并记日志，同一 run 最多压缩 5 次，超限只截断并 warn；摘要/标记/降级流程抽成 agent 无关的 `context/compaction.ts`，controller 复用同一实现。
- bash 能力表补齐（#86）：新增 23 个命令分类（校验和类 `sha256sum` / `md5sum` / `shasum` / `cksum`、`gh` 的 list / view / auth status 只读子命令、`git` 扩展只读子命令与 list-only 标志、`node` / `python` / `npm` 的纯版本探测、只读 `awk` 脚本等），并拆解 9 类包装器 / 复合形态（字面量赋值前缀、`timeout` / `watch` 启动器、`xargs`、`cd` 链含 `;`、字面量 `for` 循环、命令替换、进程替换等），共 115 条表驱动用例；拆解只给 gate 一个更明确的命令，解析不了仍 ask，破坏性 / 可执行任意代码的形态保持人工确认。
- 新增 worker 工具 inspect_json 与 run_process：inspect_json 以 RFC 6901 JSON Pointer 结构化读取 JSON 字段（默认脱敏 apiKey/token/secret/password/authorization/cookie——read_file 的 redact 与 inspect_json 共用同一敏感键名单，凭据写进 headers 的常规做法也覆盖、默认 4000 字符截断、invalid JSON / 无效 pointer 返回结构化错误；路径校验复用 read_file 同一套，workspace 内不审批、workspace 外 ask；不支持 JSONL）；run_process 以 argv 数组直接 spawn（不经 shell、默认 120s 超时 SIGTERM→3s 后 SIGKILL、stdout/stderr 各自按 maxOutputChars 截断、background 模式写 `.agents/tmp/run-process-<ts>.log` 并立即返回 pid），执行任意代码一律 ask 且 reason 带 argv 原文、不参与审批记忆复用；worker 提示词同步引导：结构化读 JSON 用 inspect_json、常驻/长进程用 run_process 而非 bash 后台命令。

## v0.9.8 (2026-11-20)

### 修复

- ACP worker 收尾契约自相矛盾（#83）：提示词不再禁止输出最终摘要，改为要求回合结束前最后一条消息即交付物（改了什么 / 验证结果 / 遗留），并写明该 worker 没有 done/fail、回合结束即表达完成；end_turn 分支与本回合 trim 后正文 ≥8 字符的有效正文要求对齐，正文不足时归入 agent_ended_unexpectedly 并给出可区分的错误文案「ACP worker ended the turn without a final summary」，不再出现「completed 但 summary 为空」；cancelled 残留规则（按回合隔离、≥8 字符、cancelFact 优先）保持不变。
- controller 提示词对第三方 worker 工具面的描述与实际不符（#84）：ACP 一行改为按真实注入工具面描述（update_progress + ask_controller，无 done/fail，完成由回合结束表达）；claude-code 一行按实际补上「只有 ask_controller」的说明。

## v0.9.7 (2026-11-10)

### 修复

- add_task 的 workspace 参数补边界校验（#77）：realpath 归一后必须在 home 内、命中敏感路径拒绝、软链按真实路径判定、先校验后 mkdir；新增 permission.extraWorkspaceRoots 显式放行并在会话日志审计
- controller 拒绝权限后 ACP worker 不再终止：拒绝以系统提示重投给 agent，仅重投预算耗尽或真取消时终止；agent 正常 end_turn 不再被 denial 覆盖，被拒后的合规收尾不再被判失败（判据：本轮为重投回合且本回合有 trim 后 ≥8 字符的有效正文且非外部取消，三条件同时满足才把残留的 cancelled 判为 completed；重投证据与正文长度按回合隔离，不沿用 run 级累计）
- 修复（安全）：bash 能力判定含未分析内层命令时不再携带 askPaths，避免审批记忆静默复用导致内层危险命令被执行（回归用例：src/services/tools/permission-rules/__tests__/permission-askpaths-reuse.test.ts）

### 变更

- 移除 worker 运行时长限制：删除墙钟判定、RunWallWatchdog、硬编码的 12 轮上限；交互类超时（审批、inquiry、LLM idle、握手）保留
- maxTurns 语义统一：未配置或非法值即不限制（非法值打一条 warn），合法正整数生效；puppet 改为读配置，claude-code 共用同一解析；ACP 不消费该配置
- puppet 步数耗尽不再报 completed，改为失败并注明 Reached step limit
- worker 提示词补收尾契约：完成必须调 done 附结论摘要（改了什么、验证结果、遗留），无法完成必须调 fail 附原因与已完成部分；最终答复且本轮无工具调用时先自检该调哪个，禁止只输出文本静默结束、禁止用 done 掩盖未完成，长任务按可验收步骤 update_progress，减少 puppet 无结论收尾
- 上下文压缩触发阈值从 90% 调整为 60%：上下文用到 60% 即压缩，更早释放上下文

### 重构

- 权限层收敛：八张命令表合并为 command-tables 单一来源；三套传输层（middleware / ACP bridge / claude-code）统一到 PermissionTransport；home 读收窄改为校验入参；复用 isPathWithin；内层命令 fail-closed 并入 unknown 能力

## v0.9.6 (2026-11-10)

### 修复

- bash 权限门由"无路径即放行"改为能力判定（#51）：每条命令按 read / write / inert / exec / network / unknown 分类；工作区内读写放行；无副作用命令（sleep / true / false / : / pwd / whoami / id / date / test / [ / exit / which / command -v / echo / printf，且整段无重定向、无 `$` / 反引号动态构造、无以 `/` 或 `~` 开头的路径参数）按 inert 静默放行，`date` 带 `-s` / `--set`（设置时钟）例外，按 read-only-unverified 升级审批；越界写、解释器与脚本内联、launcher 内层、动态构造（$ 命令位、here-doc/here-string 接 shell、进程替换、source）一律要求审批；新增 matchedRule：exec-capability / network-capability / dynamic-shell / unknown-capability / write-scope，审批记录可直接看出拦截原因。

## v0.9.5 (2026-11-09)

### 修复

- 并发审批响应失效导致 worker 挂起（#69）：`respond_permission` 不再把一切未命中折叠成单一的 false，而是区分 `resolved` / `already-resolved` / `expired` / `worker-closed` / `not-found` 五种结果回给 Controller，worker 不再陷入无解的等待；审批请求 id 改为防碰撞分配并校验重复登记（重复 id 不再静默覆盖待决条目而丢掉首个等待者），worker 重新接线时先结算并清理旧的 resolver 再登记新的。

- opencode 权限闸四处缺口（#62）：注入失败的任务结果透传具体原因（`agent-error` 文案回退链补 `reason`，不再显示「未知错误」）；继承的 `OPENCODE_CONFIG` 由静默告警改为 fail-closed 校验——ruleset 含 ask-all 规则且 `allow` 规则仅限显式只读豁免表（`read`/`grep`/`glob`/`list`，精确匹配、不接受前缀/子串）才放行，否则拒绝启动（无匹配规则即默认拒绝）；门禁文件移入 worker 专属目录（`workers/<workerId>/`），不再与并发 worker 共享、也不再有清理竞态，run 结束统一删除；`permissionMode:'agent'`（优先级高于 `gatePermissions`）会跳过权限闸注入这一行为，在设计文档（04/05 分册、冻结页）、README 与配置指南中补齐说明。

- wayang 自家 MCP 工具白名单漏判真实工具名：deferred-executor 包装层把真实工具名放在 `rawInput.params.toolName`，白名单原先只读外层 `name` 与 `rawInput.toolName`，导致 `update_progress` / `ask_controller` 被当成普通工具走审批。现按 `params.toolName` → `rawInput.toolName` → `name` 顺序解析并规范化，白名单仍是 `update_progress` / `ask_controller` 的精确枚举；解析不出身份、仿冒服务器名或未列出的自家工具一律 fail-closed 转审批。

### 改进

- `/tasks` 与 `/workers` 展示信息补齐（#49，展示层范围）：每行改用短 id（`#尾号`，重号回退全 id）与任务标题（缺失回退描述首行摘要），标题/结果/错误按面板宽度自适应分配列宽，80 列下每任务仍为单行不溢出；新增 `/tasks <id>`（全 id / 前缀 / `#尾号`，歧义时列出候选）按需详情视图：完整描述、错误与结果换行展示并封顶，worker 会话与 transcript id、时间戳、workspace；`/workers` 每行补充 worker 类型、所属任务标题与运行/空闲时长（多阶段 worker 显示上阶段摘要）；斜杠面板从单个 Text 块改为逐行渲染并以 `wrap="truncate"` 兜底；`/cancel` 同样支持 id 引用解析。

### 文档

- worker 通用行为规范并入 prompts（#71）：把 0.9.4 期间 Controller 反复纠正的问题收敛成一份共享的 Work discipline 段落，注入 puppet prompt 与第三方 worker 的 `<Rules>` 块，覆盖改动边界（只改任务范围内文件）、Git 与工作区卫生（不丢弃他人改动、只暂存自己的变更）、取证效率（先定位再读文件、不做全仓扫描、预算与卡住的调用如实上报）、敏感数据脱敏、以证据支撑的验收报告。Controller 侧同步补齐归因规范：任务描述固定写明排除项与工具预算，`respond_permission` 只批准具体操作而不再按类别或「自家工具」整类放行，输出根因前必须有第一手证据，二次复验失败时回到最初假设。

## v0.9.4 (2026-11-09)

### 新增

- ACP worker 注入 `wayang` MCP server，暴露 `update_progress` 与 `ask_controller` 两个工具（仅文本进度、无百分比）；`update_progress` 为进度上报主路径，`session/update` 文本降为降级路径。
- 进度兜底：连续 60s 无 `update_progress` 上报时，自动播报最新一条完整回复（上限 20000 字符）；最终回合的回复只进任务结果，不重复播报。
- agent 不接受 `mcpServers` 时只重试一次并 fail-soft 降级，任务不失败。

### 修复

- ACP 降级进度只播报最后一个消息片段、丢失前面的内容（#64）：改为播报 transcript 最新一条完整回复原文，不重复播报。
- wayang 自身 MCP 工具（`update_progress` / `ask_controller`）此前未命中白名单、落入 fail-closed 审批：改为按精确枚举豁免；仿冒服务器名与未列出的工具仍需审批。

## v0.9.3 (2026-11-07)

### 新增

- 新增通用 ACP worker 类型 `acp`：由 `workers.<id>` 的 `command`（必填）/ `args` / `env` / `permissionMode` / `protocol` / `trustUpdatesAfterCancel` 声明式驱动，无需为每个 ACP CLI 新增子类；就绪判定沿用基类默认（`protocolVersion === 1`），取消后更新默认丢弃（`trustUpdatesAfterCancel` 可改为信任）。
- 类型改名：`codebuddy-acp` → `codebuddy`，`opencode-acp` → `opencode`。旧值仍可用：配置解析出口（`loadConfig`）将其规范化为新值并输出弃用告警，存量配置无需改动。

### 改进

- `BaseAcpWorker` 的 `buildLaunch` / `isReady` / `stopPolicy` 由 abstract 改为带默认实现的可选 override（通用启动透传、`protocolVersion === 1` 就绪检查、中性保守停止策略 5000/2000/取消后不信任），codebuddy / opencode 两个专用类的实测覆写保持不变。

## v0.9.2 (2026-11-06)

### 修复

- ACP worker 区分权限拒绝来源：policy 硬拒绝与审批超时不再统一映射为 `Aborted`，分别报 `Permission denied by policy: <tool>` 与 `Permission request timed out: <tool>`；真取消与 abort 清理路径保持不变（#56）。
- ACP 回合循环重构：按「我们是否发过 session/cancel」而不是 agent 返回的 stopReason 归因回合结束，新增 `our_timeout` 类别区分协议超时与用户取消；policy / timeout 拒绝不再一次即终止，改为把脱敏后的拒绝原因以 `[SYSTEM NOTICE]` 注入下一轮 prompt 继续执行（同一 key 最多 1 次、每次 run 最多 3 次）；新增六个护栏：单 run 最多 12 回合、连续 2 个拒绝回合熔断、连续 2 回合无进展终止、墙钟 30 分钟上限、拒绝补发配额、同 key 配额。用户主动拒绝与 `permissionMode=agent` 的协议级拒绝不注入、不补发（#56）。
- claude-code worker 接入任务级审批记忆与 grant：`canUseTool` 消费与 puppet 相同的 `reusableGrantKeys`，同一任务内同一 key 不再重复询问，任务结束统一失效（#58）。

### 改进

- `/tasks` 每行补充 worker 类型、耗时与结果/错误摘要，失败任务显示 error 摘要；`list_tasks` 对 `result` / `error` 统一按工具输出上限（默认 20000 字符）截断并标注省略（#49）。
- bash 判定兜底：`xargs`、`find -exec/-execdir/-ok`、`eval`、`cd <dir> && ...`、脚本文件（`bash script.sh`）、复合关键字（`for/do/then` 等）这些含内层命令但未递归解析的形态，由 `allow(no-path)` 升级为 `ask`，reason 指明形态；只读命令与带显式路径的普通命令行为不变（#51）；同一 issue 的行为细化：开头仅以 `&&` 相连的单段字面量 `cd <dir>` 链不再一律 ask，而是以 workspace 为基准 cwd 用逐段推进的局部游标做绝对化与规范化（realpath 最深已存在祖先 + 补齐不存在尾部），再按敏感清单与边界判定放行，越界或命中敏感仍 ask 并在 reason 中指明 cd 目标与解析出的绝对路径，变量 cd（`cd $X`）、子 shell（`(cd …)`）、`cd -`、pushd/popd 与 `;` 相连形态维持 ask。注：0.8.4 曾冻结该范围，本版恢复。

## v0.9.1 (2026-11-05)

### 文档

- README 增加 ACP worker 接入说明：codebuddy / opencode 的安装前置、workers 配置示例、默认启动命令与覆盖方式、权限闸（含 opencode 默认注入 ask-all 的 OPENCODE_CONFIG 与 `protocol.gatePermissions` 开关）、能力与限制、设计文档索引（#59）。
- 修正 v0.9.0 段落中日志轮转的表述，与实现一致（单文件 10MB 上限、保留 3 份历史）（#60）。

## v0.9.0 (2026-11-05)

### ACP worker 适配层（Refs #25）

- 新增协议层 `src/services/acp/`：自实现 ndjson 分帧与 JSON-RPC（零新增依赖）、超时矩阵、错误分类、取消时序（session/cancel → 宽限 → SIGTERM → SIGKILL）、pending 请求收敛。
- 新增 worker 层 `src/services/agents/acp/`：BaseAcpWorker 骨架 + codebuddy-acp / opencode-acp 两个 provider 薄类；事件映射按 toolCallId 合并，兼容 codebuddy 的「空首事件三段式」与 opencode 的「首事件即全量」；回合内 transcript 写入与信号通道复用既有实现。
- 权限：ACP request_permission 接入既有 decideToolAccess 与任务级审批记忆；optionId 按 kind 选择（不依赖顺序与字面值），未知形态 fail-closed；审计新增 allowed / granted-by-memory 决策与 transport/provider 字段。
- 接线：`WORKER_TYPES` 增加两种类型；WorkerConfig 支持 command/args/env/protocol/permissionMode；引擎 worker 分发与接线改用能力探测替代 instanceof；controller prompt 标注 `[acp:<provider>]`；provider 默认 emoji。
- 实测：codebuddy 2.180.0 与 opencode 2.2.5 的 initialize / session/new / prompt / cancel 全链路跑通（耗时基线见设计文档 07 分册）。
- opencode 权限闸：其默认权限为全放行，不注入配置时 bash 与文件写完全不经 wayang 审批。本版在 opencode provider 默认注入 ask-all 的 `OPENCODE_CONFIG`；可用 `protocol.gatePermissions=false` 关闭（会告警），父进程已有 `OPENCODE_CONFIG` 时不覆盖（会告警），闸文件写入失败则直接失败，绝不无闸启动。
- 拒绝语义：agent 被拒后以 stopReason cancelled 收尾，本版按「本回合拒绝次数」区分——拒绝映射为 `failed("Permission denied by user: <tool>")`，真取消仍为 `Aborted`。
- 真机验收测试为 opt-in（`ACP_REAL_CODEBUDDY=1` / `ACP_REAL_OPENCODE=1`），另含受控 PATH 的 opencode CLI 缺失 fail-fast 用例（默认常跑）。

### 大文件拆分（Refs #50）

- 拆分 7 个超过 500 行的源文件（permission-rules 1832 / task-execute-engine 1488 / claude-code-worker 1186 / controller-agent 924 / shell-lexer 606 / worker-transcript 573 / input-area 530），纯搬移并保留原路径门面；src 下已无 >500 行源文件。

### 日志与缓冲（Fixes #52, #53）

- DEBUG 级 LLM 调用日志默认只记元数据（model / 消息数 / token 估算）；全量 prompt 需 `WAYANG_LOG_PROMPTS=1` 且强制脱敏，单条日志从约 286KB 降到百字节量级。
- 日志按大小轮转（单文件 10MB 上限，保留 3 份历史），总量有界；resume 不读日志，行为不变。
- 工具结果写入 transcript 增加统一上限（`WAYANG_TOOL_OUTPUT_MAX_CHARS`，默认 20000，保留头尾并标注省略）。

### 修复

- `resolveAcpTimeouts` 不再把 protocol 中的非超时键（capabilities、gatePermissions）当作超时值校验；此前用户一旦配置 `protocol.capabilities` 该 worker 必然启动失败。

### 文档

- ACP 设计文档改为 v3：索引页 + `docs/design/acp/` 分册（协议、骨架、providers、权限、配置、测试、就绪）+ 冻结页「实测勘误」；codex 不在本版范围。

### 已知限制

- 权限策略硬拒绝（`sensitiveMode: 'deny'`）与权限超时引发的 cancelled 仍映射为 Aborted（Refs #56）。
- 冻结页原规划的 fake-acp-agent e2e 夹具未交付，暂以 worker 层 fake + 协议层真子进程 + 真机 opt-in 测试替代。
- claude-code worker 的 `setSignalContext` 尚不接收 grants/approvalMemory，任务级审批记忆对 claude-code 不生效。

## v0.8.4 (2026-11-05)

### 路径语义与 CLI

- `~` 展开与读策略边界拆分（#47）：`~` / `$HOME` 的展开结果恒与 shell 一致（锚定进程 `$HOME`），权限边界（敏感列表与 read-within-home 的锚点）是另一个概念——生产环境二者同为用户主目录，但策略锚点可注入（测试），展开绝不跟随它。此前二者共用「策略 homeDir」展开，当锚点偏离进程 `$HOME` 时，`read_file('~/x')` 打开的文件与 `cat ~/x` 不同，权限门裁决的也是另一条路径。
- 删除「从 sessionDir 反推用户主目录」的逻辑（#47）：engine、controller agent 与 Claude Code worker 三处均改为直接取进程 `$HOME`。此前 `--home-dir` 指向自定义目录时，反推出的「用户主目录」等于该目录，读边界与敏感列表全部锚在错误的位置。
- 统一 `~` 展开器：read_file / write_file / edit_file / search_files / search_content / add_task 的 workspace 声明全部走同一个 `expandHome`（锚定进程 `$HOME`），`$HOME` / `${HOME}` 前缀同样展开，`~user` 仍不展开（无法安全解析，门按 `home-other-user` 询问）。bash 侧 `$HOME` 替换与候选展开同样改锚进程 `$HOME`，`cat ~/x` 与 `cat $HOME/x` 在裁决上等价。
- CLI：`--home-dir` 更名 `--wayang-root`（默认 `~`，即 `$HOME`），语义不变——它是 wayang 运行时状态的根目录（数据在 `<root>/.wayang`，配置在 `<root>/.wayang.config.json`），从来不是操作系统用户主目录。`--home-dir` 保留为弃用别名，使用时警告一次；两者同时给出时 `--wayang-root` 优先。
- 全局技能目录跟随 wayang 数据目录（`<wayang-root>/.wayang/skills`，默认 `~/.wayang/skills`），不再硬编码进程主目录。
- Claude Code worker 自动放行 wayang 自家 MCP server 的工具（`mcp__wayang__*`，如 ask_controller）：它们是面向 controller 的工具而非文件 IO，若被「未识别工具」分支拦下，需要 controller 审批才能调用的 ask_controller 会死锁。其它 server 的 MCP 工具（`mcp__other__*`）仍按未识别工具询问。

### 权限

- bash 只读命令分类（#47）：引入显式只读命令表，段首命令命中即判 read，命令替换内部与顶层共用同一张表。判定前剥离 sudo / env / nohup / time / nice / ionice / command / exec / builtin 等前缀与前导变量赋值；git 只放行 status、log、diff、show、rev-parse、ls-files、blame、grep、describe、shortlog 与 branch -a / remote -v。写动词、写 flag、真实重定向仍优先判写；不在表内一律 unknown。这里的 fail-closed 是**方向口径**上的，不产生审批：unknown 只表示「方向未知」——它不吃 read-within-home、敏感命中仍按读判，本身既不是 ask 也不是 deny；没有任何路径候选的命令（`ls -la`、`npm test`、`git status`）照旧默认 `allow`（`matchedRule: 'no-path'`）。唯一会因此升级成 ask 的是「命中只读表、但该表声明的延迟条件无法验证」（`sed -f`、脚本里可执行或可写），记 `read-only-unverified`。
- 危险命令 tier 与路径判定口径统一：危险关键词（rm / sudo / chmod / chown / mkfs / dd / shutdown / reboot / kill -9）改为在「命令位置」判定，不再用行首正则。此前 `rm -rf x` 走 `ask(dangerous-bash)`，而 `nohup rm -rf x` / `nice rm -rf x` / `env FOO=1 rm -rf x` 因为正则不认 wrapper 前缀落到 `allow(no-path)`——现在两条路径读同一个命令词，`sudo rm -rf x` 仍 `ask`。
- `bash -c` / `sh -c` 内层命令递归判定：识别 bash / sh / dash / zsh 的 `-c`（含 `-lc` / `-ic` 组合与 `--command`），取脚本文本递归走同一套规则，结果按更严格者合并（deny > ask > allow）并保留内层命中条目与方向：`bash -c "cat ~/.ssh/id_rsa"` → `ask(sensitive-list)`、`bash -c "rm -rf /"` → `ask(dangerous-bash)`、`bash -c "cat /etc/hostname"` → `ask(outside-all)`、`bash -c "ls -la"` → `allow`。深度上限与命令替换共用（5 层），超限、引号不闭合、脚本由变量或命令替换拼成一律 ask；`bash script.sh`（无 `-c`）行为不变。剩余绕过面（xargs / find -exec / eval / cd 跟踪）见 #51。
- 审批 description 显示真实解析路径：`~` / `$HOME` 与权限门使用同一个 `expandHome`，并优先复用门已确认的 `resolvedPath`。此前 `read_file ~/.wayang.config.json` 在审批与 TUI 里显示成 `<workspace>/~/.wayang.config.json`；`~user` 无法解析时保留原文并标注。
- allow 决策写审计：审计枚举新增 `allowed`，在 allow 快路径执行前落一条记录（matchedRule / access / resolvedPath / operation / taskId / workerId / toolName / ts）。不记命令原文，与既有立场一致：决策可观测，内容不可观测。
- 收紧 sed 的只读准入：脚本按白名单校验，`e` / `w` / `W` / `r` / `R` 命令与 `s///e` 等 flag 一律不判只读，`-f script.sed` 因无法在判定期确认同样不判只读。
- 敏感写改为审批：敏感命中不再是「不可审批」，而是「不可静默」——敏感列表仍压过所有 allow 规则，命中只可能是 ask 或 deny。默认 `sensitiveMode: 'ask'` 时读写都走审批（请求带命中条目、来源、路径与方向），`sensitiveMode: 'deny'` 时读写都直接拒。`matchedRule` 统一为 `sensitive-list`，方向由审计的 `access` 字段承载，旧的 `sensitive-list-write` 移除。
- 任务级审批记忆（#46）：同一任务内，同一路径的读方向批准一次后不再重复询问；key 为「方向 + 规范化路径」，文件工具与 bash 共享；敏感命中、写方向、deny 结果永不记忆；任务进入 completed / failed / cancelled 即清除，不跨任务、不跨 session、不持久化。新增 `permission.approvalMemory: 'task' | 'off'`（默认 `task`）。审计新增 `granted-by-memory` 决策与 `grantId` 字段。

### 说明

- 本版尚未发布到 npm；发布由 `v0.8.4` tag 触发。
- 权限改造在 0.8.x 收口，后续版本不再扩展该范围。

## v0.8.3 (2026-11-04)

### 权限

- `~/.wayang` 与 `~/.wayang.config.json` 移出敏感列表：它们属于 wayang 自身的运行时数据（会话、审计、worker 临时文件）与配置，不再按敏感条目判定。第三方凭据（`.ssh`、`.aws`、`.npmrc`、`.docker/config.json` 等）保持敏感，读仍审批、写仍硬拒。`SENSITIVE_FILENAMES` 表随之删除。

### 工作区

- 新增通用工作区 `~/.wayang/workspace`：不关联代码库、或用户未指定目录的任务（调研、资料整理、起草文档）在它下面执行，首次使用时自动创建。
- `add_task` 的 workspace 支持 `~` / `$HOME` 展开，声明的绝对路径不存在时自动创建；无法解析或创建时任务不创建，不再静默回落到默认工作区。
- worker 与 controller 的提示词统一临时文件约定：中间产物放任务 workspace 内的 `.agents/tmp/`，不用 `/tmp`、不写用户主目录或仓库根；controller 派发任务时在描述里交代这一点。

### 文档

- AGENTS.md 增加临时文件约定小节；权限设计文档同步 0.8.3 的放行范围。

### 说明

- 本版尚未发布到 npm；发布由 `v0.8.3` tag 触发。

## v0.8.2 (2026-11-04)

### 构建与发布

- 新增 GitHub Actions 发布流水线（.github/workflows/release.yml）：推送 v* tag 时自动执行 lint、全量测试与构建，校验 tag 与 package.json 版本一致、目标版本尚未发布，再以 npm Trusted Publishing（OIDC）发布，无需长期 token，自动生成 provenance。手动 dispatch 默认 dry-run。
- 本版本无功能变更，仅用于打通自动发布链路。

## v0.8.1 (2026-11-04)

### Features

- **敏感列表命中改为审批并留审计（#24、#35 的一部分）**：denylist 更名为 sensitiveList；读方向的命中不再直接拒绝，转为 controller 审批（请求里带命中条目、命中来源 segment/filename/pair/home-default/config-dir、规则与读写方向，批准后可读原文，拒绝不泄露内容）；写方向仍硬拒且不可被 allowedDirs / task allowedDirs / workspace 覆盖。批准、拒绝、硬拒三种情况都写结构化审计（pino，字段限定为路径、命中条目、taskId、workerId、时间、读写方向、决策、来源，不含文件内容）。新增 permission.sensitiveDirs；旧的 permission.deniedDirs 保留为 deprecated 别名（与 sensitiveDirs 合并去重，首次使用打一次 warn）；新增 permission.sensitiveMode: ask | deny，默认 ask，可用于回到旧行为。
- **bash 丢弃型重定向与只读命令替换豁免（#24）**：新增最小 shell 词法器（不认识构造一律视为无法解析）。输出重定向目标为 /dev/null、/dev/stdout、/dev/stderr 及 fd 复制（2>&1、&>）不再触发审批；真实文件重定向仍按写判定。$(...) 与反引号内为只读白名单命令（cat/ls/grep/head/tail/wc/stat/file/which/command/readlink/echo/printf/date/pwd）时递归判定其路径，嵌套上限 5 层；无法解析一律转审批。
- **TUI 展示任务 workspace 与 /projects（#36）**：/tasks 仅对非默认 workspace 的任务追加 slug 标记，默认任务输出不变；controller 对话流中 add_task 行显示该任务声明的工作区 slug（默认工作区不显示，未知 slug 回退目录名）；新增 /projects 列出本 session 使用过的工作区（slug 与绝对路径一一对应，默认工作区标 *，无数据输出 No projects，长路径按显示宽度中间省略）。
- **controller 启动时加载 AGENTS.md（#38）**：home 目录的 AGENTS.md 作为基线、启动目录的作为补充（冲突以工作目录为准，提示中明确说明），启动时计算一次注入 controller 系统提示；同文件按 realpath 去重，缺失静默跳过，总量上限 32KB 按 UTF-8 字节截断并在字符边界切分、末尾标注。worker 侧按任务 workspace 加载规则的行为不变。

### Fixes

- **/tasks 不再渲染完整任务描述（#39）**：描述按显示宽度截断为单行（80 列上限，CJK/emoji 双宽），列表设 20 条预算且优先保留 pending/running，超出时提示真实总数与未显示的历史条数。修复任务描述很长时 /tasks 导致 TUI 卡死。
- **直接启动时恢复最后活跃的 session（#40）**：默认自动恢复改为按最近活动时间选取（conversation.jsonl 最新条目时间与 meta.lastActiveAt 取较大者，缺失回退 createdAt，再缺失回退索引快照），时间相同按 sessionId 字节序降序做确定性 tie-break。显式 --resume <id> 与交互选择器语义不变。

### Breaking

- **sensitiveList 的读命中由硬拒改为审批**：原先命中即拒绝、无审批通道；现在读方向会向 controller 发起审批，批准后可读原文（密钥等内容可能进入模型上下文，这是有意的取舍）。写方向仍是硬拒。
- **permission.deniedDirs 标记为 deprecated**：仍然生效（与 sensitiveDirs 合并），但首次使用会打印一次迁移提示；后续版本将移除。

### 未纳入本版本

- #24 的后续项：bash 只读命令分类、审批记忆/任务级授权、审批可观测性统计，留待后续版本（设计见 docs/design/permission-policy-0.8.1.md）。

### 验证

- lint（tsc --noEmit + eslint）通过；全量测试 102 文件 / 1685 用例通过；build 成功（dist/cli.js 约 542 KB）。

## v0.8.0 (未发布)

### Features

**任务级 workspace 作用域（#14）** — The workspace is demoted from a process-level argument to a per-task scope, so one resident controller can dispatch workers into several projects. `add_task` accepts an optional `workspace` path (omitted → the current directory); the value is canonicalized and stamped on the task together with its registry slug — a handle assigned once and never reused — so a task really runs where it says it does: worker creation, the puppet tool cwd, the permission boundary, the project-rules lookup and the prompt's `WorkspaceDir` all come from `task.workspace.path` rather than the process workspace, and legacy tasks without a stamp still fall back to it. Workspace identity is also persisted on the session meta, the worker runtime state and the turn envelope. A session accumulates every workspace it dispatches work into (idempotent by canonical path) and is matched — by restore, the interactive session picker and `--resume` — against ANY of them, while legacy single-valued `meta.workspace` and unstamped tasks keep reading as before and are backfilled in memory only. The CLI picker shows each session's workspace handle (one slug, or "first + N" for several), the TUI's status bar tags each worker row with its task's workspace slug (dropped first when the line is short) and the session banner summarizes the same list

**worker 身份补齐与启动信号（#30）** — Every worker signal header now identifies the worker: `[WORKER PROGRESS SIGNAL: TYPE task=<id> worker=<id>]` carries the task and worker segments whenever known (previously only the task id survived rendering, so progress/completed/failed/task_cancelled were anonymous to the controller), and the worker id no longer appears in three different body templates. Two new lifecycle signals make the dispatch states distinguishable: `TASK_QUEUED` (all concurrency slots busy — the task waits, exactly once per task) and `WORKER STARTED` (a worker actually spawned or an idle multi-stage worker was reused, marked `reused`); spawn failures keep the existing FAILED signal. `add_task` returns the started worker's id in its result (or says the task is queued), and `list_tasks` shows each task's worker id, with an explicit "none" while queued. The controller prompt now documents that header format — including the `worker=` segment and its absence while a task is queued — and the queued / started / failed lifecycle

**三层路径允许 + denylist（权限模型）** — Path access is decided by one shared, side-effect-free policy instead of per-tool regexes. Allows come in three tiers — the user's config (`allowedDirs` / `autoAllowRoots` / `deniedDirs`), the task's own `allowedDirs` (declared at `add_task` time, validated against the home boundary and the denylist, stored normalized and deduped, never inherited by another task) and a single approval for everything else — and the built-in denylist outranks all of them. The denylist gained a rule that does not depend on the injected home anchor: sensitive path segments (`.ssh` / `.gnupg` / `.aws` / `.azure` / `.gcloud` / `.kube` / `.netrc` / `.git-credentials` / `.npmrc` / `.pypirc` / `.wayang`, plus `.wayang.config.json` and `.docker/config.json`) are matched as whole segments against every absolute path and denied outright, with no approval prompt, so a credential directory under another root or behind a symlink can no longer fall through to "ask". Paths are canonicalized to their deepest existing ancestor before judging, which closes the symlinked-ancestor bypass, and targets that cannot be determined statically (`~user`, command substitution, output redirection) escalate to approval instead of being allowed silently. Workers are auto-allowed only inside their task workspace, the task's `allowedDirs` and the configured roots — reading the rest of home still asks, because the denylist only covers credentials and tool config, not `.env` files or other projects' sources — and writes are never justified by "inside home" alone. The controller's own `search_files` is read-only and bounded by home (`ask` becomes a hard refusal, since the controller has no approval channel), and the claude-code worker's `canUseTool` routes through the same policy, closing the gap where its regex-only gate let denylisted paths through

**会话独占锁（同一 session 只允许一个实例）** — Two wayang processes resuming the same session used to append to the same `conversation.jsonl` concurrently and interleave unrelated turns. Each session directory now carries an atomic `.owner.json` (`pid` / `hostname` / `startedAt` / `heartbeatAt` / `token`) that the owning process refreshes every 20s and deletes on shutdown; a second process is refused with an explicit error naming the holder's pid and start time, and the client prints next steps (`--resume` to pick another session, `--new` to start a new one) instead of "server exited". A lock whose heartbeat expired (60s) or whose pid is gone is treated as a zombie and taken over, so SIGKILL/crash needs no manual cleanup. Sessions remain independent: different sessions still run in parallel — there is no global single-instance restriction

**add_task 附带目标 workspace 的规则摘要** — The controller's system prompt is built once and shared by every task, so a project's rules file could never live in it — with several workspaces that would leak one project's conventions into another project's work. The rules now travel with the dispatch: `add_task` appends a summary of the TARGET workspace's rules file to its own result, read fresh on every call (nothing cached) and looked up shallowly in that directory only, AGENTS.md before CLAUDE.md. The summary is capped at 40 lines / 2000 characters and its header names the source file, so it is always clear which project's rules were summarized. The read goes through the same permission policy: a file that exists but is denied or unapproved is reported as "unavailable" instead of being silently treated as missing

### Fixes

**窄终端状态栏按显示列排版** — Worker rows in the status bar were fitted by string length, so a double-width (CJK / fullwidth / emoji) task title counted as half its real width and a long row overflowed the terminal, pushing the elapsed time onto a second line. Row fitting now measures display columns (CJK = 2, combining marks = 0), the per-row label is capped by columns rather than code units, and under pressure the workspace slug is dropped first, then the label truncated, while the status and elapsed suffix is always preserved

### Breaking

**`--fresh` 改名为 `--new`** — `-n` and the behavior are unchanged; `--fresh` still parses and means the same thing, but it is no longer advertised in the help text's Options block (a "Deprecated" footer lists it instead). A duplicate `--new` in any spelling (`--new`, `--fresh`, `-n`, also inside a short group) is rejected

**权限命中 denylist 直接拒绝，不再弹审批** — A denylisted path used to reach the controller as an approval request; it is now refused outright, for workers and for the controller's `search_files`. Refusal messages name only the path the caller supplied — never which denylist entry matched, nor where a symlink points — so a refusal discloses nothing new. The claude-code worker's permission verdicts now come from the same policy as the puppet worker's, so its previously silent allowances for denylisted paths are gone

**跨 workspace 复用 idle worker 被拒绝** — A worker's workspace, cwd, permission boundary and the relative-path assumptions in its accumulated context are fixed at construction, so `add_task(assignToWorker=…)` into a different workspace now fails with an explicit "create a new worker instead" message rather than silently re-pointing the run at another directory. Multi-stage reuse within the same workspace is unaffected

**`--resume` 的失败条件变严格** — Resuming a session whose startup directory has since been moved or deleted now fails fast with a message (instead of adopting a nonexistent workspace and failing opaquely on the first restore dispatch), and resuming a session owned by another live process fails with the holder's pid and start time. Both cases print the next steps (`--resume` for another session, `--new` for a fresh one)

## v0.7.2 (2026-11-03)

### Fixes

**Ctrl+C 只退出，不再中止回合** — Ctrl+C now has a single meaning: quit. Previously, while a turn was running, every press aborted the turn and returned early without arming the quit window, so two presses could never exit (and with back-to-back turns the controller could stay busy indefinitely). Every press now arms the same 1s double-press window regardless of state: the first press shows the notice, the second within one second shuts down and exits. Aborting a turn is ESC's job alone. BREAKING: this changes behavior for anyone relying on Ctrl+C to abort a turn — use ESC instead

**注释与快捷键目录同步** — The Ctrl+C comment in render.ts, its render test, the controller-agent abort comments and the /shortcut catalog all still described the old busy→abort semantics. They now match the quit-only behavior: Esc is listed as the abort key and Ctrl+C is a single quit-only row in the session category

**LLM 失败不再只显示泛化错误** — When the provider rejected a request (e.g. gateway 403 "模型已下线"), the AI SDK swallowed the real error and the UI only showed the generic "No output generated. Check the stream for errors.", with the cause buried in wayang.log. The streaming loop now records the last provider error delivered via onError and, when the final awaits reject with the SDK's NoOutputGeneratedError, re-throws the recorded provider error instead (the generic one kept as its cause). Controller error entries in the TUI now show the formatted cause (e.g. `LLM API error: [403] 当前应用组 5203, 模型 … 已下线，请切换模型使用`) plus a `详情: <sessionDir>/wayang.log` pointer for full details; worker failed signals get the same treatment

## v0.7.1 (2026-11-03)

### Features

**CLI 短参数与严格参数校验** — Adds -v/--version and -h/--help (-r/--resume was already short). BREAKING: -v previously meant --verbose and now prints the version and exits; --verbose is long-only. Unknown options, missing values, boolean flags given a value, case variants and --no- forms now fail fast — error to stderr, help printed, exit code 1 — instead of being silently ignored

**输入框手动换行** — Ctrl+J and Alt+Enter insert a newline instead of sending, while Enter still sends. Terminals speaking the kitty keyboard protocol additionally deliver Ctrl+Enter as a newline. Newlines join the existing snapshot undo history like any typed character

**/shortcut 命令** — Lists every available key binding grouped by input editing, app and session, rendered from a single catalog shared with the implementation so the help text cannot drift from the real bindings

### Fixes

**ESC 中止 controller 回合** — ESC in the input area aborts the controller's current turn. The draft is preserved in every case; an active selection or an open suggestion panel consumes ESC first. Partial output is kept as one truncated message followed by an explicit interrupt marker, replayed to the model as [USER INTERRUPT]; a zero-output abort records only the marker

**工具执行期间中止不再丢失派发记录** — Aborting while the controller was running a tool dropped the finished step together with its tool calls and results, so a dispatched task vanished from the conversation and the interrupted turn was reported as cancelled. Steps completing before the interrupt record lands are now persisted, keeping task ids linkable

**Ctrl+C 归还应用层** — Ink's default exitOnCtrlC consumed Ctrl+C before the app saw it, so a single press quit regardless of state. Ctrl+C is now owned by the app: while a turn is running it aborts that turn; when idle the first press shows a "Press Ctrl+C again to quit" notice and a second press within one second exits

**get_worker_status 活动字段恒为空** — The tool resolved the transcript by the engine worker id (w-…), while transcripts live under the worker's own id (agent-… / cw-…), so every activity field came back null. It now resolves through memory, the persisted transcript id and id candidates, and exposes activitySource so "no activity" is distinguishable from "this worker type reports none"（Closes #28）

**TUI 活动 worker 条目** — A finished worker could linger on screen with a truncated task id and an ever-growing timer. Rows now prefer the task title with a documented fallback chain, disambiguate colliding labels, mark idle entries and count them from idleSince, and render elapsed time as 42s / 1m41s / 1h05m

**状态栏上下文占用去掉 ctx 前缀** — The context usage segment keeps the token counts and the percentage (e.g. `227.9k/1M (23%)`) and only drops the "ctx" label

### Refactoring

**eslint 存量告警清零** — 466 warnings (452 no-explicit-any, 14 no-unused-vars) reduced to zero. Implementation files received real types or per-line disables with reasons; test files get scoped overrides for the two type-loose rules only, with correctness rules still enforced

## v0.7.0 (2026-11-02)

### Features

**Controller 能读 worker 对话、能判断 worker 是不是卡住了** — Two new tools (issue #16): `read_worker_conversation` returns a worker's transcript — the live in-memory conversation while the engine still tracks it, the on-disk `conversation.jsonl` once it has ended or been cancelled, so finished and cancelled workers stay inspectable; `get_worker_status` reports `runningForMs`, `lastActivityAt` (+ how long ago), `currentTool`, `streamEnded`, `resultReceived` and `idleSince`, which makes a "finished but never released" worker visible instead of just silent. `chat_worker` now also says outright that `queued` is not delivery

**心跳与进度信号带上活动时间和当前工具** — `progress` and `heartbeat` signals now carry `lastActivityAt` and `currentTool`, so routine controller check-ins can tell a worker that is working from one that has gone quiet

**get_task_detail 分页与截断标注** — Task detail reads take `limit` (default 10 entries, counted back from the newest), `offset`, `maxChars` (per-entry cap, default 200) and `full=true`; truncation is always marked explicitly, the output is ordered oldest→newest, type filtering happens before pagination, and the meta line reports what was actually returned

**Puppet worker 注入 AGENTS.md 项目规则** — Rules from the project's rules file now reach the worker's system prompt: `findProjectRules()` walks up from the task workspace for at most 5 levels (never crossing a git root), checks `AGENTS.md` before `CLAUDE.md` in each directory, and injects the first non-empty hit as a `Project rules (<name>)` section with its source path, truncated at 8000 characters; no rules file means no section. Only puppet workers inject — Claude Code runs in isolated mode and never auto-loads `CLAUDE.md`, so nothing is duplicated

**inquire 增加「其他（自行输入）」** — Select-type questions auto-append a trailing `其他（自行输入）` choice (`allowOther`, default true) so a preset list is never a dead end; picking it swaps the list for free-form text input and the answer comes back prefixed with `[Other] ` so custom input stays distinguishable. `allowOther=false` keeps the list strict

**claude-code worker 记录工具调用与结果** — Tool activity is no longer dropped from worker conversations: `tool_use` blocks become `toolCalls` (id, name, arguments, status, timestamps) and `tool_result` blocks land as `toolResults` on the same entry (matched by id, error flags kept), buffered until the results arrive so text, calls and results land atomically; results are truncated at 2000 chars and arguments at 8000 with an explicit `... [truncated, N chars]` marker, and calls still unanswered at stream end are marked `cancelled`

**Controller 工作准则** — The controller prompt now spells out how to split tasks, separate design from implementation, run work in parallel safely, tell a busy worker from a stuck one, and verify changes before calling them done

**输入框完整编辑能力** — The input box now supports selection (Shift+arrows with reverse-video highlight), readline-style keys (Ctrl-A select all, Ctrl-E line end, Ctrl-K/U/W kill, Ctrl+←/→ and Alt+B/F word motion) and snapshot-based undo/redo (Ctrl-Z / Ctrl-Y, quick typing folds into one step). Multi-line paste, CJK width and surrogate pairs keep the existing rendering guarantees

### Fixes

**运行中读不到 worker 对话（engine id 与落盘 id 命名空间不一致）** — The transcript tools built disk paths from the engine's `w-…` id while `WorkerState` writes `conversation.jsonl` under the worker instance's own id (`agent-…` / `cw-…`), so the files were never found — not a persistence problem (entries are appended in real time) but an id mismatch. Reads are now layered (memory while tracked, disk after end, `meta.source` says which), tasks persist `workerTranscriptId` so finished workers stay locatable, the three failure modes (unknown worker / known but not locatable / empty transcript) are reported separately, a torn last JSON line is kept with complete entries plus an explicit `incompleteTail` note, and disk reads are tail-bounded (2 MB hard cap) instead of loading a whole 5000-entry transcript

**输入框多行粘贴渲染错乱（Closes #22）** — Terminals send pasted newlines as CR and Ink positions sibling text nodes per node, so a paste inserted literal `\r`, a mid-paste cursor scrambled the rows and long lines lost characters. Pasted newlines are now normalized to LF, the input renders one row per visual line pre-wrapped by display width (`stringWidth`, so CJK counts as two columns), the cursor block keeps its own row and the cursor/backspace step by code point so emoji are not split

**TUI 不再把无投递信息的消息标成「已送达」** — The chat_worker result row used to fall back to 已送达 whenever the delivery timing was unknown; it now shows 已排队 / 已送达 / 已发送 according to what the result actually says

## v0.6.3 (2026-11-02)

### Features

**心跳默认间隔 30s → 60s** — The controller's idle heartbeat now defaults to 60s instead of 30s (`heartbeatIntervalMs`), so quiet runs while workers are running get fewer routine check-ins

### Fixes

**修复：claude-code 消息打断投递致死（回归）** — The v0.6 interrupt delivery above was wrong: `interrupt()` during an in-flight tool call aborts the turn with an orphaned tool_use and the CLI kills the session with `error_during_execution` (`[ede_diagnostic] result_type=user last_content_type=n/a stop_reason=tool_use`) — the same failure the permission PoC observed, mis-scoped to the permission window. Controller messages are now delivered ONLY at safe turn boundaries: they are handed to the SDK when it pulls the next prompt and the CLI queues them for the next turn (never mid-tool_use; `interruptOnMessage` removed). `run()` no longer stops at the first result, so a delivered message's follow-up turn is actually processed and the last result wins. Once a run's input has closed (final result in / aborted), `acceptMessage` fails, the engine reports a new `finished` delivery status, and `chat_worker` returns an explicit `[ERROR] … has already finished; message not delivered` instead of a fake "queued"; the `CHAT_WORKER` RPC now returns the delivery status instead of discarding it

**控制器补话消息在后续请求里重复出现（同一条始终是"最新" user 消息）** — Every step re-appended the injected list to the tail of the request, so the same `[Controller message]` was the newest user message in every later request and the model kept re-acknowledging it. Each message now records its arrival position and appears exactly once, pinned right before that step's assistant reply

**TUI 把仅排队的 chat_worker 消息标成"已送达"** — The delivery parse ran two independent checks and the `delivered` one won, while the queued result text says "QUEUED only, not delivered yet" — so a merely queued message rendered as 已送达. `queued` is now checked first (a queued result can never be misread), and tests cover the queued wording, the delivered wording, and a result that says neither

## v0.6.2 (2026-11-02)

### Fixes

**用户消息背景不超出内容宽度** — A user message's background band spanned the whole terminal instead of following the content width, which looked wrong while streaming. The band is now sized to the content, so it grows with the text and stops at the content width

## v0.6.1 (2026-11-02)

### Fixes

**claude-code 在 result 到达时关闭 stream** — The claude-code stream was closed only when the child process exited, so a finished turn stayed open and the engine kept waiting for the exit. The stream is now closed as soon as the result arrives, and the process exit no longer gates delivery

**streaming 期间 pending 消息独占一行** — A pending (not yet sent) user message was rendered on the same line as the in-flight assistant text while streaming, garbling both. Pending messages now take their own line until they are sent

## v0.6.0 (2026-11-02)

### Features

**Worker → Controller 阻塞式提问(全新能力)** — Workers stuck mid-task can now call `ask_controller` and block for the controller's answer (5-minute timeout, then they continue on their own judgment — with an `inquiry_timeout` signal telling the controller). The controller answers via the new `respond_inquiry` tool or the `respond_worker_inquiry` RPC command; questions render as structured TUI rows (`? 提问 #xxxx` → `✔ 已答复 #xxxx`). Puppet workers get the tool directly; Claude Code workers get it as a real in-process SDK MCP tool (`createSdkMcpServer`), with `CLAUDE_CODE_STREAM_CLOSE_TIMEOUT` raised so a 5-minute block survives the SDK's 60s MCP default

**Controller → Worker 补话时效(2a)** — `chat_worker` messages now reach a running puppet worker at its **next LLM step** via the AI SDK `prepareStep` hook (injected as `[Controller message]` user messages, each recorded at its arrival position and appearing exactly once in the conversation — pinned right before that step's assistant reply — and persisted into the worker's conversation so they survive compaction rebuilds and multi-stage handovers). `check_controller_messages` is deprecated (stub kept one minor version). Claude Code workers get queued messages handed over at the next safe turn boundary instead of interrupting the current turn, and idle-period messages are folded into the next stage's opening prompt

**工程** — Shared `BlockingRequestMap` abstraction (pending map + timeout + cleanup, duplicate-id rejection) backs the permission, Claude Code permission, and inquiry flows alike; the claude-code child env is a spread of `process.env` plus the timeout override (the SDK replaces the env wholesale); new signals `worker_inquiry` / `inquiry_timeout` / `message_undelivered` with controller-side converters and TUI rows; ask_controller Q&A lands as audit entries in claude-code worker conversations; late answers to aborted inquiries report `worker_gone` via id tombstones instead of a misleading "timed out"; PoC scripts `scripts/poc-interrupt-permission.mjs` / `scripts/poc-mcp-timeout.mjs` for the two unproven SDK behaviors (run locally with a real claude CLI); design doc `docs/develop/v0.6-design.md` (reviewed, WAY-N moved out of this version)

### Fixes

**修投递"说谎"** — `sendMessageToWorker` now judges delivery by the activeWorkers runtime state instead of the workers Map, closing the `setTimeout(0)` disposal window where a message was accepted for a dying worker while `chat_worker` reported success; unread messages at run end (or idle-worker disposal) are reported back via a `message_undelivered` signal instead of vanishing — including the Claude Code "task finished before reading" case that used to flush the queue silently

## v0.5.2 (2026-10-30)

### Features

**Context usage in the TUI** — The status bar now leads with a persistent context segment (`ctx 6.4k/256k (3%)`), turning yellow from 70% and red from 90%. New `/context` slash command prints a breakdown of the prompt by group (system prompt, user, assistant, tool calls, tool results, compact summary) next to the provider-reported usage of the last step, fetched from the server on demand

**Structured action rows** — Permission requests render as `• 权限申请 <tool> <target>` with the asking worker and a `#xxxx` request handle on a secondary line; descriptions that only restate the args are dropped. Resolutions look the original request up by id and read `✔ 已批准 <tool> <target> #xxxx` (or `✘ 已拒绝` with the reason) instead of a bare id. `chat_worker` calls render as `✉ 发送给 <worker>` with delivery state and a message preview; `add_task` calls render as `⊕ 派发任务 <title>` (or `↻ 续派任务` when reusing an idle worker) with worker type, priority and multi-stage flags, marked `✔ 已派发` once dispatched. The paired tool results of these calls are folded into the row

**Per-provider context window** — New optional `providers.<name>.contextWindowTokens` declares the model's context window (input side; distinct from the protocol's `max_tokens`, which caps output). Controller compaction triggers at 90% of it. The default rises from 100k to 256k — **providers serving smaller-window models (e.g. 128k) should set it explicitly**, otherwise compaction will not trigger before the provider rejects the request. The onboarding wizard now asks for it, env-only setups can use `WAYANG_CONTEXT_WINDOW_TOKENS`, and config validation rejects anything but a positive integer. Workers do not compact yet, so the value only affects the controller

### Reliability

**LLM idle watchdog** — An LLM call that makes no progress (no text chunk, no step finish) for 5 minutes is aborted and surfaced as an `LLM call idle timeout` error instead of leaving the controller busy forever. Observed root cause: the proxy accepted a large request and then hung it silently, so the TUI stayed on the loading spinner until the process was killed. The watchdog is paused while a tool is executing — including waiting for a permission approval or a user's `inquire` answer — so slow approvals are not misread as a hung provider. It uses a per-call abort controller, so the long-lived agent stays reusable after a timeout

**Compaction driven by real usage** — The provider-reported `inputTokens` of the latest step now feeds the compaction check (`max(estimate, reported)`), so compaction triggers even when the local estimate undercounts. On restore the check is seeded with the last real usage recorded after the latest compaction, so the cold-start compaction check sees real numbers. A successful compaction is now logged (`Compaction done`), and the status bar / `/context` refresh right after a compaction instead of on the next step

### Fixes

**Token estimate ignored tool payloads** — The local estimator stringified SDK message content arrays (`"[object Object]"`), so tool-call arguments and tool results — usually most of an agent prompt — were not counted. Estimates were far too low, the estimate-based compaction check almost never fired, and `/context` showed a usage total far below its own breakdown. Array content is now read part by part, so the estimate and the breakdown agree

**Compaction fallback kept truncating** — When summarization failed, the half-truncation fallback left a stale real-usage mark (so every loop judged the context full and cut history again) and an out-of-range verbatim index (so, after an earlier successful compaction, no recent history was sent at all). Truncation now goes through the context manager, which clears the mark and shifts the index

**Compaction summary sent twice** — After a compaction the summary was placed both in the system prompt and as a system message at the head of the messages, so every request carried two copies. It now lives only in the system prompt; `/context` counts it once, as sent

**Summaries missed tool activity** — The summarizer input kept only the first 300 characters of each entry's text, so tool-only steps (empty text) contributed nothing: the summarizer never saw which commands ran, which tasks were dispatched or what came back. Each step now lists its tool calls as `→ tool(args) ← result` (errors marked), signals carry their task / worker tag, and heartbeats, compaction markers and `skip_reply` are left out. The input is budgeted against the context window — per-field caps shrink first, and only then are the oldest entries dropped, with a note

**Undeterminable approvals shown as denied** — A `respond_permission` call whose outcome cannot be parsed now renders as `? 结果未知` instead of a red `✘ 已拒绝`

**Slash command failures** — A slash command whose RPC fails (e.g. `/context` after the server died) now shows `Command failed: …` instead of an unhandled rejection that could take the TUI down

**Empty thinking rows** — Whitespace-only reasoning or content (emitted by some providers on pure tool-call steps) no longer renders an empty `thinking:` row

**Lingering lint error** — Hand-run `.mjs` fixture generators under `src/**/__tests__/fixtures/` are excluded from eslint (the project service cannot resolve them without `allowJs`); any other `.mjs` under `src/` is still linted

### Refactoring

`ContextManager.maxTokens` / `ContextUsage.maxTokens` renamed to `contextWindowTokens` to avoid confusion with the OpenAI-protocol `max_tokens`. The stream watchdog option is named `llmIdleTimeoutMs`, distinct from the `idleTimeoutMs` config field (multi-stage worker reaping). Shared display-width and token-count formatting helpers extracted to `src/tui/utils/`. README worker `toolChoice` docs corrected (the default has been `auto` since 0.5.0)

## v0.5.1 (2026-10-30)

### Architecture

**Conversation envelope** — `conversation-envelope` is now the single source for entry versioning, `parentId` chaining and compaction-boundary rules. Agent entries carry turn lineage (`turnId`, `rootTurnId`, `causationId`, `actor`) and step timestamps

**Tool call recording** — New `tool-call-recorder` tracks each tool execution's start, end, status and duration by `toolCallId`, merged into the persisted `ToolCallRecord` / `ToolResultRecord` when the assistant entry is built

**Conversation module** — New `src/services/conversation`: `conversation-index` groups entries into turns in memory (with backfill rules for legacy entries without `turnId`), and `turn-serialize` produces JSON-safe turns for the RPC layer; `wayang-server` and the RPC protocol are extended accordingly

### Testing

New and updated suites for the conversation envelope, entry envelope, tool call recorder, context manager and server conversation APIs; the resume e2e scenario is extended

## v0.5.0 (2026-10-28)

### Architecture

**Headless logic process (`wayang server`)** — The orchestration core (Supervisor, ControllerAgent, TaskExecuteEngine, SignalQueue, SkillRegistry) now runs in a separate process with zero ink/react dependencies. `wayang` spawns the server as a child and connects over stdio; interactive UX (onboard, session select) stays in the client process. E2E tests drive the exact binary + protocol the TUI uses

**RPC v1 (`src/rpc/`)** — Transport-agnostic protocol over newline-delimited JSON on stdio. Command surface: `submit_input`, `resolve_inquiry`, `list_tasks`, `cancel_task`, `update_task`, `respond_permission`, `chat_worker`, `dispose_worker`, `perform_compaction`, `abort_controller`, `get_status`, `get_snapshot`, `subscribe`, `unsubscribe`, `shutdown`. State surface: per-path subscriptions where every event carries the full value at the subscribed path (idempotent client-side cache, snapshot returned on subscribe). WebSocket transport reserved for the 0.6 WebUI

**TUI slimmed to a thin client** — New `RemoteSupervisor` (`src/client/`) presents the same consumption surface over RPC. Removed worker-list overlay, worker-detail page and routing; `/workers` is now a text listing; slash commands became async. The TUI keeps basic conversation, `/tasks`, approval/inquiry prompts

### Features

**Worker `toolChoice` configuration** — New `worker.toolChoice` config field (`auto` | `required` | `none`) forwarded to the provider's `tool_choice`. Defaults to `auto` — thinking endpoints (DeepSeek/GLM) reject `tool_choice: "required"` with HTTP 400 ("Thinking mode does not support this tool_choice"), so forcing tool calls cannot be the universal default; the worker system prompt already instructs finishing via `done`/`fail`, and a text-only final turn still completes the task. LLM stream errors (HTTP 400/403, aborts) are now surfaced through an `onStreamError` hook and logged instead of being silently dropped by `textStream`

### Reliability

**Atomic state persistence** — JSON persistence writes go through a temp file + rename, so a crash mid-write can no longer truncate state files. Signal state is split into an append-only event log plus a compact `signals.json` snapshot carrying an id high-water mark; the signal window is trimmed to 2000 entries by default to bound file growth. Corruption is now reported explicitly instead of silently resetting state, and a one-shot migration upgrades legacy sessions (covered by a real-session fixture)

**RPC transport hardening** — `LineCodec` (pure framing) is split from `createTransport` (framing + dispatch + terminal events), and `createDuplexTransport` lets a future socket transport reuse framing without touching RpcServer/RpcClient. Transport capabilities (incl. `privateChannel`) are declared explicitly, making the stdio-pipe vs named-endpoint distinction readable in code. Close on either side is now a terminal transition — a SIGKILLed peer fails all in-flight and subsequent requests instead of leaving them pending forever

**In-memory session index** — New `SessionIndex` (list/get/latestForWorkspace/upsert/invalidate) with workspace filtering, archived exclusion and cursor paging. The index lives purely in memory — no shared index file is ever written, so concurrent instances cannot clobber each other. `SessionMeta` gains optional `title`/`archived`/`archivedAt` plus `sessionDisplayTitle` (explicit title, else first input), and `SessionManager` exposes `rename`/`setArchived` persisted to `meta.json`

### Testing

**E2E framework** — Fake OpenAI-compatible provider (`src/__tests__/fake-openai-provider.ts`) replaying scripted SSE with content-based matching (immune to controller/worker request races); harness spawning `dist/cli.js server` and driving it over RPC; four scenarios: single-task full chain, permission approval (chmod intercepted → approved via RPC → really executed), multi-stage worker reuse (same workerId across stages), and resume across server restarts (a second server spawned the way the TUI client spawns it must find and restore the session)

**Unit/integration** — New suites for rpc transport/server/client (in-memory stream pairs), WayangServer-over-RPC (in-process, fake provider), session index, client connect, bootstrap, and state persistence (atomic write, JSON/JSONL corruption handling). A spawn-level suite drives the built CLI binary directly: ready handshake, RPC round trip, notification stream, shutdown exit code, SIGTERM, resume failure and abrupt kill. Totals: 425 unit tests + 4 e2e scenarios

**CI (GitHub Actions)** — lint + unit + build + e2e on every push and pull request, with dependency installs pinned to the official npm registry

### Fixes

**Assigned-task invisibility** — Tasks dispatched straight to an idle multi-stage worker were never recorded in `running`/`history` (`moveToRunning` no-ops on the pending-list miss), so they executed and signalled but stayed invisible to `list_tasks` and every view. `assignToExistingWorker` now appends to `running` directly; regression-covered by unit + e2e tests

**bash tool error detail** — Non-zero exits with empty stderr (spawn failures, timeout kills) now include the thrown message instead of a bare `Exit code 1`

**Pre-existing lint errors** — `no-useless-escape`, `no-empty`, `prefer-const` fixed so the new CI lint gate can land

**`--home-dir` double pathing** — The client pre-joined `.wayang` before passing `--home-dir`, and the server joined `.wayang` again, putting sessions under `<home>/.wayang/.wayang` and breaking `--resume`. `--home-dir` is now treated as a root everywhere: bootstrap passes the root and the server resolves `.wayang` itself, so a resumed server finds the session. Covered by bootstrap/connect unit tests and the resume e2e scenario

**Permission-rule false positives** — The bash permission extractor matched any `/word` substring, so `src/cli.ts` was read as the absolute path `/cli.ts` and URL path components as local paths — nearly every worker command referencing a sub-path or URL (`git diff ... src/types/config.ts`, `curl https://...`) demanded approval. Rules extracted to `permission-rules.ts`: URLs are stripped first, only whole shell words starting with `/` or `~` count as path candidates, and `~` is expanded for both bash and file tools (also fixes `~/...` paths bypassing the file-tool gate). Verified against a live reproduction from a failing session

**Thinking-model reasoning passthrough** — `@ai-sdk/openai` silently discarded `reasoning_content` from thinking models (e.g. `deepseek-flash`), so reasoning was never persisted and never replayed; DeepSeek rejects requests with HTTP 400 (`The reasoning_content in the thinking mode must be passed back`) once replayed history contains assistant messages without it, which bricked the controller loop after the first tool-calling turn. Model factory switched to `@ai-sdk/openai-compatible` (parses `reasoning_content` from responses and re-sends it on replay), `buildAssistantEntry` captures per-step reasoning with a reasoning-parts fallback, and `conversationToSdkMessages` emits the reasoning part on replay — including a non-empty placeholder for steps where the model skipped thinking, detected per conversation (a thinking endpoint rejects the replay even if a single assistant message lacks the field). Verified end-to-end against the live DeepSeek endpoint. Sessions saved before this fix have no stored reasoning and remain unrecoverable on such endpoints — start a fresh session

### Documentation

Added v0.5 design doc (`docs/v0.5-server-rpc-design.md`) and the 0.5→1.0 roadmap (`docs/roadmap-0.5-1.0.md`); renamed `CLAUDE.md` to `AGENTS.md`

### Dependencies

Swapped `@ai-sdk/openai` for `@ai-sdk/openai-compatible` (2.x line — matches the `ai` v6 LanguageModelV3 spec; the 3.x line emits spec v4 and requires node ≥ 22) to gain `reasoning_content` support for thinking models

## v0.4.1 (2026-07-02)

### Fixes & Improvements

**AI SDK system-in-messages warning** — `streamText` now passes `allowSystemInMessages: true`. Worker signals are emitted as `system`-role messages inside `messages` (in-band, order-sensitive notifications from the orchestration system), but AI SDK ≥6.0.x warns that any system message in `messages` may be a prompt-injection risk unless explicitly opted in. Our signals are trusted system-generated content, so opting in is the correct and intended usage — preserving the `system` semantics and conversation ordering without rewriting the converter

### Dependencies

Pinned `ai` to `^6.0.218` (dev environment previously resolved 6.0.149, which predates the system-message guard; aligning dev with the released version that surfaces the warning)

## v0.4.0 (2026-07-01)

### Features

**Skill support** — New `SkillRegistry` (services/skills/) discovers Anthropic-style `SKILL.md` packages (frontmatter + optional resources) from global, project, and config dirs at startup, with lazy content loading and in-memory cache. Adds `use_skill` tool shared across Controller and Puppet Worker; Claude Code Worker reaches skills via the prompt catalog (it has no Wayang tools). `SkillRegistry` is owned by Supervisor and injected into agents/engine to keep `SystemContext` stateless. New optional `skillsDirs` field on `WayangConfig`

**Multi-stage worker persistence** — `TaskExecuteEngine` gains idle worker state with `assignToExistingWorker` dispatch path that reuses the worker instance and context across stages. Idle workers are reaped after a TTL (default 30min, configurable via `idleTimeoutMs`), count against `maxConcurrency`, and are disposed on shutdown. `add_task` now accepts `multiStage` + `assignToWorker` fields; new `dispose_worker` tool for explicit teardown. Controller prompt updated with multi-stage/assign/dispose guidance

**Per-workspace sessionless controller** — Default CLI behavior now inherits the latest session for the current workspace (per-workspace isolation, not a global stream); new `--fresh` flag starts a clean session. Cold-start compaction runs before the loop on resume, and a `previous_session_tasks` signal surfaces unfinished work so the controller decides whether to re-dispatch (workers are NOT auto-resumed). Explicit `--resume` continues the exact session without re-surfacing stale tasks

**TUI idle-state awareness** — Worker list/detail now distinguish running vs idle and display the last stage

### Fixes & Improvements

**Idle-worker dispose signal semantics** — Dedicated `cancelled` converter renders idle-worker disposal as `WorkerDisposed` instead of `WorkerFailed` + raw JSON, since its taskId points at an already-completed stage

**Multi-stage reentry fix** — `ClaudeCodeWorker` resets `_terminalResult` on `run()`, fixing the multi-stage reentry bug (SDK single-session limitation documented)

**`readSessionUnfinishedTasks` hardening** — Task status now tagged by bucket (not raw field) with malformed entries filtered out

### Documentation

Added long-running Worker & Sessionless Controller design doc, aligned with the implemented per-workspace + multi-stage plan (resolved decisions table, implemented tool choices)

Added research document on Multica's Workspace-Project-Issue model for future reference

### Dependencies

Added `yaml` for SKILL.md frontmatter parsing

### Tests

+15 for engine lifecycle and session resolution; SkillRegistry discovery/override/cache and `use_skill` tool coverage

## v0.3.0 (2026-04-19)

### Features

**Controller ↔ Worker communication** — Added `chat_worker` tool for controller to send messages to running workers; `check_controller_messages` tool for workers to receive controller guidance during execution

**Permission system** — New middleware layer intercepting worker operations that require controller approval before execution. Supports bash commands, file access outside workspace, and Claude Code Worker permissions via `respond_permission` tool

**Bash permission check (upgraded)** — Two-tier detection: dangerous commands (rm, sudo, chmod, etc.) always require permission; commands referencing absolute paths outside workspace also trigger permission requests

**File tool permission check** — File tools (read_file, write_file, edit_file, search_files, search_content) trigger permission request for workspace-external paths instead of hard-rejecting. Workspace-internal access passes through directly

**Tool selection priority** — Worker prompt now explicitly instructs preferring dedicated file tools over bash equivalents (read_file > cat, write_file > cp/tee, search_files > find, search_content > grep)

### Refactoring

**Path access control centralization** — Moved path validation from individual tool implementations to the permission middleware layer; removed `validatePath` in favor of `isInsideWorkspace` boolean helper

**Permission strategy extraction** — Extracted `needsBashPermission` and `needsFilePermission` as module-level strategy functions with `FILE_TOOL_NAMES` constant for maintainability

**ClaudeCodeWorker permissions** — Integrated with permission middleware via `@anthropic-ai/claude-agent-sdk`'s `PermissionResult` handling

### Fixes & Improvements

Worker prompt updated to discourage bash for file operations when dedicated tools are available

Added workspace-external path detection for bash commands to prevent `cp`/`mv` bypass of file tool permission checks

Removed dead `validatePath` code after migration to middleware layer

## v0.2.0 (2026-04-16)

### Features

**Inquiry system** — Added notebook and user interaction tools for agent-to-user communication

**Puppet worker tools** — New edit_file, search_files (glob), search_content (text search), and web_search (Tavily API) tools

**LifecycleHooks** — Replaced EventBus with type-safe system-level lifecycle event management

**WorkerAgent finish tracking** — Added finish reason and step count to StreamLoopResult; TUI worker detail page now shows task completion status

**HeartbeatProvider** — Refactored ControllerLoop to use heartbeat-driven signal processing

### Refactoring

**SystemContext integration** — Encapsulated provider configs and concurrency settings; simplified ControllerAgent/WorkerAgent access to logger and config

**TaskPool cleanup** — Removed obsolete task pool and scheduler tests; streamlined scheduling implementation

**TUI adaptation** — Updated components to use the new Supervisor structure

### Fixes & Improvements

read_file tool now supports line numbers and truncation

Improved skip_reply tool description clarity

Adjusted TUI animation timing

Enhanced WorkerAgent logging for step completion and max steps reached scenarios

### Dependencies

Added fast-glob for file search

Integrated Tavily API key into config (optional)

### Features

**Controller ↔ Worker communication** — Added `chat_worker` tool for controller to send messages to running workers; `check_controller_messages` tool for workers to receive controller guidance during execution

**Permission system** — New middleware layer intercepting worker operations that require controller approval before execution. Supports bash commands, file access outside workspace, and Claude Code Worker permissions via `respond_permission` tool

**Bash permission check (upgraded)** — Two-tier detection: dangerous commands (rm, sudo, chmod, etc.) always require permission; commands referencing absolute paths outside workspace also trigger permission requests

**File tool permission check** — File tools (read_file, write_file, edit_file, search_files, search_content) trigger permission request for workspace-external paths instead of hard-rejecting. Workspace-internal access passes through directly

**Tool selection priority** — Worker prompt now explicitly instructs preferring dedicated file tools over bash equivalents (read_file > cat, write_file > cp/tee, search_files > find, search_content > grep)

### Refactoring

**Path access control centralization** — Moved path validation from individual tool implementations to the permission middleware layer; removed `validatePath` in favor of `isInsideWorkspace` boolean helper

**Permission strategy extraction** — Extracted `needsBashPermission` and `needsFilePermission` as module-level strategy functions with `FILE_TOOL_NAMES` constant for maintainability

**ClaudeCodeWorker permissions** — Integrated with permission middleware via `@anthropic-ai/claude-agent-sdk`'s `PermissionResult` handling

### Fixes & Improvements

Worker prompt updated to discourage bash for file operations when dedicated tools are available

Added workspace-external path detection for bash commands to prevent `cp`/`mv` bypass of file tool permission checks

Removed dead `validatePath` code after migration to middleware layer
