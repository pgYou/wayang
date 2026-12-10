desktop-v1.1.0 · composer 输入草稿全局化方案（MobX UI store）

> 维护者直接需求（无 issue，CHANGELOG 规划段「体验优化」条目：composer 输入草稿跨页面保留）。决策：渲染层 UI 状态采用 MobX（mobx + mobx-react-lite），WayangStore 保持纯服务端镜像不动。基线 main @ 7b4ae8a，2026-12-10。

## 一、现象与根因（file:line 实证）

- 现象：composer 输入内容在切到设置页再返回后丢失；pendingInquiry 到来时同样丢失。
- 根因一：输入非受控——Composer（parts/composer.tsx:95-106）只给 Sender 传 onSubmit/onCancel，不传 value/onChange，文本存在 Sender 内部 useState（shared/components/ui/sender.tsx:159，defaultValue 默认 ''）。
- 根因二：Composer 会被卸载——chat-page.tsx:77-79 在 pendingInquiry 到来时用 AskPanel 替换整个 Composer；页面切换（设置页）同理卸载。组件卸载 = 内部 state 灭。
- 附带确认：WayangStore（renderer/shared/lib/store.ts:48）是纯手写 Map + Set + useSyncExternalStore 的服务端镜像 store，11 个 slice 全部来自服务端契约（ipc-contract.ts STATE_SLICE_PATHS），rehydrate 先 clear 全部 key 再拉快照（store.ts:138-142），resetSlices 同样全清（:100-104）——本地 UI 状态放进去会被重连清空，且污染「slice 一切来自服务端」的不变量。渲染层目前零状态库（运行时依赖仅 ajv），无全局 UI store 先例。

## 二、决策

- 维护者拍板：composer 草稿及今后的渲染层 UI 状态用 MobX 建独立 store（维护者熟悉 MobX），接受其成为仓库首个 UI 状态库依赖；不改造 WayangStore（避免为绕过自身不变量打补丁，也保持服务端镜像语义纯净）。

## 三、设计

1. 依赖：apps/desktop 新增 dependencies mobx 与 mobx-react-lite（最新稳定版）。
2. store 文件：apps/desktop/src/renderer/shared/ui-store/composer-draft-store.ts（命名可对齐现有目录风格调整）——模块级单例：
   - `composerDrafts: ObservableMap<string, string>`（key = sessionId，value = 输入文本）：按会话维度存草稿，切换设置页/worker 面板后返回原会话草稿还在；不同会话互不串。
   - actions：`setDraft(sessionId, text)`、`clearDraft(sessionId)`（消息提交成功后调用）。
   - hook：`useComposerDraft(sessionId)`（observer + 返回 [draft, setDraft, clearDraft]）。
   - 清理时机：会话删除时可清对应条目（可选，首版可不做——泄漏量级仅几个字符串）；不做 TTL。
3. Composer 受控化：composer.tsx 给 Sender 补 value/onChange（sender.tsx 需暴露受控 props——现仅 defaultValue，:136/:159 需小改），值与写入走 useComposerDraft(chatPage 当前 sessionId)；onSubmit 成功路径里 clearDraft。
4. 不动的东西：WayangStore 零改动；AskPanel 替换 Composer 的行为保留（草稿在 store 里，回来即恢复）；session-lazy 的 rehydrate 与本 store 无交集。
5. 测试：composer-draft-store 单测（set/get/clear/按会话隔离）；composer.test.tsx 扩展「输入 → 切页 → 返回 → 草稿仍在」与「提交后清空」。

## 四、改动清单

- apps/desktop/package.json：+mobx、+mobx-react-lite。
- 新增 renderer/shared/ui-store/composer-draft-store.ts（约 40 行）。
- parts/composer.tsx：受控化接线（约 5 行）。
- shared/components/ui/sender.tsx：暴露 value/onChange 受控 props（约 10 行，保持 defaultValue 向后兼容）。
- chat-page.tsx：传 sessionId 给 composer 链路（若尚未有，约 2 行）。
- 测试两个文件（新增 + 扩展）。

## 五、验收

1. 输入文本后切设置页再返回，文本保留。
2. pendingInquiry 出现又消失后，草稿保留。
3. 发送成功后当前会话草稿清空；切换会话各自草稿独立。
4. 现有 composer/sender 测试全绿，新增测试覆盖上述行为。

## 六、风险

- MobX 成为仓库第一个 UI 状态库（维护者知情决策）；后续 UI 状态统一走此模式，避免碎片化。
- Sender 受控化需确认其内部现有行为（快捷键、忙碌态）不被破坏——composer/sender 现有测试兜底。
