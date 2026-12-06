import { FilePenIcon } from 'lucide-react';
import { argText, countLines } from '../field-utils';
import type { ToolRenderContext, ToolRenderer } from '../registry';

/**
 * worker 的 `edit_file`（packages/core tools/edit-file.ts）：`path` + `old_string` / `new_string`
 * （唯一匹配替换）。变更摘要只报规模——旧 / 新文本各多少行、多少字符，不把两段全文贴进主面板
 * （全文在「原始数据」的参数里）。结果是 core 的一句说明（「Replaced N chars with M chars in …」）
 * 或 `[ERROR] edit_file: …`。
 */
export const editFileRenderer: ToolRenderer = {
  name: 'edit_file',
  icon: FilePenIcon,
  label: '编辑文件',
  summary: argText('path'),
  fields: [
    { key: 'path', label: '路径', kind: 'code', value: argText('path') },
    { key: 'change', label: '变更摘要', value: changeSummary },
    { key: 'result', label: '结果', output: true, value: ({ tool }) => tool.resultText },
  ],
};

/** 变更摘要只报规模。claude-code 的 `Edit` 同形（old_string / new_string），复用（claude-code-tools）。 */
export function changeSummary({ args }: ToolRenderContext): string | undefined {
  const parts: string[] = [];
  const old = stringArg(args.old_string);
  const next = stringArg(args.new_string);
  if (old !== undefined) parts.push(`旧文本 ${countLines(old)} 行 / ${old.length} 字符`);
  if (next !== undefined) parts.push(`新文本 ${countLines(next)} 行 / ${next.length} 字符`);
  return parts.length > 0 ? parts.join(' → ') : undefined;
}

/** 允许空串（new_string 为空 = 删除）：空串也是合法的编辑内容，只是不作 trim。 */
function stringArg(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}
