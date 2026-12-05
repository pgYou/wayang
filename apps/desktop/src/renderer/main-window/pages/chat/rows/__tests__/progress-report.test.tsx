// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import type { DisplayItem } from '@/renderer/shared/lib/display';
import { byTestId, queryByTestId } from '@/renderer/shared/lib/__tests__/anchors';

/**
 * worker 调 update_progress 的进度上报行：行头是「仪表盘图标 + message（n%）」，
 * 不再是通用的「✓ update_progress {原始 JSON}」；点开仍能看原始参数与结果。
 * Collapse 的内容常驻 DOM（靠高度裁切），所以「行头里没有原始 JSON」只断言行头按钮本身。
 */

import { AssistantRow } from '@/renderer/main-window/pages/chat/rows/assistant-row';
import {
  isUpdateProgressTool,
  normalizeToolName,
  parseProgressReport,
  progressHeadline,
  ProgressReportItem,
  PROGRESS_FALLBACK_LABEL,
} from '@/renderer/main-window/pages/chat/rows/progress-report';
import type { PairedTool } from '@/renderer/main-window/pages/chat/rows/paired-tool';

const click = (el: Element): void => {
  act(() => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  });
};

/** 真实数据形态：arguments 是字符串化的 JSON，结果是工具的文本输出。 */
const ARGS = JSON.stringify({ message: '正在迁移用户表', percent: 40 });
const RESULT = 'Progress reported: 正在迁移用户表 (40%)';

describe('parseProgressReport', () => {
  it('reads message and percent from the stringified JSON arguments', () => {
    expect(parseProgressReport(ARGS)).toEqual({ message: '正在迁移用户表', percent: 40 });
    expect(parseProgressReport(JSON.stringify({ message: '  整理中 ' }))).toEqual({ message: '整理中', percent: undefined });
  });

  it('invalid JSON, non-objects and wrongly typed fields fall back to empty values instead of throwing', () => {
    expect(parseProgressReport('not json')).toEqual({ message: '', percent: undefined });
    expect(parseProgressReport(undefined)).toEqual({ message: '', percent: undefined });
    expect(parseProgressReport('')).toEqual({ message: '', percent: undefined });
    expect(parseProgressReport('[1, 2]')).toEqual({ message: '', percent: undefined });
    expect(parseProgressReport(JSON.stringify({ message: 42, percent: '40' }))).toEqual({ message: '', percent: undefined });
    expect(parseProgressReport(JSON.stringify({ message: '整理中', percent: NaN }))).toEqual({ message: '整理中', percent: undefined });
    // percent alone is still worth showing; message alone too.
    expect(parseProgressReport(JSON.stringify({ percent: 40 }))).toEqual({ message: '', percent: 40 });
    expect(parseProgressReport(JSON.stringify({ message: '整理中' }))).toEqual({ message: '整理中', percent: undefined });
  });

  it('also accepts the arguments as a plain object (the SDK tool_use input shape, not yet stringified)', () => {
    expect(parseProgressReport({ message: '整理中', percent: 40 })).toEqual({ message: '整理中', percent: 40 });
    expect(parseProgressReport({ percent: 65 })).toEqual({ message: '', percent: 65 });
    // Same field typing rules as the string form.
    expect(parseProgressReport({ message: '   ' })).toEqual({ message: '', percent: undefined });
    expect(parseProgressReport({ message: 42, percent: '40' })).toEqual({ message: '', percent: undefined });
    expect(parseProgressReport(['a'])).toEqual({ message: '', percent: undefined });
    expect(parseProgressReport(null)).toEqual({ message: '', percent: undefined });
  });
});

describe('normalizeToolName / isUpdateProgressTool', () => {
  it('strips the MCP server prefix the MCP bridge injects for claude-code / ACP workers', () => {
    expect(normalizeToolName('mcp__wayang__update_progress')).toBe('update_progress');
    // A server name may itself contain underscores — the LAST `__` is the separator.
    expect(normalizeToolName('mcp__wayang_other__update_progress')).toBe('update_progress');
    expect(isUpdateProgressTool('mcp__wayang__update_progress')).toBe(true);
    expect(isUpdateProgressTool('mcp__wayang_other__update_progress')).toBe(true);
  });

  it('bare names pass through unchanged and still match (puppet workers)', () => {
    expect(normalizeToolName('update_progress')).toBe('update_progress');
    expect(normalizeToolName('Bash')).toBe('Bash');
    expect(isUpdateProgressTool('update_progress')).toBe(true);
  });

  it('other MCP tools and look-alike names are not routed to the progress row', () => {
    expect(isUpdateProgressTool('mcp__wayang__list_tasks')).toBe(false);
    expect(isUpdateProgressTool('mcp__wayang__ask_question')).toBe(false);
    expect(normalizeToolName('mcp__wayang__list_tasks')).toBe('list_tasks');
    expect(isUpdateProgressTool('my_update_progress')).toBe(false);
    expect(isUpdateProgressTool('update_progress_v2')).toBe(false);
    expect(isUpdateProgressTool('mcp__wayang__update_progress_v2')).toBe(false);
  });
});

describe('progressHeadline', () => {
  it('message with the percent appended in parentheses; either one alone', () => {
    expect(progressHeadline({ message: '正在迁移用户表', percent: 40 })).toBe('正在迁移用户表（40%）');
    expect(progressHeadline({ message: '整理中' })).toBe('整理中');
    expect(progressHeadline({ message: '', percent: 40 })).toBe('进度上报（40%）');
  });

  it('a report without a readable message falls back to the fixed label', () => {
    expect(progressHeadline(parseProgressReport('garbage'))).toBe(PROGRESS_FALLBACK_LABEL);
    expect(progressHeadline(parseProgressReport(JSON.stringify({ message: '   ' })))).toBe(PROGRESS_FALLBACK_LABEL);
  });
});

describe('ProgressReportItem', () => {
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

  const tool = (overrides: Partial<PairedTool>): PairedTool => ({
    id: 'call-1',
    toolName: 'update_progress',
    status: 'completed',
    ...overrides,
  });

  const renderTool = (overrides: Partial<PairedTool>): void => {
    act(() => {
      root.render(<ProgressReportItem tool={tool(overrides)} />);
    });
  };

  it('header line: Gauge icon first, the message with its percent, the chevron last — no raw JSON', () => {
    renderTool({ callArgs: ARGS, resultText: RESULT });
    const head = byTestId('progress-report', container);
    expect(head.getAttribute('data-state')).toBe('closed');
    expect(head.getAttribute('aria-expanded')).toBe('false');
    expect(byTestId('progress-report-text', container).textContent).toBe('正在迁移用户表（40%）');
    expect(head.textContent).not.toContain('update_progress');
    expect(head.textContent).not.toContain('{"message"');
    expect(head.textContent).not.toContain('"percent"');
    const icons = [...head.querySelectorAll('svg')];
    expect(icons.map((icon) => icon.getAttribute('class'))).toEqual([
      expect.stringContaining('lucide-gauge'),
      expect.stringContaining('lucide-chevron-right'),
    ]);
    expect(head.firstElementChild).toBe(icons[0]);
    expect(head.lastElementChild).toBe(icons[1]);
    // State lives on the semantic icon only: done → success color, text stays neutral.
    expect(icons[0].getAttribute('class')).toContain('text-success');
    expect(head.className).toContain('h-6');
  });

  it('is collapsed by default and toggles on click; the card shows the raw arguments and the result', () => {
    renderTool({ callArgs: ARGS, resultText: RESULT });
    const head = byTestId('progress-report', container);
    const card = byTestId('progress-report-card', container);
    expect(card.textContent).toContain(ARGS);
    expect(card.textContent).toContain('参数');
    expect(card.textContent).toContain(RESULT);
    expect(card.textContent).toContain('执行结果');
    click(head);
    expect(head.getAttribute('data-state')).toBe('open');
    expect(head.getAttribute('aria-expanded')).toBe('true');
    click(head);
    expect(head.getAttribute('data-state')).toBe('closed');
  });

  it('unreadable arguments show the fixed label and nothing else on the header', () => {
    renderTool({ callArgs: 'not json', resultText: RESULT });
    const head = byTestId('progress-report', container);
    expect(byTestId('progress-report-text', container).textContent).toBe(PROGRESS_FALLBACK_LABEL);
    expect(head.textContent).toBe(PROGRESS_FALLBACK_LABEL);
    // The raw text is still reachable in the card, not lost.
    expect(byTestId('progress-report-card', container).textContent).toContain('not json');
  });

  it('a percent without a message is kept: 「进度上报（n%）」', () => {
    renderTool({ callArgs: JSON.stringify({ percent: 65 }) });
    expect(byTestId('progress-report-text', container).textContent).toBe('进度上报（65%）');
  });

  it('state colors: loading sky, error destructive — with the failed output labelled as such', () => {
    const lead = (): string | null => byTestId('progress-report', container).querySelector('svg')!.getAttribute('class');
    renderTool({ status: 'loading', callArgs: ARGS });
    expect(lead()).toContain('text-sky');
    renderTool({ status: 'error', callArgs: ARGS, resultText: 'boom', isError: true });
    expect(lead()).toContain('text-destructive');
    expect(byTestId('progress-report-card', container).textContent).toContain('错误输出');
    expect(byTestId('progress-report-card', container).textContent).toContain('boom');
  });

  it('a call with no arguments yet (loading) renders the fallback label and an empty card', () => {
    renderTool({ status: 'loading' });
    expect(byTestId('progress-report-text', container).textContent).toBe(PROGRESS_FALLBACK_LABEL);
    expect(byTestId('progress-report-card', container).textContent).toBe('');
  });

  it('the MCP-prefixed name (claude-code / ACP workers) renders the same dedicated row — no prefix, no raw JSON in the header', () => {
    renderTool({ toolName: 'mcp__wayang__update_progress', callArgs: ARGS, resultText: RESULT });
    const head = byTestId('progress-report', container);
    expect(byTestId('progress-report-text', container).textContent).toBe('正在迁移用户表（40%）');
    expect(head.querySelector('svg')?.getAttribute('class')).toContain('lucide-gauge');
    expect(head.textContent).not.toContain('{"message"');
    expect(container.textContent).not.toContain('mcp__wayang__');
    // The raw arguments stay reachable behind the fold, untouched.
    expect(byTestId('progress-report-card', container).textContent).toContain(ARGS);
  });

  it('object-shaped arguments (SDK input not yet stringified) drive the headline and show as JSON in the card', () => {
    const input = { message: '整理中', percent: 65 };
    renderTool({ toolName: 'mcp__wayang__update_progress', callArgs: input as unknown as string });
    expect(byTestId('progress-report-text', container).textContent).toBe('整理中（65%）');
    expect(byTestId('progress-report-card', container).textContent).toContain('"percent":65');
    expect(container.textContent).not.toContain('mcp__wayang__');
  });
});

describe('assistant rows route update_progress to the progress row', () => {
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

  it('update_progress gets the dedicated row — icon + message（n%）— never the generic tool line', () => {
    act(() => {
      root.render(
        <AssistantRow
          item={item([
            { kind: 'tool_call', id: 't1', toolName: 'update_progress', text: ARGS },
            { kind: 'tool_result', id: 't1', text: RESULT },
          ])}
        />,
      );
    });
    const head = byTestId('progress-report', container);
    expect(head.textContent).toBe('正在迁移用户表（40%）');
    expect(head.querySelector('svg')?.getAttribute('class')).toContain('lucide-gauge');
    expect(document.querySelectorAll('.wayang-toolcall-item')).toHaveLength(0);
    expect(document.querySelectorAll('.wayang-progress-report')).toHaveLength(1);
    // Raw JSON only behind the fold.
    expect(byTestId('progress-report-card', container).textContent).toContain(ARGS);
  });

  it('arguments that are not JSON fall back to the fixed label', () => {
    act(() => {
      root.render(<AssistantRow item={item([{ kind: 'tool_call', id: 't1', toolName: 'update_progress', text: '{broken' }])} />);
    });
    expect(byTestId('progress-report-text', container).textContent).toBe('进度上报');
    expect(document.querySelectorAll('.wayang-toolcall-item')).toHaveLength(0);
  });

  it('other tools keep the generic tool line, in order, next to the progress row', () => {
    act(() => {
      root.render(
        <AssistantRow
          item={item([
            { kind: 'tool_call', id: 't1', toolName: 'list_tasks', text: '{}' },
            { kind: 'tool_call', id: 't2', toolName: 'update_progress', text: ARGS },
            { kind: 'tool_result', id: 't2', text: RESULT },
            { kind: 'tool_call', id: 't3', toolName: 'Bash', text: '{"command":"ls"}' },
            { kind: 'tool_result', id: 't3', text: 'a.txt' },
          ])}
        />,
      );
    });
    const generic = document.querySelectorAll('.wayang-toolcall-item');
    expect(generic).toHaveLength(2);
    expect(generic[0].textContent).toContain('list_tasks');
    // The generic line still shows the tool name and its raw arguments, as before.
    expect(generic[1].querySelector('button')!.textContent).toBe('Bash{"command":"ls"}');
    const progress = byTestId('progress-report', container);
    expect(progress.textContent).toBe('正在迁移用户表（40%）');
    // Node.DOCUMENT_POSITION_FOLLOWING (4): generic → progress → generic, in call order.
    expect(generic[0].compareDocumentPosition(progress) & 4).toBe(4);
    expect(progress.compareDocumentPosition(generic[1]) & 4).toBe(4);
  });

  it('a tool whose name merely contains update_progress is not routed to the progress row', () => {
    act(() => {
      root.render(<AssistantRow item={item([{ kind: 'tool_call', id: 't1', toolName: 'update_progress_v2', text: ARGS }])} />);
    });
    expect(queryByTestId('progress-report', container)).toBeNull();
    expect(document.querySelectorAll('.wayang-toolcall-item')).toHaveLength(1);
  });

  it('the MCP-prefixed name gets the dedicated row; other mcp__wayang__ tools and look-alikes keep the generic line', () => {
    act(() => {
      root.render(
        <AssistantRow
          item={item([
            { kind: 'tool_call', id: 't1', toolName: 'mcp__wayang__list_tasks', text: '{}' },
            { kind: 'tool_call', id: 't2', toolName: 'mcp__wayang__update_progress', text: ARGS },
            { kind: 'tool_result', id: 't2', text: RESULT },
            { kind: 'tool_call', id: 't3', toolName: 'my_update_progress', text: ARGS },
          ])}
        />,
      );
    });
    expect(byTestId('progress-report', container).textContent).toBe('正在迁移用户表（40%）');
    expect(document.querySelectorAll('.wayang-progress-report')).toHaveLength(1);
    // The generic line still shows those names as recorded — only the progress row is normalised.
    const generic = document.querySelectorAll('.wayang-toolcall-item');
    expect(generic).toHaveLength(2);
    expect(generic[0].querySelector('button')!.textContent).toContain('mcp__wayang__list_tasks');
    expect(generic[1].querySelector('button')!.textContent).toContain('my_update_progress');
  });

  it('real claude-code transcript shape (sanitised): prefixed name on call and result, message-only string arguments', () => {
    // 摘自 dev 会话里 claude-code worker 的 transcript（message 已脱敏）：toolCalls[].arguments 是
    // JSON 字符串、只含 message（三通道统一后没有 percent），toolResults 同样带前缀名。
    const MESSAGE = '正在读取变更并核对上下文';
    act(() => {
      root.render(
        <AssistantRow
          item={item([
            { kind: 'tool_call', id: 'tc-cc-1', toolName: 'mcp__wayang__update_progress', text: JSON.stringify({ message: MESSAGE }) },
            { kind: 'tool_result', id: 'tc-cc-1', toolName: 'mcp__wayang__update_progress', text: `Progress reported: ${MESSAGE}` },
          ])}
        />,
      );
    });
    expect(byTestId('progress-report', container).textContent).toBe(MESSAGE);
    expect(document.querySelectorAll('.wayang-toolcall-item')).toHaveLength(0);
    expect(container.textContent).not.toContain('mcp__wayang__');
    expect(byTestId('progress-report-card', container).textContent).toContain(`Progress reported: ${MESSAGE}`);
  });
});
