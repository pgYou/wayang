import { useCallback, useState, type ReactNode } from 'react';
import { observer } from 'mobx-react-lite';
import type { ActiveWorkerInfo, ContextUsage, TaskDetail } from '@wayang-ai/protocol';
import type { ConnectionStatus } from '@/shared/ipc-contract';
import { Sender } from '@/renderer/shared/components/ui/sender';
import { useComposerDraft, useUiStore } from '@/renderer/main-window/stores/ui-store';
import { ContextRing } from './context-ring';
import { useComposerHeight } from './use-composer-height';
import { PromptEditor, type PromptEditorHandle } from '../prompt-editor/PromptEditor';
import { cn } from '@/renderer/shared/lib/cn';
import './composer.scss';

/**
 * Composer——消息撰写区（邮件/IM 领域行话：输入框及其周边
 * 操作件的整块组合，非「组合器」）。职责：
 * - 悬浮卡片容器（wayang-composer-float：顶部柔光 + 底部遮蔽）fixed 在对话流底部，
 *   不占滚动流布局——ChatArea 靠底部 padding 保证最新内容不被遮挡，padding 由卡片的
 *   实测高度算来（useComposerHeight 把它写到对话列容器的 --composer-height）；
 * - 输入区是 PromptEditor（Lexical，文字与 skill 引用块混排），外壳用 Sender；连接态 / 任务 /
 *   worker 计数走 prefix 插槽，上下文圆环走 suffix 插槽；
 * - overlayTop 插槽：「浮在卡片上缘之上」元素的统一挂载层（回底按钮等）。层由本组件锚定
 *   （bottom-full，卡片伸缩自动跟随，无需 JS 测量）；挂什么由 chat-page 决定，本组件不感知
 *   业务。层容器 pointer-events-none，悬浮元素自行声明 pointer-events-auto。
 *   `/` 候选面板也挂在这一层：本组件放一个容器（panelHost），面板经 portal 进去，所以它
 *   永远贴着卡片上缘、不挤动布局。层里不用 gap——空容器不能把回底按钮顶起来，间距由各
 *   元素自己的下外边距给。
 * - 草稿不放在本地 state：读写主窗口 UI store（session-view 的 composerText / composerState）。
 *   本组件会被卸载（切到设置页、pendingInquiry 时被 AskPanel 顶替），卸载后草稿仍在、重挂载
 *   即恢复（引用块随编辑器状态原样回来）；提交即清空，换会话由 App 的身份订阅整组重置。
 */

interface ComposerProps {
  busy: boolean;
  /**
   * The controller is compacting its context (on its own, or from the context
   * ring's button). It is not `busy`: input stays open and is queued until the
   * compaction ends — the loop awaits any compaction in flight before it
   * processes signals, whichever caller started it — so the status line says
   * what is happening (issue #101).
   */
  compacting?: boolean;
  /**
   * A compaction asked for while a turn was running waits for the turn to end
   * (compaction-queue-mid-turn); only the context ring's button shows it.
   */
  compactionQueued?: boolean;
  connection: ConnectionStatus;
  activeWorkers: ActiveWorkerInfo[];
  tasks: { pending: TaskDetail[]; running: TaskDetail[]; completed: TaskDetail[] };
  contextUsage: ContextUsage | null;
  onSubmit: (text: string) => void;
  onAbort: () => void;
  /** 悬浮在卡片上缘之上的元素层（回底按钮等），见组件注释。 */
  overlayTop?: ReactNode;
}

function phaseLabel(phase: string): string {
  switch (phase) {
    case 'ready': return '已连接';
    case 'reconnecting': return '重连中…';
    case 'restarting': return '重启中…';
    case 'degraded': return '降级中…';
    case 'fatal': return 'server 已退出';
    case 'crashed': return 'server 已退出';
    case 'stopped': return '已停止';
    default: return '连接中…';
  }
}

export const Composer = observer(function Composer({
  busy,
  compacting = false,
  compactionQueued = false,
  connection,
  activeWorkers,
  tasks,
  contextUsage,
  onSubmit,
  onAbort,
  overlayTop,
}: ComposerProps) {
  // 取值的 accessor 只能在 observer 组件里调用：草稿一变，本组件重渲染，编辑器跟着拿到新值。
  const { sessionView } = useUiStore();
  const draft = useComposerDraft();
  const [editor, setEditor] = useState<PromptEditorHandle | null>(null);
  const [panelHost, setPanelHost] = useState<HTMLDivElement | null>(null);
  const connectionTone =
    connection.phase === 'ready'
      ? 'bg-success'
      : connection.phase === 'crashed' || connection.phase === 'fatal'
        ? 'bg-destructive'
        : 'bg-sky';
  // 卡片高度 → 对话列容器的 --composer-height（列表底部留白据此算）。
  const composerHeightRef = useComposerHeight();
  const placeholder = busy || compacting
    ? 'controller 正忙，Enter 发送的消息会先排进待处理区…'
    : '输入任务，/ 选 skill，Enter 发送，Shift+Enter 换行…';

  /** 提交：先清空草稿（编辑器随之清空），再把去掉首尾空白的文本交给上层。 */
  const submit = useCallback(
    (text: string): void => {
      sessionView.clearComposerDraft();
      onSubmit(text.trim());
    },
    [sessionView, onSubmit],
  );

  const working = busy || compacting;
  const status = (
    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
      <span className="inline-flex items-center gap-1 rounded-md bg-grey-2 px-2 py-1 text-foreground">
        <span className={cn('size-2 rounded-full', connectionTone, working && 'animate-pulse')} />
        <span>{busy ? '思考中' : compacting ? '压缩中' : phaseLabel(connection.phase)}</span>
      </span>
      <span className="hidden sm:inline">
        任务 <span className="font-medium text-foreground">{tasks.pending.length}</span> 排队
        {' · '}workers <span className="font-medium text-foreground">{activeWorkers.length}</span>
      </span>
    </div>
  );

  return (
    // 定位容器由 chat-page 的浮层持有；本组件只负责内容布局：居中限宽 +
    // 底距 + 点击穿透（卡片本体恢复可点）。
    // 左右留白用对话区容器上的变量（chat-page.scss），和阅读栏在一起维护。
    <div className="pointer-events-none flex h-full justify-center pb-4 pl-(--chat-card-inset-left) pr-(--chat-card-inset-right)">
      <div ref={composerHeightRef} className="wayang-composer-float pointer-events-auto relative w-full max-w-240 rounded-xl">
        {/* 悬浮元素层（架构锚点）：bottom-full 锚在卡片上缘——卡片伸缩
            自动跟随，子元素只做排布不再各自定位；层穿透，可点元素自行
            pointer-events-auto；z-20 只被 popover/dialog（z-50）压住。 */}
        <div className="wayang-composer-overlay pointer-events-none absolute inset-x-0 bottom-full z-20 flex flex-col items-center">
          {overlayTop}
          {/* `/` 候选面板的容器：面板经 portal 进来，自己带下外边距。 */}
          <div ref={setPanelHost} data-testid="skill-menu-host" className="pointer-events-auto w-full" />
        </div>
        <Sender
          value={draft.text}
          onRequestInputFocus={() => editor?.focus()}
          loading={busy}
          // 忙碌时也能发：消息排进时间线的待处理段，等 controller 这轮结束再处理（同 TUI）。
          submitWhileLoading
          prefix={status}
          suffix={<ContextRing usage={contextUsage} compacting={compacting} compactionQueued={compactionQueued} />}
          onSubmit={submit}
          onCancel={onAbort}
          input={
            <PromptEditor
              ref={setEditor}
              value={draft}
              onChange={(next) => sessionView.setComposerDraft(next)}
              onSubmit={submit}
              onCancel={onAbort}
              busy={busy}
              submitWhileLoading
              placeholder={placeholder}
              panelHost={panelHost}
            />
          }
        />
      </div>
    </div>
  );
});
