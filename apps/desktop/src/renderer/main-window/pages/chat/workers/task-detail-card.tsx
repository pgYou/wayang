import { useState } from 'react';
import { ClipboardListIcon } from 'lucide-react';
import type { TaskDetail } from '@wayang-ai/protocol';
import { LINE_BUTTON_CLASS, LineBlock, LineCard, LineChevron } from '../rows/line-parts';
import { formatGroupDuration } from '../signal-groups';
import { formatProgressTime } from './worker-progress';

const STATUS_LABEL: Record<TaskDetail['status'], string> = {
  pending: '排队中',
  running: '运行中',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消',
};

export interface TaskDetailCardProps {
  task: TaskDetail;
  /** 运行中的任务用时走到「现在」。 */
  now: number;
  testId?: string;
}

/**
 * 侧边页顶部的任务详情卡：收起时是一行行头（时间线行的统一形式：语义图标、文字、箭头在后），
 * 展开是任务的字段。默认收起——看会话是主线，任务信息按需看。
 */
export function TaskDetailCard({ task, now, testId }: TaskDetailCardProps) {
  const [open, setOpen] = useState(false);
  const started = task.startedAt;
  const ended = task.status === 'completed' || task.status === 'failed' || task.status === 'cancelled';
  const duration = started ? formatGroupDuration((ended ? (task.completedAt ?? now) : now) - started) : null;

  return (
    <div className="wayang-worker-side__detail" data-testid={testId}>
      <button type="button" className={LINE_BUTTON_CLASS} aria-expanded={open} onClick={() => setOpen(!open)} data-testid="task-detail-toggle">
        <ClipboardListIcon className="size-3 shrink-0" />
        <span className="truncate">任务详情</span>
        <span className="shrink-0 text-muted-foreground/70">· {STATUS_LABEL[task.status]}</span>
        <LineChevron open={open} />
      </button>
      {open && (
        <LineCard testId="task-detail-body">
          <LineBlock label="标题">
            <div className="text-foreground">{task.title}</div>
          </LineBlock>
          {task.description && (
            <LineBlock label="描述">
              <div className="whitespace-pre-wrap break-words">{task.description}</div>
            </LineBlock>
          )}
          <div className="grid grid-cols-2 gap-x-4 gap-y-2">
            <LineBlock label="状态">
              <div>{STATUS_LABEL[task.status]}</div>
            </LineBlock>
            <LineBlock label="优先级">
              <div>{task.priority === 'high' ? '高' : '普通'}</div>
            </LineBlock>
            <LineBlock label="Worker">
              <div>{task.workerType ?? 'puppet'}</div>
            </LineBlock>
            <LineBlock label="开始">
              <div>
                {started ? (
                  <>
                    {formatProgressTime(started, now)}
                    {duration && <span className="text-muted-foreground"> · 用时 {duration}</span>}
                  </>
                ) : (
                  '—'
                )}
              </div>
            </LineBlock>
          </div>
          {task.result && (
            <LineBlock label="结果">
              <div>{task.result}</div>
            </LineBlock>
          )}
          {task.error && (
            <LineBlock label="错误">
              <div className="text-destructive">{task.error}</div>
            </LineBlock>
          )}
        </LineCard>
      )}
    </div>
  );
}
