import { argText, countResultLines, formatDuration, oneLine, readResult, resultMetaLine, scalarText } from '../field-utils';
import type { FieldValue, ToolRenderContext, ToolRenderer } from '../registry';

/**
 * controller 工具集（packages/core createControllerTools）的轻量登记：只有中文 label + 字段，图标走
 * 注册表缺省。首批已单独登记的 add_task / update_notebook / search_files 不在这里；有专属路由或被
 * display 层隐藏的不登记（见 ../index 的排除名单）。
 *
 * 字段只读参数里有信息量的键与结果里能结构化读出的摘要；core 结果里给模型看的英文长句
 * （投递说明、分页提示）只在需要时摘要成一句状态，原文留给「原始数据」。
 */

const TASK_STATUS: Record<string, string> = {
  pending: '待处理',
  running: '进行中',
  completed: '已完成',
  failed: '已失败',
  cancelled: '已取消',
};
const PRIORITY: Record<string, string> = { high: '高', normal: '普通' };
const SIGNAL_FILTER: Record<string, string> = {
  unread: '未读',
  read: '已读',
  discarded: '已丢弃',
  user: '用户',
  worker: 'worker',
  system: '系统',
  input: '输入',
  completed: '完成',
  failed: '失败',
  progress: '进度',
  cancelled: '取消',
};
const ENTRY_TYPE: Record<string, string> = {
  user: '用户消息',
  assistant: 'assistant',
  system: '系统',
  signal: '信号',
  tool: '含工具调用的步骤',
};

/** 枚举参数 → 中文取值：已知值翻译、未知值原样（不猜）、缺失不渲染。 */
function enumLabel(path: string, labels: Record<string, string>): FieldValue {
  const read = argText(path);
  return (ctx) => {
    const text = read(ctx);
    return text === undefined ? undefined : labels[text] ?? text;
  };
}

/**
 * read_worker_conversation / get_task_detail 的分页窗口：offset 是「跳过最新 N 条」、limit 是
 * 「最多取 N 条」、full 是完整内容、type 是先于分页的类型过滤。缺省上限（core 的 DEFAULT_LIMIT）
 * 不在 desktop 侧写死，缺省就只说「最新若干条」。
 */
function windowRange({ args }: ToolRenderContext): string {
  if (args.full === true) return '完整内容（不限条数）';
  // offset 0 是模型常写的显式缺省（「不跳过」），与没写同义。
  const offset = typeof args.offset === 'number' && args.offset > 0 ? args.offset : undefined;
  const limit = typeof args.limit === 'number' ? args.limit : undefined;
  let text: string;
  if (offset === undefined && limit === undefined) text = '最新若干条';
  else if (offset === undefined) text = `最新 ${limit} 条`;
  else if (limit === undefined) text = `跳过最新 ${offset} 条`;
  else text = `跳过最新 ${offset} 条，再取 ${limit} 条`;
  if (typeof args.type === 'string' && args.type.trim() !== '') {
    text += `，仅看${ENTRY_TYPE[args.type] ?? args.type}`;
  }
  return text;
}

/** 分页结果尾行（`[transcript-meta]` / `[conversation-meta]`）→「返回 N 条 / 共 M 条（已截断）」。 */
function metaCount(tag: string): FieldValue {
  return ({ tool }) =>
    readResult(tool, (text) => {
      const meta = resultMetaLine(text, tag);
      if (typeof meta !== 'object' || meta === null) return undefined;
      const { returnedEntries, totalEntries, truncated } = meta as Record<string, unknown>;
      if (typeof returnedEntries !== 'number' || typeof totalEntries !== 'number') return undefined;
      return `返回 ${returnedEntries} 条 / 共 ${totalEntries} 条${truncated === true ? '（已截断）' : ''}`;
    });
}

/** 结果正文去掉尾部的机器可读元数据行（已摘要成字段的那句不再重复展示）。 */
function stripMetaLine(text: string, tag: string): string {
  const marker = `[${tag}] `;
  return text
    .split('\n')
    .filter((line) => !line.trim().startsWith(marker))
    .join('\n')
    .trim();
}

const RESULT_FIELD = { key: 'result', label: '结果', output: true, value: ({ tool }: ToolRenderContext) => tool.resultText } as const;

export const controllerToolRenderers: ToolRenderer[] = [
  {
    name: 'list_tasks',
    label: '任务列表',
    fields: [
      { key: 'status', label: '状态筛选', value: enumLabel('status', TASK_STATUS) },
      {
        key: 'count',
        label: '任务数',
        value: ({ tool }) =>
          readResult(tool, (text) => `${text.split('\n').filter((line) => /^\[(pending|running|completed|failed|cancelled)\] /.test(line)).length} 个任务`),
      },
      {
        key: 'tasks',
        label: '任务列表',
        kind: 'code',
        muted: true,
        output: true,
        maxLines: 40,
        value: ({ tool }) =>
          readResult(tool, (text) => (/^\[(pending|running|completed|failed|cancelled)\] /m.test(text) ? text : undefined)),
      },
    ],
  },
  {
    name: 'get_task_detail',
    label: '查看任务详情',
    summary: argText('taskId'),
    fields: [
      { key: 'taskId', label: '任务 ID', kind: 'code', value: argText('taskId') },
      { key: 'window', label: '会话窗口', value: windowRange },
      { key: 'task', label: '任务信息', kind: 'text', maxLines: 14, value: ({ tool }) => readResult(tool, (text) => taskInfo(text)) },
      { key: 'count', label: '返回条数', value: metaCount('conversation-meta') },
      {
        key: 'conversation',
        label: '会话内容',
        kind: 'code',
        muted: true,
        output: true,
        maxLines: 40,
        value: ({ tool }) => readResult(tool, (text) => conversationBody(text, 'conversation-meta')),
      },
    ],
  },
  {
    name: 'read_worker_conversation',
    label: '读取 Worker 会话',
    summary: argText('workerId'),
    fields: [
      { key: 'workerId', label: 'Worker', kind: 'code', value: argText('workerId') },
      { key: 'window', label: '读取范围', value: windowRange },
      // 活动行（Last activity … currentTool …）是 core 已经写好的一句，照搬。
      { key: 'activity', label: '最近活动', value: ({ tool }) => readResult(tool, (text) => prefixedLine(text, 'Last activity: ')) },
      { key: 'count', label: '返回条数', value: metaCount('transcript-meta') },
      {
        key: 'content',
        label: '会话内容',
        kind: 'code',
        muted: true,
        output: true,
        maxLines: 40,
        value: ({ tool }) => readResult(tool, (text) => nonEmpty(stripMetaLine(text, 'transcript-meta'))),
      },
    ],
  },
  {
    name: 'get_worker_status',
    label: '查看 Worker 状态',
    summary: ({ args }) => scalarText(args.workerId) ?? '全部 worker',
    fields: [
      { key: 'workerId', label: 'Worker', kind: 'code', value: ({ args }) => scalarText(args.workerId) ?? '全部 worker' },
      { key: 'status', label: '状态', value: ({ tool }) => readResult(tool, (text) => statusSummary(resultMetaLine(text, 'worker-status'))) },
      { key: 'running', label: '运行时长', value: ({ tool }) => readResult(tool, (text) => runningFor(resultMetaLine(text, 'worker-status'))) },
      { key: 'activity', label: '最近活动', value: ({ tool }) => readResult(tool, (text) => activityOf(resultMetaLine(text, 'worker-status'))) },
      { key: 'tracking', label: '跟踪情况', value: ({ tool }) => readResult(tool, (text) => trackingOf(resultMetaLine(text, 'worker-status'))) },
      {
        key: 'detail',
        label: '详情',
        kind: 'code',
        muted: true,
        output: true,
        maxLines: 24,
        value: ({ tool }) => readResult(tool, (text) => nonEmpty(stripMetaLine(text, 'worker-status'))),
      },
    ],
  },
  {
    name: 'query_signals',
    label: '查询信号',
    summary: signalFilter,
    fields: [
      { key: 'filter', label: '筛选条件', value: (ctx) => signalFilter(ctx) ?? '全部信号（未加筛选）' },
      { key: 'count', label: '返回条数', value: ({ tool }) => readResult(tool, (text) => `${countResultLines(text, ['No matching signals'])} 条`) },
      {
        key: 'signals',
        label: '信号列表',
        kind: 'code',
        muted: true,
        output: true,
        maxLines: 30,
        value: ({ tool }) => readResult(tool, (text) => (text.trim() === 'No matching signals' ? undefined : nonEmpty(text))),
      },
    ],
  },
  {
    name: 'update_task',
    label: '更新任务',
    summary: argText('taskId'),
    fields: [
      { key: 'taskId', label: '任务 ID', kind: 'code', value: argText('taskId') },
      { key: 'priority', label: '新优先级', value: enumLabel('priority', PRIORITY) },
      { key: 'description', label: '新描述', kind: 'text', maxLines: 4, value: argText('description') },
      RESULT_FIELD,
    ],
  },
  {
    name: 'cancel_task',
    label: '取消任务',
    summary: argText('taskId'),
    fields: [{ key: 'taskId', label: '任务 ID', kind: 'code', value: argText('taskId') }, RESULT_FIELD],
  },
  {
    name: 'chat_worker',
    label: '给 Worker 发消息',
    summary: argText('workerId'),
    fields: [
      { key: 'workerId', label: 'Worker', kind: 'code', value: argText('workerId') },
      { key: 'message', label: '消息', kind: 'text', maxLines: 6, value: argText('message') },
      { key: 'delivery', label: '投递状态', value: ({ tool }) => readResult(tool, deliveryStatus) },
      { key: 'result', label: '结果', kind: 'text', output: true, maxLines: 4, value: ({ tool }) => tool.resultText },
    ],
  },
  {
    name: 'dispose_worker',
    label: '释放 Worker',
    summary: argText('workerId'),
    fields: [{ key: 'workerId', label: 'Worker', kind: 'code', value: argText('workerId') }, RESULT_FIELD],
  },
  {
    name: 'read_notebook',
    label: '读取笔记',
    fields: [
      {
        key: 'size',
        label: '篇幅',
        value: ({ tool }) =>
          readResult(tool, (text) => (text.trim() === '(notebook is empty)' ? '（空）' : `${text.split('\n').length} 行 / ${text.length} 字符`)),
      },
      {
        key: 'content',
        label: '内容',
        kind: 'code',
        muted: true,
        output: true,
        maxLines: 40,
        value: ({ tool }) => readResult(tool, (text) => (text.trim() === '(notebook is empty)' ? undefined : nonEmpty(text))),
      },
    ],
  },
];

/** core 结果里以某个前缀开头的那一行（原样），没有就 undefined。 */
function prefixedLine(text: string, prefix: string): string | undefined {
  const line = text.split('\n').find((candidate) => candidate.startsWith(prefix));
  return line === undefined ? undefined : oneLine(line.slice(prefix.length));
}

function nonEmpty(text: string): string | undefined {
  const trimmed = text.trim();
  return trimmed === '' ? undefined : trimmed;
}

/** 任务信息 = 结果里会话段（`Conversation (…)` 头）之前的那些行；没有会话段就是整段结果（含「Task x not found」）。 */
function taskInfo(text: string): string | undefined {
  const lines = text.split('\n');
  const start = lines.findIndex((line) => line.startsWith('Conversation ('));
  const head = (start === -1 ? lines : lines.slice(0, start)).filter((line) => line.trim() !== '');
  return head.length === 0 ? undefined : head.join('\n');
}

function conversationBody(text: string, tag: string): string | undefined {
  const lines = text.split('\n');
  const start = lines.findIndex((line) => line.startsWith('Conversation ('));
  return start === -1 ? undefined : nonEmpty(stripMetaLine(lines.slice(start).join('\n'), tag));
}

/** query_signals 的三个筛选键 → 行头 / 字段里的中文键名。 */
const SIGNAL_FILTER_LABELS: ReadonlyArray<readonly [key: string, label: string]> = [
  ['status', '状态'],
  ['source', '来源'],
  ['type', '类型'],
];

function signalFilter({ args }: ToolRenderContext): string | undefined {
  const parts: string[] = [];
  for (const [key, label] of SIGNAL_FILTER_LABELS) {
    const value = scalarText(args[key]);
    if (value !== undefined) parts.push(`${label} ${SIGNAL_FILTER[value] ?? value}`);
  }
  return parts.length > 0 ? parts.join(' · ') : undefined;
}

interface StatusSnapshot {
  workerId: string;
  type: string;
  status: string;
  live?: boolean;
  runningForMs: number | null;
  lastActivityAgoMs: number | null;
  activitySource: string;
  currentTool: string | null;
  streamEnded: boolean | null;
  resultReceived: boolean | null;
  entries: number;
  lastEntryType?: string | null;
}

/** 单 worker 是一个对象、全部 worker 是数组：统一成列表，形状不对的条目丢掉。 */
function snapshots(meta: unknown): StatusSnapshot[] {
  const list = Array.isArray(meta) ? meta : [meta];
  return list.filter(
    (item): item is StatusSnapshot => typeof item === 'object' && item !== null && typeof (item as StatusSnapshot).status === 'string',
  );
}

function statusSummary(meta: unknown): string | undefined {
  const list = snapshots(meta);
  if (list.length === 0) return undefined;
  if (Array.isArray(meta)) {
    const byStatus = new Map<string, number>();
    for (const s of list) byStatus.set(s.status, (byStatus.get(s.status) ?? 0) + 1);
    const breakdown = [...byStatus.entries()].map(([status, n]) => `${status} ${n}`).join(' · ');
    return `${list.length} 个 worker（${breakdown}）`;
  }
  const s = list[0];
  const parts = [`${s.status}（${s.type}）`, s.live === true ? '已跟踪' : '不再跟踪'];
  if (typeof s.currentTool === 'string' && s.currentTool !== '') parts.push(`当前工具 ${s.currentTool}`);
  return parts.join(' · ');
}

function runningFor(meta: unknown): string | undefined {
  const s = snapshots(meta)[0];
  if (s === undefined || Array.isArray(meta) || typeof s.runningForMs !== 'number') return undefined;
  return `已运行 ${formatDuration(s.runningForMs) ?? s.runningForMs}`;
}

function activityOf(meta: unknown): string | undefined {
  const s = snapshots(meta)[0];
  if (s === undefined || Array.isArray(meta)) return undefined;
  const ago = typeof s.lastActivityAgoMs === 'number' ? `最后活动 ${formatDuration(s.lastActivityAgoMs) ?? s.lastActivityAgoMs}前` : '暂无活动记录';
  return `${ago}（来源 ${s.activitySource}）`;
}

function trackingOf(meta: unknown): string | undefined {
  const s = snapshots(meta)[0];
  if (s === undefined || Array.isArray(meta)) return undefined;
  const parts: string[] = [];
  if (s.streamEnded === true) parts.push('输出流已结束');
  if (s.streamEnded === false) parts.push('输出流未结束');
  if (s.resultReceived === true) parts.push('已收到结果');
  if (s.resultReceived === false) parts.push('未收到结果');
  if (typeof s.entries === 'number' && s.entries > 0) parts.push(`${s.entries} 条记录${s.lastEntryType ? `（末条 ${s.lastEntryType}）` : ''}`);
  return parts.length > 0 ? parts.join(' · ') : undefined;
}

/** chat_worker 的结果是一句给模型看的英文说明，按开头归成四种投递状态；读不出就 undefined（原文在结果字段）。 */
function deliveryStatus(text: string): string | undefined {
  if (text.startsWith('Message delivered')) return '已投递（worker 下一步读取）';
  if (text.startsWith('Message queued')) return '已排队（等待 worker 下一轮 / 下一阶段）';
  if (text.includes('not running')) return '未投递（worker 已不在运行）';
  if (text.includes('already finished')) return '未投递（worker 已结束）';
  return undefined;
}
