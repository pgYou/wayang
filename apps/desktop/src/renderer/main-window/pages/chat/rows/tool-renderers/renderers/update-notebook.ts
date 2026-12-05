import { NotebookPenIcon } from 'lucide-react';
import { countLines, firstLine, oneLine } from '../field-utils';
import type { ToolRenderContext, ToolRenderer } from '../registry';

/**
 * controller 的 `update_notebook`（packages/core tools/notebook.ts）：`content` + 可选 `mode`
 * （replace 整体覆盖 / append 追加，缺省 replace）。内容往往是整份计划、很长——主面板只给
 * 摘要（首个非空行 + 字符 / 行数），全文在「原始数据」的参数里。结果是 core 的一句
 * 「Notebook updated (replace mode, N chars)」。
 */
export const updateNotebookRenderer: ToolRenderer = {
  name: 'update_notebook',
  icon: NotebookPenIcon,
  label: '更新笔记',
  summary: ({ args }) => (typeof args.content === 'string' ? oneLine(firstLine(args.content) ?? '') : undefined),
  fields: [
    { key: 'mode', label: '写入模式', value: writeMode },
    { key: 'summary', label: '内容摘要', value: contentSummary },
    { key: 'result', label: '结果', output: true, value: ({ tool }) => tool.resultText },
  ],
};

function writeMode({ args }: ToolRenderContext): string | undefined {
  if (args.mode === undefined || args.mode === 'replace') return '整体替换';
  if (args.mode === 'append') return '追加到末尾';
  // 防御：旧记录 / 异常形态带了别的值，原样显示，不猜。
  return typeof args.mode === 'string' ? args.mode : undefined;
}

function contentSummary({ args }: ToolRenderContext): string | undefined {
  if (typeof args.content !== 'string') return undefined;
  const head = firstLine(args.content);
  const size = `共 ${args.content.length} 字符 / ${countLines(args.content)} 行`;
  return head === undefined ? `（空内容，${size}）` : `${oneLine(head, 100)} · ${size}`;
}
