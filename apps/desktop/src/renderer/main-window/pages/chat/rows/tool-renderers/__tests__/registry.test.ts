import { describe, it, expect } from 'vitest';
import type { PairedTool } from '../../paired-tool';
import { DEFAULT_TOOL_ICON, getToolRenderer, listToolRenderers, normalizeToolName, WAYANG_MCP_PREFIX } from '../index';
import { buildToolRenderContext } from '../field-utils';
import type { FieldSpec, ToolRenderContext } from '../registry';

/**
 * 注册表查找（精确名 + `mcp__wayang__` 前缀归一化 + 未登记兜底）、全量登记断言与字段提取的防御性：
 * 三个通道的参数形态不可穷举（JSON 字符串 / 对象 / 截断过的文本 / 畸形），任何 renderer
 * 的摘要与字段在畸形输入上都只能返回 undefined，不能抛。
 */

const tool = (overrides: Partial<PairedTool>): PairedTool => ({ id: 'c1', toolName: 'bash', status: 'completed', ...overrides });

/** 会话工作区根（issue #130 范围字段补全的基准）。 */
const WS = '/Users/x/wayang-ai';

/**
 * 可枚举工具清单——与 packages/core/src/services/tools/index.ts 的 createControllerTools / createWorkerTools
 * 同步维护（desktop 不能 import core，这里手抄一份作为断言口径）。排除名单另列（见 EXCLUDED）。
 */
const CONTROLLER_TOOLS = [
  'add_task', 'list_tasks', 'cancel_task', 'get_task_detail', 'read_worker_conversation', 'get_worker_status',
  'update_task', 'query_signals', 'read_notebook', 'update_notebook', 'search_files', 'read_file', 'search_content',
  'chat_worker', 'use_skill', 'dispose_worker',
] as const;
/** createWorkerTools + 引擎逐次运行注入的 ask_question + worker-agent 补的 check_controller_messages。 */
const WORKER_TOOLS = [
  'bash', 'run_process', 'read_file', 'inspect_json', 'write_file', 'edit_file', 'search_files', 'search_content',
  'web_search', 'list_tasks', 'done', 'fail', 'use_skill', 'ask_question', 'check_controller_messages',
] as const;
/** claude-code SDK 自带工具的落盘名（PascalCase；前 4 个有真实样本，其余按 SDK 惯例登记）。 */
const CLAUDE_CODE_TOOLS = [
  'Bash', 'Read', 'Write', 'ToolSearch', 'Edit', 'Glob', 'Grep', 'WebFetch', 'WebSearch', 'Task',
  'NotebookEdit', 'TodoWrite', 'AskUserQuestion',
] as const;
/** ACP 通道按 kind 落盘的名字（core acp/types 的 AcpToolKind + event-mapper 的 'unknown' 兜底）。 */
const ACP_KINDS = ['read', 'edit', 'delete', 'move', 'search', 'execute', 'think', 'fetch', 'switch_mode', 'other', 'unknown'] as const;

/** 有专属路由或被 display 层隐藏的工具：登记了也是死代码。 */
const EXCLUDED = [
  'finish_turn',
  'skip_reply', // 有正文的 entry 照常渲染，skip_reply 自身的工具段被 display 层过滤（issue #96）
  'ask_user_question', // ask-records 的 AskRecordItem 问答卡
  'respond_inquiry', // paired-events 的 WorkerReplyRow
  'respond_permission', // paired-events 的 PermissionDecisionRow
  'update_progress', // progress-report 的 ProgressReportItem
  'mcp__wayang__update_progress', // 同上（claude-code / ACP 经 MCP 桥的前缀名）
] as const;

describe('normalizeToolName', () => {
  it('strips exactly the wayang MCP server prefix and leaves everything else as recorded', () => {
    expect(WAYANG_MCP_PREFIX).toBe('mcp__wayang__');
    expect(normalizeToolName('mcp__wayang__bash')).toBe('bash');
    expect(normalizeToolName('bash')).toBe('bash');
    // Another MCP server's same-named tool is not ours: no generic `mcp__<server>__` stripping.
    expect(normalizeToolName('mcp__wayang_other__bash')).toBe('mcp__wayang_other__bash');
    // Case-sensitive: the claude-code SDK tool is a different on-disk name from puppet's.
    expect(normalizeToolName('Bash')).toBe('Bash');
  });
});

describe('getToolRenderer — full coverage of the enumerable tools', () => {
  it('every enumerable tool of the three channels resolves to a renderer with a Chinese label', () => {
    const registered = listToolRenderers();
    const names = registered.map((r) => r.name);
    // No silent overwrite: a duplicate name would hide one entry behind the other in the Map.
    expect(new Set(names).size).toBe(names.length);
    for (const name of [...CONTROLLER_TOOLS, ...WORKER_TOOLS, ...CLAUDE_CODE_TOOLS, ...ACP_KINDS]) {
      const renderer = getToolRenderer(name);
      expect(renderer, name).toBeDefined();
      expect(renderer!.name, name).toBe(name);
      expect(renderer!.label, name).toMatch(/[\u4e00-\u9fa5]/);
      expect(renderer!.label, name).not.toContain('_');
      expect(renderer!.icon ?? DEFAULT_TOOL_ICON, name).toBeTruthy();
      expect(renderer!.fields.length, name).toBeGreaterThan(0);
    }
    // The registry holds exactly the enumerated set (first batch + tables), nothing else.
    const expected = new Set<string>([...CONTROLLER_TOOLS, ...WORKER_TOOLS, ...CLAUDE_CODE_TOOLS, ...ACP_KINDS]);
    expect(names.filter((name) => !expected.has(name))).toEqual([]);
  });

  it('the first batch keeps its own semantic icons; the lightweight entries fall back to the default wrench', () => {
    const firstBatch = ['bash', 'run_process', 'read_file', 'edit_file', 'search_files', 'update_notebook', 'add_task'];
    for (const name of firstBatch) expect(getToolRenderer(name)!.icon, name).toBeTruthy();
    for (const name of ['list_tasks', 'read_worker_conversation', 'query_signals', 'write_file', 'Bash', 'Read', 'other']) {
      expect(getToolRenderer(name)!.icon, name).toBeUndefined();
    }
    expect(DEFAULT_TOOL_ICON).toBeTruthy();
  });

  it('same-family tools across channels share one label (same thing, different on-disk name / argument keys)', () => {
    const sameLabel = (a: string, b: string): void => expect(getToolRenderer(a)!.label, `${a} vs ${b}`).toBe(getToolRenderer(b)!.label);
    sameLabel('bash', 'run_process');
    sameLabel('bash', 'Bash');
    sameLabel('read_file', 'Read');
    sameLabel('write_file', 'Write');
    sameLabel('edit_file', 'Edit');
    sameLabel('search_files', 'Glob');
    sameLabel('search_content', 'Grep');
    sameLabel('web_search', 'WebSearch');
    // Every other tool has a label of its own.
    const byLabel = new Map<string, string[]>();
    for (const renderer of listToolRenderers()) byLabel.set(renderer.label, [...(byLabel.get(renderer.label) ?? []), renderer.name]);
    const shared = [...byLabel.values()].filter((group) => group.length > 1);
    expect(new Set(shared.flat())).toEqual(
      new Set(['bash', 'run_process', 'Bash', 'read_file', 'Read', 'write_file', 'Write', 'edit_file', 'Edit', 'search_files', 'Glob', 'search_content', 'Grep', 'web_search', 'WebSearch']),
    );
  });

  it('a registered tool behind the wayang MCP prefix resolves to the same renderer', () => {
    expect(getToolRenderer('mcp__wayang__bash')).toBe(getToolRenderer('bash'));
    expect(getToolRenderer('mcp__wayang__add_task')).toBe(getToolRenderer('add_task'));
    expect(getToolRenderer('mcp__wayang__update_notebook')?.label).toBe('更新笔记');
    expect(getToolRenderer('mcp__wayang__ask_question')?.label).toBe('向 Controller 提问');
  });

  it('tools with a dedicated route (or hidden by the display layer) stay out of the registry — registering them would be dead code', () => {
    for (const name of EXCLUDED) expect(getToolRenderer(name), name).toBeUndefined();
  });

  it('unregistered names resolve to undefined — the caller falls back to the default line', () => {
    // another MCP server's same-named tool, look-alikes, the legacy ask-user name, and SDK tools deliberately not covered
    for (const name of ['mcp__wayang_other__bash', 'bash_v2', 'my_bash', '', 'inquire', 'SlashCommand', 'MultiEdit', 'ExitPlanMode']) {
      expect(getToolRenderer(name), name).toBeUndefined();
    }
  });
});

describe('field extraction is defensive', () => {
  const malformed: Array<[string, PairedTool]> = [
    ['no arguments yet (loading)', tool({ status: 'loading', callArgs: undefined })],
    ['empty string', tool({ callArgs: '' })],
    ['not JSON', tool({ callArgs: 'not json{', resultText: 'boom' })],
    ['JSON array', tool({ callArgs: '[1, 2]' })],
    ['JSON null', tool({ callArgs: 'null' })],
    ['JSON scalar', tool({ callArgs: '42' })],
    ['wrong field types', tool({ callArgs: JSON.stringify({ command: 7, path: {}, title: [] }) })],
    ['object-shaped arguments (SDK input not stringified)', tool({ callArgs: { command: 'ls' } as unknown as string })],
    ['error result', tool({ status: 'error', isError: true, callArgs: '{}', resultText: '[ERROR] nope' })],
    ['ACP envelope with a malformed params layer', tool({ callArgs: '{"params":",,,","toolName":5}', resultText: 'ok' })],
    ['nested params all the way down', tool({ callArgs: '{"params":{"params":{"params":{}}}}', resultText: '[worker-status] not json' })],
    ['wrong scalar types for pagination', tool({ callArgs: '{"limit":"x","offset":null,"full":"yes","pointers":"a/b","todos":{"a":1}}', resultText: '[transcript-meta] {broken' })],
  ];

  for (const renderer of listToolRenderers()) {
    it(`${renderer.name}: summary and every field return undefined on malformed input instead of throwing`, () => {
      for (const [label, paired] of malformed) {
        const ctx = buildToolRenderContext(paired);
        let summary: string | undefined;
        expect(() => {
          summary = renderer.summary?.(ctx);
        }, `summary threw on ${label}`).not.toThrow();
        expect(typeof summary === 'string' || summary === undefined, `summary type on ${label}`).toBe(true);
        for (const field of renderer.fields) {
          let value: string | undefined;
          expect(() => {
            value = field.value(ctx);
          }, `field ${field.key} threw on ${label}`).not.toThrow();
          expect(typeof value === 'string' || value === undefined, `field ${field.key} type on ${label}`).toBe(true);
        }
      }
    });
  }

  it('a field reader that throws is isolated: the context builder never throws on garbage', () => {
    expect(() => buildToolRenderContext(tool({ callArgs: '{{{', resultText: 'not json' }))).not.toThrow();
    const ctx = buildToolRenderContext(tool({ callArgs: '{"command":"ls"}', resultText: '{"exitCode":0}' }));
    expect(ctx.args).toEqual({ command: 'ls' });
    expect(ctx.result).toEqual({ exitCode: 0 });
  });

  it('bash: exit status reads the result header (the tool returns Exit code N as a normal result)', () => {
    const renderer = getToolRenderer('bash')!;
    const exit = renderer.fields.find((f) => f.key === 'exit')!;
    expect(exit.value(buildToolRenderContext(tool({ resultText: 'a.txt\nb.txt' })))).toBe('成功');
    expect(exit.value(buildToolRenderContext(tool({ resultText: 'Exit code 1\nls: foo: No such file' })))).toBe('失败（退出码 1）');
    expect(exit.value(buildToolRenderContext(tool({ status: 'error', isError: true, resultText: 'boom' })))).toBe('失败');
    expect(exit.value(buildToolRenderContext(tool({ status: 'loading' })))).toBeUndefined();
  });

  it('edit_file: the change summary reports sizes only — old / new line and char counts, never the text', () => {
    const renderer = getToolRenderer('edit_file')!;
    const change = renderer.fields.find((f) => f.key === 'change')!;
    const ctx = buildToolRenderContext(
      tool({ callArgs: JSON.stringify({ path: 'a.ts', old_string: 'a\nb', new_string: 'a\nb\nc\nd' }) }),
    );
    expect(change.value(ctx)).toBe('旧文本 2 行 / 3 字符 → 新文本 4 行 / 7 字符');
    // Deleting (empty new_string) is a valid edit.
    expect(change.value(buildToolRenderContext(tool({ callArgs: JSON.stringify({ old_string: 'x', new_string: '' }) })))).toBe(
      '旧文本 1 行 / 1 字符 → 新文本 0 行 / 0 字符',
    );
    expect(change.value(buildToolRenderContext(tool({ callArgs: '{}' })))).toBeUndefined();
  });

  it('search_files: hit count comes from the result lines; the fixed no-match sentence reads as zero', () => {
    const renderer = getToolRenderer('search_files')!;
    const hits = renderer.fields.find((f) => f.key === 'hits')!;
    expect(hits.value(buildToolRenderContext(tool({ resultText: 'a/b.ts\nc/d.ts\n\n' })))).toBe('2 个文件');
    expect(hits.value(buildToolRenderContext(tool({ resultText: 'No files matched the pattern' })))).toBe('0 个文件');
    expect(hits.value(buildToolRenderContext(tool({ status: 'error', isError: true, resultText: '[ERROR] search_files: refusing' })))).toBe('失败');
    expect(hits.value(buildToolRenderContext(tool({ status: 'loading' })))).toBeUndefined();
    const files = renderer.fields.find((f) => f.key === 'files')!;
    expect(files.value(buildToolRenderContext(tool({ resultText: 'No files matched the pattern' })))).toBeUndefined();
    const path = renderer.fields.find((f) => f.key === 'path')!;
    expect(path.kind).toBe('path');
    expect(path.value(buildToolRenderContext(tool({ callArgs: '{"pattern":"**/*.ts"}' })))).toBe('(工作区根目录)');
    expect(path.value(buildToolRenderContext(tool({ callArgs: '{"pattern":"**/*.ts","path":"src"}' })))).toBe('src（相对路径）');
    expect(path.value(buildToolRenderContext(tool({ callArgs: '{"pattern":"**/*.ts","path":"src"}' }), { root: WS }))).toBe(`${WS}/src`);
  });

  it('run_process: exit code, signal, duration and background start are read from the JSON result', () => {
    const renderer = getToolRenderer('run_process')!;
    const byKey = Object.fromEntries(renderer.fields.map((f) => [f.key, f]));
    const ctx = (result: unknown, args: Record<string, unknown> = {}): ToolRenderContext => ({
      tool: tool({ callArgs: JSON.stringify(args), resultText: JSON.stringify(result) }),
      args,
      result,
    });
    expect(byKey.exit.value(ctx({ exitCode: 0, signal: null, stdout: '', stderr: '', durationMs: 12 }))).toBe('成功（退出码 0）');
    expect(byKey.exit.value(ctx({ exitCode: 2, signal: null, stdout: '', stderr: 'bad', durationMs: 12 }))).toBe('失败（退出码 2）');
    expect(byKey.exit.value(ctx({ exitCode: null, signal: 'SIGTERM', stdout: '', stderr: '', durationMs: 1200 }))).toBe('失败（信号 SIGTERM）');
    expect(byKey.exit.value(ctx({ pid: 4242, logFile: '/x/.agents/tmp/run.log' }))).toBe('已启动（pid 4242）');
    expect(byKey.duration.value(ctx({ durationMs: 12 }))).toBe('12 毫秒');
    expect(byKey.duration.value(ctx({ durationMs: 1234 }))).toBe('1.2 秒');
    expect(byKey.duration.value(ctx({ durationMs: 'x' }))).toBeUndefined();
    expect(byKey.log.value(ctx({ logFile: '/x/run.log' }))).toBe('/x/run.log');
    expect(byKey.mode.value(ctx({}, { background: true }))).toBe('后台（输出写入日志文件）');
    expect(byKey.command.value(ctx({}, { command: ['pnpm', 'install', '--frozen-lockfile'] }))).toBe('pnpm install --frozen-lockfile');
    expect(renderer.summary?.(ctx({}, { command: ['ls', '-la'] }))).toBe('ls -la');
    expect(byKey.output.value(ctx({ stdout: 'ok\n', stderr: 'warn' }))).toBe('ok\n\n[stderr]\nwarn');
  });

  it('read_file: the range reads offset / limit without hard-coding core default limit', () => {
    const renderer = getToolRenderer('read_file')!;
    const range = renderer.fields.find((f) => f.key === 'range')!;
    expect(range.value(buildToolRenderContext(tool({ callArgs: '{"path":"a.ts"}' })))).toBe('从文件开头');
    expect(range.value(buildToolRenderContext(tool({ callArgs: '{"offset":10}' })))).toBe('从第 10 行起');
    expect(range.value(buildToolRenderContext(tool({ callArgs: '{"limit":50}' })))).toBe('从文件开头，最多 50 行');
    expect(range.value(buildToolRenderContext(tool({ callArgs: '{"offset":10,"limit":50}' })))).toBe('从第 10 行起，最多 50 行');
  });

  it('update_notebook: the summary is the first non-empty line plus sizes; the mode falls back to replace', () => {
    const renderer = getToolRenderer('update_notebook')!;
    const byKey = Object.fromEntries(renderer.fields.map((f) => [f.key, f]));
    const ctx = (args: Record<string, unknown>): ToolRenderContext => buildToolRenderContext(tool({ callArgs: JSON.stringify(args) }));
    expect(renderer.summary?.(ctx({ content: '\n\n# 计划\n第二步' }))).toBe('# 计划');
    expect(byKey.summary.value(ctx({ content: '# 计划\n- a\n- b' }))).toBe('# 计划 · 共 12 字符 / 3 行');
    expect(byKey.summary.value(ctx({ content: '' }))).toBe('（空内容，共 0 字符 / 0 行）');
    expect(byKey.summary.value(ctx({}))).toBeUndefined();
    expect(byKey.mode.value(ctx({}))).toBe('整体替换');
    expect(byKey.mode.value(ctx({ mode: 'append' }))).toBe('追加到末尾');
    expect(byKey.mode.value(ctx({ mode: 'weird' }))).toBe('weird');
  });

  it('add_task: worker / priority defaults mirror core (puppet, normal); optional fields stay hidden when absent', () => {
    const renderer = getToolRenderer('add_task')!;
    const byKey = Object.fromEntries(renderer.fields.map((f) => [f.key, f]));
    const ctx = (args: Record<string, unknown>): ToolRenderContext => buildToolRenderContext(tool({ callArgs: JSON.stringify(args) }));
    expect(byKey.worker.value(ctx({}))).toBe('puppet（默认）');
    expect(byKey.worker.value(ctx({ workerType: 'claude-code' }))).toBe('claude-code');
    expect(byKey.priority.value(ctx({}))).toBe('普通（默认）');
    expect(byKey.priority.value(ctx({ priority: 'high' }))).toBe('高');
    expect(byKey.workspace.value(ctx({}))).toBeUndefined();
    expect(byKey.workspace.value(ctx({ workspace: '~/src/app' }))).toBe('~/src/app');
    expect(byKey.assign.value(ctx({ assignToWorker: 'w-1' }))).toBe('w-1');
    expect(byKey.multiStage.value(ctx({ multiStage: true }))).toBe('是（完成后驻留，等待后续指派）');
    expect(byKey.multiStage.value(ctx({}))).toBeUndefined();
    expect(renderer.summary?.(ctx({ title: '清理 worktree' }))).toBe('清理 worktree');
  });
});

/** 第二批（轻量条目）的字段映射抽样：用户点名的两个（read_worker_conversation / query_signals）逐字段断言。 */
describe('field mapping of the lightweight entries', () => {
  const ctx = (args: Record<string, unknown>, resultText?: string, status: PairedTool['status'] = 'completed'): ToolRenderContext =>
    buildToolRenderContext(tool({ status, callArgs: JSON.stringify(args), resultText }));
  const fieldsOf = (name: string): Record<string, FieldSpec> => Object.fromEntries(getToolRenderer(name)!.fields.map((f) => [f.key, f]));

  it('read_worker_conversation: workerId / 读取范围（offset 或条数）/ 返回条数 read from the [transcript-meta] line, which is not repeated in the body', () => {
    const renderer = getToolRenderer('read_worker_conversation')!;
    const f = fieldsOf('read_worker_conversation');
    const args = { workerId: 'w-1', limit: 6, offset: 0, maxChars: 400 };
    const result = [
      'Worker w-1 conversation (source=memory — live in-memory state of the tracked worker)',
      'Last activity: 2026-11-29T13:22:47.898Z (16.4s ago); currentTool: bash; terminal marker: -',
      'Conversation (42 entries total, showing 36-41 by offset=0 limit=6):',
      '[36] assistant: reading',
      '[truncated: showing 6 of 42 entries (36-41), per-entry limit 400 chars; pass offset/limit or full=true]',
      '[transcript-meta] {"totalEntries":42,"returnedEntries":6,"offset":0,"limit":6,"maxChars":400,"full":false,"truncated":true,"windowTruncated":true,"startIndex":36,"endIndex":41,"shortenedEntries":0,"source":"memory","workerId":"w-1"}',
    ].join('\n');
    expect(renderer.summary?.(ctx(args, result))).toBe('w-1');
    expect(f.workerId.value(ctx(args, result))).toBe('w-1');
    expect(f.window.value(ctx(args, result))).toBe('最新 6 条');
    expect(f.window.value(ctx({ workerId: 'w-1', offset: 3, type: 'tool' }))).toBe('跳过最新 3 条，仅看含工具调用的步骤');
    expect(f.window.value(ctx({ workerId: 'w-1', offset: 3, limit: 10 }))).toBe('跳过最新 3 条，再取 10 条');
    expect(f.window.value(ctx({ workerId: 'w-1', full: true }))).toBe('完整内容（不限条数）');
    expect(f.window.value(ctx({ workerId: 'w-1' }))).toBe('最新若干条');
    expect(f.activity.value(ctx(args, result))).toBe('2026-11-29T13:22:47.898Z (16.4s ago); currentTool: bash; terminal marker: -');
    expect(f.count.value(ctx(args, result))).toBe('返回 6 条 / 共 42 条（已截断）');
    expect(f.content.value(ctx(args, result))).toContain('[36] assistant: reading');
    expect(f.content.value(ctx(args, result))).not.toContain('[transcript-meta]');
    // A worker that has not written anything yet: the notice is the whole result, no count to report.
    const notice = 'Worker w-1 is running but has not written any transcript entries yet.';
    expect(f.count.value(ctx({ workerId: 'w-1' }, notice))).toBeUndefined();
    expect(f.content.value(ctx({ workerId: 'w-1' }, notice))).toBe(notice);
    expect(f.count.value(ctx(args, 'boom', 'error'))).toBe('失败');
    expect(f.count.value(buildToolRenderContext(tool({ status: 'loading', callArgs: JSON.stringify(args) })))).toBeUndefined();
  });

  it('query_signals: 筛选条件（status / source / type，中文取值、未知值原样）与返回条数', () => {
    const renderer = getToolRenderer('query_signals')!;
    const f = fieldsOf('query_signals');
    const args = { status: 'unread', source: 'worker', type: 'progress' };
    const result = '[read] worker/progress sig-8: {"workerId":"w-1"}\n[read] worker/progress sig-9: {"workerId":"w-2"}';
    expect(renderer.summary?.(ctx(args, result))).toBe('状态 未读 · 来源 worker · 类型 进度');
    expect(f.filter.value(ctx(args, result))).toBe('状态 未读 · 来源 worker · 类型 进度');
    expect(f.filter.value(ctx({ status: 'weird' }, result))).toBe('状态 weird');
    expect(f.filter.value(ctx({}, 'No matching signals'))).toBe('全部信号（未加筛选）');
    expect(f.count.value(ctx(args, result))).toBe('2 条');
    expect(f.count.value(ctx({}, 'No matching signals'))).toBe('0 条');
    expect(f.signals.value(ctx({}, 'No matching signals'))).toBeUndefined();
    expect(f.signals.value(ctx(args, result))).toContain('sig-8');
    expect(f.count.value(ctx(args, 'boom', 'error'))).toBe('失败');
  });

  it('get_worker_status: single-worker and all-worker listings are read from the [worker-status] JSON line', () => {
    const renderer = getToolRenderer('get_worker_status')!;
    const f = fieldsOf('get_worker_status');
    const single = [
      'Worker w-1 (claude-code)',
      '  status: running (tracked)',
      '[worker-status] {"workerId":"w-1","type":"claude-code","status":"running","live":true,"runningForMs":1234,"lastActivityAgoMs":250,"activitySource":"memory","currentTool":"Bash","streamEnded":false,"resultReceived":false,"entries":12,"lastEntryType":"assistant"}',
    ].join('\n');
    expect(renderer.summary?.(ctx({ workerId: 'w-1' }, single))).toBe('w-1');
    expect(f.status.value(ctx({ workerId: 'w-1' }, single))).toBe('running（claude-code） · 已跟踪 · 当前工具 Bash');
    expect(f.running.value(ctx({ workerId: 'w-1' }, single))).toBe('已运行 1.2 秒');
    expect(f.activity.value(ctx({ workerId: 'w-1' }, single))).toBe('最后活动 250 毫秒前（来源 memory）');
    expect(f.tracking.value(ctx({ workerId: 'w-1' }, single))).toBe('输出流未结束 · 未收到结果 · 12 条记录（末条 assistant）');
    expect(f.detail.value(ctx({ workerId: 'w-1' }, single))).not.toContain('[worker-status]');
    const all = [
      'Workers (2):',
      '[worker-status] [{"workerId":"w-1","type":"puppet","status":"running","live":true,"runningForMs":null,"lastActivityAgoMs":null,"activitySource":"none","currentTool":null,"streamEnded":null,"resultReceived":null,"entries":0},{"workerId":"w-2","type":"puppet","status":"idle","live":false,"runningForMs":null,"lastActivityAgoMs":null,"activitySource":"none","currentTool":null,"streamEnded":null,"resultReceived":null,"entries":0}]',
    ].join('\n');
    expect(renderer.summary?.(ctx({}, all))).toBe('全部 worker');
    expect(f.status.value(ctx({}, all))).toBe('2 个 worker（running 1 · idle 1）');
    expect(f.running.value(ctx({}, all))).toBeUndefined();
    expect(f.tracking.value(ctx({}, all))).toBeUndefined();
    // No meta line at all (old record / truncated): every status field stays hidden, the detail keeps the text.
    expect(f.status.value(ctx({}, 'Worker w-9 not found.'))).toBeUndefined();
    expect(f.detail.value(ctx({}, 'Worker w-9 not found.'))).toBe('Worker w-9 not found.');
  });

  it('controller status / list tools: enum filters are translated, counts come from the result lines, chat_worker reports the delivery state', () => {
    const list = fieldsOf('list_tasks');
    const twoTasks = '[running] t-1 (worker: w-1): do it\n[failed] t-2 (worker: none): other ✗ boom';
    expect(list.status.value(ctx({ status: 'running' }))).toBe('进行中');
    expect(list.status.value(ctx({}))).toBeUndefined();
    expect(list.count.value(ctx({}, twoTasks))).toBe('2 个任务');
    expect(list.count.value(ctx({}, 'No tasks'))).toBe('0 个任务');
    expect(list.tasks.value(ctx({}, 'No tasks'))).toBeUndefined();
    expect(list.tasks.value(ctx({}, twoTasks))).toBe(twoTasks);
    const update = fieldsOf('update_task');
    expect(update.priority.value(ctx({ taskId: 't-1', priority: 'high' }))).toBe('高');
    expect(update.description.value(ctx({ taskId: 't-1', description: 'new' }))).toBe('new');
    const chat = fieldsOf('chat_worker');
    const chatArgs = { workerId: 'w-1', message: 'hi' };
    expect(chat.delivery.value(ctx(chatArgs, 'Message delivered to worker w-1 — it will be read at the worker\'s next step.'))).toBe('已投递（worker 下一步读取）');
    expect(chat.delivery.value(ctx(chatArgs, 'Message queued for worker w-1 — QUEUED only, not delivered yet: …'))).toBe('已排队（等待 worker 下一轮 / 下一阶段）');
    expect(chat.delivery.value(ctx(chatArgs, '[ERROR] Worker w-1 is not running (it may have just finished). …'))).toBe('未投递（worker 已不在运行）');
    expect(chat.delivery.value(ctx(chatArgs, '[ERROR] Worker w-1 has already finished; message not delivered. …'))).toBe('未投递（worker 已结束）');
    expect(chat.message.value(ctx(chatArgs))).toBe('hi');
    expect(getToolRenderer('read_notebook')!.summary).toBeUndefined();
    expect(fieldsOf('read_notebook').size.value(ctx({}, '(notebook is empty)'))).toBe('（空）');
    expect(fieldsOf('read_notebook').content.value(ctx({}, '(notebook is empty)'))).toBeUndefined();
    expect(fieldsOf('read_notebook').size.value(ctx({}, '# plan\n- a'))).toBe('2 行 / 10 字符');
  });

  it('worker tools: write_file reports the content size, inspect_json the pointers / redaction, web_search the hit count, ask_question unwraps the ACP params envelope', () => {
    const write = getToolRenderer('write_file')!;
    const wf = fieldsOf('write_file');
    expect(write.summary?.(ctx({ path: 'src/a.ts', content: 'a\nb\n' }, 'Written 4 chars to /repo/src/a.ts'))).toBe('src/a.ts');
    expect(wf.size.value(ctx({ content: 'a\nb\n' }))).toBe('共 4 字符 / 2 行');
    expect(wf.content.value(ctx({ content: '' }))).toBe('');
    expect(wf.content.value(ctx({}))).toBeUndefined();
    const ij = fieldsOf('inspect_json');
    expect(ij.pointers.value(ctx({ path: 'p.json', pointers: ['/a', '/b'] }))).toBe('/a, /b');
    expect(ij.pointers.value(ctx({ path: 'p.json', pointers: [] }))).toBeUndefined();
    expect(ij.redact.value(ctx({ path: 'p.json' }))).toBe('打码（默认）');
    expect(ij.redact.value(ctx({ path: 'p.json', redact: false }))).toBe('原样显示');
    expect(ij.maxChars.value(ctx({ path: 'p.json', maxChars: 8000 }))).toBe('8000 字符');
    const ws = fieldsOf('web_search');
    expect(ws.count.value(ctx({ query: 'x' }, '1. Title\n   https://a\n   snippet\n\n2. Title 2\n   https://b\n   more'))).toBe('2 条');
    expect(ws.count.value(ctx({ query: 'x' }, 'No results found'))).toBe('0 条');
    const sc = fieldsOf('search_content');
    expect(sc.hits.value(ctx({ query: 'x' }, 'a.ts:1:one\nb.ts:2:two'))).toBe('2 处');
    expect(sc.hits.value(ctx({ query: 'x' }, 'No matches found'))).toBe('0 处');
    expect(sc.path.value(ctx({ query: 'x' }))).toBe('(工作区根目录)');
    const ask = getToolRenderer('ask_question')!;
    const envelope = { params: { question: 'Blocked: continue?', context: 'Tried A' }, toolName: 'mcp__wayang__ask_question' };
    expect(ask.summary?.(ctx(envelope, 'answer'))).toBe('Blocked: continue?');
    expect(fieldsOf('ask_question').context.value(ctx(envelope, 'answer'))).toBe('Tried A');
    expect(ask.summary?.(ctx({ question: 'Direct?' }, 'answer'))).toBe('Direct?');
    expect(getToolRenderer('done')!.summary?.(ctx({ summary: 'All done.\nDetails follow' }, 'Task completed: All done.'))).toBe('All done.');
    expect(getToolRenderer('fail')!.summary?.(ctx({ error: 'build broke' }, 'Task failed: build broke'))).toBe('build broke');
    expect(getToolRenderer('use_skill')!.summary?.(ctx({ name: 'wayang-worker' }))).toBe('wayang-worker');
  });

  it('claude-code SDK tools: argument keys follow the SDK (file_path, output_mode, allowed_domains, todos) and the exit state only reads the paired result', () => {
    const bash = getToolRenderer('Bash')!;
    const bf = fieldsOf('Bash');
    expect(bash.summary?.(ctx({ command: 'ls -la', description: 'List files' }, 'a.txt'))).toBe('ls -la');
    expect(bf.description.value(ctx({ command: 'ls', description: 'List files' }))).toBe('List files');
    expect(bf.timeout.value(ctx({ command: 'ls', timeout: 120000 }))).toBe('120.0 秒');
    expect(bf.mode.value(ctx({ command: 'ls', run_in_background: true }))).toBe('后台运行');
    expect(bf.exit.value(ctx({ command: 'ls' }, 'a.txt'))).toBe('成功');
    expect(bf.exit.value(ctx({ command: 'ls' }, 'boom', 'error'))).toBe('失败');
    expect(bf.exit.value(buildToolRenderContext(tool({ status: 'loading', callArgs: '{"command":"ls"}' })))).toBeUndefined();
    expect(getToolRenderer('Read')!.summary?.(ctx({ file_path: '/x/a.ts' }, '1\ta'))).toBe('/x/a.ts');
    expect(fieldsOf('Read').range.value(ctx({ file_path: '/x/a.ts', offset: 10, limit: 5 }))).toBe('从第 10 行起，最多 5 行');
    expect(fieldsOf('Edit').change.value(ctx({ file_path: 'a.ts', old_string: 'a\nb', new_string: 'c' }))).toBe('旧文本 2 行 / 3 字符 → 新文本 1 行 / 1 字符');
    expect(fieldsOf('Edit').replaceAll.value(ctx({ file_path: 'a.ts', replace_all: true }))).toBe('全部匹配');
    expect(fieldsOf('Glob').hits.value(ctx({ pattern: '**/*.ts' }, 'No files found'))).toBe('0 个文件');
    const grep = fieldsOf('Grep');
    expect(grep.mode.value(ctx({ pattern: 'x', output_mode: 'count' }))).toBe('计数');
    expect(grep.mode.value(ctx({ pattern: 'x' }))).toBe('匹配行');
    expect(grep.hits.value(ctx({ pattern: 'x' }, 'No matches found'))).toBe('0 处');
    expect(fieldsOf('WebSearch').domains.value(ctx({ query: 'x', allowed_domains: ['a.com', 'b.org'], blocked_domains: ['c.io'] }))).toBe('仅 a.com, b.org；排除 c.io');
    expect(fieldsOf('WebSearch').domains.value(ctx({ query: 'x' }))).toBeUndefined();
    expect(fieldsOf('ToolSearch').query.value(ctx({ query: 'select:mcp__wayang__update_progress' }))).toBe('select:mcp__wayang__update_progress');
    expect(getToolRenderer('ToolSearch')!.summary?.(ctx({ query: 'select:mcp__wayang__update_progress' }))).toBe('载入 mcp__wayang__update_progress');
    expect(fieldsOf('NotebookEdit').source.value(ctx({ notebook_path: 'n.ipynb', new_source: ['# a', 'print(1)'] }))).toBe('# a\nprint(1)');
    const todos = [
      { content: 'read', status: 'completed' },
      { content: 'write', status: 'in_progress' },
      { content: 'verify', status: 'pending' },
    ];
    expect(getToolRenderer('TodoWrite')!.summary?.(ctx({ todos }))).toBe('3 项（已完成 1 · 进行中 1 · 待处理 1）');
    expect(fieldsOf('TodoWrite').todos.value(ctx({ todos }))).toBe('- [x] read\n- [~] write\n- [ ] verify');
    const questions = [{ header: 'Plan', question: 'Which plan?', multiSelect: true, options: [{ label: 'A' }, { label: 'B' }] }];
    expect(getToolRenderer('AskUserQuestion')!.summary?.(ctx({ questions }))).toBe('Which plan?');
    expect(fieldsOf('AskUserQuestion').questions.value(ctx({ questions }))).toBe('Plan：Which plan?\n  选项：A / B（可多选）');
  });

  it('ACP kind names: the header summary takes the first readable input (path / command / pattern / url); fields stay hidden otherwise', () => {
    expect(getToolRenderer('read')!.label).toBe('读取');
    expect(getToolRenderer('execute')!.label).toBe('执行');
    expect(getToolRenderer('other')!.label).toBe('其他操作');
    expect(getToolRenderer('read')!.summary?.(ctx({ path: 'src/a.ts' }, 'content'))).toBe('src/a.ts');
    expect(fieldsOf('read').path.value(ctx({ file_path: 'src/a.ts' }))).toBe('src/a.ts（相对路径）');
    expect(getToolRenderer('execute')!.summary?.(ctx({ command: 'pnpm test' }, 'ok'))).toBe('pnpm test');
    expect(getToolRenderer('other')!.summary?.(ctx({}, '[diff: a.ts]'))).toBeUndefined();
    expect(fieldsOf('other').output.value(ctx({}, '[diff: a.ts]'))).toBe('[diff: a.ts]');
  });

  it('scope fields (issue #130): every search-scope field is kind path and resolves against the session anchors (root for relative, home for ~)', () => {
    // search_files / Glob（复用同一个 renderer）/ search_content / Grep / ACP 的「路径」字段。
    const scopeFields: Array<[string, string]> = [
      ['search_files', 'path'],
      ['Glob', 'path'],
      ['search_content', 'path'],
      ['Grep', 'path'],
      ['read', 'path'],
    ];
    for (const [name, key] of scopeFields) {
      const field = getToolRenderer(name)!.fields.find((f) => f.key === key)!;
      expect(field.kind, name).toBe('path');
    }
    // ACP 的路径字段读两个键名，第一个读得出的生效。
    expect(fieldsOf('read').path.value(ctx({ path: '/abs/a.ts' }, 'ok'))).toBe('/abs/a.ts');
    // 有根有 home（双基准，issue #130 修正）：缺省 → 根；`~` → 按 home 展开（执行语义，见
    // core 的 expandHome——read_file / search_files 等执行时都把 `~` 展开到进程 home）；
    // `/` 开头原样；相对拼到根下并做纯字符串规范化。
    const HOME = '/Users/x';
    const withRoot = (args: Record<string, unknown>): ToolRenderContext => buildToolRenderContext(tool({ callArgs: JSON.stringify(args) }), { root: WS, home: HOME });
    expect(fieldsOf('search_content').path.value(withRoot({ query: 'x' }))).toBe(WS);
    expect(fieldsOf('search_content').path.value(withRoot({ query: 'x', path: '~' }))).toBe(HOME);
    expect(fieldsOf('search_content').path.value(withRoot({ query: 'x', path: '~/notes' }))).toBe(`${HOME}/notes`);
    expect(fieldsOf('search_content').path.value(withRoot({ query: 'x', path: '/abs/dir' }))).toBe('/abs/dir');
    expect(fieldsOf('search_content').path.value(withRoot({ query: 'x', path: 'src/../lib' }))).toBe(`${WS}/lib`);
    expect(fieldsOf('search_content').path.value(withRoot({ query: 'x', path: './src//a' }))).toBe(`${WS}/src/a`);
    // 只有根没有 home（锚点残缺）：`~` 原样——绝不退回按根展开（#130 修掉的错误行为）。
    const rootOnly = (args: Record<string, unknown>): ToolRenderContext => buildToolRenderContext(tool({ callArgs: JSON.stringify(args) }), { root: WS });
    expect(fieldsOf('search_content').path.value(rootOnly({ query: 'x', path: '~/notes' }))).toBe('~/notes');
    // 没根没 home：`~` / 绝对原样，相对加标注，缺省仍是占位。
    expect(fieldsOf('search_content').path.value(ctx({ query: 'x', path: '~/notes' }))).toBe('~/notes');
    expect(fieldsOf('search_content').path.value(ctx({ query: 'x', path: '/abs/dir' }))).toBe('/abs/dir');
    expect(fieldsOf('search_content').path.value(ctx({ query: 'x', path: 'src' }))).toBe('src（相对路径）');
    expect(fieldsOf('search_content').path.value(ctx({ query: 'x' }))).toBe('(工作区根目录)');
    // 非字符串入参不作处理：畸形输入只影响自己这一个字段。
    expect(fieldsOf('search_content').path.value(ctx({ query: 'x', path: {} }))).toBe('(工作区根目录)');
  });
});
