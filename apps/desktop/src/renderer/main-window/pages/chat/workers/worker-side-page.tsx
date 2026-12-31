import { useEffect, useState } from 'react';
import type { WorkerDetail as Detail } from '@wayang-ai/protocol';
import { SLICE, useSliceValue, useConnectionStatus, wayangStore } from '@/renderer/shared/lib/store';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/renderer/shared/components/ui/select';
import { BanIcon, CircleCheckIcon, CircleXIcon, ListIcon } from 'lucide-react';
import { SidePanel, type HomeEntry, type PanelTab } from '@/renderer/main-window/components/side-panel';
import { pageKey, type SidePage } from '@/renderer/main-window/stores/side-pages';
import { WorkerList, reasons } from './worker-list';
import type { WorkerPanelController } from './use-worker-panel';
import type { ActiveWorkerInfo, TaskDetail } from '@wayang-ai/protocol';
import { Button } from '@/renderer/shared/components/ui/button';
import { cn } from '@/renderer/shared/lib/cn';
import { useWorkspaceAnchors } from '@/renderer/shared/lib/use-workspace-anchors';
import { wayang } from '@/renderer/shared/lib/wayang-api';
import { formatGroupDuration } from '../signal-groups';
import { TaskDetailCard } from './task-detail-card';
import { useNow } from './use-now';
import { useWorkerConversation } from '../use-conversation-stream';
import { WorkerConversation } from './worker-conversation';
import './worker-side-page.scss';

export interface WorkerSidePageProps {
  panel: WorkerPanelController;
  workers: ActiveWorkerInfo[];
  /** 所有任务（含失败、取消的）：按 worker 找它对应的任务。 */
  tasks: TaskDetail[];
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

function buildTab(page: Extract<SidePage, { kind: 'worker' }>, workers: ActiveWorkerInfo[], tasks: TaskDetail[]): WorkerTab | null {
  const { workerId } = page;
  const active = workers.find((w) => w.workerId === workerId);
  const targetId = active?.taskId;
  const task = targetId
    ? tasks.find(t => t.id === targetId)
    : tasks.filter(t => (t.workerSessionId ?? t.workerTranscriptId) === workerId).at(-1);

  const workerType = active?.workerType ?? task?.workerType ?? 'puppet';
  const emojiByType = new Map(workers.map((w) => [w.workerType, w.emoji]));
  return {
    workerId,
    title: active?.taskTitle ?? task?.title ?? workerId,
    emoji: active?.emoji ?? emojiByType.get(workerType) ?? FALLBACK_EMOJI[workerType] ?? '🤖',
    running: active?.status === 'running',
    task,
  };
}

const FINISHED_BANNER = {
  completed: { tone: 'done', text: '任务完成', Icon: CircleCheckIcon },
  failed: { tone: 'failed', text: '任务失败', Icon: CircleXIcon },
  cancelled: { tone: 'cancelled', text: '任务已取消', Icon: CircleXIcon },
} as const;

interface PageDefinition {
  home?: HomeEntry;
  build(page: SidePage): PanelTab | null;
}

export function WorkerSidePage({ panel, workers, tasks }: WorkerSidePageProps) {
  const registry: Record<SidePage['kind'], PageDefinition> = {
    workers: {
      home: {
        title: 'Worker 列表',
        description: '查看活跃中和已结束的 Worker',
        icon: <ListIcon className="size-6" strokeWidth={1.6} />,
        testId: 'home-workers',
        open: () => panel.openPage({ kind: 'workers' }),
      },
      build: page => ({
        id: pageKey(page), title: 'Worker 列表', icon: <ListIcon className="size-4" />, testId: 'workers-tab',
        content: page.kind === 'workers' && <WorkerList page={page} panel={panel} workers={workers} tasks={tasks} />,
      }),
    },
    worker: {
      build(page) {
        if (page.kind !== 'worker') return null;
        const tab = buildTab(page, workers, tasks);
        return tab && {
          id: pageKey(page), title: tab.title, icon: tab.emoji, running: tab.running, testId: 'worker-tab-' + tab.workerId,
          content: <WorkerDetail active={tab} page={page} panel={panel} tasks={tasks} workers={workers} />,
        };
      },
    },
  };
  const tabs = panel.side.tabs.flatMap(page => registry[page.kind].build(page) ?? []);
  const home = Object.values(registry).flatMap(entry => entry.home ?? []);
  return <SidePanel panel={panel} tabs={tabs} home={home} />;
}

function WorkerDetail({active, page, panel, tasks, workers}: WorkerSidePageProps & {
  active: WorkerTab;
  page: Extract<SidePage, {kind:'worker'}>;
}) {
  const {workerId} = active;
  const live = workers.find(w => w.workerId === workerId);
  const status = useConnectionStatus();
  const revision = useSliceValue<number>(SLICE.workerHistoryRevision);
  const [detail, setDetail] = useState<Detail | null>(null);
  const ready = status.phase === 'ready' && !!status.sessionId && !wayangStore.localView;
  useEffect(() => {
    if (!ready || !panel.sideOpen) return;
    let disposed = false;
    void wayang.getWorkerRecord(workerId).then(value => {
      if (!disposed) setDetail(value);
    }).catch(() => { if (!disposed) setDetail(null); });
    return () => { disposed = true; };
  }, [workerId, live?.taskId, live?.status, status.connectionEpoch, status.sessionId, revision, ready, panel.sideOpen]);
  const record = detail?.workerId === workerId ? detail : null;
  const ids = new Set(record?.taskIds);
  const stages = tasks.filter(t => ids.has(t.id) || (t.workerSessionId ?? t.workerTranscriptId) === workerId)
    .sort((a,b) => (a.startedAt ?? a.createdAt) - (b.startedAt ?? b.createdAt));
  const latest = live?.taskId ?? record?.latestTaskId ?? active.task?.id;
  const task = stages.find(t => t.id === (page.taskId ?? latest)) ?? (!page.taskId ? active.task : undefined);
  const running = active.running && task?.id === live?.taskId && task?.status === 'running'
    && !(record?.phase === 'running' && record.stopRequested);
  const conversation = useWorkerConversation(ready ? workerId : null, !live && record?.phase === 'ended');
  const now = useNow(running);
  // 工作区锚点（issue #130 / #129）：会话根给 WorkerConversation（范围字段补全绝对路径），
  // 默认工作区给任务详情卡（「默认」徽标判定）。锚点未取回时两者都按缺省处理。
  const anchors = useWorkspaceAnchors();


  const finished = task && !running ? FINISHED_BANNER[task.status as keyof typeof FINISHED_BANNER] : undefined;

  return (
    <>
      {stages.length > 1 && (
        <div className="flex items-center gap-2 px-3 py-2">
          <Select value={page.taskId ?? latest} onValueChange={id => panel.openWorker(workerId, id === latest ? undefined : id)}>
            <SelectTrigger data-testid="worker-task-selector" className="min-w-0 flex-1"><SelectValue /></SelectTrigger>
            <SelectContent>{stages.map(t => <SelectItem key={t.id} value={t.id} data-testid={'worker-stage-' + t.id}>
              {t.id === latest ? '最近 · ' : ''}{t.title}
            </SelectItem>)}</SelectContent>
          </Select>
          {page.taskId && <Button size="xs" variant="ghost" data-testid="worker-latest" onClick={() => panel.openWorker(workerId)}>返回最近</Button>}
        </div>
      )}
      {task ? (
        <TaskDetailCard key={task.id} task={task} expanded={page.expanded ?? false} onExpand={expanded => panel.openPage({...page, expanded})} now={now} defaultWorkspace={anchors?.defaultWorkerWorkspace} testId="task-detail" />
      ) : (
        <p className="wayang-worker-side__notice" data-testid="worker-task-missing">
          找不到这个 worker 对应的任务
        </p>
      )}
      {/* 会话区的最小可见高度：详情卡展开后限高、可收缩，这里兜住底部，详情再长列表也不会被挤没。 */}
      <div className="flex min-h-[160px] flex-1 flex-col" data-testid="worker-conversation-area">
        {/* workerId 是会话区的身份：切 tab 换了 worker，跟随状态随之复位（见 WorkerConversation）。
            会话根取任务 workspace，早于 workspace 机制的任务回退 controller 会话根；
            home 另按锚点传入——`~` 入参的展开基准是用户 home，与根无关（issue #130）。 */}
        <WorkerConversation
          workerId={active.workerId}
          state={conversation}
          active={active.running}
          workspaceRoot={task?.workspace?.path ?? anchors?.controllerWorkspace}
          workspaceHome={anchors?.home}
        />
      </div>
      {running ? (
        <div className="wayang-worker-side__status" data-testid="worker-status">
          <span className="wayang-worker-side__status-dot" />
          <span>运行中{task?.startedAt && <span> · 已运行 {formatGroupDuration(now - task.startedAt)}</span>}</span>
          {task && ready && (
            <Button
              variant="ghost"
              size="xs"
              className="ml-auto text-muted-foreground hover:text-destructive"
              onClick={() => {
                if (wayangStore.getStatus() === status && !wayangStore.localView) void wayang.cancelTask(task.id);
              }}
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
          {finished.text}
          {live?.status === 'idle' && ' · Worker 空闲'}
          {live?.status === 'running' && live.taskId === task?.id && ' · 停止中'}
          {!live && record?.phase === 'ended' && ' · Worker 已结束（' + reasons[record.reason] + '）'}
        </div>
      ) : null}
    </>
  );
}
