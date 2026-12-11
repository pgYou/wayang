import { argText, firstArg, oneLine, scopePath } from '../field-utils';
import type { FieldSpec, ToolRenderContext, ToolRenderer } from '../registry';

/**
 * ACP 通道（codebuddy / opencode 等）按「kind」落盘的工具名：core 的 acp/event-mapper snapshotToolName
 * 在 agent 没给 name、rawInput 里也没有 MCP 身份时，把 ACP 的 kind（read / edit / execute / other …）
 * 当工具名写进 transcript。给这几个 kind 名登记通用标签，行头不再裸露英文 kind。
 *
 * arguments 是整份 rawInput 的 JSON，形状随 agent 而异、本地 transcript 也没有 ACP 样本——所以字段
 * 只做「有就显示」的通用读取（path / file_path、command、pattern / query、url），读不出就不渲染；
 * 结果照常展示。agent 自己给了 name（或经 MCP 桥的 `mcp__wayang__*`）的调用不会落到这里。
 */

const KIND_LABELS: Record<string, string> = {
  read: '读取',
  edit: '编辑',
  delete: '删除',
  move: '移动',
  search: '搜索',
  execute: '执行',
  think: '思考',
  fetch: '抓取',
  switch_mode: '切换模式',
  other: '其他操作',
  unknown: '未知操作',
};

/** 行头摘要按顺序取第一个读得出输入的字段（路径 → 命令 → 模式 → 网址）。 */
const SUMMARY_PATHS: string[][] = [['path', 'file_path'], ['command', 'cmd'], ['pattern', 'query'], ['url']];

const KIND_FIELDS: FieldSpec[] = [
  // 路径字段按会话根补全成绝对路径（issue 130）：ACP 行在 worker 会话里，与 worker 工具集同根。
  { key: 'path', label: '路径', kind: 'path', value: scopePath('path', 'file_path') },
  { key: 'command', label: '命令', kind: 'code', maxLines: 20, value: firstArg('command', 'cmd') },
  { key: 'pattern', label: '匹配模式', kind: 'code', value: firstArg('pattern', 'query') },
  { key: 'url', label: '网址', kind: 'code', value: argText('url') },
  { key: 'output', label: '输出', kind: 'code', muted: true, output: true, maxLines: 40, value: ({ tool }) => tool.resultText },
];

function kindSummary(ctx: ToolRenderContext): string | undefined {
  for (const paths of SUMMARY_PATHS) {
    const text = firstArg(...paths)(ctx);
    if (text !== undefined) return oneLine(text);
  }
  return undefined;
}

export const acpKindRenderers: ToolRenderer[] = Object.entries(KIND_LABELS).map(([kind, label]) => ({
  name: kind,
  label,
  summary: kindSummary,
  fields: KIND_FIELDS,
}));
