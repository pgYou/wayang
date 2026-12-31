import { useState } from 'react';
import { ClipboardListIcon } from 'lucide-react';
import type { TaskDetail } from '@wayang-ai/protocol';
import { Badge } from '@/renderer/shared/components/ui/badge';
import { Collapse } from '@/renderer/shared/components/ui/collapse';
import { LINE_BADGE_CLASS, LINE_BUTTON_CLASS, LineBlock, LineCard, LineChevron, LinePath, LinePre, LineText } from '../rows/line-parts';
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
  /** 主进程给的默认工作区（normalizeWorkspacePath 归一后的 defaultWorkerWorkspace）；取不到时不显示「默认」徽标。 */
  defaultWorkspace?: string;
  testId?: string;
  expanded?: boolean;
  onExpand?(next: boolean): void;
}

/**
 * 侧边页顶部的任务详情卡：收起时是一行行头（时间线行的统一形式：语义图标、文字、箭头在后），
 * 展开是任务的字段（Collapse 高度缓动，内容常驻 DOM，折叠态看 data-state）。默认收起——
 * 看会话是主线，任务信息按需看。
 *
 * 展开卡限高 50vh、卡内滚动：第三方 worker 的结果可到 20000 字符，不限高会把下面的会话区
 * 挤没。根节点的 data-state 给外层的展开态限高用（worker-side-page.scss 的
 * .wayang-worker-side__detail）；Collapse 走 grid-template-rows 0fr → 1fr，不量高度，
 * 动画到的就是限高后的高度。
 */
export function TaskDetailCard({ task, now, defaultWorkspace, testId, expanded, onExpand }: TaskDetailCardProps) {
  const [open, setOpen] = useState(expanded ?? false);
  const started = task.startedAt;
  const ended = task.status === 'completed' || task.status === 'failed' || task.status === 'cancelled';
  const duration = started ? formatGroupDuration((ended ? (task.completedAt ?? now) : now) - started) : null;

  return (
    <div className="wayang-worker-side__detail" data-state={open ? 'open' : 'closed'} data-testid={testId}>
      <button type="button" className={LINE_BUTTON_CLASS} aria-expanded={open} onClick={() => { setOpen(!open); onExpand?.(!open); }} data-testid="task-detail-toggle">
        <ClipboardListIcon className="size-3 shrink-0" />
        <span className="truncate">任务详情</span>
        <span className="shrink-0 text-muted-foreground/70">· {STATUS_LABEL[task.status]}</span>
        <LineChevron open={open} />
      </button>
      <Collapse open={open}>
        {/* 限高 + 卡内滚动；break-words 让窄栏（320px）下两列字段里的长串在格内断行，不撑破布局。 */}
        <div className="max-h-[50vh] overflow-y-auto break-words" data-testid="task-detail-body">
          <LineCard>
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
            {/* 工作区与授权目录（issue #129）：长路径放不进两列网格，两行都占整行。
                「默认」的判定：workspace.path 等于主进程归一后的 defaultWorkerWorkspace——
                两边过同一个 normalizeWorkspacePath，可以直接比较；锚点没取回时不显示。 */}
            <LineBlock label="工作区">
              {task.workspace ? (
                <div className="flex items-center gap-2">
                  <LinePath value={task.workspace.path} testId="task-detail-workspace-path" className="min-w-0 flex-1" />
                  <Badge variant="secondary" className={LINE_BADGE_CLASS}>
                    {task.workspace.slug}
                  </Badge>
                  {defaultWorkspace !== undefined && task.workspace.path === defaultWorkspace && (
                    <Badge className={LINE_BADGE_CLASS}>默认</Badge>
                  )}
                </div>
              ) : (
                <LineText muted testId="task-detail-workspace-missing">
                  未记录（按会话默认工作区执行）
                </LineText>
              )}
            </LineBlock>
            <LineBlock label="授权目录">
              {task.taskAllowedDirs && task.taskAllowedDirs.length > 0 ? (
                <div className="flex flex-col gap-1">
                  {task.taskAllowedDirs.map((dir) => (
                    <LinePath key={dir} value={dir} testId="task-detail-allowed-dir" />
                  ))}
                </div>
              ) : (
                <LineText muted testId="task-detail-allowed-dirs-empty">
                  无额外授权目录
                </LineText>
              )}
            </LineBlock>
            {task.result && (
              <LineBlock label="结果">
                <LinePre testId="task-detail-result">{task.result}</LinePre>
              </LineBlock>
            )}
            {task.error && (
              <LineBlock label="错误">
                <LinePre className="text-destructive" testId="task-detail-error">
                  {task.error}
                </LinePre>
              </LineBlock>
            )}
          </LineCard>
        </div>
      </Collapse>
    </div>
  );
}
