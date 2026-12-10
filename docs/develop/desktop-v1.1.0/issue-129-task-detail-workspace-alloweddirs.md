调研与方案：issue #129 任务详情展示 workspace 与 allowedDirs
基线：main @ 7b4ae8a（实测：git rev-parse HEAD = 7b4ae8a9dc275b8e4957629f2ada90ab69a136f8，当前分支 main）

一、结论速览
1. issue 假设成立（实测）：workspace 与 allowedDirs 的数据在 protocol / core 全链路存在，并随 engine 状态通道完整到达桌面 renderer 的 store；缺口只在 TaskDetailCard 渲染层没有显示这两个字段。桌面侧改渲染组件即可，core / protocol / RPC 均零改动。
2. 更正一处：仓库不存在 GET_TASKS / get_task_detail 命名的 RPC（全仓搜索无命中，实测）。桌面任务数据走 engine 状态订阅 + GET_SNAPSHOT；get_task_detail 是 controller 的 LLM 工具，早已输出两字段（get-task-detail.ts:76-81），list_tasks 亦附 dirs（list-tasks.ts:25-26）——controller/TUI 侧无缺口。

二、数据流追踪（file:line 实证）
链路：add_task 参数 → TaskDetail → engine state slice → 状态事件/快照 → 桌面 ipc contract → renderer store → worker-side-page → TaskDetailCard。
1. add_task 工具 packages/core/src/services/tools/add-task.ts：参数 workspace（可选）、allowedDirs（可选数组）。resolveTaskWorkspace（add-task.ts:221-300）决定归属：显式声明优先 → host 注入的 undeclaredWorkspace → process 工作区；最终盖章 task.workspace { path, slug }（add-task.ts:298-299）。allowedDirs 校验归一后条件写入 taskAllowedDirs（add-task.ts:501）。TaskDetail 组装见 add-task.ts:490-505。
2. 队列存储：engine.add → task-lifecycle.ts:39 taskState.append('tasks.pending', task)，完整 TaskDetail 对象原样入 engine state slice；list/get 同源（task-lifecycle.ts:73 等）。字段不裁剪（实测，存储侧）。
3. 状态通道：GET_SNAPSHOT 支持 target 'engine' path 'tasks.pending'（wayang-server.test.ts:120，实测）。
4. 桌面接收：ipc-contract.ts:53 白名单含 ['engine','tasks.pending']、:70 映射 tasksPending；renderer store.ts:239-242 useTasks / :256-259 useAllTasks 取 TaskDetail[]；applyState 机制见 chat-page.test.tsx:72。事件序列化原样传输、无字段过滤（推断：未发现任何裁剪点；worker-agent.ts:154-156 仅对日志摘要脱敏为 slug，不影响 state/事件）。
5. 桌面渲染：worker-side-page.tsx:146 渲染 TaskDetailCard；task-detail-card.tsx:34-99 现有字段为标题/描述/状态/优先级/Worker(workerType)/开始·用时/结果/错误，workspace 与 taskAllowedDirs 完全未渲染——缺口即此处（实测）。

三、默认值语义（读码确认）
1. workspace 未声明：桌面端 host 注入 undeclaredTaskWorkspace = paths.defaultWorkerWorkspace（platform-config.ts:199；server-options.ts:33 缺省为 dataDir/workspace），即通用工作区，默认 ~/.wayang/workspace（general-workspace.ts:8-10）；此时 task.workspace 仍被盖章为该真实路径（add-task.ts:286-291），面板有值可显。CLI 不注入 → 启动目录（add-task-undeclared-workspace.test.ts:12 注释钉住）。字段缺失：protocol 要求读取方回退 session 工作区（task.ts:49-53），展示层按「未记录」处理。
2. allowedDirs 未设置：语义为未授予任何额外目录（task.ts:59-62 注释）；权限后果是访问 workspace 之外需逐次审批（policy.ts:496-497，缺省落到 ask）。展示标注建议「无额外授权目录（出 workspace 需逐次审批）」。

四、方案设计
1. TaskDetailCard 增两个整行 LineBlock（复用 LineBlock/LineCard 语言；整行放置避免 320px 窄栏两列挤爆）：「工作区」行显示 task.workspace.path + slug 次要徽标，缺失显示「未记录（按会话默认工作区执行）」，判定为默认时追加「（默认）」；「授权目录」行：taskAllowedDirs 逐条一行（存储顺序即归一化+去重后顺序），空/缺省显示「无额外授权目录」。
2. 长路径折叠：首版 CSS truncate + title 原生提示（零依赖、可 hover 看全量）；如需对齐 TUI #36 的中间省略体验，在 renderer/shared/lib/display.ts 加中间省略纯函数并单测。
3. workerType：已展示（task-detail-card.tsx:67-69，workerType ?? 'puppet'），零改动。
4. 默认判定（满足验收 1 的「默认值标注」）：方案 A（推荐）——主进程已持有 defaultWorkerWorkspace，经现有 ipc contract 增一个只读 getter/字段透传给 renderer，规范化路径比较判定（TUI #36 同款教训：比较走规范化路径）；降级方案 B——不判定默认只显示路径，需在 PR 声明与验收 1 的偏差。
5. 数据缺失不报错：两字段 protocol 层 optional（task.ts:54,62），渲染按 undefined/空数组分支，纯展示无新取数逻辑。

五、改动清单
1. packages/core / packages/protocol / RPC：无改动（实测字段与透传链路完整）。
2. apps/desktop 渲染：task-detail-card.tsx 新增两字段渲染；（可选）display.ts 路径折叠工具。
3. apps/desktop 主进程（仅方案 A）：ipc-contract.ts 暴露 defaultWorkerWorkspace。
4. 测试：新建 workers/__tests__/task-detail-card.test.tsx 直接测卡片（现有覆盖仅经 worker-side-page.test.tsx 间接，render helper 见 :109-114、task 工厂 :28-38 可参考）。用例含失败路径：workspace 缺失、taskAllowedDirs 缺失与空数组、多值渲染、超长路径不破版、默认/非默认标注区分。
5. 记录：apps/desktop/CHANGELOG.md 1.1.0 段落「功能迭代」记条目；PR/合入 commit 引 Fixes #129，走 release/desktop/1.1.0 线。

六、验收映射（issue #129 三条）
1. 两字段及默认值标注 → 五.2 渲染 + 五.4 方案 A（或降级 B 需声明偏差）。
2. 数据缺失不报错 → 四.5 optional 分支 + 缺字段/空数组用例。
3. 渲染测试覆盖 → 五.4 新测试文件，含失败路径。

七、issue #36（CLOSED，TUI 同类）可借鉴点
数据来源原则（读已持久化字段、不新增数据来源、不改任务结构）；slug 一套命名贯穿所有展示位；长路径中间省略 truncateMiddleToWidth；落地 commit ea4ff2f（release/0.8.1）。与 #36「默认不标」相反，#129 验收要求默认也标注，按正向标注实现。

八、遗留与风险
1. 事件通道字段保真度为推断（未逐字节验证序列化），但类型层保证字段可见，实施时首个渲染测试即实测兜底。
2. 「（默认）」判定依赖方案 A 的最小主进程透传，评审若否决则走降级方案 B。
3. 历史任务无 workspace 字段：展示「未记录」，不回填不报错。
