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
 * 工具名有两种写法：puppet 通道是裸的 `update_progress`；claude-code worker 经 MCP 桥注入，
 * 名字带服务器前缀 `mcp__wayang__update_progress`。判定走 normalizeToolName 归一化——只在
 * 这一层做，transcript 里保留真实工具名（数据保真）。ACP 通道落盘名目前取自 ACP 的
 * name/kind（core 侧从 rawInput 解析身份后），一旦带前缀，同样经这里命中，无需再改。
 *
 * 行头与其他行同一个形式：语义图标在最前，文字，折叠箭头跟在文字后面；24px 高。
 */

const PROGRESS_TOOL_NAME = 'update_progress';

/** 参数读不出来（不是 JSON、缺 message）时行头的固定文案。 */
export const PROGRESS_FALLBACK_LABEL = '进度上报';

/**
 * 显示层用的短工具名：剥掉 MCP 桥注入的服务器前缀，`mcp__<server>__<tool>` → `<tool>`。
 * 服务器名本身可含下划线，所以以最后一个 `__` 为界（与 core acp/permission-bridge 的
 * mcpToolIdentity 同一规则：`mcp__wayang_other__update_progress` 的服务器是 `wayang_other`）。
 * 裸名、以及前缀残缺（没有服务器名或没有工具名）的名字原样返回。
 */
export function normalizeToolName(toolName: string): string {
  if (!toolName.startsWith('mcp__')) return toolName;
  const sep = toolName.lastIndexOf('__');
  return sep > 'mcp__'.length && sep + 2 < toolName.length ? toolName.slice(sep + 2) : toolName;
}

/** 命中条件：归一化后的名字等于 update_progress（裸名与 `mcp__<server>__update_progress` 都算）。 */
export function isUpdateProgressTool(toolName: string): boolean {
  return normalizeToolName(toolName) === PROGRESS_TOOL_NAME;
}

export interface ProgressReport {
  /** worker 写的这句进度说明；读不到时为空串。 */
  message: string;
  /** 0–100；参数里没有或不是有限数字时为 undefined。 */
  percent?: number;
}

/**
 * 从 update_progress 的 arguments 里读 message 与 percent。
 * 兼容两种形态：JSON 字符串（落盘就是这个——core 侧 claude-code 的 toolUseBlockToRecord 与
 * ACP 的 snapshotToToolCallRecord 都先经 toolPayloadText 把 SDK 的 input 对象 stringify，
 * puppet 本身是字符串）与直接对象（防御：SDK tool_use 的 input 原本就是对象，DisplaySection.text
 * 若放宽类型，这里不必跟着改）。字符串先 JSON.parse，对象直接取字段。
 * 防御式：解析失败、不是对象、字段类型不对都退成空值，不抛错。
 */
export function parseProgressReport(callArgs: unknown): ProgressReport {
  const empty: ProgressReport = { message: '' };
  if (!callArgs) return empty;
  let parsed: unknown = callArgs;
  if (typeof callArgs === 'string') {
    try {
      parsed = JSON.parse(callArgs);
    } catch {
      return empty;
    }
  }
  if (typeof parsed !== 'object' || parsed === null) return empty;
  const { message, percent } = parsed as { message?: unknown; percent?: unknown };
  return {
    message: typeof message === 'string' ? message.trim() : '',
    percent: typeof percent === 'number' && Number.isFinite(percent) ? percent : undefined,
  };
}

/** 卡片里的原始参数文本：字符串原样（保真）；对象形态（见 parseProgressReport）退回 JSON，避免 React 渲染不了对象。 */
function rawArgsText(callArgs: unknown): string | undefined {
  if (callArgs === undefined || callArgs === null || callArgs === '') return undefined;
  if (typeof callArgs === 'string') return callArgs;
  try {
    return JSON.stringify(callArgs);
  } catch {
    return undefined;
  }
}

/** 行头文案：message，percent 存在时追加「（n%）」；message 为空退回固定文案。 */
export function progressHeadline({ message, percent }: ProgressReport): string {
  const text = message || PROGRESS_FALLBACK_LABEL;
  return percent === undefined ? text : `${text}（${percent}%）`;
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
  const rawArgs = rawArgsText(tool.callArgs);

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
        {/* 可读文案是这一行的主体，用前景色；超长按行头的规则单行截断。
            行头不显示工具名（裸名或带 MCP 前缀的真实名都不显示），只显示 message。 */}
        <span data-testid="progress-report-text" className="min-w-0 truncate text-foreground">
          {headline}
        </span>
        <LineChevron open={open} />
      </button>
      <Collapse open={open}>
        <LineCard testId="progress-report-card">
          {rawArgs !== undefined && (
            <LineBlock label="参数">
              <LinePre>{rawArgs}</LinePre>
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
