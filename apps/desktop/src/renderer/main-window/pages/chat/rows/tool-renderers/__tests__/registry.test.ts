import { describe, it, expect } from 'vitest';
import type { PairedTool } from '../../paired-tool';
import { getToolRenderer, listToolRenderers, normalizeToolName, WAYANG_MCP_PREFIX } from '../index';
import { buildToolRenderContext } from '../field-utils';
import type { ToolRenderContext } from '../registry';

/**
 * 注册表查找（精确名 + `mcp__wayang__` 前缀归一化 + 未登记兜底）与字段提取的防御性：
 * 三个通道的参数形态不可穷举（JSON 字符串 / 对象 / 截断过的文本 / 畸形），任何 renderer
 * 的摘要与字段在畸形输入上都只能返回 undefined，不能抛。
 */

const tool = (overrides: Partial<PairedTool>): PairedTool => ({ id: 'c1', toolName: 'bash', status: 'completed', ...overrides });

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

describe('getToolRenderer', () => {
  it('registers exactly the first batch, under the real on-disk names', () => {
    expect(listToolRenderers().map((r) => r.name)).toEqual([
      'bash',
      'run_process',
      'read_file',
      'edit_file',
      'search_files',
      'update_notebook',
      'add_task',
    ]);
    for (const name of ['bash', 'run_process', 'read_file', 'edit_file', 'search_files', 'update_notebook', 'add_task']) {
      expect(getToolRenderer(name)?.name).toBe(name);
    }
  });

  it('a registered tool behind the wayang MCP prefix resolves to the same renderer', () => {
    expect(getToolRenderer('mcp__wayang__bash')).toBe(getToolRenderer('bash'));
    expect(getToolRenderer('mcp__wayang__add_task')).toBe(getToolRenderer('add_task'));
    expect(getToolRenderer('mcp__wayang__update_notebook')?.label).toBe('更新笔记');
  });

  it('unregistered tools resolve to undefined — the caller falls back to the default line', () => {
    // controller tools not in the first batch
    expect(getToolRenderer('list_tasks')).toBeUndefined();
    expect(getToolRenderer('skip_reply')).toBeUndefined();
    expect(getToolRenderer('search_content')).toBeUndefined();
    expect(getToolRenderer('mcp__wayang__list_tasks')).toBeUndefined();
    // claude-code SDK names (PascalCase) are different on-disk names and stay on the default line
    expect(getToolRenderer('Bash')).toBeUndefined();
    expect(getToolRenderer('Read')).toBeUndefined();
    expect(getToolRenderer('Edit')).toBeUndefined();
    expect(getToolRenderer('Glob')).toBeUndefined();
    // another MCP server's same-named tool, and look-alikes
    expect(getToolRenderer('mcp__wayang_other__bash')).toBeUndefined();
    expect(getToolRenderer('bash_v2')).toBeUndefined();
    expect(getToolRenderer('my_bash')).toBeUndefined();
    // the progress report keeps its own dedicated route (progress-report), not the registry
    expect(getToolRenderer('update_progress')).toBeUndefined();
    expect(getToolRenderer('mcp__wayang__update_progress')).toBeUndefined();
    expect(getToolRenderer('')).toBeUndefined();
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
  ];

  for (const renderer of listToolRenderers()) {
    it(`${renderer.name}: summary and every field return undefined on malformed input instead of throwing`, () => {
      for (const [label, paired] of malformed) {
        const ctx = buildToolRenderContext(paired);
        let summary: string | undefined;
        expect(() => {
          summary = renderer.summary(ctx);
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
    expect(path.value(buildToolRenderContext(tool({ callArgs: '{"pattern":"**/*.ts"}' })))).toBe('(工作区根目录)');
    expect(path.value(buildToolRenderContext(tool({ callArgs: '{"pattern":"**/*.ts","path":"src"}' })))).toBe('src');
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
    expect(renderer.summary(ctx({}, { command: ['ls', '-la'] }))).toBe('ls -la');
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
    expect(renderer.summary(ctx({ content: '\n\n# 计划\n第二步' }))).toBe('# 计划');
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
    expect(renderer.summary(ctx({ title: '清理 worktree' }))).toBe('清理 worktree');
  });
});
