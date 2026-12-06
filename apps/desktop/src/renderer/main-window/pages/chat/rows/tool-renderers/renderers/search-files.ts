import { FileSearchIcon } from 'lucide-react';
import { argText, countResultLines, readResult, scalarText } from '../field-utils';
import type { ToolRenderContext, ToolRenderer } from '../registry';

/**
 * `search_files`（packages/core tools/search-files.ts，controller 与 worker 两套工具集同名同参）：
 * `pattern` + 可选 `path`（缺省为工作区根目录）；结果是匹配到的相对路径，一行一个，
 * 没有命中时是固定的一句「No files matched the pattern」，错误是 `[ERROR] search_files: …`。
 * claude-code SDK 的 `Glob` 是同一件事（参数同为 `pattern` + `path`），只是无命中时说「No files found」——
 * claude-code-tools 里以本 renderer 换名复用，无命中句两边的都认。
 */
const NO_MATCH = new Set(['No files matched the pattern', 'No files found']);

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
  return readResult(tool, (text) => `${countResultLines(text, NO_MATCH)} 个文件`);
}

function fileList({ tool }: ToolRenderContext): string | undefined {
  if (tool.status === 'error') return tool.resultText;
  const text = (tool.resultText ?? '').trim();
  return text === '' || NO_MATCH.has(text) ? undefined : text;
}
