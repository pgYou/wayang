import { useRowExpansion } from '../../use-row-expansion';
import { CheckCircle2Icon, Loader2Icon, XCircleIcon } from 'lucide-react';
import { Collapse } from '@/renderer/shared/components/ui/collapse';
import { cn } from '@/renderer/shared/lib/cn';
import { LINE_BUTTON_CLASS, LineBlock, LineCard, LineChevron, LinePre } from '../line-parts';
import type { PairedTool } from '../paired-tool';

function summarizeArgs(raw?: string): string {
  if (!raw) return '';
  const oneLine = raw.replace(/\s+/g, ' ').trim();
  return oneLine.length > 72 ? `${oneLine.slice(0, 72)}…` : oneLine;
}

/**
 * 工具调用行：紧凑状态行，可展开参数与输出详情。
 * 整行是「可点击交互容器」（非标准按钮样式），保留原生 button 承载无障碍语义。
 * 行头与展开卡用的是 line-parts 的共用积木——成对事件行（paired-events）与之同一套。
 *
 * 未在注册表登记的工具都落到这里（见 ./registry 的兜底约定）：原始工具名 + 参数预览，
 * 展开看原始参数 / 结果。登记过的工具走 ToolRendererItem 的结构化面板。
 */
export function DefaultToolItem({ tool }: { tool: PairedTool }) {
  const [open, setOpen] = useRowExpansion(tool.id);
  const argPreview = summarizeArgs(tool.callArgs);

  return (
    <div className="wayang-toolcall-item flex flex-col" data-testid="tool-call-default">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className={cn(LINE_BUTTON_CLASS, tool.status === 'error' && 'text-destructive hover:text-destructive')}
      >
        {tool.status === 'loading' && <Loader2Icon className="size-3 shrink-0 animate-spin text-sky" />}
        {tool.status === 'completed' && <CheckCircle2Icon className="size-3 shrink-0 text-success" />}
        {tool.status === 'error' && <XCircleIcon className="size-3 shrink-0 text-destructive" />}
        <span className="shrink-0 font-mono font-medium text-foreground">{tool.toolName}</span>
        {argPreview && <span className="min-w-0 truncate font-mono">{argPreview}</span>}
        <LineChevron open={open} />
      </button>
      {/* 展开/折叠内容（Collapse 高度缓动）。 */}
      <Collapse open={open}>
        <LineCard>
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
