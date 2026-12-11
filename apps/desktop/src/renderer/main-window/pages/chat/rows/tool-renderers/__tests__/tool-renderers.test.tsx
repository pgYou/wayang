// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import type { DisplayItem } from '@/renderer/shared/lib/display';
import { byTestId, queryByTestId } from '@/renderer/shared/lib/__tests__/anchors';
import { AssistantRow } from '../../assistant-row';
import type { PairedTool } from '../../paired-tool';
import { getToolRenderer, listToolRenderers, ToolRendererItem, WorkspaceRootContext } from '../index';

/**
 * 每个已注册工具一条渲染断言：行头是「语义图标 + 中文标签 + 摘要」（没有原始 JSON、没有原始工具名），
 * 展开卡按声明画字段，原始参数 / 结果只在默认收起的「原始数据」里。Collapse 的内容常驻 DOM
 * （靠高度裁切），所以「不在主面板」按区块断言：行头与各字段块都不含原始 JSON，原始数据块含。
 */

const click = (el: Element): void => {
  act(() => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  });
};

const tool = (overrides: Partial<PairedTool>): PairedTool => ({ id: 'call-1', toolName: 'bash', status: 'completed', ...overrides });

const JSONISH = '{"command":"pnpm run build"}';

describe('ToolRendererItem — registered tools render a structured panel', () => {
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
  /** 卡里实际渲染出来的字段块（取值为 undefined 的字段不渲染，不会出现在这里）。 */
  const fieldEls = (): HTMLElement[] => Array.from(container.querySelectorAll<HTMLElement>('[data-testid^="tool-field-"]'));
  const fieldKeys = (): string[] => fieldEls().map((el) => el.getAttribute('data-testid')!.slice('tool-field-'.length));
  const fieldText = (key: string): string => byTestId(`tool-field-${key}`, container).textContent ?? '';
  const rawText = (): string => byTestId('tool-raw-toggle', container).parentElement!.textContent ?? '';

  /** 行头与所有字段块都不含原始 JSON；原始数据块含。 */
  const expectRawOnlyInRawBlock = (raw: string): void => {
    expect(head().textContent).not.toContain(raw);
    expect(head().textContent).not.toContain(raw.slice(0, 12));
    for (const el of fieldEls()) expect(el.textContent).not.toContain(raw.slice(0, 12));
    expect(rawText()).toContain(raw);
    expect(byTestId('tool-raw-toggle', container).getAttribute('data-state')).toBe('closed');
  };

  it('bash: Terminal icon +「执行命令」+ the command; fields 命令 / 退出状态 / 输出; raw JSON only behind the fold', () => {
    render(tool({ callArgs: JSONISH, resultText: 'a.txt\nb.txt' }));
    expect(byTestId('tool-renderer-label', container).textContent).toBe('执行命令');
    expect(byTestId('tool-renderer-icon', container).getAttribute('class')).toContain('lucide-terminal');
    expect(byTestId('tool-renderer-summary', container).textContent).toBe('pnpm run build');
    expect(head().textContent).toBe('执行命令pnpm run build');
    expect(head().textContent).not.toContain('bash');
    expect(head().textContent).not.toContain('{');
    expect(fieldKeys()).toEqual(['command', 'exit', 'output']);
    expect(fieldText('command')).toBe('命令pnpm run build');
    expect(fieldText('exit')).toBe('退出状态成功');
    expect(fieldText('output')).toBe('输出a.txt\nb.txt');
    expectRawOnlyInRawBlock(JSONISH);
    expect(rawText()).toContain('工具名bash');
    expect(rawText()).toContain('执行结果a.txt');
  });

  it('bash: a failed command (Exit code N as a normal result) is reported as such; the icon turns red only when the call errored', () => {
    render(tool({ callArgs: JSONISH, resultText: 'Exit code 1\nls: foo: No such file or directory' }));
    expect(fieldText('exit')).toBe('退出状态失败（退出码 1）');
    expect(byTestId('tool-renderer-icon', container).getAttribute('class')).toContain('text-success');
    render(tool({ status: 'error', isError: true, callArgs: JSONISH, resultText: 'boom' }));
    expect(fieldText('exit')).toBe('退出状态失败');
    expect(byTestId('tool-renderer-icon', container).getAttribute('class')).toContain('text-destructive');
    expect(head().className).toContain('text-destructive');
    expect(head().className).toContain('hover:text-destructive');
    expect(head().className).not.toContain('text-muted-foreground');
    expect(fieldText('output').includes('boom')).toBe(true);
    expect(rawText()).toContain('错误输出');
  });

  it('run_process: argv joined on the header; exit code / duration / output read from the JSON result', () => {
    const result = { exitCode: 0, signal: null, stdout: 'built\n', stderr: 'warn', durationMs: 1234 };
    render(
      tool({
        toolName: 'run_process',
        callArgs: JSON.stringify({ command: ['pnpm', 'run', 'build'], cwd: '/repo', timeoutMs: 60000 }),
        resultText: JSON.stringify(result),
      }),
    );
    expect(byTestId('tool-renderer-summary', container).textContent).toBe('pnpm run build');
    expect(fieldKeys()).toEqual(['command', 'cwd', 'exit', 'duration', 'output']);
    expect(fieldText('cwd')).toBe('工作目录/repo');
    expect(fieldText('exit')).toBe('退出状态成功（退出码 0）');
    expect(fieldText('duration')).toBe('耗时1.2 秒');
    expect(fieldText('output')).toBe('输出built\n\n[stderr]\nwarn');
    expect(rawText()).toContain('"exitCode":0');
  });

  it('read_file: path on the header; 路径 / 读取范围 / 内容; long content is clipped to the declared line cap', () => {
    const content = Array.from({ length: 60 }, (_, i) => `${i + 1}\tline`).join('\n');
    render(tool({ toolName: 'read_file', callArgs: JSON.stringify({ path: 'src/a.ts', offset: 10, limit: 60 }), resultText: content }));
    expect(byTestId('tool-renderer-label', container).textContent).toBe('读取文件');
    expect(byTestId('tool-renderer-icon', container).getAttribute('class')).toContain('lucide-file-text');
    expect(byTestId('tool-renderer-summary', container).textContent).toBe('src/a.ts');
    expect(fieldKeys()).toEqual(['path', 'range', 'content']);
    expect(fieldText('range')).toBe('读取范围从第 10 行起，最多 60 行');
    const shown = fieldText('content');
    expect(shown).toContain('1\tline');
    expect(shown).toContain('… 还有 20 行');
    expect(shown).not.toContain('60\tline');
    expect(rawText()).toContain('60\tline');
  });

  it('edit_file: path on the header; the change summary reports sizes, never the edited text', () => {
    const args = { path: 'package.json', old_string: '"version": "1.0.0",', new_string: '"version": "1.0.1",' };
    render(tool({ toolName: 'edit_file', callArgs: JSON.stringify(args), resultText: 'Replaced 19 chars with 19 chars in package.json' }));
    expect(byTestId('tool-renderer-label', container).textContent).toBe('编辑文件');
    expect(byTestId('tool-renderer-icon', container).getAttribute('class')).toContain('lucide-file-pen');
    expect(fieldKeys()).toEqual(['path', 'change', 'result']);
    expect(fieldText('change')).toBe('变更摘要旧文本 1 行 / 19 字符 → 新文本 1 行 / 19 字符');
    for (const el of fieldEls()) expect(el.textContent).not.toContain('"version"');
    expectRawOnlyInRawBlock(JSON.stringify(args));
  });

  it('search_files: pattern on the header; 匹配模式 / 搜索范围 / 命中 / 文件列表; no match reads as zero', () => {
    render(tool({ toolName: 'search_files', callArgs: JSON.stringify({ pattern: '**/*.ts', path: 'src' }), resultText: 'src/a.ts\nsrc/b.ts\nsrc/c.ts' }));
    expect(byTestId('tool-renderer-label', container).textContent).toBe('查找文件');
    expect(byTestId('tool-renderer-icon', container).getAttribute('class')).toContain('lucide-file-search');
    expect(byTestId('tool-renderer-summary', container).textContent).toBe('**/*.ts');
    expect(fieldKeys()).toEqual(['pattern', 'path', 'hits', 'files']);
    expect(fieldText('hits')).toBe('命中3 个文件');
    expect(fieldText('files')).toBe('文件列表src/a.ts\nsrc/b.ts\nsrc/c.ts');
    render(tool({ toolName: 'search_files', callArgs: JSON.stringify({ pattern: 'zzz' }), resultText: 'No files matched the pattern' }));
    expect(fieldText('path')).toBe('搜索范围(工作区根目录)');
    expect(fieldText('hits')).toBe('命中0 个文件');
    expect(fieldKeys()).not.toContain('files');
  });

  it('scope fields (issue #130): with the session anchors the scope resolves to absolute paths; without them the raw value gets an annotation', () => {
    const WS = '/Users/x/wayang-ai';
    const HOME = '/Users/x';
    const renderWith = (paired: PairedTool, anchor?: { root?: string; home?: string }): void => {
      act(() => {
        root.render(
          anchor === undefined ? (
            <ToolRendererItem tool={paired} renderer={getToolRenderer(paired.toolName)!} />
          ) : (
            <WorkspaceRootContext.Provider value={anchor}>
              <ToolRendererItem tool={paired} renderer={getToolRenderer(paired.toolName)!} />
            </WorkspaceRootContext.Provider>
          ),
        );
      });
    };
    // 有根有 home：相对入参拼到根下；入参缺省得到根；`..` 规范化掉；`~` 按 home 展开（根不参与）。
    renderWith(tool({ toolName: 'search_files', callArgs: '{"pattern":"**/*.ts","path":"packages/core"}' }), { root: WS, home: HOME });
    expect(fieldText('path')).toBe(`搜索范围${WS}/packages/core`);
    renderWith(tool({ toolName: 'search_files', callArgs: '{"pattern":"zzz","path":"src/../lib"}' }), { root: WS, home: HOME });
    expect(fieldText('path')).toBe(`搜索范围${WS}/lib`);
    renderWith(tool({ toolName: 'search_files', callArgs: '{"pattern":"zzz","path":"~/notes"}' }), { root: WS, home: HOME });
    expect(fieldText('path')).toBe(`搜索范围${HOME}/notes`);
    renderWith(tool({ toolName: 'search_files', callArgs: '{"pattern":"zzz"}' }), { root: WS, home: HOME });
    expect(fieldText('path')).toBe(`搜索范围${WS}`);
    // ACP 的「路径」字段同一条规则（两个键名里第一个读得出的）。
    renderWith(tool({ toolName: 'read', callArgs: '{"file_path":"packages/core/src"}' }), { root: WS, home: HOME });
    expect(fieldText('path')).toBe(`路径${WS}/packages/core/src`);
    // 长路径：kind 'path' 画成 LinePath，头尾拼起来是完整值，title 携带完整路径。
    const long = `${WS}/packages/core/src/services/task-execute-engine/task-lifecycle`;
    renderWith(tool({ toolName: 'search_files', callArgs: `{"pattern":"zzz","path":"${long.slice(WS.length + 1)}"}` }), { root: WS, home: HOME });
    expect(fieldText('path')).toBe(`搜索范围${long}`);
    expect(byTestId('tool-field-path', container).querySelector('[title]')?.getAttribute('title')).toBe(long);
    // 只有根没有 home（锚点残缺 / 测试环境）：`~` 原样——绝不退回按根展开（#130 修掉的行为）。
    renderWith(tool({ toolName: 'search_files', callArgs: '{"pattern":"zzz","path":"~/notes"}' }), { root: WS });
    expect(fieldText('path')).toBe('搜索范围~/notes');
    // 什么都没有：相对入参原样加「（相对路径）」，`~` 原样，缺省仍是占位。
    renderWith(tool({ toolName: 'search_files', callArgs: '{"pattern":"zzz","path":"packages/core"}' }), undefined);
    expect(fieldText('path')).toBe('搜索范围packages/core（相对路径）');
    renderWith(tool({ toolName: 'search_files', callArgs: '{"pattern":"zzz"}' }), undefined);
    expect(fieldText('path')).toBe('搜索范围(工作区根目录)');
  });

  // `~` 的展开基准是用户 home，不是会话根——这是执行事实的还原，不是显示约定：worker 写 `~` 时，
  // core 的结构化工具（read_file / search_files 等）执行前先经 expandHome 把 `~` / `~/…` 展开
  // 到进程 home（packages/core/src/services/tools/permission-rules/home-expansion.ts；
  // read-file.ts / search-files.ts / search-content.ts / edit-file.ts 等都调它），bash 里的 `~`
  // 则由 shell 按 $HOME 展开——两条执行路径都从不按会话根展开（home-expansion.ts 明说该锚点
  // "never a Wayang flag or the session layout"）。`~<name>`（别的用户的 home）core 报不可
  // 解析（expandHome 返回 unresolvable），同样原样。会话根只承担相对入参拼接与缺省补全——
  // worker 会话根 = 任务 workspace ≠ 用户 home，正是本用例钉住的形态。
  it('scope fields (issue #130): `~` expands under the user home even when the worker session root differs — execution semantics, not a display convention', () => {
    const TASK_ROOT = '/Users/x/.agents/wayang-workspace';
    const HOME = '/Users/x';
    const renderInWorkerSession = (callArgs: string): void => {
      act(() => {
        root.render(
          <WorkspaceRootContext.Provider value={{ root: TASK_ROOT, home: HOME }}>
            <ToolRendererItem tool={tool({ toolName: 'search_files', callArgs })} renderer={getToolRenderer('search_files')!} />
          </WorkspaceRootContext.Provider>,
        );
      });
    };
    // 根 ≠ home：`~` 入参展开为 home 下的路径，而非任务根下。
    renderInWorkerSession('{"pattern":"zzz","path":"~/notes"}');
    expect(fieldText('path')).toBe(`搜索范围${HOME}/notes`);
    expect(fieldText('path')).not.toContain(TASK_ROOT);
    // 根继续只管它该管的：缺省 → 任务根；相对入参 → 拼到任务根下。
    renderInWorkerSession('{"pattern":"zzz"}');
    expect(fieldText('path')).toBe(`搜索范围${TASK_ROOT}`);
    renderInWorkerSession('{"pattern":"zzz","path":"src"}');
    expect(fieldText('path')).toBe(`搜索范围${TASK_ROOT}/src`);
    // `~<name>`（其他用户的 home）core 无法解析，原样展示。
    renderInWorkerSession('{"pattern":"zzz","path":"~root/.ssh"}');
    expect(fieldText('path')).toBe('搜索范围~root/.ssh');
  });

  it('update_notebook: first line on the header; 写入模式 / 内容摘要 / 结果 — the whole note is not in the panel', () => {
    const content = '# 会话档案\n\n## 仓库\n- 实际仓库：/Users/x/wayang-ai\n';
    render(tool({ toolName: 'update_notebook', callArgs: JSON.stringify({ content, mode: 'append' }), resultText: 'Notebook updated (append mode, 42 chars)' }));
    expect(byTestId('tool-renderer-label', container).textContent).toBe('更新笔记');
    expect(byTestId('tool-renderer-icon', container).getAttribute('class')).toContain('lucide-notebook-pen');
    expect(byTestId('tool-renderer-summary', container).textContent).toBe('# 会话档案');
    expect(fieldKeys()).toEqual(['mode', 'summary', 'result']);
    expect(fieldText('mode')).toBe('写入模式追加到末尾');
    expect(fieldText('summary')).toBe(`内容摘要# 会话档案 · 共 ${content.length} 字符 / 4 行`);
    expect(fieldText('result')).toBe('结果Notebook updated (append mode, 42 chars)');
    expectRawOnlyInRawBlock('## 仓库');
  });

  it('add_task: title on the header; 标题 / 描述（前 4 行）/ Worker / 优先级 / 工作区 / 结果; optional fields hidden when absent', () => {
    const description = 'L1\nL2\nL3\nL4\nL5\nL6';
    render(
      tool({
        toolName: 'add_task',
        callArgs: JSON.stringify({ title: '清理 worktree', description, priority: 'high', workerType: 'claude-code', workspace: '~/src/app' }),
        resultText: 'Task created: t-1 (scheduled, worker w-1)',
      }),
    );
    expect(byTestId('tool-renderer-label', container).textContent).toBe('添加任务');
    expect(byTestId('tool-renderer-icon', container).getAttribute('class')).toContain('lucide-list-plus');
    expect(byTestId('tool-renderer-summary', container).textContent).toBe('清理 worktree');
    expect(fieldKeys()).toEqual(['title', 'description', 'worker', 'priority', 'workspace', 'result']);
    expect(fieldText('description')).toContain('L4');
    expect(fieldText('description')).toContain('… 还有 2 行');
    expect(fieldText('description')).not.toContain('L5');
    expect(fieldText('worker')).toBe('Workerclaude-code');
    expect(fieldText('priority')).toBe('优先级高');
    expect(fieldText('workspace')).toBe('工作区~/src/app');
    render(tool({ toolName: 'add_task', callArgs: JSON.stringify({ title: 'T', description: 'D' }) }));
    expect(fieldKeys()).toEqual(['title', 'description', 'worker', 'priority']);
    expect(fieldText('worker')).toBe('Workerpuppet（默认）');
    expect(fieldText('priority')).toBe('优先级普通（默认）');
  });

  it('the header is collapsed by default, toggles on click; the raw block has its own fold', () => {
    render(tool({ callArgs: JSONISH, resultText: 'ok' }));
    expect(head().getAttribute('data-state')).toBe('closed');
    expect(head().getAttribute('aria-expanded')).toBe('false');
    expect(head().className).toContain('h-6');
    expect(head().className).toContain('text-muted-foreground');
    expect(head().className).toContain('hover:text-foreground');
    click(head());
    expect(head().getAttribute('data-state')).toBe('open');
    click(head());
    expect(head().getAttribute('data-state')).toBe('closed');
    const rawToggle = byTestId('tool-raw-toggle', container);
    click(rawToggle);
    expect(rawToggle.getAttribute('data-state')).toBe('open');
  });

  it('loading: a sky spinner leads the header, no status fields yet, and unreadable arguments leave only the label', () => {
    render(tool({ status: 'loading', callArgs: undefined }));
    expect(head().querySelector('svg')!.getAttribute('class')).toContain('animate-spin');
    expect(queryByTestId('tool-renderer-summary', container)).toBeNull();
    expect(head().textContent).toBe('执行命令');
    // A missing argument hides its field — the card holds only the raw block (tool name).
    expect(fieldKeys()).toEqual([]);
    expect(rawText()).toContain('工具名bash');
  });

  it('lightweight entries (no icon of their own) lead with the default wrench icon, coloured by state like the rest', () => {
    render(tool({ toolName: 'query_signals', callArgs: '{"type":"progress"}', resultText: 'No matching signals' }));
    expect(byTestId('tool-renderer-icon', container).getAttribute('class')).toContain('lucide-wrench');
    expect(byTestId('tool-renderer-icon', container).getAttribute('class')).toContain('text-success');
    render(tool({ toolName: 'query_signals', status: 'error', isError: true, callArgs: '{}', resultText: 'boom' }));
    expect(byTestId('tool-renderer-icon', container).getAttribute('class')).toContain('text-destructive');
    // The first batch keeps its own semantic icons.
    render(tool({ toolName: 'read_file', callArgs: '{"path":"a.ts"}' }));
    expect(byTestId('tool-renderer-icon', container).getAttribute('class')).toContain('lucide-file-text');
  });
});

describe('AssistantRow routes tool calls through the registry', () => {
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

  const item = (sections: DisplayItem['sections']): DisplayItem => ({ id: 'a1', timestamp: 0, read: true, role: 'assistant', content: '', sections });

  it('a registered tool gets the structured row instead of the generic tool line', () => {
    act(() => {
      root.render(
        <AssistantRow
          item={item([
            { kind: 'tool_call', id: 't1', toolName: 'bash', text: JSONISH },
            { kind: 'tool_result', id: 't1', text: 'ok' },
          ])}
        />,
      );
    });
    expect(document.querySelectorAll('.wayang-tool-renderer')).toHaveLength(1);
    expect(document.querySelectorAll('.wayang-toolcall-item')).toHaveLength(0);
    expect(byTestId('tool-renderer-label', container).textContent).toBe('执行命令');
  });

  it('the MCP-prefixed name (claude-code / ACP workers) reuses the renderer; the raw block keeps the recorded name', () => {
    act(() => {
      root.render(
        <AssistantRow
          item={item([
            { kind: 'tool_call', id: 't1', toolName: 'mcp__wayang__bash', text: JSONISH },
            { kind: 'tool_result', id: 't1', text: 'ok' },
          ])}
        />,
      );
    });
    expect(byTestId('tool-renderer-label', container).textContent).toBe('执行命令');
    expect(byTestId('tool-renderer-head', container).textContent).not.toContain('mcp__wayang__');
    expect(container.querySelector('[data-testid="tool-raw-toggle"]')!.parentElement!.textContent).toContain('工具名mcp__wayang__bash');
  });

  it('unregistered names (a tool outside the enumerable sets, the legacy ask-user name) keep the generic tool line with name and raw arguments', () => {
    act(() => {
      root.render(
        <AssistantRow
          item={item([
            { kind: 'tool_call', id: 't1', toolName: 'SlashCommand', text: '{"command":"review-pr"}' },
            { kind: 'tool_call', id: 't2', toolName: 'inquire', text: '{"question":"q"}' },
            { kind: 'tool_call', id: 't3', toolName: 'bash', text: JSONISH },
            { kind: 'tool_result', id: 't3', text: 'ok' },
          ])}
        />,
      );
    });
    const generic = document.querySelectorAll('.wayang-toolcall-item');
    expect(generic).toHaveLength(2);
    expect(generic[0].querySelector('button')!.textContent).toBe('SlashCommand{"command":"review-pr"}');
    expect(generic[1].querySelector('button')!.textContent).toBe('inquire{"question":"q"}');
    expect(document.querySelectorAll('.wayang-tool-renderer')).toHaveLength(1);
    // Order is the call order: SlashCommand → inquire → bash.
    expect(generic[1].compareDocumentPosition(byTestId('tool-renderer-head', container)) & 4).toBe(4);
  });

  it('every registered renderer has a Chinese label and at least one field; labels are shared only inside a same-family group', () => {
    const byLabel = new Map<string, string[]>();
    for (const renderer of listToolRenderers()) {
      expect(renderer.label, renderer.name).toMatch(/[\u4e00-\u9fa5]/);
      expect(renderer.label, renderer.name).not.toContain('_');
      expect(renderer.fields.length, renderer.name).toBeGreaterThan(0);
      byLabel.set(renderer.label, [...(byLabel.get(renderer.label) ?? []), renderer.name]);
    }
    const shared = [...byLabel.values()].filter((group) => group.length > 1);
    expect(new Set(shared.flat())).toEqual(
      new Set(['bash', 'run_process', 'Bash', 'read_file', 'Read', 'write_file', 'Write', 'edit_file', 'Edit', 'search_files', 'Glob', 'search_content', 'Grep', 'web_search', 'WebSearch']),
    );
    expect(getToolRenderer('bash')!.icon).toBe(getToolRenderer('run_process')!.icon);
  });
});
