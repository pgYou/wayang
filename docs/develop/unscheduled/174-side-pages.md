# 桌面端通用侧边页（#174）

## 交互

开关始终在窗口右上角。收起时放在会话菜单右侧，用竖线分隔。展开后它位于侧边页标题栏最右侧。收起只隐藏页面，再次展开恢复选中项。切换会话时保留窗口内的宽度与开合状态，清空页签。

未选中页面时显示 Home。Home 不占页签，按「打开」分组展示图标、名称、说明和操作按钮。首期只有 Worker 列表入口。点加号回 Home 并保留页签。关闭选中页优先选左邻，其次右邻，最后一个页签关闭后回 Home。

悬停 Worker 指示器预览当前卡片，点击指示器打开列表。预览卡片、列表卡片和历史记录都能直达详情。

## 状态与扩展

以下路径相对 `apps/desktop/src/renderer/main-window/`。

- `stores/side-pages.ts` 定义页面参数、去重键和状态。UiStore 持有 SideLayout，SessionViewStore 持有 SideTabs。实际会话身份变化由 App 现有订阅处理。确认新会话时，SessionMenu 通知 ChatPage 立即清空页签，覆盖服务端延迟创建会话的间隔。
- `components/use-side-panel.ts` 连接两种状态并处理收起过渡。`components/side-panel.tsx` 负责 Home、页签、开关和调整宽度。展开过渡结束才启用标题栏拖动区，收起过渡结束卸载内容。
- 新增类型时扩充 SidePage 和 pageKey，在 `pages/chat/workers/worker-side-page.tsx` 的 registry 注册页签构造函数。提供 home 元数据即可出现在 Home，需要实例参数的详情页由业务入口打开。仅渲染当前内容，未激活的详情不订阅会话。
- 列表全会话唯一，详情按 workerId 去重。多阶段 worker 复用会话，历史行额外携带 taskId，确保展示所选任务的结果或错误。

## 数据与验证

`useAllTasks` 已提供本会话全部终态任务。历史列表按完成时间排序，缺失时回退开始、创建时间。排队即取消且没有 worker 身份的任务不产生历史 worker。使用 workerSessionId，缺失时回退 workerTranscriptId。列表本地筛选，无需单独的分页接口。会话内容继续走原有分页和订阅。

回归覆盖空态、三种终态、排序筛选、页签去重和邻页选择、切换会话、悬浮与收起、详情结果及会话订阅。Electron 上额外检查展开与收起后标题栏按钮可点，防止窗口拖动区截获点击。
