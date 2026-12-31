import { createContext } from 'react';
import type { ExecutionReport, TaskDetail } from '@wayang-ai/protocol';
import { formatGroupDuration } from '../signal-groups';

export const ReportContext = createContext<{
  tasks: Map<string, TaskDetail>;
  open: (workerId: string, taskId: string) => void;
} | null>(null);

const operation = { create: '新增', modify: '修改', delete: '删除' };
const status = { running: '运行中', succeeded: '成功', failed: '失败', cancelled: '取消', unresolved: '未决' };

export function ReportView({ report: r, task, now, jump }: {
  report: ExecutionReport;
  task: TaskDetail;
  now: number;
  jump: (id: string) => void;
}) {
  const elapsed = r.phase === 'live' && task.startedAt ? now - task.startedAt : r.durationMs;
  const jumpButton = (entryId?: string) => entryId && (
    <button className="shrink-0 text-primary hover:underline" onClick={() => jump(entryId)}>查看调用 ↗</button>
  );
  return (
    <div className="space-y-4 break-words px-4 py-3 text-xs leading-relaxed" data-testid="execution-report">
      <div className="flex justify-between text-muted-foreground">
        <span>{r.phase === 'live' ? '实时快照' : '最终报告'} · {new Date(r.asOf).toLocaleTimeString()}</span>
        {elapsed !== undefined && <span>{formatGroupDuration(elapsed)}</span>}
      </div>
      {task.error && <div className="whitespace-pre-wrap text-destructive">{task.error}</div>}
      {task.status === 'failed' && r.lastActivity && <div>最后活动 · {r.lastActivity.tool} {r.lastActivity.outcome} {jumpButton(r.lastActivity.entryId)}</div>}
      {r.coverage === 'unavailable' && <div>执行记录不可用</div>}
      {r.coverage === 'not_started' && <div>任务未启动</div>}
      {r.coverage === 'partial' && <div className="text-muted-foreground">仅统计已观察到的记录 · {r.reasons.join(' / ')}</div>}
      {r.current.map(c => <div key={c.callId} className="rounded-md bg-muted p-2">
        运行中 · {c.preview || c.tool} {c.startedAt && formatGroupDuration(Math.max(0, now - c.startedAt))}
      </div>)}
      {r.steps !== undefined && <div className="grid grid-cols-3 gap-2">
        {([['记录步骤', r.steps], ['工具调用', r.totals.calls], ['确认变更文件', r.totals.files]] as const).map(([label, count]) =>
          <div key={label} className="rounded-md border border-border p-2">
            <div className="text-lg font-medium tabular-nums">{count}</div>
            <span className="text-muted-foreground">{label}</span>
          </div>)}
      </div>}
      {task.result && <details open><summary>Worker 自述</summary><p className="whitespace-pre-wrap">{task.result}</p></details>}
      {r.failures.length > 0 && <details open={task.status === 'failed'}>
        <summary>异常记录 · {r.totals.failed}</summary>
        {r.failures.map(f => <div key={f.callId} className="mt-2 text-destructive">{f.name} · {f.errorPreview} {jumpButton(f.entryId)}</div>)}
      </details>}
      {r.files.length > 0 && <details open><summary>文件变更 · {r.totals.files}</summary>
        {r.files.map(f => <button key={f.path} className="mt-1 block break-all text-left hover:underline" title="复制路径"
          onClick={() => void navigator.clipboard.writeText(f.path)}>
          <span className="text-muted-foreground">{f.operations.map(op => operation[op]).join(' / ')} </span>
          <code>{f.path}</code>
        </button>)}
      </details>}
      {r.unknownFileEffects > 0 && <div className="text-muted-foreground">{r.unknownFileEffects} 次调用的文件影响未知</div>}
      {r.commands.length > 0 && <details open><summary>命令执行</summary>
        {r.commands.map(c => <div key={c.callId} className="border-b border-border py-2">
          <code className="block break-all">{c.preview}</code>
          <span className={c.status === 'failed' ? 'text-destructive' : 'text-muted-foreground'}>
            {status[c.status]} {c.exitCode !== undefined && 'exit ' + c.exitCode} {c.durationMs !== undefined && formatGroupDuration(c.durationMs)}
          </span> {jumpButton(c.entryId)}
        </div>)}
      </details>}
      {r.tools.length > 0 && <details><summary>工具统计 · {r.totals.calls}</summary>
        {r.tools.map(t => <div key={t.name} className="py-1">{t.name} × {t.calls} · 成功 {t.succeeded} · 失败 {t.failed}
          {t.cancelled > 0 && ' · 取消 ' + t.cancelled}{t.unresolved > 0 && ' · 未决 ' + t.unresolved}
          {t.durationMs !== undefined && ' · ' + formatGroupDuration(t.durationMs)}</div>)}
      </details>}
      {!!r.usage?.length && <details><summary>资源消耗</summary>
        {r.usage.map(u => <div key={u.model ?? ''}>{u.model} · 输入 {u.input} · 输出 {u.output} tokens
          {u.cacheRead !== undefined && ' · 缓存读取 ' + u.cacheRead}{u.cost && ' · ' + u.cost.amount + ' ' + u.cost.currency}</div>)}
      </details>}
      {r.omitted && Object.values(r.omitted).some(Boolean) && <div className="text-muted-foreground">
        已省略 {r.omitted.files} 个文件、{r.omitted.commands} 条命令、{r.omitted.tools} 种工具、{r.omitted.failures} 条异常
      </div>}
    </div>
  );
}
