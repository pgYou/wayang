import { argText, countLines, countResultLines, firstLine, oneLine, readResult, scalarText, stringListArg, unwrapParams } from '../field-utils';
import type { ToolRenderContext, ToolRenderer } from '../registry';

/**
 * puppet worker 工具集的轻量登记（packages/core createWorkerTools，加上引擎逐次运行注入的
 * ask_question 与 worker-agent 补的 check_controller_messages）：只有中文 label + 字段，图标走注册表缺省。
 * 首批已单独登记的 bash / run_process / read_file / edit_file / search_files 不在这里；
 * update_progress 有专属行（progress-report），不登记。
 */

const RESULT_FIELD = { key: 'result', label: '结果', output: true, value: ({ tool }: ToolRenderContext) => tool.resultText } as const;

/** write_file（puppet：path + content）与 claude-code 的 Write（file_path + content）是同一件事，只是键名不同。 */
export function writeFileRenderer(name: string, pathKey: string): ToolRenderer {
  const path = argText(pathKey);
  return {
    name,
    label: '写入文件',
    summary: path,
    fields: [
      { key: 'path', label: '路径', kind: 'code', value: path },
      { key: 'size', label: '内容规模', value: contentSize },
      // 写进去的内容就是这次调用的全部信息：主面板留前 20 行，全文在「原始数据」的参数里。
      { key: 'content', label: '内容', kind: 'code', muted: true, maxLines: 20, value: contentText },
      RESULT_FIELD,
    ],
  };
}

/** 允许空串（写空文件也是合法内容），不作 trim；不是字符串时 undefined。 */
function contentText({ args }: ToolRenderContext): string | undefined {
  return typeof args.content === 'string' ? args.content : undefined;
}

function contentSize({ args }: ToolRenderContext): string | undefined {
  return typeof args.content === 'string' ? `共 ${args.content.length} 字符 / ${countLines(args.content)} 行` : undefined;
}

const searchContent = {
  name: 'search_content',
  label: '搜索内容',
  summary: argText('query'),
  fields: [
    { key: 'query', label: '搜索词', kind: 'code', value: argText('query') },
    { key: 'path', label: '搜索范围', kind: 'code', value: ({ args }) => scalarText(args.path) ?? '(工作区根目录)' },
    { key: 'include', label: '文件类型', kind: 'code', value: argText('include') },
    { key: 'hits', label: '命中', value: ({ tool }) => readResult(tool, (text) => `${countResultLines(text, ['No matches found'])} 处`) },
    {
      key: 'matches',
      label: '匹配行',
      kind: 'code',
      muted: true,
      output: true,
      maxLines: 20,
      value: ({ tool }) => readResult(tool, (text) => (text.trim() === 'No matches found' ? undefined : text.trim() || undefined)),
    },
  ],
} satisfies ToolRenderer;

export const workerToolRenderers: ToolRenderer[] = [
  writeFileRenderer('write_file', 'path'),
  {
    name: 'inspect_json',
    label: '读取 JSON',
    summary: argText('path'),
    fields: [
      { key: 'path', label: '路径', kind: 'code', value: argText('path') },
      { key: 'pointers', label: '选取路径', kind: 'code', value: stringListArg('pointers') },
      { key: 'redact', label: '敏感值', value: ({ args }) => (args.redact === false ? '原样显示' : '打码（默认）') },
      { key: 'maxChars', label: '输出上限', value: ({ args }) => (typeof args.maxChars === 'number' ? `${args.maxChars} 字符` : undefined) },
      { key: 'result', label: '结果', kind: 'code', output: true, maxLines: 40, value: ({ tool }) => tool.resultText },
    ],
  },
  searchContent,
  {
    name: 'web_search',
    label: '网页搜索',
    summary: argText('query'),
    fields: [
      { key: 'query', label: '搜索词', value: argText('query') },
      { key: 'count', label: '结果数', value: ({ tool }) => readResult(tool, (text) => `${text.split('\n').filter((line) => /^\d+\. /.test(line)).length} 条`) },
      { key: 'results', label: '搜索结果', kind: 'text', output: true, maxLines: 30, value: ({ tool }) => tool.resultText },
    ],
  },
  {
    name: 'done',
    label: '完成任务',
    summary: ({ args }) => lineOf(args.summary),
    fields: [
      { key: 'summary', label: '完成摘要', kind: 'text', maxLines: 8, value: argText('summary') },
      RESULT_FIELD,
    ],
  },
  {
    name: 'fail',
    label: '任务失败',
    summary: ({ args }) => lineOf(args.error),
    fields: [
      { key: 'error', label: '错误说明', kind: 'text', maxLines: 8, value: argText('error') },
      RESULT_FIELD,
    ],
  },
  {
    name: 'use_skill',
    label: '加载技能',
    summary: argText('name'),
    fields: [
      { key: 'name', label: '技能', kind: 'code', value: argText('name') },
      // 结果是技能正文（很长）或「skill not found」提示：主面板留前 40 行。
      { key: 'result', label: '结果', kind: 'code', output: true, maxLines: 40, value: ({ tool }) => tool.resultText },
    ],
  },
  {
    // worker → controller 的提问；controller 侧的 ask_user_question 是另一个工具（专属问答卡，不登记）。
    // ACP 通道经 MCP 桥调用时参数包在 params 里，取值前先解包。
    name: 'ask_question',
    label: '向 Controller 提问',
    summary: ({ args }) => lineOf(unwrapParams(args).question),
    fields: [
      { key: 'question', label: '问题', kind: 'text', maxLines: 4, value: ({ args }) => scalarText(unwrapParams(args).question) },
      { key: 'context', label: '背景', kind: 'text', maxLines: 4, value: ({ args }) => scalarText(unwrapParams(args).context) },
      { key: 'answer', label: 'Controller 回复', kind: 'text', output: true, maxLines: 10, value: ({ tool }) => tool.resultText },
    ],
  },
  {
    // 已弃用的桩工具（worker-agent 仍注入给每轮运行）：结果固定一句，没有参数。
    name: 'check_controller_messages',
    label: '检查消息',
    fields: [RESULT_FIELD],
  },
];

/** 多行文本的行头摘要：首个非空行压成一行。 */
function lineOf(value: unknown): string | undefined {
  return typeof value === 'string' ? oneLine(firstLine(value) ?? '') : undefined;
}
