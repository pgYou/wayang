import { useMemo } from 'react';
import type { ActiveWorkerInfo, ControllerSignal } from '@wayang-ai/protocol';
import { SLICE, useConversation, useSliceValue } from '@/renderer/shared/lib/store';
import { cn } from '@/renderer/shared/lib/cn';
import { formatGroupDuration } from '../signal-groups';
import { WorkerCard } from './worker-card';
import { latestWorkerProgress, type WorkerProgress } from './worker-progress';
import { useNow } from './use-now';
import { type WorkerPanelController } from './use-worker-panel';
import './worker-panel.scss';

export interface WorkerPanelProps {
  panel: WorkerPanelController;
  workers: ActiveWorkerInfo[];
}

/** 第二行：emoji + 类型 + 已运行（多阶段 worker 停在阶段之间时是「空闲」）。 */
function workerMeta(worker: ActiveWorkerInfo, now: number): string {
  const idle = worker.status === 'idle';
  const since = idle ? (worker.idleSinceMs ?? worker.startedAt) : worker.startedAt;
  return `${worker.emoji} ${worker.workerType} · ${idle ? '空闲' : '已运行'} ${formatGroupDuration(now - since)}`;
}

function WorkerCardList({
  workers,
  now,
  progressByWorker,
  onOpen,
  variant,
}: {
  workers: ActiveWorkerInfo[];
  now: number;
  progressByWorker: ReadonlyMap<string, WorkerProgress> | undefined;
  onOpen: (workerId: string) => void;
  variant: 'floating' | 'side';
}) {
  return (
    <div className={cn('wayang-worker-list', `wayang-worker-list--${variant}`)} data-testid={`worker-list-${variant}`}>
      {workers.map((worker) => (
        <WorkerCard
          key={worker.workerId}
          testId={`worker-card-${worker.workerId}`}
          title={worker.taskTitle}
          meta={workerMeta(worker, now)}
          progress={progressByWorker?.get(worker.workerId)}
          onClick={() => onOpen(worker.workerId)}
        />
      ))}
    </div>
  );
}

/** 一种形态下的卡片内容：只在面板露着的时候挂载，所以这里的订阅（会话、信号、每秒的表）也只在那期间生效。 */
export function PanelCards({ panel, workers, variant }: { panel: WorkerPanelController; workers: ActiveWorkerInfo[]; variant: 'floating' | 'side' }) {
  // 进展从已加载的对话记录里算（issue #124：对话是分页加载的列表）。
  const conversation = useConversation().entries;
  const signals = useSliceValue<ControllerSignal[]>(SLICE.signals) ?? [];
  const now = useNow(workers.length > 0);
  // 进展来自进度信号：会话每来一条信号这里都会重算一遍，所以只在面板露着时算。
  const progressByWorker = useMemo(
    () => latestWorkerProgress(conversation, signals, workers.map((w) => w.workerId)),
    [conversation, signals, workers],
  );
  if (workers.length === 0) {
    return (
      <p className="wayang-worker-panel__empty" data-testid={`worker-panel-${variant}-empty`}>
        没有运行中的 worker
      </p>
    );
  }
  return <WorkerCardList workers={workers} now={now} progressByWorker={progressByWorker} onOpen={panel.openWorker} variant={variant} />;
}

export function WorkerPanel({ panel, workers }: WorkerPanelProps) {
  if (!panel.floatingMounted) return null;
  return (
    <div
      className={cn('wayang-worker-panel wayang-worker-floating', panel.floatingClosing && 'wayang-worker-floating--closing')}
      onMouseEnter={panel.floatingProps.onMouseEnter}
      onMouseLeave={panel.floatingProps.onMouseLeave}
      data-testid="worker-panel-floating"
    >
      <PanelCards panel={panel} workers={workers} variant="floating" />
    </div>
  );
}
