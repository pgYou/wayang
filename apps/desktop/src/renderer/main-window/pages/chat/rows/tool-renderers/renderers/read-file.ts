import { FileTextIcon } from 'lucide-react';
import { argText } from '../field-utils';
import type { ToolRenderContext, ToolRenderer } from '../registry';

/**
 * worker 的 `read_file`（packages/core tools/read-file.ts）：参数 `path` + 可选 `offset`（1 起算）
 * / `limit`；结果是带行号的文件内容，超出部分在末尾附 [Truncated] 说明。
 */
export const readFileRenderer: ToolRenderer = {
  name: 'read_file',
  icon: FileTextIcon,
  label: '读取文件',
  summary: argText('path'),
  fields: [
    { key: 'path', label: '路径', kind: 'code', value: argText('path') },
    { key: 'range', label: '读取范围', value: readRange },
    // 文件内容可能很长：主面板只留前 40 行，完整内容在「原始数据」里。
    { key: 'content', label: '内容', kind: 'code', muted: true, output: true, maxLines: 40, value: ({ tool }) => tool.resultText },
  ],
};

/** offset / limit 都缺省时只说「从文件开头」——默认上限（core 的 DEFAULT_MAX_LINES）不在 desktop 侧重复写死。claude-code 的 `Read` 同形，复用（claude-code-tools）。 */
export function readRange({ args }: ToolRenderContext): string {
  const offset = typeof args.offset === 'number' ? args.offset : undefined;
  const limit = typeof args.limit === 'number' ? args.limit : undefined;
  const start = offset === undefined ? '从文件开头' : `从第 ${offset} 行起`;
  return limit === undefined ? start : `${start}，最多 ${limit} 行`;
}
