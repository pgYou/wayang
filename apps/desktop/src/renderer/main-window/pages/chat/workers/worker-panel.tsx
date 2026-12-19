import { useEffect, useMemo, useRef, useState } from 'react';
import type { ActiveWorkerInfo, ControllerSignal } from '@wayang-ai/protocol';
import { RevealColumn } from '@/renderer/shared/components/ui/reveal-column';
import { SLICE, useConversation, useSliceValue } from '@/renderer/shared/lib/store';
import { cn } from '@/renderer/shared/lib/cn';
import { formatGroupDuration } from '../signal-groups';
import { WorkerCard } from './worker-card';
import { latestWorkerProgress, type WorkerProgress } from './worker-progress';
import { useNow } from './use-now';
import { PINNED_WIDTH_VAR, type WorkerPanelController } from './use-worker-panel';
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
  variant: 'floating' | 'pinned';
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
function PanelCards({ panel, workers, variant }: { panel: WorkerPanelController; workers: ActiveWorkerInfo[]; variant: 'floating' | 'pinned' }) {
  // 进展从已加载的对话记录里算（issue #124：对话是分页加载的列表）。
  const conversation = useConversation().entries;
  const signals = useSliceValue<ControllerSignal[]>(SLICE.signals) ?? [];
  const now = useNow(true);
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

/** 收起后内容还要留这么久：栏的宽度缓动是 280ms，走完之前卡片不能先消失。 */
const DRAIN_MS = 320;

/**
 * worker 卡片面板：悬浮态（一张磨砂半透明的玻璃片，一层 backdrop-filter）和固定态（占宽度的
 * 一栏）。两种形态都由这一个组件出，固定栏常驻（宽度缓动），悬浮片按需挂载（退场先淡出）。
 * 面板里不放按钮——图钉 / 收起在 header 的指示器里。两种形态的内容都从顶部开始。
 * 层级：header 下沿有一条 24px 的渐隐带，会盖住它正下方的东西；面板的内容层用绝对定位把
 * z-index 提到 header（z-10）之上，不吃这条遮罩，也就不用靠顶部留白去躲。
 * 性能：这个壳不订阅任何状态。卡片内容（订阅会话和信号、每秒走表）只在面板露着时才挂载，
 * 面板藏着的时候会话再怎么更新，这里一次都不会重渲染。
 */
export function WorkerPanel({ panel, workers }: WorkerPanelProps) {
  // 刚从固定态收起：栏还在变窄，内容要留到宽度缓动走完再卸载。
  const [draining, setDraining] = useState(false);
  const wasPinned = useRef(panel.mode === 'pinned');
  useEffect(() => {
    const pinned = panel.mode === 'pinned';
    const justUnpinned = wasPinned.current && !pinned;
    wasPinned.current = pinned;
    if (!justUnpinned) return;
    setDraining(true);
    const id = window.setTimeout(() => setDraining(false), DRAIN_MS);
    return () => window.clearTimeout(id);
  }, [panel.mode]);

  const pinnedContent = panel.mode === 'pinned' || draining;

  return (
    <>
      <RevealColumn
        testId="worker-panel-pinned"
        open={panel.mode === 'pinned'}
        widthVar={PINNED_WIDTH_VAR}
        className="wayang-worker-panel wayang-worker-pinned"
        innerClassName="wayang-worker-pinned__inner"
      >
        {pinnedContent && <PanelCards panel={panel} workers={workers} variant="pinned" />}
      </RevealColumn>
      {panel.floatingMounted && (
        <div
          className={cn('wayang-worker-panel wayang-worker-floating', panel.floatingClosing && 'wayang-worker-floating--closing')}
          onMouseEnter={panel.floatingProps.onMouseEnter}
          onMouseLeave={panel.floatingProps.onMouseLeave}
          data-testid="worker-panel-floating"
        >
          <PanelCards panel={panel} workers={workers} variant="floating" />
        </div>
      )}
    </>
  );
}
