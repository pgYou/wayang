import { useRowExpansion } from '../../use-row-expansion';
import { useContext } from 'react';
import { Loader2Icon } from 'lucide-react';
import { Collapse } from '@/renderer/shared/components/ui/collapse';
import { cn } from '@/renderer/shared/lib/cn';
import { LINE_BUTTON_CLASS, LineBlock, LineCard, LineChevron, LinePath, LinePre, LineText } from '../line-parts';
import { MoreBlock } from '../paired-event-line';
import type { PairedTool } from '../paired-tool';
import { DEFAULT_TOOL_ICON, WorkspaceRootContext, type FieldSpec, type ToolRenderContext, type ToolRenderer } from './registry';
import { buildToolRenderContext, clipLines, oneLine } from './field-utils';

/**
 * 已注册工具的通用结构化行：行头是 line-parts 的同一颗 24px 按钮——「语义图标（由 renderer
 * 给，颜色说状态）+ 中文标签 + 一句摘要（命令 / 路径 / 标题）+ 折叠箭头」；展开卡按
 * renderer.fields 的声明逐块画「标签 + 内容」，末尾是默认收起的「原始数据」（真实工具名、
 * 原始参数、原始结果）——原始 JSON 退到次级区块，主面板只放读得出来的字段。
 *
 * renderer 只提供 icon / label / 摘要 / 字段清单，不写 JSX；折叠态由本组件管，
 * 所以所有注册工具的展开 / 收起手感和默认行完全一致。
 */

/** 语义图标的颜色只说状态：进行中 sky、完成 success、失败 destructive（与通用行的状态图标同色）。 */
const LEAD_COLOR: Record<PairedTool['status'], string> = {
  loading: 'text-sky',
  completed: 'text-success',
  error: 'text-destructive',
};

export function ToolRendererItem({ tool, renderer }: { tool: PairedTool; renderer: ToolRenderer }) {
  const [open, setOpen] = useRowExpansion(tool.id);
  // 会话锚点（工作区根 + 用户 home）经 context 注入（chat-area / worker-conversation 各
  // Provider 一个值）：范围字段按根补全相对入参与缺省、按 home 展开 `~` 入参；锚点未取回时
  // 是 undefined，字段退「原样标注」分支。
  const anchor = useContext(WorkspaceRootContext);
  const ctx = buildToolRenderContext(tool, anchor);
  // 轻量条目不声明图标：统一走注册表的缺省图标（颜色同样只说状态）。
  const Icon = renderer.icon ?? DEFAULT_TOOL_ICON;
  const failed = tool.status === 'error';
  // 行头摘要：压成单行并截断；未声明、读不到（参数缺失 / 畸形）都不渲染这一段，行头只剩标签。
  const summary = renderer.summary === undefined ? undefined : safeValue(renderer.summary, ctx, (text) => oneLine(text));

  return (
    <div className="wayang-tool-renderer flex flex-col" data-testid="tool-renderer">
      <button
        type="button"
        data-testid="tool-renderer-head"
        data-state={open ? 'open' : 'closed'}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        // tailwind-merge：状态色放在 LINE_BUTTON_CLASS 之后，失败时才能盖掉行默认的灰字与 hover 前景色。
        className={cn(LINE_BUTTON_CLASS, failed && 'text-destructive hover:text-destructive')}
      >
        {tool.status === 'loading' ? (
          <Loader2Icon className="size-3 shrink-0 animate-spin text-sky" />
        ) : (
          <Icon data-testid="tool-renderer-icon" className={cn('size-3 shrink-0', LEAD_COLOR[tool.status])} />
        )}
        <span data-testid="tool-renderer-label" className="shrink-0 font-medium text-foreground">
          {renderer.label}
        </span>
        {summary !== undefined && (
          <span data-testid="tool-renderer-summary" className="min-w-0 truncate">
            {summary}
          </span>
        )}
        <LineChevron open={open} />
      </button>
      <Collapse open={open}>
        <LineCard testId="tool-renderer-card">
          {renderer.fields.map((field) => (
            <FieldBlock key={field.key} field={field} ctx={ctx} failed={failed} />
          ))}
          <RawDataBlock tool={tool} />
        </LineCard>
      </Collapse>
    </div>
  );
}

/** 取值包一层防御：字段函数不该抛，但 transcript 形态不可穷举——抛了就当这个字段没有。 */
function safeValue(read: FieldSpec['value'], ctx: ToolRenderContext, shape: (text: string) => string | undefined): string | undefined {
  let text: string | undefined;
  try {
    text = read(ctx);
  } catch {
    return undefined;
  }
  if (text === undefined || text === '') return undefined;
  return shape(text);
}

function FieldBlock({ field, ctx, failed }: { field: FieldSpec; ctx: ToolRenderContext; failed: boolean }) {
  const text = safeValue(field.value, ctx, (value) => value);
  if (text === undefined) return null;
  const danger = failed && field.output === true;
  return (
    <LineBlock label={field.label} testId={`tool-field-${field.key}`}>
      {field.kind === 'path' ? (
        <LinePath value={text} className={danger ? 'text-destructive' : undefined} />
      ) : field.kind === 'code' ? (
        <LinePre muted={field.muted && !danger} className={danger ? 'text-destructive' : 'max-h-56'}>
          {clipLines(text, field.maxLines)}
        </LinePre>
      ) : (
        <LineText className={danger ? 'text-destructive' : undefined}>{clipLines(text, field.maxLines)}</LineText>
      )}
    </LineBlock>
  );
}

/**
 * 默认收起的次级区块：真实落盘工具名（claude-code / ACP 的 `mcp__wayang__` 前缀名也原样）、
 * 原始参数与原始结果。调试用，与主面板的字段互不重复。
 */
function RawDataBlock({ tool }: { tool: PairedTool }) {
  const rawArgs = rawArgsText(tool.callArgs);
  return (
    <MoreBlock label="原始数据" testId="tool-raw">
      <div className="flex flex-col gap-2 pt-1">
        <LineBlock label="工具名">
          <LineText muted>{tool.toolName}</LineText>
        </LineBlock>
        {rawArgs !== undefined && (
          <LineBlock label="参数">
            <LinePre muted>{rawArgs}</LinePre>
          </LineBlock>
        )}
        {tool.resultText && (
          <LineBlock label={tool.status === 'error' ? '错误输出' : '执行结果'}>
            <LinePre muted className="max-h-56">
              {tool.resultText}
            </LinePre>
          </LineBlock>
        )}
      </div>
    </MoreBlock>
  );
}

/** 原始参数文本：字符串原样（保真）；对象形态退回 JSON，避免 React 渲染不了对象。 */
function rawArgsText(callArgs: unknown): string | undefined {
  if (callArgs === undefined || callArgs === null || callArgs === '') return undefined;
  if (typeof callArgs === 'string') return callArgs;
  try {
    return JSON.stringify(callArgs);
  } catch {
    return undefined;
  }
}
