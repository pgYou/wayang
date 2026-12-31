# 并行需求与版本统筹

独立需求和版本主导两种模型可以并行。按每个需求的排期选择工作流。以下五个场景是示例，需求可以在任意开发阶段转入版本。主 checkout 所在分支只表示它当前承载的集成工作。

| 需求状态 | 新建分支起点 | PR base | 负责人 |
| --- | --- | --- | --- |
| 已纳入版本 | 对应产品的远端 release 分支 | 对应 release，版本总 PR 指向 main | 功能 agent 交付需求，版本主导 agent 统筹范围、CHANGELOG、验证和发布准备 |
| 独立待排期 | origin/main | main | 功能 agent 按约定交付方案或实现，维护独立 PR，维护者决定合入时间 |

## 模型一 · 独立需求

即使主 checkout 正在做桌面版本，也可以从 origin/main 为另一项需求开 feat、fix、docs 或 test 分支。用独立 worktree 开发并向 main 提 PR，按[单任务交付规范](task.md)在标题前加 `WIP: ` 并将 GitHub PR 设为 Draft。此时保留待排期状态，版本号、版本 CHANGELOG 和 tag 由后续版本规划负责。未选入本版的 PR 继续面向 main，保留原分支和文档位置。

### A. 独立方案设计

例如调研 Bash 沙箱化，从 `origin/main` 创建 `docs/bash-sandbox`，把技术选型、权限边界、兼容风险和验收方法写入 `docs/develop/unscheduled/`。按[方案交付标准](task.md)向 main 提交 PR，本次只交付方案，保留实施需求。

### B. 独立开发与修复

例如开发 Worker 执行报告用 `feat/task-report`，修复 Bash 超时悬挂用 `fix/bash-timeout`。两者都交付实现和验证结果，修复还应说明根因并覆盖回归场景。可以在方案阶段先向 main 提交带 `WIP: ` 标题前缀的 Draft PR，评审后在原分支继续实施，也可以完成实现和验证后一次提 PR。提 PR 的时机不改变验收标准。

## 模型二 · 版本主导

版本主导 agent 与维护者确认本版范围，逐项记录来源、负责人、验收标准和当前状态。同一版本可以同时接收已有成果和启动新需求，统一维护 CHANGELOG 进度总表和 release → main 总 PR。

**中途接收时从实际进度继续。** 例如 Worker 执行报告已完成数据采集，页面和测试仍在开发。维护者确认纳入后，记录已完成项、剩余工作和验证情况，按下文 D 核对分支差异、调整已有 PR 和迁移文档。保留 `WIP: ` 标题前缀和 Draft 状态，继续完成页面和测试，再提交评审。无需等到原任务全部完成才排期。

### C. 接收已有方案

例如本版决定实施 A 中的 Bash 沙箱方案。先复核方案与当前代码是否一致。

沿用已有方案，迁移到版本目录并更新索引。按实际评审状态登记进度，维护者确认后再启动实现和测试。即使方案 PR 已合入，也不能把功能记为已交付。

### D. 接收已有实现

例如 B 中的 Bash 超时修复已完成，原 PR 仍在等待评审。

1. 沿用原分支、worktree、方案和 PR。先对照目标 release 检查提交范围、依赖和冲突，尤其注意分支是否依赖 release 切出后才进入 main 的改动。与维护者确认后把原 PR 的 base 从 main 改为目标 release，复查 Files changed，避免夹带无关提交。
2. 功能负责人在原分支将方案从 `docs/develop/unscheduled/` 移到对应版本目录，修正相对链接和索引。版本主导 agent 在 CHANGELOG 总表登记原 PR，将 issue 关联移到版本总 PR。
3. 按验收标准复核已有实现，解决冲突，针对新 base 重新跑检查并交维护者 review。仅补齐评审或集成发现的缺口，无需重做方案和实现。合入 release 后更新进度，再验证与其他需求组合后的行为。

若独立 PR 已合入 main，先检查 release 是否已包含该提交。缺失时协调同步范围，避免重复应用。按实际交付补齐文档归档和 CHANGELOG。

### E. 版本内新启动需求

例如桌面版本规划时新增历史会话弹框改造，尚无独立方案或实现。

按[单任务流程](task.md)在目标 release 上开独立功能分支和 worktree，在版本目录编写方案，维护者确认后实施、测试并提交到该 release 评审。

## 所有 worktree 共用的纪律

- 主 checkout 保持干净，版本主导 agent 与维护者协调用途。并行 agent 各占一个 worktree，保留其他会话的未提交修改。
- 开任务前检查主 checkout 状态与 worktree 清单，执行 `git fetch --prune`。例如独立任务用 `git worktree add ../wayang-topic -b feat/topic origin/main`，进入新目录执行 `pnpm install`。
- 派工指定 worktree 绝对路径，跨目录访问显式配置 allowedDirs。临时文件放本 worktree 的 `.agents/tmp/`。全量测试和打包按机器负载错峰。
- PR CI 测试 merge ref，失败时同时核对 base 的变化。维护者亲手合并 PR。确认已合入且 worktree 干净后，移除 worktree，清理已完成的本地和远端分支，再执行 `git worktree prune`。

## 已排期需求的版本迭代

本节描述人（维护者）参与的发版流程，分三步：版本准备、版本规划、需求开发与合流。发版按产品拆线、版本按组解耦：

- 两条 release 线各自从 main 切、各自收口（PR → main）、各自打 tag：`release/cli/x.y.z` 管 CLI（`apps/cli` + `packages/core` + `packages/protocol` + `packages/shared`），`release/desktop/x.y.z` 管桌面端（`apps/desktop`）。
- 三组版本序列各自独立：`apps/desktop`、`apps/cli`、`packages/core` + `packages/protocol` + `packages/shared`（core、protocol 与 shared 同组、同步升降）。发版只看实际 diff：相对上一个对应 tag 没有变更的组不 bump、不占版本号、不发。
- CHANGELOG 放各自子包内：桌面端记在 `apps/desktop/CHANGELOG.md`（自 1.0.1 起），CLI 记在 `apps/cli/CHANGELOG.md`（含 ≤1.0.0 的合并历史）；根目录 `CHANGELOG.md` 只是拆分指引。

| 产品 | release 线              | 版本组                                                              | tag              | 发布物                                                                      | CHANGELOG                   |
| ---- | ----------------------- | ------------------------------------------------------------------- | ---------------- | --------------------------------------------------------------------------- | --------------------------- |
| CLI  | `release/cli/x.y.z`     | `apps/cli`、`packages/core`、`packages/protocol`、`packages/shared` | `vX.Y.Z`         | `@wayang-ai/cli` 发 npm（core / protocol / shared 内联进 bundle，不单独发） | `apps/cli/CHANGELOG.md`     |
| 桌面 | `release/desktop/x.y.z` | `apps/desktop`                                                      | `desktop-vX.Y.Z` | dmg → GitHub Release                                                        | `apps/desktop/CHANGELOG.md` |

### 版本准备

版本准备从实际 diff 出发，先定这一轮谁发版、bump 谁，再动分支与元信息：

1. 以 main 为基线找上一个对应 tag（CLI 看最新的 `v*`，桌面看最新的 `desktop-v*`），按组看 diff：
   - `git diff --name-only <上一个 v* tag> origin/main -- apps/cli packages/core packages/protocol packages/shared`
   - `git diff --name-only <上一个 desktop-v* tag> origin/main -- apps/desktop`
2. 按组决定：有变更的组 bump 对应 `package.json` 的 `version`；无变更的组不动——不占版本号、不发。此时仅检查基线，尚未合入的需求也可进入规划。收口时比较上一 tag 与 release 最终内容，三组都没变才取消发布。典型形态：
   - 只改了桌面端：只 bump `apps/desktop`，走桌面线，只打 `desktop-v*`。
   - 改了 `apps/cli`、`packages/core`、`packages/protocol` 或 `packages/shared`：bump `apps/cli` 与有变更的 core / protocol / shared（三者同步），走 CLI 线，只打 `v*`；桌面端不动。
   - 两个产品都有变更：两条线各走各的，版本号互不绑定（可以相同也可以不同）。
3. 版本主导 agent 在干净的主 checkout 从最新 origin/main 拉对应产品的 release 线并推送远端，例如 `git switch -c release/cli/1.0.1 origin/main && git push -u origin release/cli/1.0.1`。
4. 在该产品子包的 CHANGELOG 顶部（桌面 `apps/desktop/CHANGELOG.md`，CLI `apps/cli/CHANGELOG.md`）新增该版本的段落，写清版本号与日期。

### 版本规划

- 同时盘点待排期方案、面向 main 的开放 PR（含 Draft）和 issue。规划开始时先通读当前 open issue 列表（`gh issue list`），结合上一版收口情况与遗留事项，向维护者给出建议纳入本版的范围清单（可包含未建 issue 的工作项，以条目形式列出）并说明取舍理由。维护者确认纳入后再调整已有 PR 的目标分支。
- 本版新启动的需求按 issue 撰写方案（方案文档放 `docs/develop/<产品>-vX.Y.Z/`，桌面即 `docs/develop/desktop-vX.Y.Z/`，每个 issue 一份），完成后交维护者 review。方案未经维护者确认，不得开始编码实施。
- 范围确认后，以 draft 形式把规划写进对应产品 CHANGELOG 文件的新版本段落：包含本次要做的 issue、预期范围与里程碑，作为实施前的记录。
- CHANGELOG 规划草稿在引言段之后放**进度总表**：一行一个事项，列为 事项 / 方案文档 / Issue / 状态；状态词固定五种（已合入 release（PR #n）· PR 待合（#n）· 实施中 · 方案Review 待复核 · 方案draft 待批注），待推进在前、已合入在后。**任何状态变化先改总表再改条目标记**；总表与条目末尾的〔进展〕标记同为规划期元数据，收口时一并移除。
- 实施完成后按真实落地情况校准该段落：补齐条目、移除未做的项、修正描述。CHANGELOG 最终以实际交付为准，不保留与实施不符的规划文字。
- 桌面线只写 `apps/desktop/CHANGELOG.md`，CLI 线只写 `apps/cli/CHANGELOG.md`；一个 `## vX.Y.Z (日期)` 段落对应一个 tag，发版 workflow 直接取该段落（缺失即失败）。
- CHANGELOG 版本段落内的条目按「问题修复 / 体验优化 / 功能迭代」三类分小节组织，顺序固定为问题修复 → 体验优化 → 功能迭代，桌面与 CLI 同规则：修复错误行为的归「问题修复」，不改行为的显示 / 交互 / 手感改进归「体验优化」，新增能力归「功能迭代」；边界模糊的条目按主语义归类。
- 段落内若还有产品 / 模块级小节（如桌面端的「桌面端」），三类小节置于其下；小节层级不影响发版取段——`scripts/changelog-section.mjs` 只认 `## vX.Y.Z` 版本级标题。
- 版本规划定稿后，立即从 release 线向 main 开一个 PR（初稿用 Draft），不等开发完成：
  - 本版所有纳入的 issue 用 `Fixes #N` 关联到这一个 PR（多个 issue 逐行写），维护者直接下达、没有 issue 的需求以条目形式注明；总 PR 链接各需求 PR，保留独立评审记录。
  - GitHub 只在 PR 合入默认分支（main）时才自动关闭关联 issue，合入 release 线只建立关联、不关闭；收口即合并这一个 PR 到 main，本版 issue 随之统一自动关闭。
  - 不得出现「修复已合入但无 PR 关联 issue」的状态；补历史关联时用 `gh issue comment` 或编辑该 PR 正文回填 `Fixes` 引用。
- 维护者直接下达、无需单独跟踪讨论的需求，可以不建 GitHub issue，直接进入版本规划：记入 CHANGELOG 规划段（条目不带 (#N) 引用），按「调研 → 方案 → 讨论 → 实施」推进；在这个版本 PR 的正文里以条目形式注明，不写 `Fixes` 引用。已建 issue 的工作项仍按上一条约定关联。

### 需求开发与合流

- 新启动需求的 feat 分支从对应产品的 release 线切：桌面 UI → `release/desktop/x.y.z`；控制器 / CLI / 核心库 → `release/cli/x.y.z`。需要同时推进多个需求时用独立 worktree 隔离工作区（见「工作区布局」）。
- 跨产品变更（一个需求同时改桌面与 CLI / 核心），还是遵守 feat -> release -> main 的代码合流路线。比如迭代 desktop 时 需要修改core，不可避免的影响、改动。整体改动依然随 release/desktop/xxx 合流。该桌面版本合入 main 后只发布桌面端。
- 需求开发完成、跑完门槛后：尚未开 PR 且风险小的改动，与维护者确认后可在本地把 feat 分支合入对应产品的 release 线并推送（例如 `git checkout release/cli/1.0.1 && git merge --no-ff feat/xxx && git push`）；其余情况推送 feat 分支并开 PR（base = 对应 release 线），由维护者合并。风险大小拿不准就问维护者。
- issue 关联与进度跟踪统一放在版本规划时开好的那一个 release → main PR 上（见「版本规划」）；feat → release 的 PR（如有）不写 Fixes / Refs 关键字。release 线合回 main 一律走 PR。
- 开发前先确定验收标准；实现后跑完门槛（`pnpm run lint`、`pnpm exec vitest run`、`pnpm run build`）再合入 release。
- release 收口：按「版本准备」对一次 diff，只给有变更的组保留 bump（最终没变更的组撤回）；版本号与对应 CHANGELOG 段落按实际交付校准、门槛全绿后，把版本规划时开好的那一个 PR（`release/cli/x.y.z` → `main` 或 `release/desktop/x.y.z` → `main`）更新到位并取消 Draft，交维护者 review。
- 不要过度验证，小改动不跑全量验证。多轮改动 每一轮只跑局部必要验证（或者完全不用验证，比如改文案、注释等），全改完一起跑大范围验证。
- PR 由维护者 review 并合入 main；agent 不得自行合并到 main，也不得在 PR 未合并前打 tag。
- 维护者合入后：切到 main、`git pull` 拉最新，只给本次有变更的产品打 tag——CLI 线打 `vX.Y.Z`，桌面线打 `desktop-vX.Y.Z`（push tag 即正式发布，见下节）。
- 版本主导 agent 在 release 分支维护版本号和 CHANGELOG，需求文档随各自功能分支提交。

### Hotfix

- 线上问题按产品修：从出问题的那个 tag 切 fix 分支——CLI 从 `vX.Y.Z`、桌面从 `desktop-vX.Y.Z` 切 `fix/xxx`，不要从已经往前走的 release 线切。
- 修完 bump 对应包的 patch 版本、在该产品的 CHANGELOG 追加段落，门槛全绿后开 PR 回 main（`fix/xxx` → `main`），维护者合入后在 main 打 tag 发布。
- 合入 main 后，把 fix 提交 cherry-pick 回该产品当前活跃的 release 线（`git checkout release/cli/x.y.z && git cherry-pick <sha>`），避免下一次发版把修复丢掉；没有活跃的 release 线就跳过。

### 发布与 tag

tag 必须在 main 分支且已 pull 到最新后创建，不要在 release 分支上打 tag。两个产品靠 tag 前缀分流，各触发各的 workflow（`v*` 与 `desktop-v*` 互不重叠，推哪个 tag 只跑哪一条）：

| tag              | 触发                  | 结果                                                                                              |
| ---------------- | --------------------- | ------------------------------------------------------------------------------------------------- |
| `vX.Y.Z`         | `release.yml`         | 立即正式发布 `@wayang-ai/cli` 到 npm（core / protocol 内联在包里，不单独发）                      |
| `desktop-vX.Y.Z` | `desktop-release.yml` | 在 GitHub 的 arm64 macOS runner 上构建 dmg，建 GitHub Release 并挂上 `Wayang-<version>-arm64.dmg` |

只给本次有变更的产品打 tag：桌面线收口只推 `desktop-v*`，CLI 线收口只推 `v*`。两条线的版本号互不绑定，各自独立发版。

npm 发布由 tag 驱动，只有两种入口，语义完全不同：

- push 形如 `v1.0.1` 的 tag：立即正式发布到 npm。没有 dry-run、没有二次确认，推送即生效。
- 手动 workflow_dispatch：`dry_run` 默认 `true`，只执行 `npm publish --dry-run`；要正式发布必须把 `dry_run` 显式设为 `false`。

桌面端的手动 workflow_dispatch 是演练：只构建、把 dmg 作为 workflow artifact 上传，不建 Release。

发布前置条件：

- tag 名与对应包的 `version` 一致：npm 是 `v` + `apps/cli` 的版本（不一致会在 `Verify tag matches apps/cli package version` 步骤失败），桌面端是 `desktop-v` + `apps/desktop` 的版本（tag 所在的提交还必须在 main 上，workflow 会校验）。
- 空变更防护：`v*` tag 相对上一个 `v*` tag 在 `apps/cli`、`packages/core`、`packages/protocol`、`packages/shared` 下没有任何 diff，`release.yml` 失败；`desktop-v*` tag 相对上一个 `desktop-v*` tag 在 `apps/desktop` 下没有任何 diff，`desktop-release.yml` 失败。没变更就别打 tag（见「版本准备」）。
- CHANGELOG 已按实际交付校准：`release.yml` 要求 `apps/cli/CHANGELOG.md` 有该版本的段落；桌面端的 Release 说明直接取自 `apps/desktop/CHANGELOG.md` 的该版本段落，找不到就中止。
- `pnpm run lint`、`pnpm exec vitest run`、`pnpm run build` 全绿。

改 workflow 的 `run:` 块时，变量展开一律写 `${VAR}`：macOS runner 的 `run:` 用的是系统自带的 bash 3.2，`$VAR` 后面紧跟非 ASCII 字符时它会把该字符的第一个字节并进变量名——展开为空、字符成乱码（1.0.0 桌面端 Release 说明的首行就栽在这里）。验证 `run:` 块要把它抽出来用 `/bin/bash` 真正执行一遍，`bash -n` 查不出这类问题。

### 工作区布局

- 主仓常驻当前活跃产品的 release 线（`release/cli/x.y.z` 或 `release/desktop/x.y.z`），不用于直接开发需求；它承担合流与发布收口的角色（正式发布在 main 上打 tag）。两条线同时活跃时，另一条线用独立 worktree 检出，例如 `git worktree add ../wayang-release-desktop release/desktop/x.y.z`。
- 本版新启动的需求在独立 worktree 的功能分支上开发，worktree 从对应产品的 release 线拉出，例如 `git worktree add -b feat/xxx ../wayang-xxx release/desktop/x.y.z`；并行需求各占一个 worktree。
- 同一个分支只能被一个工作区检出：release 线由主仓（或挂它的那个 worktree）检出，需求 worktree 只挂各自的任务分支。
- 需求完成后依照上文「需求开发与合流」选择 PR 或经维护者确认的本地合流。
- 合流后清理：`git worktree remove ../wayang-xxx` 并删除已合入的功能分支，保持 `git worktree list` 只有主仓与在进行中的需求。
- **feat worktree 与任务 workspace（权限坑）**：实施类任务若使用 feat worktree（`git worktree add` 建在主仓旁的兄弟目录），派工时 add_task 的 `workspace` 应直接指向该 worktree（先建目录再派），或显式传 `allowedDirs: [worktree路径]`。原因：任务的默认 workspace 是主仓，worktree 是其兄弟目录，`task-workspace` 规则的严格包含判断不命中，worker 的每次文件编辑都会逐个升级到权限询问。`add_task` 的 workspace/allowedDirs 与用户配置的 `permission.globalAllowedDirs` 是彼此独立的入参，不会互相合并；要让 `~/src/wayang` 下目录静默放行，全局做法是在设置里配置 `permission.globalAllowedDirs`（权限 → 共享访问目录）。已派发任务的 scope 固定，改派工参数需重新 add_task。
