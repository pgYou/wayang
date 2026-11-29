import { memo, useState } from 'react';
import { ChevronRightIcon, ClockIcon } from 'lucide-react';
import { ESignalSubtype } from '@wayang-ai/protocol/types/conversation';
import type { DisplayItem } from '@/renderer/shared/lib/display';
import { Badge } from '@/renderer/shared/components/ui/badge';
import { cn } from '@/renderer/shared/lib/cn';
import { shortInquiryId } from './ask-records';

function toneFor(subtype?: string): { dot: string; badge: 'default' | 'outline' | 'success' | 'destructive' } {
  switch (subtype) {
    case ESignalSubtype.WorkerCompleted:
      return { dot: 'bg-success', badge: 'success' };
    case ESignalSubtype.WorkerFailed:
      return { dot: 'bg-destructive', badge: 'destructive' };
    case ESignalSubtype.PermissionRequest:
    case ESignalSubtype.WorkerInquiry:
    case ESignalSubtype.InquiryTimeout:
      return { dot: 'bg-sky', badge: 'default' };
    default:
      return { dot: 'bg-muted-foreground', badge: 'outline' };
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

/** 提问类信号行的头部：状态点 + emoji + 徽标 + worker 类型 + 任务名 + 短号。 */
function QuestionHeader({ item, children }: { item: DisplayItem; children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-2">
      <span className="size-2 shrink-0 rounded-full bg-sky" />
      {item.emoji && <span aria-hidden>{item.emoji}</span>}
      {children}
      {item.workerType && <span className="text-[11px] text-muted-foreground">{item.workerType}</span>}
      {item.taskTitle && <span className="min-w-0 truncate font-medium text-foreground">{item.taskTitle}</span>}
      {item.inquiryMeta && (
        <span className="ml-auto shrink-0 font-mono text-[11px] text-muted-foreground/80">
          {shortInquiryId(item.inquiryMeta.inquiryId)}
        </span>
      )}
    </div>
  );
}

/**
 * Worker 向 controller 提问（ask_question）：问题全文直接摆出来，不再是一行截断的
 * 通用信号；context（卡在哪、试过什么）默认收起，点「背景」展开。
 */
function WorkerQuestionRow({ item }: { item: DisplayItem }) {
  const [open, setOpen] = useState(false);
  const context = item.inquiryMeta?.context;
  return (
    <div data-testid="worker-question" className="rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs">
      <QuestionHeader item={item}>
        <Badge>提问</Badge>
      </QuestionHeader>
      <p data-testid="worker-question-text" className="mt-1 whitespace-pre-wrap break-words leading-5 text-foreground">
        {item.inquiryMeta?.question ?? item.content}
      </p>
      {context && (
        <>
          <button
            type="button"
            data-testid="worker-question-context-toggle"
            onClick={() => setOpen((v) => !v)}
            className="-mx-1 mt-1 inline-flex h-6 cursor-pointer items-center gap-1 rounded-md px-1 text-muted-foreground transition-colors hover:text-foreground"
          >
            背景
            <ChevronRightIcon className={cn('size-3 transition-transform duration-200', open && 'rotate-90')} />
          </button>
          {open && (
            <p data-testid="worker-question-context" className="mt-1 whitespace-pre-wrap break-words leading-5 text-muted-foreground">
              {context}
            </p>
          )}
        </>
      )}
    </div>
  );
}

/** Worker 的提问超时：它已经按自己的判断继续了——标出是哪一个提问。 */
function InquiryTimeoutRow({ item }: { item: DisplayItem }) {
  return (
    <div data-testid="inquiry-timeout" className="rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs">
      <div className="flex items-center gap-2">
        <ClockIcon className="size-3 shrink-0 text-muted-foreground" />
        {item.emoji && <span aria-hidden>{item.emoji}</span>}
        <Badge variant="outline">提问超时</Badge>
        {item.workerType && <span className="text-[11px] text-muted-foreground">{item.workerType}</span>}
        {item.taskTitle && <span className="min-w-0 truncate font-medium text-foreground">{item.taskTitle}</span>}
        <span className="truncate text-muted-foreground">worker 已自行继续</span>
        {item.inquiryMeta && (
          <span className="ml-auto shrink-0 font-mono text-[11px] text-muted-foreground/80">
            {shortInquiryId(item.inquiryMeta.inquiryId)}
          </span>
        )}
      </div>
      {item.content && (
        <p data-testid="inquiry-timeout-question" className="mt-1 whitespace-pre-wrap break-words leading-5 text-muted-foreground">
          {item.content}
        </p>
      )}
    </div>
  );
}

/**
 * Worker / 系统事件信号行：紧凑内联事件条，长内容支持折叠展开（memo 化的稳定引用避免流式重绘）。
 * 提问类（worker 提问 / 提问超时）有自己的行：问题要全文可见，并与后面的「已答复」对得上号。
 */
export const SignalRow = memo(function SignalRow({ item }: { item: DisplayItem }) {
  const [open, setOpen] = useState(false);
  if (item.subtype === ESignalSubtype.WorkerInquiry && item.inquiryMeta) return <WorkerQuestionRow item={item} />;
  if (item.subtype === ESignalSubtype.InquiryTimeout) return <InquiryTimeoutRow item={item} />;

  const tone = toneFor(item.subtype);
  const hasDetail = Boolean(item.content || item.permissionMeta);

  return (
    <div className="wayang-signal-row rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs">
      <div
        onClick={() => hasDetail && setOpen((v) => !v)}
        className={cn('flex items-center gap-2', hasDetail && 'cursor-pointer select-none')}
      >
        <span className={cn('size-2 shrink-0 rounded-full', tone.dot)} />
        {item.emoji && <span aria-hidden>{item.emoji}</span>}
        <Badge variant={tone.badge}>{labelFor(item.subtype)}</Badge>
        {item.taskTitle && (
          <span className="truncate font-medium text-foreground">{item.taskTitle}</span>
        )}
        {item.workerType && !item.emoji && (
          <span className="text-[11px] text-muted-foreground">{item.workerType}</span>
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
});
