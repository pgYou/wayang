desktop-v1.1.0 · issue #130 方案：工具面板的检索范围显示完整路径（调研与设计）

基线：main @ 7b4ae8a9dc27（Merge pull request #110 from pgYou/release/1.0.1），工作区 clean。日期 2026-12-10。
issue 摘要：search_content / search_files / Glob / Grep 等工具行字段面板的「搜索范围」用相对路径或「工作区」简称，多仓库 / worktree 场景看不出实际检索目录；期望完整绝对路径 + 超长折叠（截断 + 悬停 / 展开可见完整值）；验收三条（范围字段完整路径、长路径折叠不破版、渲染测试覆盖相对入参转绝对或原样标注来源）。已纳入 1.1.0 规划。

一、现状（file:line 实证）

1.1 检索类 renderer 的范围（path）字段取值，全部是「调用方原始入参原样展示 + 缺省占位」：
- search_files：renderers/search-files.ts:21 —— value: scalarText(args.path) ?? '(工作区根目录)'，kind 'code'。claude-code 通道的 Glob 在 claude-code-tools.ts:69 以展开（{ ...searchFilesRenderer, name: 'Glob' }）复用同一 renderer，故该行改动同时覆盖 search_files 与 Glob。
- search_content：renderers/worker-tools.ts:45 —— 同式。
- Grep：renderers/claude-code-tools.ts:76 —— 同式。
- ACP 兜底 kind（search 等）：renderers/acp-kinds.ts:32 —— firstArg('path','file_path') 原样输出，rawInput 形态随 agent 而异。
1.2 显示层不主动缩短路径：field-utils.ts 全文通读，无 shortenPath / relativePath / 中段省略类处理；只有 oneLine（行头摘要 120 字符截断）与 clipLines（多行截断）。「工作区」简称来自两处叠加：入参本身是相对路径 + 缺省占位字面量（三处）。
1.3 展示形态：kind 'code' 字段由 tool-renderer-item.tsx:93-96 画成 LinePre（等宽、超长可滚动），FieldBlock 无 title 属性、无悬停完整值（87-102 实测）；「原始数据」次级区块保留完整 callArgs（108-131），是现状唯一的完整值兜底。
1.4 注册表结构：首批单列文件 renderers/*.ts（含 search-files.ts）+ 四张数据表。检索相关条目：search-files.ts、worker-tools.ts:39-58、claude-code-tools.ts:69/70-96、acp-kinds.ts:47-52。
1.5 渲染上下文拿不到 workspace：PairedTool（paired-tool.ts:7-14）只有 toolName / callArgs / resultText / isError / status；ToolRenderContext（registry.ts:19-25）也只包这三样。即显示层目前没有任何 workspace 根路径信息，绝对化需要新注入。

二、相对路径语义（显示层必须与实际检索语义一致）

- search_files（controller 与 worker 两套同名同参）：packages/core/src/services/tools/search-files.ts:33-39 —— path 先 expandHome，再 normalizePath(expandedPath, { base: workspace })；workspace = deps.cwd（index.ts:226 controller、250 worker）。相对 path 相对 deps.cwd 解析，不是相对进程 cwd。【实测】
- search_content（仅 worker 工具集）：search-content.ts:34 —— resolve(workspace, expandHome(path).path)，同样基于 deps.cwd。【实测】
- deps.cwd 的取值：worker 工具集在 worker-wiring.ts:159 装配（实参明细未读入）；依据 search-files.ts:9-13 注释与工具 description「default: workspace root」，worker 的 deps.cwd = 任务 workspace。【推断，高置信】controller 的 deps.cwd 为 controller 会话运行目录（项目根）。【推断】
- claude-code 通道 Glob / Grep：SDK 内置工具在 claude-code 代理进程内执行，相对 path 按该进程的会话 cwd（即任务 workspace）解析。【推断】
- ACP 通道：search kind 由 agent 自行实现，解析基准对桌面不可知。【推断】
结论：puppet / claude-code 通道都能按「该行所属会话的 workspace 根」求绝对路径，与实际检索目录一致；ACP 通道只能标注来源。

三、方案设计

3.1 field-utils 公共处理（新增 scopePath）
- scopePath(...keys): FieldValue 工厂，与 firstArg 同口径支持多键名：读第一个读得出的标量值；绝对路径（以 / 开头）原样输出；相对路径基于 ToolRenderContext 新增的可选 workspaceRoot 拼接为绝对路径（纯字符串拼接，不访问文件系统）；入参缺省时输出 workspaceRoot 本身（绝对根），替代 '(工作区根目录)' 占位；~ 开头的入参不做 home 展开（渲染层无 home 信息），原样输出并标注。
- workspaceRoot 不可用（未注入）时退「原样标注来源」分支：相对值原样 + 后缀「（相对路径）」，缺省仍显示占位说明。满足验收第 3 条的「或原样标注来源」，保证渐进落地不坏现有渲染。
- 三处 '(工作区根目录)' 字面量收敛进 scopePath 的缺省分支，一处实现。

3.2 超长路径折叠（新增 clipPathMiddle + FieldSpec 扩展）
- field-utils 新增 clipPathMiddle(text, max = 96)：保头保尾、中段省略，路径的根前缀与末端目录 / 文件名都可见；单行输出。
- registry.ts 的 FieldSpec 新增可选折叠标记（如 collapse: 'path'）；tool-renderer-item.tsx 的 FieldBlock 对带该标记的字段：LinePre 内容用折叠文本，容器加 title = 完整值（悬停可见完整路径）；完整值另有「原始数据」区块兜底。折叠后仍单行等宽、不换行不撑高。

3.3 workspace 注入（绝对化的前提）
- registry.ts 的 ToolRenderContext 增加可选 workspaceRoot；field-utils 的 buildToolRenderContext(tool, workspaceRoot?) 透传。
- 注入链路：chat 页面 → assistant-row → ToolRendererItem 新增可选 prop → buildToolRenderContext。一条会话只属于一个 owner（controller 会话 → 项目根；worker 会话 → 任务 workspace），页面级注入一个根即可，与第二节确认的解析基准一致。【设计假设：会话 → workspace 映射的数据源在实现时按现有 store / 任务结构确认】注入未完成前 scopePath 全部走标注分支。

3.4 各 renderer 改动（逐条）
- renderers/search-files.ts:21：path 字段换 scopePath('path') + 折叠标记；注释同步说明 Glob 复用与 claude-code 通道的基准。
- renderers/worker-tools.ts:45（search_content）：同上。
- renderers/claude-code-tools.ts:76（Grep）：同上。
- renderers/acp-kinds.ts:32：path 字段换 scopePath('path', 'file_path')；无 workspace 时标注「（相对路径，agent 会话内解析）」——ACP 基准不可知，只标注不绝对化。
- Glob（claude-code-tools.ts:69）经展开复用自动覆盖，无独立改动。

四、改动清单
- field-utils.ts：新增 scopePath、clipPathMiddle；buildToolRenderContext 加可选第二参。
- registry.ts：ToolRenderContext.workspaceRoot；FieldSpec 折叠标记。
- tool-renderer-item.tsx：workspaceRoot prop 透传；折叠字段的 title 悬停。
- renderers/search-files.ts、renderers/worker-tools.ts、renderers/claude-code-tools.ts、renderers/acp-kinds.ts：范围字段换 scopePath（四处字段行 + Glob 复用）。
- workspace 注入链路文件（chat 页 → assistant-row → tool-renderer-item）：实现时定位。
- 测试：tool-renderers.test.tsx 新增用例——相对入参 + workspaceRoot → 绝对；无 workspaceRoot → 原样 + 标注；入参缺省 → 绝对根；超长路径 → 中段省略且 title 为完整值；畸形 / 非字符串入参 → 不渲染不抛。coverage / registry 测试按新标记校准。门槛：pnpm run lint、pnpm exec vitest run、pnpm run build。

五、验收映射（issue #130 三条）
1. 范围字段为完整路径 → scopePath 绝对化覆盖 search_files / Glob / Grep / search_content（ACP kind 标注来源兜底）。
2. 长路径折叠不破版 → clipPathMiddle 单行折叠 + title 悬停完整值 + 原始数据兜底。
3. 渲染测试覆盖 → tool-renderers.test.tsx 新用例双分支覆盖。

六、边界与不做
- 只改桌面显示层；core 工具的路径解析语义本就正确，不动。
- ACP 通道不绝对化，只标注（基准对桌面不可知）。
- 预算说明：8 步用满后停止；两处留为推断 / 实现时确认——worker-wiring.ts:159 的 cwd 实参、chat 页上层的 workspace 数据源。
