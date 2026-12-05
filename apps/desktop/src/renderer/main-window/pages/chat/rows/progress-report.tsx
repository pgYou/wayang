import { useState } from 'react';
import { GaugeIcon } from 'lucide-react';
import { Collapse } from '@/renderer/shared/components/ui/collapse';
import { cn } from '@/renderer/shared/lib/cn';
import { LINE_BUTTON_CLASS, LineBlock, LineCard, LineChevron, LinePre } from './line-parts';
import type { PairedTool } from './paired-tool';

/**
 * 进度上报（worker 调 `update_progress`）的专属行。通用工具行会把这一步画成
 * 「✓ update_progress {"message":…,"percent":40}」——灰字、原始 JSON，既不显眼也读不出说了什么。
 * 这里行头换成「仪表盘图标 + 这条上报的 message（带百分比时追加「（n%）」）」；
 * 展开后仍可看原始参数与结果，折叠卡与通用工具行同一个（line-parts）。
 *
 * 行头与其他行同一个形式：语义图标在最前，文字，折叠箭头跟在文字后面；24px 高。
 */

const PROGRESS_TOOL_NAME = 'update_progress';

/** 参数读不出来（不是 JSON、缺 message）时行头的固定文案。 */
export const PROGRESS_FALLBACK_LABEL = '进度上报';

export function isUpdateProgressTool(toolName: string): boolean {
  return toolName === PROGRESS_TOOL_NAME;
}

export interface ProgressReport {
  /** worker 写的这句进度说明；读不到时为空串。 */
  message: string;
  /** 夹取到 0–100 的百分比；参数里没有、不是有限数字时为 undefined。 */
  percent?: number;
}

/**
 * 渲染前对 percent 的防御：只认有限数字并夹取到 0–100。旧 transcript 里的值没经 core 校验
 * （150、-5、NaN 都可能出现在原始参数里），行头不裸插值；非法值当没有百分比。
 */
export function clampPercent(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return Math.min(100, Math.max(0, value));
}

/**
 * 从 update_progress 的 arguments（字符串化的 JSON）里读 message 与 percent。
 * 防御式：解析失败、不是对象、字段类型不对都退成空值，不抛错。
 */
export function parseProgressReport(callArgs?: string): ProgressReport {
  const empty: ProgressReport = { message: '' };
  if (!callArgs) return empty;
  let parsed: unknown;
  try {
    parsed = JSON.parse(callArgs);
  } catch {
    return empty;
  }
  if (typeof parsed !== 'object' || parsed === null) return empty;
  const { message, percent } = parsed as { message?: unknown; percent?: unknown };
  return {
    message: typeof message === 'string' ? message.trim() : '',
    percent: clampPercent(percent),
  };
}

/** 行头文案：message，percent 存在时追加「（n%）」；message 为空退回固定文案。percent 再过一遍 clampPercent：这里是渲染的出口。 */
export function progressHeadline({ message, percent }: ProgressReport): string {
  const text = message || PROGRESS_FALLBACK_LABEL;
  const ratio = clampPercent(percent);
  return ratio === undefined ? text : `${text}（${ratio}%）`;
}

/** 状态只由语义图标的颜色说（与成对事件行同一套）：进行中 sky、完成 success、失败 destructive。 */
const STATUS_COLOR: Record<PairedTool['status'], string> = {
  loading: 'text-sky',
  completed: 'text-success',
  error: 'text-destructive',
};

export function ProgressReportItem({ tool }: { tool: PairedTool }) {
  const [open, setOpen] = useState(false);
  const headline = progressHeadline(parseProgressReport(tool.callArgs));

  return (
    <div className="wayang-progress-report flex flex-col">
      <button
        type="button"
        data-testid="progress-report"
        data-state={open ? 'open' : 'closed'}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className={LINE_BUTTON_CLASS}
      >
        <GaugeIcon className={cn('size-3 shrink-0', STATUS_COLOR[tool.status])} />
        {/* 可读文案是这一行的主体，用前景色；超长按行头的规则单行截断。 */}
        <span data-testid="progress-report-text" className="min-w-0 truncate text-foreground">
          {headline}
        </span>
        <LineChevron open={open} />
      </button>
      <Collapse open={open}>
        <LineCard testId="progress-report-card">
          {tool.callArgs && (
            <LineBlock label="参数">
              <LinePre>{tool.callArgs}</LinePre>
            </LineBlock>
          )}
          {tool.resultText && (
            <LineBlock label={tool.isError ? '错误输出' : '执行结果'}>
              <LinePre muted={!tool.isError} className={tool.isError ? 'text-destructive' : 'max-h-56'}>
                {tool.resultText}
              </LinePre>
            </LineBlock>
          )}
        </LineCard>
      </Collapse>
    </div>
  );
}
