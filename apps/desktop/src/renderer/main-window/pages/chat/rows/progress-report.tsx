import { useRowExpansion } from '../use-row-expansion';
import { MailIcon } from 'lucide-react';
import { Collapse } from '@/renderer/shared/components/ui/collapse';
import { cn } from '@/renderer/shared/lib/cn';
import { LINE_BUTTON_CLASS, LineBlock, LineCard, LineChevron, LinePre } from './line-parts';
import type { PairedTool } from './paired-tool';

/**
 * 进度上报（worker 调 `update_progress`）的专属行。通用工具行会把这一步画成
 * 「✓ update_progress {"message":…,"percent":40}」——灰字、原始 JSON，既不显眼也读不出说了什么。
 * 这里行头换成「信封图标 + 固定标签「进度上报」+ 这条上报的 message（带百分比时追加「（n%）」）」；
 * 展开后仍可看原始参数与结果，折叠卡与通用工具行同一个（line-parts）。
 *
 * 工具名有两种写法，都显式枚举在 PROGRESS_TOOL_NAMES 里：puppet 通道是裸的 `update_progress`；
 * claude-code worker 经 MCP 桥注入，名字带服务器前缀 `mcp__wayang__update_progress`（服务器名
 * `wayang` 由 core 的 MCP_SERVER_NAME 固定，桥只注入这一个服务器）。判定只在显示层做精确匹配，
 * transcript 里保留真实工具名（数据保真）。不做通用的「剥 mcp__<server>__ 前缀」：其他 MCP
 * 服务器恰好同名的工具不是我们的进度工具，不该被误判。ACP 通道落盘名取自 ACP 的 name/kind，
 * 裸名或带 `mcp__wayang__` 前缀都在枚举里；若将来换成别的写法，这里要显式补上。
 *
 * 行头与其他行同一个形式：语义图标在最前，固定标签，动态文字，折叠箭头跟在文字后面；24px 高。
 * 图标是信封（Mail）：这一行本质是 worker 发回的一条上报，信封比仪表盘贴切；颜色固定 sky
 * （与 signal-group 同一个语义色），蓝色信封因此和常规工具行区分开，也不再随状态变绿——
 * 只有这次调用 errored 才转 destructive，错误仍然一眼可见。
 */

/**
 * 进度工具的落盘名，穷举：裸名来自 puppet 通道；带前缀名来自 claude-code / ACP worker 经 MCP 桥
 * 注入的工具（服务器名 `wayang` 固定，见 core acp/mcp-schemas 的 MCP_SERVER_NAME）。
 */
const PROGRESS_TOOL_NAMES: ReadonlySet<string> = new Set(['update_progress', 'mcp__wayang__update_progress']);

/**
 * 行头的固定标签：这一行是「进度上报」，替代不显示的工具名。progressHeadline 在 message 读不到时
 * 也退回它——此时整行文字只剩标签，带百分比则是「进度上报（n%）」。
 */
export const PROGRESS_FALLBACK_LABEL = '进度上报';

/** 命中条件：工具名精确等于 PROGRESS_TOOL_NAMES 之一（不剥前缀，其他 MCP 服务器的同名工具不算）。 */
export function isUpdateProgressTool(toolName: string): boolean {
  return PROGRESS_TOOL_NAMES.has(toolName);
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** params 往下找的层数上限：实测形态最多两层（延迟执行器再包一层），多出来的是畸形数据，不再往里走。 */
const PARAMS_DEPTH_LIMIT = 4;

/**
 * message / percent 所在的那一层参数对象。
 * - puppet / 直接对象：就是顶层；
 * - ACP 通道：core 的 acp/event-mapper 只从 rawInput 取工具名，arguments 是整份 rawInput 的 JSON，
 *   参数包在 params 里、外面挂着 toolName（{"params":{"message":…,"percent":…},"toolName":"mcp__wayang__update_progress"}）；
 * - 经延迟执行器（acp/mcp-tool-identity 实测）：params.toolName 才是真身份，参数与它平铺或再包一层 params。
 * 所以顶层有 message 就取顶层；否则沿 params 往下找第一个带 message 的那层；一路都没有 message
 * （只剩 percent，或压根读不出）就取最底下那层参数对象——percent 单独出现仍要认。
 * toolName 不是我们的字段，走到哪层都不读它。
 */
function progressFields(record: Record<string, unknown>): Record<string, unknown> {
  let deepest = record;
  let level: unknown = record;
  for (let depth = 0; depth < PARAMS_DEPTH_LIMIT && isRecord(level); depth += 1) {
    if (typeof level.message === 'string') return level;
    deepest = level;
    level = level.params;
  }
  return deepest;
}

/**
 * 从 update_progress 的 arguments 里读 message 与 percent。
 * 兼容两种载体：JSON 字符串（落盘就是这个——core 侧 claude-code 的 toolUseBlockToRecord 与
 * ACP 的 snapshotToToolCallRecord 都先经 toolPayloadText 把 SDK 的 input 对象 stringify，
 * puppet 本身是字符串）与直接对象（防御：SDK tool_use 的 input 原本就是对象，DisplaySection.text
 * 若放宽类型，这里不必跟着改）。字符串先 JSON.parse，对象直接取字段。
 * 结构上顶层（puppet / claude-code）与 ACP 的 params 嵌套（见 progressFields）正交：字符串解析出来
 * 是哪种就按哪种读。
 * 防御式：解析失败、不是对象、字段类型不对、params 畸形都退成空值，不抛错。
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
  if (!isRecord(parsed)) return empty;
  const { message, percent } = progressFields(parsed);
  return {
    message: typeof message === 'string' ? message.trim() : '',
    percent: clampPercent(percent),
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

/** 固定标签之后跟在行头上的动态部分：message，percent 存在时追加「（n%）」；message 读不到时只剩「（n%）」或空串。percent 再过一遍 clampPercent：这里是渲染的出口。 */
function progressDetail({ message, percent }: ProgressReport): string {
  const ratio = clampPercent(percent);
  return ratio === undefined ? message : `${message}（${ratio}%）`;
}

/** 整行行头文字（图标与箭头之间）：标签 + 动态部分；message 为空时由标签顶上、不重复。 */
export function progressHeadline({ message, percent }: ProgressReport): string {
  return progressDetail({ message: message || PROGRESS_FALLBACK_LABEL, percent });
}

/**
 * 信封颜色：正常态（进行中 / 已完成）固定 sky，与 signal-group 同一个语义色——蓝色信封和常规工具行
 * 区分开，完成态不再单独变绿。只有这次调用 errored 才转 destructive，错误仍然一眼可见。
 */
const STATUS_COLOR: Record<PairedTool['status'], string> = {
  loading: 'text-sky',
  completed: 'text-sky',
  error: 'text-destructive',
};

export function ProgressReportItem({ tool }: { tool: PairedTool }) {
  const [open, setOpen] = useRowExpansion(tool.id);
  const detail = progressDetail(parseProgressReport(tool.callArgs));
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
        <MailIcon className={cn('size-3 shrink-0', STATUS_COLOR[tool.status])} />
        {/* 固定标签替代工具名（裸名或带 MCP 前缀的真实名都不显示），层级同 ask-records 行头的「向用户提问」。 */}
        <span data-testid="progress-report-label" className="shrink-0 font-medium text-foreground">
          {PROGRESS_FALLBACK_LABEL}
        </span>
        {/* 可读文案是这一行的主体，用前景色；超长按行头的规则单行截断。
            message 读不到时不渲染这一段，行头只剩标签（带百分比则标签 +「（n%）」），不会出现两个「进度上报」。 */}
        {detail !== '' && (
          <span data-testid="progress-report-text" className="min-w-0 truncate text-foreground">
            {detail}
          </span>
        )}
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
