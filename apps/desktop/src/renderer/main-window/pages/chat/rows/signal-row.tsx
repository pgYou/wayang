import { useRowExpansion } from '../use-row-expansion';
import { ReportContext } from '../workers/execution-report';
import { memo, useContext } from 'react';
import { ChevronRightIcon } from 'lucide-react';
import { ESignalSubtype } from '@wayang-ai/protocol/types/conversation';
import type { DisplayItem } from '@/renderer/shared/lib/display';
import { Badge, type BadgeProps } from '@/renderer/shared/components/ui/badge';
import { cn } from '@/renderer/shared/lib/cn';
import { LINE_BADGE_CLASS } from './line-parts';
import { PermissionRequestRow, WorkerQuestionRow } from './paired-events';
import type { PairLookups } from './paired-events-model';

/** 标签的语义色：成事绿、败事红，其余中性。 */
function toneFor(subtype?: string): BadgeProps['variant'] {
  switch (subtype) {
    case ESignalSubtype.WorkerCompleted:
      return 'success';
    case ESignalSubtype.WorkerFailed:
      return 'destructive';
    // 缺结构化数据的旧条目退回通用行时的样子（原来配的是 sky 圆点 + 默认标签）。
    case ESignalSubtype.PermissionRequest:
    case ESignalSubtype.WorkerInquiry:
    case ESignalSubtype.InquiryTimeout:
      return 'default';
    default:
      return 'outline';
  }
}

function labelFor(subtype?: string): string {
  switch (subtype) {
    case ESignalSubtype.WorkerProgress: return '进度';
    case ESignalSubtype.WorkerCompleted: return '完成';
    case ESignalSubtype.WorkerFailed: return '失败';
    case ESignalSubtype.WorkerDisposed: return '释放';
    case ESignalSubtype.TaskCancelled: return '已取消';
    case ESignalSubtype.TaskQueued: return '排队';
    case ESignalSubtype.WorkerStarted: return '启动';
    case ESignalSubtype.PermissionRequest: return '权限请求';
    case ESignalSubtype.WorkerInquiry: return 'worker 提问';
    case ESignalSubtype.InquiryTimeout: return '提问超时';
    case ESignalSubtype.MessageUndelivered: return '未送达';
    default: return '信号';
  }
}

/**
 * Worker / 系统事件信号行：紧凑内联事件条，长内容支持折叠展开（memo 化的稳定引用避免流式重绘）。
 * 事件类型用一枚小标签表示（完成 / 失败带语义色），不再另放状态圆点。
 */
function GenericSignalRow({ item }: { item: DisplayItem }) {
  const [open, setOpen] = useRowExpansion(item.id);
  const reports = useContext(ReportContext);
  const task = item.taskId ? reports?.tasks.get(item.taskId) : undefined;
  const report = task?.executionReport;
  const hasDetail = Boolean(item.content || item.permissionMeta);

  return (
    <div className="wayang-signal-row rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs">
      <div
        onClick={() => hasDetail && setOpen((v) => !v)}
        className={cn('flex items-center gap-2 text-[13px]', hasDetail && 'cursor-pointer select-none')}
      >
        {item.emoji && <span aria-hidden>{item.emoji}</span>}
        <Badge variant={toneFor(item.subtype)} className={LINE_BADGE_CLASS}>
          {labelFor(item.subtype)}
        </Badge>
        {item.taskTitle && (
          <span className="truncate text-foreground">{item.taskTitle}</span>
        )}
        {item.workerType && !item.emoji && (
          <span className="text-[12px] text-muted-foreground">{item.workerType}</span>
        )}
        {!open && item.content && (
          <span className="ml-1 flex-1 truncate text-muted-foreground">{item.content}</span>
        )}
        {hasDetail && (
          <ChevronRightIcon
            className={cn(
              'ml-auto size-3 shrink-0 text-muted-foreground transition-transform duration-200',
              open && 'rotate-90',
            )}
          />
        )}
      </div>
      {report && task?.workerSessionId && ['worker_completed', 'worker_failed', 'task_cancelled'].includes(item.subtype ?? '') && (
        <button className="mt-1 text-muted-foreground hover:underline" onClick={() => reports?.open(task.workerSessionId!, task.id)}>
          {report.steps !== undefined && report.steps + ' 步 · ' + report.totals.calls + ' 次调用 · ' + report.totals.files + ' 个文件 · '}
          查看执行报告 ↗
        </button>
      )}
      {open && (
        <div className="mt-2 border-t border-border/70 pt-2">
          {item.content && (
            <p className="m-0 whitespace-pre-wrap break-all leading-relaxed text-muted-foreground">
              {item.content}
            </p>
          )}
          {item.permissionMeta && (
            <p className="mt-1 font-mono text-[11px] text-muted-foreground/80">
              {item.permissionMeta.toolName} · 审批由 Controller 决定
            </p>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * 信号行入口。成对事件（worker 提问 / 提问超时 / 权限申请）在这里分发给成对事件行
 * （paired-events，controller 工具行的样式母版），其余信号走通用兜底。
 * `pairs` 是 ChatArea 建的双向索引：请求行据此拿到 controller 的回应。
 */
export const SignalRow = memo(function SignalRow({
  item,
  pairs,
}: {
  item: DisplayItem;
  pairs?: PairLookups;
}) {
  if (item.subtype === ESignalSubtype.PermissionRequest && item.permissionMeta) {
    return <PermissionRequestRow item={item} response={pairs?.decisions.get(item.permissionMeta.requestId)} />;
  }
  const inquiry = item.inquiryMeta;
  if (inquiry && (item.subtype === ESignalSubtype.WorkerInquiry || item.subtype === ESignalSubtype.InquiryTimeout)) {
    return (
      <WorkerQuestionRow
        item={item}
        response={pairs?.answers.get(inquiry.inquiryId)}
        context={pairs?.inquiries.get(inquiry.inquiryId)?.context}
        expired={item.subtype === ESignalSubtype.InquiryTimeout || pairs?.timedOut.has(inquiry.inquiryId)}
        timeoutNotice={item.subtype === ESignalSubtype.InquiryTimeout}
      />
    );
  }
  return <GenericSignalRow item={item} />;
});
