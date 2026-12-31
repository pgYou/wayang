import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { EndReason, WorkerPage } from '@wayang-ai/protocol';
import { ArrowDownIcon, ArrowUpIcon } from 'lucide-react';
import { Button } from '@/renderer/shared/components/ui/button';
import { IconButton } from '@/renderer/shared/components/ui/icon-button';
import { Select, SelectTrigger, SelectContent, SelectItem, SelectValue } from '@/renderer/shared/components/ui/select';
import { SLICE, useConnectionStatus, useSliceValue, wayangStore } from '@/renderer/shared/lib/store';
import { wayang } from '@/renderer/shared/lib/wayang-api';
import type { ListPageState } from '@/renderer/main-window/stores/side-pages';
import { PanelCards } from './worker-panel';
import type { WorkerSidePageProps } from './worker-side-page';

export const reasons: Record<EndReason,string> = {
  completed: '已完成', failed: '失败', cancelled: '已取消', disposed: '手动释放',
  idle_timeout: '空闲超时', shutdown: '会话关闭', interrupted: '意外中断', unknown: '原因未记录',
};

type Props = WorkerSidePageProps & { page: ListPageState };
type Cache = { active: number; ended: number; result?: WorkerPage; identity?: string };
const cache = new WeakMap<object, Cache>();

export function WorkerList(props: Props) {
  const { panel, workers, page } = props;
  const ended = page.segment === 'ended';
  const scroll = useRef<HTMLDivElement>(null);
  const entry = cache.get(page.cacheKey ?? page) ?? {active: 0, ended: 0};
  const update = (change: Partial<ListPageState>) => {
    const next = {...page, ...change};
    panel.openPage(next);
  };
  useLayoutEffect(() => {
    cache.set(page.cacheKey ?? page, entry);
    const node = scroll.current!;
    const key = ended ? 'ended' : 'active';
    node.scrollTop = entry[key];
    return () => { entry[key] = node.scrollTop; };
  }, [page, ended, entry]);

  return (
    <div className="wayang-worker-panel flex min-h-0 flex-1 flex-col p-4" data-testid="worker-list-page">
      <div className="mb-3 flex rounded-lg bg-muted p-1" role="group" aria-label="Worker 状态">
        {(['active','ended'] as const).map(segment => {
          const current = ended === (segment === 'ended');
          return <Button key={segment} size="sm" variant="ghost" aria-pressed={current}
            className={current ? 'flex-1 bg-background shadow-sm' : 'flex-1'} data-testid={'workers-' + segment}
            onClick={() => { if (!current) update({segment}); }}>
            {segment === 'ended' ? '已结束' : '活跃中 · ' + workers.length}
          </Button>;
        })}
      </div>
      <div ref={scroll} className="min-h-0 flex-1 overflow-y-auto">
        {ended ? <History key={String(page.reason) + String(page.ascending)} {...props} entry={entry} update={update} scroll={scroll} />
          : <PanelCards panel={panel} workers={workers} variant="side" />}
      </div>
    </div>
  );
}

function History({page, workers, tasks, panel, update, entry, scroll}: Props & {
  update(change: Partial<ListPageState>): void;
  entry: Cache;
  scroll: React.RefObject<HTMLDivElement | null>;
}) {
  const {reason, ascending} = page;
  const {phase, sessionId, connectionEpoch} = useConnectionStatus();
  const revision = useSliceValue<number>(SLICE.workerHistoryRevision);
  const identity = JSON.stringify([sessionId,connectionEpoch,reason,ascending]);
  const enabled = !!sessionId && phase === 'ready' && !wayangStore.localView && panel.sideOpen;
  const [result, setResult] = useState(entry.result);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [cursor, setCursor] = useState<string>();
  const [stale, setStale] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    const previous = entry.identity === identity ? entry.result : undefined;
    if (previous && previous.revision !== revision && (scroll.current?.scrollTop ?? 0) > 0) {
      setStale(true);
      setLoading(false);
      return;
    }
    if (previous && previous.revision === revision && !cursor) return;
    let disposed = false;
    setLoading(true);
    setError(false);
    void wayang.listEndedWorkers({reason, order: ascending ? 'asc' : 'desc', cursor: previous?.revision === revision ? cursor : undefined})
      .then(next => {
        if (disposed) return;
        const rows = cursor && previous?.revision === next.revision ? [...previous.rows,...next.rows] : next.rows;
        entry.identity = identity;
        entry.result = {...next, rows};
        setResult(entry.result);
        setStale(false);
      }).catch(() => { if (!disposed) setError(true); })
      .finally(() => { if (!disposed) setLoading(false); });
    return () => { disposed = true; };
  }, [enabled,identity,reason,ascending,revision,refresh,cursor,entry,scroll]);

  const data = enabled && entry.identity === identity ? result : undefined;
  const active = new Set(workers.map(w => w.workerId));
  const rows = data?.rows.filter(row => !active.has(row.workerId)) ?? [];
  const titles = new Map(tasks.map(t => [t.id,t.title]));
  return <>
    <div className="mb-2 flex items-center gap-2">
      <Select value={reason ?? 'all'} onValueChange={value => update({reason: value === 'all' ? undefined : value as EndReason})}>
        <SelectTrigger data-testid="history-filter"><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value="all">全部结束原因</SelectItem>
          {Object.entries(reasons).map(([key,title]) => <SelectItem key={key} value={key} data-testid={'history-' + key}>{title}</SelectItem>)}
        </SelectContent>
      </Select>
      <IconButton label={ascending ? '最新在前' : '最早在前'} data-testid="history-sort" onClick={() => update({ascending: !ascending})}>
        {ascending ? <ArrowUpIcon /> : <ArrowDownIcon />}
      </IconButton>
    </div>
    {(stale || error) && <Button variant="ghost" size="sm" data-testid="history-retry" onClick={() => {
      if (scroll.current) scroll.current.scrollTop = 0;
      entry.result = undefined;
      setCursor(undefined);
      setRefresh(n => n+1);
    }}>{error ? '读取失败，点击重试' : '有新记录，点击刷新'}</Button>}
    {!loading && !error && !rows.length && <p className="py-4 text-center text-xs text-muted-foreground" data-testid="history-empty">暂无匹配的历史记录</p>}
    {rows.map(row => (
      <button key={row.workerId} type="button" className="flex w-full flex-col gap-1 rounded-lg p-2 text-left hover:bg-muted"
        data-testid="history-item" data-id={row.workerId} onClick={() => panel.openWorker(row.workerId)}>
        <span className="flex w-full items-center justify-between gap-2 text-sm">
          <span className="truncate">{row.emoji} {titles.get(row.latestTaskId) ?? row.workerId}</span>
          <span className="shrink-0 text-xs text-muted-foreground">{reasons[row.reason]}</span>
        </span>
        <span className="text-xs text-muted-foreground">{row.workerType} · {!row.endedAt && '最后任务时间 '}{new Date(row.time).toLocaleString()}</span>
      </button>
    ))}
    {loading && <p className="text-center text-xs text-muted-foreground">读取中…</p>}
    {!loading && !stale && !error && data?.nextCursor && <Button variant="ghost" size="sm" data-testid="history-more" onClick={() => setCursor(data.nextCursor)}>加载更多</Button>}
  </>;
}
