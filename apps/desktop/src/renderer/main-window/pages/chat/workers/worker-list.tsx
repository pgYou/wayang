import { useMemo, useState } from 'react';
import { ArrowDownIcon, ArrowUpIcon } from 'lucide-react';
import { Button } from '@/renderer/shared/components/ui/button';
import { IconButton } from '@/renderer/shared/components/ui/icon-button';
import { PanelCards } from './worker-panel';
import type { WorkerSidePageProps } from './worker-side-page';

const filters = { all: '全部', completed: '已完成', failed: '失败', cancelled: '已取消' };
type Filter = keyof typeof filters;

export function WorkerList({ panel, workers, tasks }: WorkerSidePageProps) {
  const [filter, setFilter] = useState<Filter>('all');
  const [ascending, setAscending] = useState(false);
  const history = useMemo(() => tasks.flatMap(task => {
    const workerId = task.workerSessionId ?? task.workerTranscriptId;
    if (!workerId || task.status === 'pending' || task.status === 'running') return [];
    if (filter !== 'all' && task.status !== filter) return [];
    return [{ task, workerId, label: filters[task.status], time: task.completedAt ?? task.startedAt ?? task.createdAt }];
  }).sort((a, b) => ascending ? a.time - b.time : b.time - a.time), [tasks, filter, ascending]);

  return (
    <div className="wayang-worker-panel min-h-0 flex-1 overflow-y-auto p-4" data-testid="worker-list-page">
      <h2 className="text-sm font-semibold">运行中 · {workers.length}</h2>
      <PanelCards panel={panel} workers={workers} variant="side" />
      <div className="mt-4 flex items-center justify-between border-t border-border pt-4">
        <h2 className="text-sm font-semibold">历史记录</h2>
        <IconButton label={ascending ? '最新在前' : '最早在前'} data-testid="history-sort" onClick={() => setAscending(!ascending)}>
          {ascending ? <ArrowUpIcon /> : <ArrowDownIcon />}
        </IconButton>
      </div>
      <div className="my-3 flex flex-wrap gap-1">
        {(Object.keys(filters) as Filter[]).map(key => (
          <Button key={key} size="xs" variant={filter === key ? 'secondary' : 'ghost'} aria-pressed={filter === key}
            data-testid={'history-' + key} onClick={() => setFilter(key)}>{filters[key]}</Button>
        ))}
      </div>
      {history.length === 0 && <p className="py-4 text-center text-xs text-muted-foreground" data-testid="history-empty">暂无匹配的历史记录</p>}
      {history.map(({ task, workerId, time, label }) => (
        <button key={task.id} type="button" className="-mx-2 flex w-full flex-col gap-1 rounded-lg p-2 text-left hover:bg-muted"
          data-testid="history-item" data-id={task.id} onClick={() => panel.openWorker(workerId, task.id)}>
          <span className="flex w-full items-center justify-between gap-2 text-sm">
            <span className="truncate">{task.title}</span>
            <span className="shrink-0 text-xs text-muted-foreground">{label}</span>
          </span>
          <span className="text-xs text-muted-foreground">{task.workerType ?? 'Worker'} · {new Date(time).toLocaleString()}</span>
        </button>
      ))}
    </div>
  );
}
