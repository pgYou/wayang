import { FileSearchIcon } from 'lucide-react';
import { argText, scalarText } from '../field-utils';
import type { ToolRenderContext, ToolRenderer } from '../registry';

/**
 * `search_files`（packages/core tools/search-files.ts，controller 与 worker 两套工具集同名同参）：
 * `pattern` + 可选 `path`（缺省为工作区根目录）；结果是匹配到的相对路径，一行一个，
 * 没有命中时是固定的一句「No files matched the pattern」，错误是 `[ERROR] search_files: …`。
 */
const NO_MATCH = 'No files matched the pattern';

export const searchFilesRenderer: ToolRenderer = {
  name: 'search_files',
  icon: FileSearchIcon,
  label: '查找文件',
  summary: argText('pattern'),
  fields: [
    { key: 'pattern', label: '匹配模式', kind: 'code', value: argText('pattern') },
    { key: 'path', label: '搜索范围', kind: 'code', value: ({ args }) => scalarText(args.path) ?? '(工作区根目录)' },
    { key: 'hits', label: '命中', value: hitCount },
    { key: 'files', label: '文件列表', kind: 'code', muted: true, output: true, maxLines: 20, value: fileList },
  ],
};

function hitCount({ tool }: ToolRenderContext): string | undefined {
  if (tool.status === 'loading') return undefined;
  if (tool.status === 'error') return '失败';
  return `${countHits(tool.resultText ?? '')} 个文件`;
}

function fileList({ tool }: ToolRenderContext): string | undefined {
  if (tool.status === 'error') return tool.resultText;
  const text = (tool.resultText ?? '').trim();
  return text === '' || text === NO_MATCH ? undefined : text;
}

/** 命中数按结果里的非空行数；没有命中的固定一句算 0。 */
function countHits(resultText: string): number {
  if (resultText.trim() === '' || resultText.trim() === NO_MATCH) return 0;
  return resultText.split('\n').filter((line) => line.trim() !== '').length;
}
