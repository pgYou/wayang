# 单个任务的开发与交付

## 任务的交付与验收

**本次任务是否完成，看约定的交付物是否通过验收。** 需求的排期、实现和合入状态分别记录。例如，方案交付后，本次设计任务可以结束，需求仍可待排期、待实施。若约定交付完整实现，只有方案或部分代码时应标明未完成。

开工前按用户要求确定本次交付物和验收条件。**技术方案可以独立交付**，排期和是否开始编码分别决定。按[并行工作流](parallel.md)选择分支起点和 PR 目标。待排期方案放在 `docs/develop/unscheduled/`，已排期方案放在 `docs/develop/<产品>-vX.Y.Z/`。

- **交付技术方案**。结合现有代码说明问题、目标与范围、建议改法及取舍、涉及的模块或接口、风险与验收方法。标明待决问题，让评审人能判断方案是否可行、后续如何实施和验证。核对引用路径和关键假设，提交方案 PR 供评审即可完成本次任务。用户只要求方案时，到此停止，等明确启动实施后再编码。
- **交付实现**。按确认的方案完成代码和必要测试，迭代中运行针对性检查，交付前按下文测试规范验证。PR 写明改动范围、验收结果与遗留限制，由维护者 review 和合并。

仅交付方案的 PR 写明「仅交付方案，尚未实施」。关联后续仍需开发的 issue 时用 `Refs #N`，避免合入方案就关闭需求。后续实施沿用已有方案，按实际进展更新文档。

### 临时文件与中间产物

- worker 的临时文件与中间产物统一放任务 workspace 内的 `.agents/tmp/`（`.agents/` 已加入 `.gitignore`，整体不提交）。
- 不要用 `/tmp`：它不在 workspace 内，每条命令都会触发跨目录审批。
- 不要用 `~/.wayang/`：0.8.3 起该目录已从敏感列表放行，但它属于运行时数据目录（会话、审计），不是临时区；中间产物不要混进去。
- 仓库根的 `.wayang-desktop/`（desktop `pnpm run dev` 的运行期数据与日志，已 gitignore，含配置里的密钥）同样是运行期数据目录，不是临时区，中间产物不要放进去。
- 需要长期保留的产物放任务 workspace 内的正常路径并纳入版本控制，不要留在 `.agents/`。

### 问题跟踪与 PR 关联

**未排期的独立单任务 PR 标题必须以 `WIP: ` 开头**，例如 `WIP: feat(core): 支持 Controller 同一步收尾`。仅交付方案和交付实现都适用。只要尚未纳入版本，即使开发和验证已完成，也要保留前缀。GitHub Draft 状态可选，设为 Draft 仍须加前缀。

- 开发过程中发现的问题（bug、体验缺陷、设计疑问、待验证的假设）先提交 issue 记录，写清现象、影响、期望行为与验收标准；不要用对话记录或 TODO 注释代替 issue。
- 目标为 main 的 PR 正文引用对应 issue：修复类用 `Fixes #N`（合入默认分支 main 后自动关闭），关联类用 `Refs #N`；并在 PR 描述里说明改动范围与验收结果。
- 一个 PR 可以关联多个 issue，但主 issue 只写一个（放在开头的 Fixes/Refs）。
- 问题解决后回填 issue：结论、关联 PR 链接；确认无需再跟进时再关闭。
- 需求范围与版本的关系：issue 纳入某个版本时，同步写进该版本 CHANGELOG 段落的规划里（见「版本规划」）。
- 直接合入 release 分支时（不走 PR），相应的合入 commit 信息必须引用 issue（`Fixes #N` 或 `Refs #N`），并在合入说明里写清改动范围与验收结果。

## Before Implementing, Confirm the Approach

- **Stop and describe your planned approach in 2-3 sentences before making significant changes**, especially to core architecture, state management, or agent patterns.
- If the user has already explained the architecture, **restate your understanding** before coding to confirm alignment.
- **Do not assume fixed phase counts or agent-specific patterns** unless the user explicitly states them. Ask first.
- If the user interrupts or rejects your approach, **stop immediately, ask for clarification, and restart** — do not iterate on the same wrong direction.
- **Before designing custom machinery around a library, survey its existing capability surface.** Read the installed package's `.d.ts` and, when semantics matter, the bundled implementation under `node_modules/<pkg>/dist` — they are the source of truth, not memory. A restructure or hand-rolled loop is only justified after confirming no built-in hook or option covers the need (e.g. AI SDK `prepareStep` for per-step message injection replaces a custom step loop; claude-agent-sdk's `createSdkMcpServer` for custom worker tools replaces `canUseTool` interception of virtual tool names).

## Testing Conventions

- **Run the full test suite after modifying core modules** (state management, controllers, workers, agent loop).
- **Mock state should be self-contained** — do not rely on shared mutable mock state between tests.
- **Avoid same-second assumptions** in test IDs or timestamps — use unique prefixes or UUIDs.
- **When writing tests for async/streaming behavior**, account for timing variability and signal type correctness.
- **After fixing bugs discovered during testing, re-run the suite** to confirm no regressions.

## 测试强度

desktop-v1.2.0 发版 CI 的 `pnpm test` 被一条 30s 用例（真实计时器 + 真实 HTTP）拖到超时、runner 跑崩，发版中断。单测的职责是快速、确定性地给反馈，不是压 runner。以下为纪律：

- **单测默认确定性**：用 fake timers / 事件驱动等待；禁止真实 `sleep`、真实计时轮询（如 `wait(…, 30_000)`）、真实网络与起服务；文件系统只用 `mkdtemp` + 用例内清理。
- **真实进程 / 真实 HTTP / 真实计时器的集成测试走 e2e 车道**：`e2e/**/*.test.ts` + `e2e.config.ts`（testTimeout 90s / hookTimeout 30s），`pnpm run test:e2e`（先 build、against dist，CI 单独 step），不进默认 `pnpm test`。
- **单条用例超时上限 10s**（vitest 当前默认 testTimeout 5s / hookTimeout 10s，各包 `vitest.config.ts` 均未覆盖）；不得靠调大超时掩盖慢——用例慢先改设计，存量 >10s 的显式放宽只减不增。
- **整套 `pnpm test` 时长目标**：packages 全部 ≤ 3 分钟 runner 时间。这是目标不是硬卡：超了先定位慢用例，不加 CI timeout。
- **并发度**：vitest worker 维持默认（按 CPU 数、`fileParallelism` 开），不在包内再调高；runner 吃不消时优先给慢包设 `maxWorkers`（建议 ≤4），不动超时。
- **新增测试若突破以上任一条**：PR 描述必须写明原因与已尝试的替代方案，按「Before Implementing, Confirm the Approach」先问再合。
- **放宽处注释写明原因即可**（如「真实子进程 e2e」），不写「见 PR 正文」。
