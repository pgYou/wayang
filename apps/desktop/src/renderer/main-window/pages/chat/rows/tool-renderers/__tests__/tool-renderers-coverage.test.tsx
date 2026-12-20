// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { byTestId, queryByTestId } from '@/renderer/shared/lib/__tests__/anchors';
import type { PairedTool } from '../../paired-tool';
import { getToolRenderer, ToolRendererItem } from '../index';

/**
 * 第二批（轻量条目）的渲染抽样：用户点名的 read_worker_conversation / query_signals，加 write_file /
 * inspect_json / web_search / use_skill 与 claude-code 的 Bash。每条断言行头是「中文标签 + 摘要」
 * （没有原始 JSON、没有原始工具名），字段块按声明渲染，原始参数 / 结果只在默认收起的「原始数据」里。
 * 字段取值本身的细粒度断言在 registry.test（纯函数层），这里只看画出来的结构。
 */

const tool = (overrides: Partial<PairedTool>): PairedTool => ({ id: 'call-1', toolName: 'bash', status: 'completed', ...overrides });

describe('ToolRendererItem — lightweight entries from the second batch', () => {
  let root: Root;
  let container: HTMLElement;

  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  const render = (paired: PairedTool): void => {
    act(() => {
      root.render(<ToolRendererItem tool={paired} renderer={getToolRenderer(paired.toolName)!} />);
    });
  };
  const head = (): HTMLElement => byTestId('tool-renderer-head', container);
  const fieldKeys = (): string[] =>
    Array.from(container.querySelectorAll<HTMLElement>('[data-testid^="tool-field-"]')).map((el) => el.getAttribute('data-testid')!.slice('tool-field-'.length));
  const fieldText = (key: string): string => byTestId(`tool-field-${key}`, container).textContent ?? '';
  const rawText = (): string => byTestId('tool-raw-toggle', container).parentElement!.textContent ?? '';
  /** 行头与所有字段块都不含原始 JSON；原始数据块含，且默认收起。 */
  const expectRawOnlyInRawBlock = (raw: string): void => {
    expect(head().textContent).not.toContain(raw.slice(0, 12));
    for (const el of container.querySelectorAll('[data-testid^="tool-field-"]')) expect(el.textContent).not.toContain(raw.slice(0, 12));
    expect(rawText()).toContain(raw);
    expect(byTestId('tool-raw-toggle', container).getAttribute('data-state')).toBe('closed');
  };

  it('read_worker_conversation: workerId on the header; Worker / 读取范围 / 最近活动 / 返回条数 / 会话内容; the meta line is summarised, not repeated', () => {
    const args = { workerId: 'w-1795958446711-2uv7', limit: 6, offset: 0, maxChars: 400 };
    const meta =
      '[transcript-meta] {"totalEntries":42,"returnedEntries":6,"offset":0,"limit":6,"maxChars":400,"full":false,"truncated":true,"windowTruncated":true,"startIndex":36,"endIndex":41,"shortenedEntries":0,"source":"memory"}';
    const resultText = [
      'Worker w-1795958446711-2uv7 conversation (source=memory — live in-memory state of the tracked worker)',
      'Last activity: 2026-11-29T13:22:47.898Z (16.4s ago); currentTool: bash; terminal marker: -',
      'Conversation (42 entries total, showing 36-41 by offset=0 limit=6):',
      '[36] assistant: reading AGENTS.md',
      meta,
    ].join('\n');
    render(tool({ toolName: 'read_worker_conversation', callArgs: JSON.stringify(args), resultText }));
    expect(byTestId('tool-renderer-label', container).textContent).toBe('读取 Worker 会话');
    expect(byTestId('tool-renderer-summary', container).textContent).toBe('w-1795958446711-2uv7');
    expect(head().textContent).not.toContain('read_worker_conversation');
    expect(fieldKeys()).toEqual(['workerId', 'window', 'activity', 'count', 'content']);
    expect(fieldText('window')).toBe('读取范围最新 6 条');
    expect(fieldText('activity')).toBe('最近活动2026-11-29T13:22:47.898Z (16.4s ago); currentTool: bash; terminal marker: -');
    expect(fieldText('count')).toBe('返回条数返回 6 条 / 共 42 条（已截断）');
    expect(fieldText('content')).toContain('[36] assistant: reading AGENTS.md');
    expect(fieldText('content')).not.toContain('[transcript-meta]');
    expect(rawText()).toContain(meta);
    expect(rawText()).toContain('工具名read_worker_conversation');
  });

  it('query_signals: the filter reads on the header; 筛选条件 / 返回条数 / 信号列表; no match reports zero and hides the list', () => {
    const args = { status: 'unread', source: 'worker', type: 'progress' };
    const resultText = '[read] worker/progress sig-8: {"workerId":"w-1","taskId":"t-1"}\n[read] worker/progress sig-9: {"workerId":"w-2","taskId":"t-2"}';
    render(tool({ toolName: 'query_signals', callArgs: JSON.stringify(args), resultText }));
    expect(byTestId('tool-renderer-label', container).textContent).toBe('查询信号');
    expect(byTestId('tool-renderer-summary', container).textContent).toBe('状态 未读 · 来源 worker · 类型 进度');
    expect(fieldKeys()).toEqual(['filter', 'count', 'signals']);
    expect(fieldText('filter')).toBe('筛选条件状态 未读 · 来源 worker · 类型 进度');
    expect(fieldText('count')).toBe('返回条数2 条');
    expect(fieldText('signals')).toContain('sig-8');
    expectRawOnlyInRawBlock(JSON.stringify(args));
    render(tool({ toolName: 'query_signals', callArgs: '{}', resultText: 'No matching signals' }));
    expect(queryByTestId('tool-renderer-summary', container)).toBeNull();
    expect(head().textContent).toBe('查询信号');
    expect(fieldText('filter')).toBe('筛选条件全部信号（未加筛选）');
    expect(fieldText('count')).toBe('返回条数0 条');
    expect(fieldKeys()).not.toContain('signals');
  });

  it('write_file: path on the header; 路径 / 内容规模 / 内容（前 20 行）/ 结果; the full content stays in the raw block', () => {
    const content = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join('\n');
    const args = { path: 'src/new.ts', content };
    render(tool({ toolName: 'write_file', callArgs: JSON.stringify(args), resultText: `Written ${content.length} chars to /repo/src/new.ts` }));
    expect(byTestId('tool-renderer-label', container).textContent).toBe('写入文件');
    expect(byTestId('tool-renderer-summary', container).textContent).toBe('src/new.ts');
    expect(fieldKeys()).toEqual(['path', 'size', 'content', 'result']);
    expect(fieldText('size')).toBe(`内容规模共 ${content.length} 字符 / 30 行`);
    expect(fieldText('content')).toContain('line 20');
    expect(fieldText('content')).toContain('… 还有 10 行');
    expect(fieldText('content')).not.toContain('line 21');
    expect(fieldText('result')).toContain('Written');
    expect(rawText()).toContain('line 30');
  });

  it('inspect_json: path on the header; 路径 / 选取路径 / 敏感值 / 输出上限 / 结果', () => {
    const args = { path: 'config.json', pointers: ['/workers/codebuddy/model'], redact: true, maxChars: 8000 };
    const resultText = '{\n  "/workers/codebuddy/model": "glm-5.4"\n}';
    render(tool({ toolName: 'inspect_json', callArgs: JSON.stringify(args), resultText }));
    expect(byTestId('tool-renderer-label', container).textContent).toBe('读取 JSON');
    expect(byTestId('tool-renderer-summary', container).textContent).toBe('config.json');
    expect(fieldKeys()).toEqual(['path', 'pointers', 'redact', 'maxChars', 'result']);
    expect(fieldText('pointers')).toBe('选取路径/workers/codebuddy/model');
    expect(fieldText('redact')).toBe('敏感值打码（默认）');
    expect(fieldText('maxChars')).toBe('输出上限8000 字符');
    expect(fieldText('result')).toContain('"glm-5.4"');
    expectRawOnlyInRawBlock(JSON.stringify(args));
  });

  it('web_search: query on the header; 搜索词 / 结果数 / 搜索结果; the no-results sentence reads as zero', () => {
    const args = { query: 'claude agent sdk tools' };
    const resultText = '1. Title A\n   https://a.example\n   snippet A\n\n2. Title B\n   https://b.example\n   snippet B';
    render(tool({ toolName: 'web_search', callArgs: JSON.stringify(args), resultText }));
    expect(byTestId('tool-renderer-label', container).textContent).toBe('网页搜索');
    expect(byTestId('tool-renderer-summary', container).textContent).toBe('claude agent sdk tools');
    expect(fieldKeys()).toEqual(['query', 'count', 'results']);
    expect(fieldText('count')).toBe('结果数2 条');
    expect(fieldText('results')).toContain('https://b.example');
    render(tool({ toolName: 'web_search', callArgs: JSON.stringify(args), resultText: 'No results found' }));
    expect(fieldText('count')).toBe('结果数0 条');
  });

  it('use_skill: skill name on the header; 技能 / 结果 (the skill body, clipped to 40 lines)', () => {
    const body = Array.from({ length: 60 }, (_, i) => `rule ${i + 1}`).join('\n');
    render(tool({ toolName: 'use_skill', callArgs: '{"name":"wayang-worker"}', resultText: body }));
    expect(byTestId('tool-renderer-label', container).textContent).toBe('加载技能');
    expect(byTestId('tool-renderer-summary', container).textContent).toBe('wayang-worker');
    expect(fieldKeys()).toEqual(['name', 'result']);
    expect(fieldText('name')).toBe('技能wayang-worker');
    expect(fieldText('result')).toContain('rule 40');
    expect(fieldText('result')).toContain('… 还有 20 行');
    expect(rawText()).toContain('rule 60');
  });

  it('search_content: query on the header; the scope field is a single-line path (kind path) with the full value on title; no root → raw + annotation', () => {
    render(tool({ toolName: 'search_content', callArgs: '{"query":"createEngine","path":"packages/core/src"}', resultText: 'packages/core/src/engine.ts:12:createEngine' }));
    expect(byTestId('tool-renderer-label', container).textContent).toBe('搜索内容');
    expect(byTestId('tool-renderer-summary', container).textContent).toBe('createEngine');
    expect(fieldKeys()).toEqual(['query', 'path', 'hits', 'matches']);
    // 不给根（锚点未取回）：相对入参原样 + 标注；LinePath 的 title 携带完整展示值。
    expect(fieldText('path')).toBe('搜索范围packages/core/src（相对路径）');
    expect(byTestId('tool-field-path', container).querySelector('[title]')?.getAttribute('title')).toBe('packages/core/src（相对路径）');
    expect(fieldText('hits')).toBe('命中1 处');
    expect(rawText()).toContain('createEngine');
  });

  it('claude-code Bash: command on the header (no raw tool name); 命令 / 说明 / 退出状态 / 输出; raw JSON only behind the fold', () => {
    const args = { command: 'git status --short', description: 'Check repo state' };
    render(tool({ toolName: 'Bash', callArgs: JSON.stringify(args), resultText: ' M apps/desktop/src/x.ts' }));
    expect(byTestId('tool-renderer-label', container).textContent).toBe('执行命令');
    expect(byTestId('tool-renderer-icon', container).getAttribute('class')).toContain('lucide-wrench');
    expect(byTestId('tool-renderer-summary', container).textContent).toBe('git status --short');
    expect(head().textContent).not.toContain('Bash');
    expect(fieldKeys()).toEqual(['command', 'description', 'exit', 'output']);
    expect(fieldText('description')).toBe('说明Check repo state');
    expect(fieldText('exit')).toBe('退出状态成功');
    expect(fieldText('output')).toBe('输出 M apps/desktop/src/x.ts');
    expectRawOnlyInRawBlock(JSON.stringify(args));
    expect(rawText()).toContain('工具名Bash');
    // The SDK flags failures on the result (is_error), not in a「Exit code N」header like puppet's bash.
    render(tool({ toolName: 'Bash', status: 'error', isError: true, callArgs: JSON.stringify(args), resultText: 'fatal: not a git repository' }));
    expect(fieldText('exit')).toBe('退出状态失败');
    expect(fieldText('output').includes('fatal')).toBe(true);
  });

  it('a tool without a declared summary shows only the label on the header; malformed arguments still render the row', () => {
    render(tool({ toolName: 'list_tasks', callArgs: 'not json{', resultText: 'No tasks' }));
    expect(head().textContent).toBe('任务列表');
    expect(queryByTestId('tool-renderer-summary', container)).toBeNull();
    expect(fieldKeys()).toEqual(['count']);
    expect(fieldText('count')).toBe('任务数0 个任务');
    expect(rawText()).toContain('工具名list_tasks');
  });
});
