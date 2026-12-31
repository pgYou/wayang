import { ReportView } from './execution-report';
import { useState, useEffect, useMemo, useRef, type PointerEvent as ReactPointerEvent } from 'react';
import { BanIcon, CircleCheckIcon, CircleXIcon, XIcon } from 'lucide-react';
import type { ActiveWorkerInfo, TaskDetail } from '@wayang-ai/protocol';
import { Button } from '@/renderer/shared/components/ui/button';
import { IconButton } from '@/renderer/shared/components/ui/icon-button';
import { RevealColumn } from '@/renderer/shared/components/ui/reveal-column';
import { cn } from '@/renderer/shared/lib/cn';
import { useWorkspaceAnchors } from '@/renderer/shared/lib/use-workspace-anchors';
import { wayang } from '@/renderer/shared/lib/wayang-api';
import { formatGroupDuration } from '../signal-groups';
import { TaskDetailCard } from './task-detail-card';
import { useNow } from './use-now';
import { useWorkerConversation } from '../use-conversation-stream';
import { clampSideWidth, type WorkerPanelController } from './use-worker-panel';
import { WorkerConversation } from './worker-conversation';
import './worker-side-page.scss';

export interface WorkerSidePageProps {
  panel: WorkerPanelController;
  workers: ActiveWorkerInfo[];
  /** 所有任务（含失败、取消的）：按 worker 找它对应的任务。 */
  tasks: TaskDetail[];
  reportRequest?: { workerId: string; taskId: string };
}

/** 侧边页里的一个 tab：一个 worker 的会话。 */
interface WorkerTab {
  workerId: string;
  title: string;
  emoji: string;
  running: boolean;
  task: TaskDetail | undefined;
}

/** 还在跑的 worker 自带 emoji；结束后的只剩类型名，按类型回查，查不到给个通用兜底。 */
const FALLBACK_EMOJI: Record<string, string> = { puppet: '🧸' };

function buildTab(workerId: string, workers: ActiveWorkerInfo[], tasks: TaskDetail[]): WorkerTab | null {
  const active = workers.find((w) => w.workerId === workerId);
  const task = active ? tasks.find((t) => t.id === active.taskId) : [...tasks].reverse().find((t) => t.workerSessionId === workerId);
  if (!active && !task) return null;
  const workerType = active?.workerType ?? task?.workerType ?? 'puppet';
  const emojiByType = new Map(workers.map((w) => [w.workerType, w.emoji]));
  return {
    workerId,
    title: active?.taskTitle ?? task?.title ?? workerId,
    emoji: active?.emoji ?? emojiByType.get(workerType) ?? FALLBACK_EMOJI[workerType] ?? '🤖',
    running: active?.status === 'running' || task?.status === 'running',
    task,
  };
}

const FINISHED_BANNER = {
  completed: { tone: 'done', text: '任务完成，worker 已停止运行', Icon: CircleCheckIcon },
  failed: { tone: 'failed', text: '任务失败，worker 已停止运行', Icon: CircleXIcon },
  cancelled: { tone: 'cancelled', text: '任务已取消，worker 已停止运行', Icon: CircleXIcon },
} as const;

/**
 * worker 侧边页：点卡片打开，一个 worker 一个 tab。顶部 tab 条 → 任务详情卡（默认收起）→
 * 该 worker 的会话（与 controller 会话页同一套行）→ 底部状态条：运行中显示状态和「取消任务」，
 * 结束后变成横幅。只读：这里只能看和取消，不能对 worker 说话。
 * 宽度可拖拽（左缘把手）。
 */
export function WorkerSidePage({ panel, workers, tasks, reportRequest }: WorkerSidePageProps) {
  const tabs = useMemo(
    () => panel.side.tabs.map((id) => buildTab(id, workers, tasks)).filter((tab): tab is WorkerTab => tab !== null),
    [panel.side.tabs, workers, tasks],
  );
  const active = tabs.find((tab) => tab.workerId === panel.side.activeTab) ?? tabs[0];
  const [stage, setStage] = useState<{ workerId: string; taskId: string }>();
  const [view, setView] = useState<{ id: string; report: boolean }>();
  const [target, setTarget] = useState<{ id: string; entry: string }>();
  useEffect(() => {
    if (!reportRequest) return;
    setStage(reportRequest);
    setView({ id: reportRequest.taskId, report: true });
  }, [reportRequest]);
  const stages = tasks.filter(t => t.workerSessionId === active?.workerId);
  const task = stages.find(t => stage?.workerId === active?.workerId && t.id === stage?.taskId) ?? active?.task;
  const running = task ? task.status === 'running' : active?.running ?? false;
  const report = running ? workers.find(w => w.taskId === task?.id)?.executionReport : task?.executionReport;
  useEffect(() => {
    if (running && task) setView(prev => prev?.id === task.id ? prev : { id: task.id, report: false });
  }, [running, task?.id]);
  const showReport = !!report && (view && view.id === task?.id ? view.report : !running);
  const conversation = useWorkerConversation(active?.workerId ?? null);
  const now = useNow(running);
  // 工作区锚点（issue #130 / #129）：会话根给 WorkerConversation（范围字段补全绝对路径），
  // 默认工作区给任务详情卡（「默认」徽标判定）。锚点未取回时两者都按缺省处理。
  const anchors = useWorkspaceAnchors();

  // 拖宽进行中时页面被卸载（换会话、路由跳走）：window 上的监听和 body 的类要有人收，
  // 否则它们会留到下一次拖动、或一直挂着。记下「怎么收」，卸载时调用。
  const endResizeRef = useRef<(() => void) | null>(null);
  useEffect(
    () => () => {
      endResizeRef.current?.();
    },
    [],
  );

  const startResize = (event: ReactPointerEvent<HTMLDivElement>): void => {
    event.preventDefault();
    const startX = event.clientX;
    const column = event.currentTarget.parentElement?.getBoundingClientRect().width ?? panel.sideWidth;
    panel.setResizing(true);
    document.body.classList.add('wayang-resizing');
    const move = (ev: PointerEvent): void => {
      panel.setSideWidth(clampSideWidth(column + (startX - ev.clientX), window.innerWidth));
    };
    const up = (): void => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      document.body.classList.remove('wayang-resizing');
      panel.setResizing(false);
      endResizeRef.current = null;
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    endResizeRef.current = up;
  };


  const finished = task && !running ? FINISHED_BANNER[task.status as keyof typeof FINISHED_BANNER] : undefined;

  return (
    <RevealColumn testId="worker-side" open={panel.sideOpen} width={panel.sideWidth} instant={panel.resizing}>
      {/* 栏常驻（开合的宽度缓动靠它），内容只在展开着、或正在收起时才在 DOM 里：收起后不留一块
          看不见的 tab 栏（见 worker-side-page.scss 里关于拖动区的说明）。 */}
      {panel.sideMounted && (
        <div className="wayang-worker-side">
          <div className="wayang-worker-side__tabs" role="tablist" aria-label="worker 会话">
            {tabs.map((tab) => {
              const current = tab.workerId === active?.workerId;
              return (
                // tab 本身是导航项（同 ui/menu 的写法：原生 button 承载选中态）；关闭叉是独立按钮，
                // 不能嵌在里面（按钮里不能再有按钮），所以外面包一层负责底色。
                <div
                  key={tab.workerId}
                  className={cn('wayang-worker-tab', current && 'wayang-worker-tab--active')}
                  data-testid={`worker-tab-${tab.workerId}`}
                  data-active={current ? 'true' : 'false'}
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={current}
                    className="wayang-worker-tab__select"
                    onClick={() => panel.selectTab(tab.workerId)}
                  >
                    <span className="shrink-0">{tab.emoji}</span>
                    <span className="wayang-worker-tab__title">{tab.title}</span>
                    <span className={cn('wayang-worker-tab__dot', tab.running && 'wayang-worker-tab__dot--running')} />
                  </button>
                  <IconButton label="关闭标签" size="icon-xs" className="wayang-worker-tab__close" onClick={() => panel.closeTab(tab.workerId)}>
                    <XIcon />
                  </IconButton>
                </div>
              );
            })}
          </div>
          {active && (
            <>
              {task ? (
                <TaskDetailCard key={task.id} task={task} now={now} defaultWorkspace={anchors?.defaultWorkerWorkspace} testId="task-detail" />
              ) : (
                <p className="wayang-worker-side__notice" data-testid="worker-task-missing">
                  找不到这个 worker 对应的任务
                </p>
              )}
              {stages.length > 1 && <select aria-label="任务阶段" className="mx-3 bg-background text-xs"
                value={task?.id} onChange={e => setStage({ workerId: active.workerId, taskId: e.target.value })}>
                {stages.map(t => <option key={t.id} value={t.id}>{t.title}</option>)}
              </select>}
              {task && report && <>
                <div className="flex gap-4 border-b border-border px-4 text-xs">
                  {['执行过程', '执行报告'].map((label, i) => <button key={label} aria-pressed={showReport === !!i}
                    className="py-2 text-muted-foreground aria-pressed:border-b-2 aria-pressed:border-primary aria-pressed:text-foreground"
                    onClick={() => { setTarget(undefined); setView({ id: task.id, report: !!i }); }}>{label}</button>)}
                </div>
                <div key={task.id} hidden={!showReport} className="min-h-0 flex-1 overflow-y-auto">
                  <ReportView task={task} report={report} now={now} jump={entry => {
                    setTarget({ id: task.id, entry });
                    setView({ id: task.id, report: false });
                  }} />
                </div>
              </>}
              {/* 会话区的最小可见高度：详情卡展开后限高、可收缩，这里兜住底部，详情再长列表也不会被挤没。 */}
              <div style={showReport ? { display: 'none' } : undefined} className="flex min-h-[160px] flex-1 flex-col" data-testid="worker-conversation-area">
                {/* workerId 是会话区的身份：切 tab 换了 worker，跟随状态随之复位（见 WorkerConversation）。
                    会话根取任务 workspace，早于 workspace 机制的任务回退 controller 会话根；
                    home 另按锚点传入——`~` 入参的展开基准是用户 home，与根无关（issue #130）。 */}
                <WorkerConversation
                  workerId={active.workerId}
                  target={target && target.id === task?.id && !showReport ? target : undefined}
                  state={conversation}
                  active={running}
                  workspaceRoot={task?.workspace?.path ?? anchors?.controllerWorkspace}
                  workspaceHome={anchors?.home}
                />
              </div>
              {running ? (
                <div className="wayang-worker-side__status" data-testid="worker-status">
                  <span className="wayang-worker-side__status-dot" />
                  <span>运行中{task?.startedAt && <span> · 已运行 {formatGroupDuration(now - task.startedAt)}</span>}</span>
                  {task && (
                    <Button
                      variant="ghost"
                      size="xs"
                      className="ml-auto text-muted-foreground hover:text-destructive"
                      onClick={() => void wayang.cancelTask(task.id)}
                      data-testid="worker-cancel"
                    >
                      <BanIcon />
                      取消任务
                    </Button>
                  )}
                </div>
              ) : finished ? (
                <div className={cn('wayang-worker-banner', `wayang-worker-banner--${finished.tone}`)} data-testid="worker-finished-banner" data-tone={finished.tone}>
                  <finished.Icon />
                  {stages.length > 1 ? finished.text.split('，')[0] : finished.text}
                </div>
              ) : null}
            </>
          )}
          <div role="separator" aria-orientation="vertical" aria-label="调整侧边页宽度" className="wayang-worker-side__resizer" onPointerDown={startResize} data-testid="worker-side-resizer" />
        </div>
      )}
    </RevealColumn>
  );
}
