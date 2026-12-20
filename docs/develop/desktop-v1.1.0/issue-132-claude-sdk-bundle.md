issue #132 实施方案：claude-agent-sdk 驱动随桌面包内联（desktop 1.1.0）

0 结论摘要

- 根因链已逐环落到 file:line（第 1 节），与 issue 判断一致：SDK 是 core 的依赖、被桌面构建强制外置，但桌面包内没有任何位置能解析它。
- 采用 issue 的做法：只删 apps/desktop/electron.vite.config.ts:13 的 include，让 SDK 驱动（sdk.mjs）随 core 内联成 out/main/chunks/sdk-*.js；cli.js 与 vendor/ 继续不随包。
- 既有分支 fix/desktop-claude-sdk-bundle 只完成了步骤 1 且未提交，可直接对接（第 3 节）。
- 合入前需维护者拍板 3 件事：SDK 许可、core 旧注释是否随本修复改、是否为 1.0.x 出 hotfix（第 5 节）。
- 标注约定：实测 = 本次从 release/desktop/1.1.0（597a6b3）提交内容或 fix worktree 直接读到；issue 自述 = 取自 #132 正文、本次未复核；推断 = 据配置与工具行为推理、未执行验证。

1 现状机制

1.1 依赖声明与 core 产物
- packages/core/package.json:7-18 的 dependencies 含 "@anthropic-ai/claude-agent-sdk": "^0.2.98"（:9）。【实测】
- packages/core/tsup.config.ts:16-31 的 thirdPartyExternals 列表含该 SDK（:20），core 的 dist 对它保持裸包名引用；该列表挂到 external 的语句在 :40 之后，本次未读。【实测列表，推断挂载点】

1.2 import 形态与失败报错点
- core 源码里对 SDK 的运行期引用只有一处动态 import：worker-cli.ts:120 的 loadClaudeAgentSdk(importer = () => import('@anthropic-ai/claude-agent-sdk'))。worker-cli.ts:109、worker-run.ts:5、worker-stream.ts:5、worker-permission.ts:6 都是 import type / typeof import，编译后不产生运行期引用。【实测】
- 「not available in this build」文案的位置：worker-cli.ts:112 的常量 SDK_NOT_AVAILABLE_MESSAGE；:120-126 把 importer 抛出的错误（打包版里是 ERR_MODULE_NOT_FOUND）包成这句。调用点在 worker-run.ts:74。【实测】
- 失败路径已有单测：claude-code-cli.test.ts:258-273（:272 断言该文案）。【实测】

1.3 桌面打包链路（问题所在）
- 主进程两个入口 src/main/index.ts 与 src/utility/server-host.ts（electron.vite.config.ts:16-19）。同一行 :13 的 externalizeDepsPlugin({ exclude: ['@wayang-ai/core', '@wayang-ai/protocol'], include: ['@anthropic-ai/claude-agent-sdk'] })：core / protocol 被内联进 bundle，SDK 被强制外置，裸 import 于是留在 out/main/utility-entry.js。:8-12 的注释把「不随包、运行时报清楚的错误」写成设计意图，与实际行为（worker 根本起不来）不符。【实测】
- 桌面包自己的运行期依赖只有 ajv、ajv-formats（apps/desktop/package.json:21-24）；stage-runtime-deps.mjs:40 的 RUNTIME_DEPENDENCIES 同样只有这两个，按解析闭包复制到 .runtime-node-modules/，再由 electron-builder.config.ts:23-31 整棵映射为包内 node_modules。SDK 既不在其中，包内就没有任何位置能解析这个裸包名。【实测】
- dev 能跑，是因为仓库根 node_modules 里有提升上去的 SDK。【issue 自述】
- 整目录解包：electron-builder.config.ts:35 的 asarUnpack: ['out/main/**']。【实测】
- 现有测试没覆盖：packaging.test.ts:128-134 只断言 dependencies 恰为 ajv / ajv-formats，对裸 import 能否解析没有断言。【实测】

1.4 CLI 侧
- apps/cli/tsup.config.ts:25 的 noExternal 把 core 内联，external 含该 SDK（:35）；apps/cli/package.json:38-40 的 dependencies 直接声明了 SDK。即 CLI 是「外置但作为真实依赖随 npm 包安装」，与桌面「外置且不随包」不同，不受本问题影响。【实测配置；CLI 实际运行未测】

2 方案细化（按 issue 做法）

2.1 选型
- A 内联 SDK 驱动（采用）。去掉 include 后，SDK 不在 apps/desktop 的 dependencies 里，externalizeDepsPlugin 默认不会外置它【推断；旁证是原注释自述「without it the SDK … would be inlined into utility-entry.js」，且 fix worktree 的构建产物里已出现 out/main/chunks/】。core 本来就被内联进主进程 bundle，rollup 顺着动态 import 解析到包入口 sdk.mjs，单独发成 chunk chunks/sdk-*.js，调用点改写成相对路径 import。sdk.mjs 只 import Node 内建模块，内联不带依赖闭包。【issue 自述】
- B 把 SDK 加进桌面 dependencies 与 RUNTIME_DEPENDENCIES（否决）。会把同一 npm 包里的 cli.js（13.5 MB）与 vendor/（33 MB）一起随包【issue 自述】，违背「用户本地安装 Claude Code」的决策，且要改 packaging.test.ts 的断言。
- C 只挑 sdk.mjs 放进 .runtime-node-modules（否决）。要手工维护包目录与 files 过滤，脆弱，相对 A 没有收益。

2.2 具体配置改动
- electron.vite.config.ts:13（worktree 版为 :18）：plugins 改为 externalizeDepsPlugin({ exclude: ['@wayang-ai/core', '@wayang-ai/protocol'] })，并改写上方注释。【fix worktree 现状】
- 不新增 asarUnpack 条目：'out/main/**' 已覆盖 chunks/；packaging.test.ts:93-103 明确禁止按文件名写 unpack（哈希 chunk 名会漂移）。
- 不动 stage-runtime-deps.mjs、electron-builder.config.ts 的 files、apps/desktop/package.json 的 dependencies，因此 packaging.test.ts:86-91、:128-134 保持原样通过。不需要 extraResources。

2.3 包体积与签名影响
- 体积：新增一个 777 KB 的 JS chunk，utility-entry.js 体积不变【issue 自述】。磁盘上落在 app.asar.unpacked/out/main/chunks/【推断】；dmg 是压缩镜像，实际增量小于 777 KB【推断，未量】。
- 签名：纯 JS 资源，不引入新的原生二进制、entitlement 或框架。现有形态是 ad-hoc（identity '-'、hardenedRuntime: false），打包后由 electron-builder 统一重签，签名配置无需改【推断，未跑 codesign 验证】。将来切 Developer ID + 公证也不涉及新类型资源【推断】。
- 许可：issue 自述 SDK 包内 LICENSE 为 "© Anthropic PBC. All rights reserved. Use is subject to the Legal Agreements"，sdk.mjs 随 dmg 分发是否符合该协议需维护者判断（LICENSE 原文本次未复核）。见 D1。

2.4 CLI 线是否受影响
- 行为零影响：改动只在 apps/desktop，外加根 pnpm-lock.yaml（新增 devDependency 会改 lockfile）【推断】。
- 注意：issue 实施步骤 5 要改 packages/core 下两个文件的注释。按 AGENTS.md「发版只看实际 diff」，packages/core 出现 diff 就会连带要求 CLI 线 bump 发版；且规则写明不要在一条产品线里夹带另一个产品的改动。建议本修复不动 packages/core，旧注释留到 CLI 线顺手改（见 D2）。

3 与 fix/desktop-claude-sdk-bundle 的对接

3.1 实测现状
- worktree /Users/pgyou/src/wayang/wayang-claude-sdk，分支 fix/desktop-claude-sdk-bundle，HEAD 597a6b3，与 release/desktop/1.1.0 同一提交，零提交差异。
- 未提交改动仅 apps/desktop/electron.vite.config.ts（+11/−6）：去掉 include；注释改写为「SDK 驱动随 core 内联成 chunk；cli.js / vendor 不随包；Never externalize the SDK」。
- 无 untracked 文件、无 stash。步骤 2 的自检脚本不存在；package.json、packaging.test.ts、core 注释、CHANGELOG、docs 均未改。
- worktree 里留有被忽略的构建产物：apps/desktop/out/（out/main/ 下有 index.js、mcp-bridge-entry.js 与 chunks/ 目录）、apps/desktop/release/、.runtime-node-modules/。chunk 文件名与体积未取到，issue 表格里的 777 KB 与 dist:dir 结果本次未复核。
- 门槛（lint / vitest / build）在该 worktree 未运行。

3.2 完整性判断与对接方式
- 对照 issue 的 6 个实施步骤：完成 1/6（步骤 1，未提交），无新增测试。
- 可直接对接，不要重做步骤 1，也不要另开分支。路径：在该 worktree 继续做步骤 2–6，提交后回主仓（当前就检出 release/desktop/1.1.0）执行 git merge --no-ff fix/desktop-claude-sdk-bundle 并推送，再按 AGENTS.md 清理 worktree。

3.3 基于该分支的验收清单（合入前逐项确认）
- (1) 步骤 1 的改动保持为 worktree 现状这一份，无额外改动混入
- (2) 步骤 2：apps/desktop/scripts/check-external-imports.mjs 已新增，规格见 C2
- (3) 步骤 3：dist 与 dist:dir 已插入自检，packaging.test.ts 的字符串断言同步
- (4) 步骤 4：packaging.test.ts 新增断言（脚本存在、顺序在 staging 之后）
- (5) 步骤 6：CHANGELOG 1.1.0「问题修复」一条，configuration.md claude-code 小节一句
- (6) D1–D3 已由维护者确认
- (7) 4.2 的 A1–A7 全部有执行记录
- (8) 合入 commit 引用 issue（直接合入 release 线，按 AGENTS.md 写 Fixes #132），git status 无遗留

4 改动清单与验收映射

4.1 改动清单
- C1 apps/desktop/electron.vite.config.ts：已在 worktree 完成，待提交（见 2.2）。
- C2 新增 apps/desktop/scripts/check-external-imports.mjs（构建后自检）：输入 out/main 下递归全部 .js（必须含 chunks/ 子目录）与 .runtime-node-modules；appDir 解析沿用 stage-runtime-deps.mjs:37。解析：静态与动态 import 用 es-module-lexer；require() 字面量在去掉块注释后用正则匹配。判定：非相对路径、非 Node 内建、非 electron 的裸包名，必须能在 .runtime-node-modules 下找到 <包名>/package.json，否则非零退出并列出包名与所在文件。scoped 包取前两段。已知盲区写进脚本注释：ajv 生成代码运行期 require 的 ajv/dist/runtime/* 无法静态发现。不能用正则扫 import：bundle 内联代码的注释里有 require('micromatch')、from 'yaml' 之类文本，正则版在 1.0.1 产物上误报 10 个包名，解析器版只报真正的 1 条。【issue 自述】
- C3 apps/desktop/package.json：devDependencies 增加 es-module-lexer（目前只是 vite 的传递依赖）；dist 与 dist:dir（:18-19）在 stage-runtime-deps.mjs 之后、electron-builder 之前插入 node scripts/check-external-imports.mjs。
- C4 apps/desktop/src/main/__tests__/packaging.test.ts：:137-139 的 tail 字符串断言跟着改；新增断言（自检脚本存在、在 dist 脚本里排在 staging 之后）；建议补充（超出 issue 字面步骤，见 D4）：自检脚本单测——(a) 悬空裸 import 非零退出并报包名与文件；(b) 能解析时退出 0；(c) 注释里的 require('micromatch') 不误报；(d) 动态 import、node: 内建、electron 不误报。
- C5 packages/core 旧注释（worker-cli.ts:114-119、worker-run.ts:72-73）：建议不在本次改，见 D2。loadClaudeAgentSdk 与其测试保留，作为 import 失败时的兜底文案。
- C6 文档：apps/desktop/CHANGELOG.md 的 1.1.0「问题修复」下补一条；docs/guides/configuration.md 的 claude-code 小节补一句「打包版桌面端可用，前提是本机装有 CLI」。
- C7 可选：apps/desktop/README.md:68-72 运行时 node_modules 段落补一句「SDK 驱动已内联，并有构建后自检」。

4.2 验收映射（issue #132 验收逐条）
- A1 pnpm run desktop:dist:dir 成功，自检输出 OK → C2、C3。仓库根执行（turbo run dist:dir --filter=@wayang-ai/desktop；dist任务 cache: false 每次真跑）。通过标准：退出码 0 且出现自检 OK 行。
- A2 打包后的 out/main/*.js 没有无法解析的裸 import → C2 输出即证据。人工旁证：递归搜 "@anthropic-ai/claude-agent-sdk"，应只剩注释或字符串。
- A3 app.asar 内不含 cli.js、vendor/、@anthropic-ai/* → .runtime-node-modules/ 清单仍只有 ajv 一族；用 @electron/asar 列表工具搜 release 产物的 app.asar 与 app.asar.unpacked（工具可用性未核对）。
- A4 打包应用里 claude-code worker 端到端启动（必须做，唯一未覆盖环节）：1) 退出正在运行的正式版 Wayang（单实例锁）；2) pnpm run desktop:dist:dir，启动 apps/desktop/release 下的 Wayang.app（位置推断自 electron-builder.config.ts:19-20）；3) 设置页确认 claude-code worker，cliPath 指向本机 CLI，先终端 --version 验证；4) 派一个小任务；5) 期望：日志出现 [claude-cli] using CLI（worker-cli.ts:100，仅当 --version 探测成功才打；否则 :102/:105 probe failed），任务正常产出；全程不出现 "claude-agent-sdk is not available in this build"；6) 打包版与正式版同名（productName 均为 Wayang），共用同一份用户数据与配置，并使用真实 Claude 账号【推断 + issue 自述】，验证前后留意数据与额度。
- A5 cliPath 不可用时仍报 Claude Code CLI not found… → 改动不触及 resolveClaudeCli 与 probeCliVersion（worker-run.ts:79-80），行为不变。验证：cliPath 指向不存在路径再派任务，快速失败并带该文案。抛出点在 worker-cli.ts:96 之前（resolveClaudeCli 实现未读），实施时确认，并核对 claude-code-cli.test.ts 既有用例覆盖。
- A6 自检能抓到回归 → 临时把 include 加回 :13，依次跑 build、stage-runtime-deps.mjs、check-external-imports.mjs，应非零退出并指出包名与 utility-entry.js；验证后还原。若采纳 C4 单测，这条变成常驻自动化用例。
- A7 门槛全绿 → 在 fix worktree 仓库根跑 pnpm run lint、pnpm exec vitest run、pnpm run build。

5 待维护者确认
- D1 许可：sdk.mjs 随 dmg 分发是否符合 SDK 包内 LICENSE（issue 自述）。不确认则不应合入。
- D2 core 旧注释：建议本次不动 packages/core（避免触发 CLI 线发版与跨产品夹带），留到 CLI 线改；若要现在改，按 AGENTS.md 走 main。
- D3 是否为 1.0.x 出 hotfix：release/desktop/1.1.0 上 apps/desktop 版本仍是 1.0.1【实测】，1.1.0 尚未发布；1.0.0 与 1.0.1 已受影响【issue 自述】。只随 1.1.0 修，还是从 desktop-v1.0.1 切 fix 分支出 patch，由维护者定。
- D4 是否采纳 C4 单测与 C7 README 补充。

6 风险与已知局限
- R1 SDK 版本在构建时被固化进桌面包（^0.2.98 按 lockfile 解析），与 CLI 侧同源一致。
- R2 chunk 文件名带哈希：整目录解包已覆盖，不要按文件名 asarUnpack。
- R3 自检有盲区：运行期生成的 require（ajv）与变量形式 require 查不到。
- R4 es-module-lexer 必须显式声明为 apps/desktop 的 devDependency（只靠提升会随安装布局失效）。
- R5 端到端只能装机验证：构建产物与假 CLI 冒烟（issue 自述 6/6）不能替代 A4。
- R6 不在本次范围：配置 claude-code worker 时提前校验 SDK 与 CLI 可用性（issue 明确排除）。
