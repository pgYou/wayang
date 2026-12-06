import { argText, countResultLines, firstArg, formatDuration, oneLine, readResult, scalarText, stringListArg } from '../field-utils';
import type { ToolRenderContext, ToolRenderer } from '../registry';
import { changeSummary } from './edit-file';
import { readRange } from './read-file';
import { searchFilesRenderer } from './search-files';
import { writeFileRenderer } from './worker-tools';

/**
 * claude-code SDK 自带工具的登记：落盘名是 PascalCase（core 的 toolUseBlockToRecord 原样记 SDK 的
 * tool_use 名），参数键名也与 puppet 不同（file_path 而非 path），所以各登各的条目、不复用 puppet 的
 * renderer 对象；同一件事（读文件 / 写文件 / 编辑 / 找文件）沿用同一个中文 label。
 *
 * 登记依据：真实 transcript 里见过的只有 Bash / Read / Write / ToolSearch（样本见 PR 说明）；
 * Glob / Grep / Edit / WebFetch / WebSearch / Task / NotebookEdit / TodoWrite / AskUserQuestion 未见样本，
 * 按 Claude Code 内置工具的公开参数惯例登记（字段防御式读取，键名对不上就不渲染，不会坏）。
 * mcp__wayang__update_progress 有专属行（progress-report），不登记。
 */

const RESULT_FIELD = { key: 'result', label: '结果', output: true, value: ({ tool }: ToolRenderContext) => tool.resultText } as const;

/** SDK 的 Bash 把失败标在 is_error 上（不像 puppet 的 bash 把「Exit code N」当普通结果），状态只看配对结果。 */
function sdkExit({ tool }: ToolRenderContext): string | undefined {
  if (tool.status === 'loading') return undefined;
  return tool.status === 'error' ? '失败' : '成功';
}

function booleanMode({ args }: ToolRenderContext): string | undefined {
  if (typeof args.run_in_background !== 'boolean') return undefined;
  return args.run_in_background ? '后台运行' : '前台运行';
}

export const claudeCodeToolRenderers: ToolRenderer[] = [
  {
    name: 'Bash',
    label: '执行命令',
    summary: argText('command'),
    fields: [
      { key: 'command', label: '命令', kind: 'code', maxLines: 20, value: argText('command') },
      { key: 'description', label: '说明', kind: 'text', maxLines: 2, value: argText('description') },
      { key: 'timeout', label: '超时', value: ({ args }) => formatDuration(args.timeout) },
      { key: 'mode', label: '运行方式', value: booleanMode },
      { key: 'exit', label: '退出状态', value: sdkExit },
      { key: 'output', label: '输出', kind: 'code', muted: true, output: true, maxLines: 40, value: ({ tool }) => tool.resultText },
    ],
  },
  {
    name: 'Read',
    label: '读取文件',
    summary: firstArg('file_path', 'path'),
    fields: [
      { key: 'path', label: '路径', kind: 'code', value: firstArg('file_path', 'path') },
      { key: 'range', label: '读取范围', value: readRange },
      { key: 'content', label: '内容', kind: 'code', muted: true, output: true, maxLines: 40, value: ({ tool }) => tool.resultText },
    ],
  },
  writeFileRenderer('Write', 'file_path'),
  {
    name: 'Edit',
    label: '编辑文件',
    summary: argText('file_path'),
    fields: [
      { key: 'path', label: '路径', kind: 'code', value: argText('file_path') },
      { key: 'change', label: '变更摘要', value: changeSummary },
      { key: 'replaceAll', label: '替换范围', value: ({ args }) => (args.replace_all === true ? '全部匹配' : undefined) },
      RESULT_FIELD,
    ],
  },
  // 同一件事、同参（pattern + path），只有无命中时的话不同——换名复用 puppet 的 renderer，图标走缺省。
  { ...searchFilesRenderer, name: 'Glob', icon: undefined },
  {
    name: 'Grep',
    label: '搜索内容',
    summary: argText('pattern'),
    fields: [
      { key: 'pattern', label: '搜索词', kind: 'code', value: argText('pattern') },
      { key: 'path', label: '搜索范围', kind: 'code', value: ({ args }) => scalarText(args.path) ?? '(工作区根目录)' },
      { key: 'glob', label: '文件类型', kind: 'code', value: argText('glob') },
      {
        key: 'mode',
        label: '输出形式',
        value: ({ args }) =>
          args.output_mode === 'files_with_matches' ? '文件列表' : args.output_mode === 'count' ? '计数' : args.output_mode === 'content' || args.output_mode === undefined ? '匹配行' : undefined,
      },
      { key: 'case', label: '大小写', value: ({ args }) => (typeof args['-i'] === 'boolean' ? (args['-i'] ? '不区分' : '区分') : undefined) },
      { key: 'hits', label: '命中', value: ({ tool }) => readResult(tool, (text) => `${countResultLines(text, ['No matches found'])} 处`) },
      {
        key: 'matches',
        label: '匹配结果',
        kind: 'code',
        muted: true,
        output: true,
        maxLines: 20,
        value: ({ tool }) => readResult(tool, (text) => (text.trim() === 'No matches found' ? undefined : text.trim() || undefined)),
      },
    ],
  },
  {
    name: 'WebFetch',
    label: '抓取网页',
    summary: argText('url'),
    fields: [
      { key: 'url', label: '网址', kind: 'code', value: argText('url') },
      { key: 'prompt', label: '提取要求', kind: 'text', maxLines: 4, value: argText('prompt') },
      { key: 'content', label: '网页内容', kind: 'code', muted: true, output: true, maxLines: 40, value: ({ tool }) => tool.resultText },
    ],
  },
  {
    name: 'WebSearch',
    label: '网页搜索',
    summary: argText('query'),
    fields: [
      { key: 'query', label: '搜索词', value: argText('query') },
      { key: 'domains', label: '域名限制', value: domainLimits },
      { key: 'results', label: '搜索结果', kind: 'text', output: true, maxLines: 30, value: ({ tool }) => tool.resultText },
    ],
  },
  {
    name: 'Task',
    label: '启动子代理',
    summary: argText('description'),
    fields: [
      { key: 'description', label: '描述', kind: 'text', maxLines: 2, value: argText('description') },
      { key: 'prompt', label: '任务说明', kind: 'text', maxLines: 6, value: argText('prompt') },
      { key: 'type', label: '子代理类型', kind: 'code', value: argText('subagent_type') },
      { key: 'mode', label: '运行方式', value: booleanMode },
      { key: 'result', label: '结果', kind: 'text', output: true, maxLines: 30, value: ({ tool }) => tool.resultText },
    ],
  },
  {
    name: 'ToolSearch',
    label: '查找工具',
    summary: ({ args }) => toolSearchSummary(args.query),
    fields: [
      { key: 'query', label: '查询', kind: 'code', value: argText('query') },
      { key: 'maxResults', label: '数量上限', value: ({ args }) => (typeof args.max_results === 'number' ? String(args.max_results) : undefined) },
      { key: 'result', label: '结果', kind: 'text', output: true, maxLines: 10, value: ({ tool }) => tool.resultText },
    ],
  },
  {
    name: 'NotebookEdit',
    label: '编辑笔记',
    summary: argText('notebook_path'),
    fields: [
      { key: 'path', label: '笔记文件', kind: 'code', value: argText('notebook_path') },
      { key: 'mode', label: '编辑方式', value: ({ args }) => (args.edit_mode === 'insert' ? '插入新单元' : '替换单元（默认）') },
      { key: 'cellType', label: '单元类型', value: ({ args }) => (args.cell_type === 'code' ? '代码' : args.cell_type === 'markdown' ? 'Markdown' : undefined) },
      { key: 'source', label: '新内容', kind: 'code', muted: true, maxLines: 20, value: newSource },
      RESULT_FIELD,
    ],
  },
  {
    name: 'TodoWrite',
    label: '更新待办',
    summary: ({ args }) => todoCount(args.todos),
    fields: [
      { key: 'count', label: '待办数', value: ({ args }) => todoCount(args.todos) },
      { key: 'todos', label: '清单', kind: 'text', maxLines: 30, value: ({ args }) => todoList(args.todos) },
      RESULT_FIELD,
    ],
  },
  {
    name: 'AskUserQuestion',
    label: '向用户提问',
    summary: ({ args }) => firstQuestion(args.questions),
    fields: [
      { key: 'questions', label: '问题清单', kind: 'text', maxLines: 12, value: ({ args }) => questionList(args.questions) },
      { key: 'answer', label: '用户回答', kind: 'text', output: true, maxLines: 20, value: ({ tool }) => tool.resultText },
    ],
  },
];

/** ToolSearch 常见用法是 `select:<tool>` 载入某个被延迟加载的工具，行头直接说「载入 xxx」；普通搜索说「搜索 xxx」。 */
function toolSearchSummary(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.trim() === '') return undefined;
  return value.startsWith('select:') ? `载入 ${value.slice('select:'.length)}` : `搜索 ${oneLine(value, 80)}`;
}

function domainLimits(ctx: ToolRenderContext): string | undefined {
  const allowed = stringListArg('allowed_domains')(ctx);
  const blocked = stringListArg('blocked_domains')(ctx);
  const parts: string[] = [];
  if (allowed !== undefined) parts.push(`仅 ${allowed}`);
  if (blocked !== undefined) parts.push(`排除 ${blocked}`);
  return parts.length > 0 ? parts.join('；') : undefined;
}

/** new_source 既可能是整段字符串，也可能是按行的字符串数组。 */
function newSource({ args }: ToolRenderContext): string | undefined {
  const value = args.new_source;
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    const lines = value.filter((line): line is string => typeof line === 'string');
    return lines.length > 0 ? lines.join('\n') : undefined;
  }
  return undefined;
}

interface Todo {
  content?: unknown;
  status?: unknown;
}

function todosOf(value: unknown): Todo[] {
  return Array.isArray(value) ? value.filter((item): item is Todo => typeof item === 'object' && item !== null) : [];
}

function todoCount(value: unknown): string | undefined {
  const todos = todosOf(value);
  if (todos.length === 0) return undefined;
  const by = (status: unknown): number => todos.filter((todo) => todo.status === status).length;
  return `${todos.length} 项（已完成 ${by('completed')} · 进行中 ${by('in_progress')} · 待处理 ${by('pending')}）`;
}

function todoList(value: unknown): string | undefined {
  const todos = todosOf(value);
  const lines = todos.map((todo) => {
    const mark = todo.status === 'completed' ? 'x' : todo.status === 'in_progress' ? '~' : ' ';
    const text = typeof todo.content === 'string' ? todo.content : '';
    return `- [${mark}] ${text}`;
  });
  return lines.length > 0 ? lines.join('\n') : undefined;
}

interface Question {
  question?: unknown;
  header?: unknown;
  options?: unknown;
  multiSelect?: unknown;
}

function questionsOf(value: unknown): Question[] {
  return Array.isArray(value) ? value.filter((item): item is Question => typeof item === 'object' && item !== null) : [];
}

function firstQuestion(value: unknown): string | undefined {
  const first = questionsOf(value)[0];
  return typeof first?.question === 'string' ? oneLine(first.question, 100) : undefined;
}

function questionList(value: unknown): string | undefined {
  const questions = questionsOf(value);
  const blocks = questions.map((q) => {
    const lines: string[] = [];
    const head = typeof q.header === 'string' && q.header.trim() !== '' ? `${q.header.trim()}：` : '';
    lines.push(typeof q.question === 'string' ? `${head}${q.question}` : head || '（问题缺失）');
    if (Array.isArray(q.options)) {
      const labels = q.options
        .filter((option): option is { label?: unknown } => typeof option === 'object' && option !== null)
        .map((option) => (typeof option.label === 'string' ? option.label : ''))
        .filter((label) => label !== '');
      if (labels.length > 0) lines.push(`  选项：${labels.join(' / ')}${q.multiSelect === true ? '（可多选）' : ''}`);
    }
    return lines.join('\n');
  });
  return blocks.length > 0 ? blocks.join('\n') : undefined;
}
