import { ReportContext } from './workers/execution-report';
import { useEffect, useMemo, useState } from 'react';
import { ArrowDownIcon, Settings2Icon } from 'lucide-react';
import { useConnectionStatus, useBusy, useCompacting, useCompactionQueued, usePendingInquiry, useContextUsage, useActiveWorkers, useAllTasks, useTasks } from '@/renderer/shared/lib/store';
import { router } from '@/renderer/shared/lib/router';
import { wayang } from '@/renderer/shared/lib/wayang-api';
import { beginNewSession, isLazyNewPending, submitInput } from '@/renderer/shared/lib/session-lazy';
import { describeSendFailure, pendingOutbox } from '@/renderer/shared/lib/pending-outbox';
import { AppHeader } from '@/renderer/shared/components/shared/app-header';
import { ChatArea } from './chat-area';
import { useAtBottom } from './use-at-bottom';
import { Composer } from './parts/composer';
import { AskPanel } from './parts/ask-panel';
import { SessionMenu } from './parts/session-menu';
import { Button } from '@/renderer/shared/components/ui/button';
import { WorkerIndicator } from './workers/worker-indicator';
import { WorkerPanel } from './workers/worker-panel';
import { WorkerSidePage } from './workers/worker-side-page';
import { SkillCatalogProvider } from './prompt-editor/use-skill-catalog';
import { useWorkerPanel } from './workers/use-worker-panel';
import { useUiStore } from '@/renderer/main-window/stores/ui-store';
import './chat-page.scss';

/**
 * 主对话页（页面编排层），整页左右两块：
 * - 左块：header 复用 AppHeader（48px、拖拽区、红绿灯区、logo），右侧注入 worker 指示器
 *   （恒展示；卡片面板的入口，紧跟固定 / 收起按钮）+ 设置入口 + 会话切换；header 下面是
 *   一行两栏，顺序固定：ChatArea（居中阅读栏）→ worker 卡片面板（固定态才占宽度；悬浮态是
 *   浮在对话区上的玻璃片）。底部按 pendingInquiry 切换 AskPanel / Composer
 *   （ask_user_question 等待回答时，回答面板占输入栏的位置）；
 * - 右块：worker 会话侧边页（tab），通到窗口顶——header 不延伸过来，它的 tab 栏就是自己的
 *   标题栏（整条可拖动窗口）；
 * - 设置页经 lib/router 独立路由（/settings），本页只负责发起导航；
 * - 回底按钮挂在 composer 浮层容器内（CSS 相对锚定 bottom-full，
 *   浮层伸缩自动跟随）——atBottom 状态经 useAtBottom 上提到页面层接线。
 */
export function ChatPage() {
  const busy = useBusy();
  const compacting = useCompacting();
  const compactionQueued = useCompactionQueued();
  const pendingInquiry = usePendingInquiry();
  const contextUsage = useContextUsage();
  const activeWorkers = useActiveWorkers();
  const tasks = useTasks();
  const allTasks = useAllTasks();
  const connection = useConnectionStatus();
  const { atBottom, scrollToBottom } = useAtBottom();
  const panel = useWorkerPanel();
  const [reportRequest, requestReport] = useState<{ workerId: string; taskId: string }>();
  const { openWorker } = panel;
  const reports = useMemo(() => ({
    tasks: new Map(allTasks.map(task => [task.id, task])),
    open(workerId: string, taskId: string) {
      openWorker(workerId);
      requestReport({ workerId, taskId });
    },
  }), [allTasks, openWorker]);
  // 发送失败回填的目标：composer 草稿在 UI store（不在 Composer 的本地 state），页面层直接写。
  const { sessionView } = useUiStore();
  // 换会话：上一场的 worker 都不在了，卡片面板和侧边页一起收掉。
  const { reset } = panel;
  useEffect(() => {
    reset();
    requestReport(undefined);
  }, [reset, connection.sessionId]);

  return (
    // skill 列表：composer 的 `/` 候选面板和用户气泡里的引用块共用（issue 128 2.6）。
    <SkillCatalogProvider sessionKey={connection.sessionId} phase={connection.phase}>
    <ReportContext.Provider value={reports}>
    <div className="flex h-full bg-background">
      {/* 左块：header + 对话区。worker 侧边页在它右边通到窗口顶，所以 header 只包住这一块。 */}
      <div className="relative flex min-w-0 flex-1 flex-col">
        <AppHeader
          right={
            <>
              <WorkerIndicator panel={panel} count={activeWorkers.length} />
              <Button size="icon-sm" variant="ghost" aria-label="打开设置" title="设置" onClick={() => router.navigate('/settings')}>
                <Settings2Icon />
              </Button>
              <SessionMenu disabled={busy} />
            </>
          }
        />

        {connection.phase === 'crashed' && (
          <div className="border-b border-destructive/30 bg-destructive-soft px-4 py-2 text-xs text-destructive">
            {connection.detail ?? 'server 已退出'}
          </div>
        )}

        {/* 两栏顺序固定：controller 会话列表 → worker 卡片面板（固定态）。
            悬浮态的玻璃片浮在这一行的右上角，不占宽度。 */}
        <div className="relative flex min-h-0 flex-1">
          <div className="wayang-chat-column chat-column relative flex min-w-0 flex-1 flex-col" data-panel={panel.mode === 'pinned' ? 'pinned' : undefined}>
            <ChatArea busy={busy} compacting={compacting} />

            <div className="wayang-chat-footer absolute inset-x-0 bottom-0 z-20">
              {pendingInquiry ? (
                <AskPanel pending={pendingInquiry} onAnswer={(answer) => void wayang.answerInquiry(answer)} />
              ) : (
                <Composer
                  busy={busy}
                  compacting={compacting}
                  compactionQueued={compactionQueued}
                  connection={connection}
                  activeWorkers={activeWorkers}
                  tasks={tasks}
                  contextUsage={contextUsage}
                  onSubmit={(text) => {
                    // issue #158 §2.1：同步生成 UUID 并写入本地待发表——正文在第一次异步等待前上屏；
                    // 点击时的 busy/compacting 只决定这条消息的初始展示（待处理分区还是普通尾部行）。
                    // 条目归当前视图/会话身份（懒创建期是本地视图 id），ChatArea 按身份过滤。
                    if (!connection.sessionId && !isLazyNewPending()) beginNewSession();
                    const uuid = crypto.randomUUID();
                    pendingOutbox.add({ uuid, text, queued: busy || compacting, scope: pendingOutbox.scopeFor(connection.sessionId) });
                    // 发送失败（rejected / conflict / unknown）——审查追加，维护者简化设计「发失败能不能把
                    // 原文回填回 composer」：失败行不展示，正文回填 composer（空则置入，非空则空行追加），
                    // 条目离开待发表且不记 committed（服务端是否已收由对账裁决）。不加 toast。
                    const failed = (failure: { error: string; retryable: boolean }): void => {
                      pendingOutbox.markFailed(uuid, failure.error, failure.retryable);
                      sessionView.appendComposerText(text);
                      pendingOutbox.discard(uuid);
                    };
                    void submitInput(text, uuid)
                      .then((res) => {
                        if (res.ok) pendingOutbox.markAccepted(uuid);
                        else failed(describeSendFailure(res));
                      })
                      .catch(() => failed({ error: '发送结果未知', retryable: true }));
                  }}
                  onAbort={() => void wayang.abort()}
                  overlayTop={
                    // overlayTop 插槽的第一个用户：回底按钮（非底部才挂）。
                    // 未来的指令输入浮层等同模式接入，见 composer.tsx 层级契约。
                    atBottom ? undefined : (
                      <Button
                        variant="outline"
                        size="icon"
                        onClick={scrollToBottom}
                        aria-label="滚动到底部"
                        title="回到底部"
                        // 下外边距自己带：浮层容器没有 gap，空的面板容器才不会把它顶起来。
                        className="pointer-events-auto mb-2 rounded-full shadow-sm"
                      >
                        <ArrowDownIcon />
                      </Button>
                    )
                  }
                />
              )}
            </div>
          </div>
          <WorkerPanel panel={panel} workers={activeWorkers} />
        </div>
      </div>

      {/* 右块：worker 会话侧边页，一个 worker 一个 tab。 */}
      <WorkerSidePage reportRequest={reportRequest} panel={panel} workers={activeWorkers} tasks={allTasks} />
    </div>
    </ReportContext.Provider>
    </SkillCatalogProvider>
  );
}
