// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import type { DisplayItem } from '@/renderer/shared/lib/display';
import { byTestId, queryByTestId } from '@/renderer/shared/lib/__tests__/anchors';

/**
 * worker 调 update_progress 的进度上报行：行头是「蓝色信封图标 + 固定标签「进度上报」+ message（n%）」，
 * 不再是通用的「✓ update_progress {原始 JSON}」；点开仍能看原始参数与结果。
 * Collapse 的内容常驻 DOM（靠高度裁切），所以「行头里没有原始 JSON」只断言行头按钮本身。
 */

import { AssistantRow } from '@/renderer/main-window/pages/chat/rows/assistant-row';
import {
  isUpdateProgressTool,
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

  it('percent is clamped to 0–100 on the way in: old transcripts were never validated by core', () => {
    expect(parseProgressReport(JSON.stringify({ message: '迁移中', percent: 150 }))).toEqual({ message: '迁移中', percent: 100 });
    expect(parseProgressReport(JSON.stringify({ message: '迁移中', percent: -5 }))).toEqual({ message: '迁移中', percent: 0 });
    expect(parseProgressReport(JSON.stringify({ message: '迁移中', percent: 40.5 }))).toEqual({ message: '迁移中', percent: 40.5 });
  });

  it('also accepts the arguments as a plain object (the SDK tool_use input shape, not yet stringified)', () => {
    expect(parseProgressReport({ message: '整理中', percent: 40 })).toEqual({ message: '整理中', percent: 40 });
    expect(parseProgressReport({ percent: 65 })).toEqual({ message: '', percent: 65 });
    // Same field typing rules as the string form.
    expect(parseProgressReport({ message: '   ' })).toEqual({ message: '', percent: undefined });
    expect(parseProgressReport({ message: 42, percent: '40' })).toEqual({ message: '', percent: undefined });
    expect(parseProgressReport(['a'])).toEqual({ message: '', percent: undefined });
    expect(parseProgressReport(null)).toEqual({ message: '', percent: undefined });
    // The object form goes through the same clamp as the string form.
    expect(parseProgressReport({ message: '迁移中', percent: 150 })).toEqual({ message: '迁移中', percent: 100 });
    expect(parseProgressReport({ message: '迁移中', percent: -5 })).toEqual({ message: '迁移中', percent: 0 });
  });

  /**
   * ACP 通道的落盘形态（review M3）：arguments 是整份 rawInput 的 JSON 字符串——core 的 acp/event-mapper
   * 只从 rawInput 取工具名，arguments 原样落盘，message / percent 包在 params 里、外面挂着 toolName
   * （{"params":{"message":…,"percent":…},"toolName":"mcp__wayang__update_progress"}）。只读顶层的话
   * 行头只剩「进度上报」。字符串 / 对象两种载体与「顶层 / params 嵌套」两种结构正交组合。
   */
  it('reads the ACP shape: the arguments nested under params beside the toolName key, as a string or as an object', () => {
    const nested = { params: { message: '正在迁移用户表', percent: 40 }, toolName: 'mcp__wayang__update_progress' };
    expect(parseProgressReport(JSON.stringify(nested))).toEqual({ message: '正在迁移用户表', percent: 40 });
    expect(parseProgressReport(nested)).toEqual({ message: '正在迁移用户表', percent: 40 });
    // 经延迟执行器（core acp/mcp-tool-identity 实测形态）：params.toolName 才是真身份，参数与它平铺，
    // 或再包一层 params。
    expect(parseProgressReport(JSON.stringify({ toolName: 'DeferExecuteTool', params: { toolName: 'mcp__wayang__update_progress', message: '整理中', percent: 65 } }))).toEqual({ message: '整理中', percent: 65 });
    expect(parseProgressReport(JSON.stringify({ toolName: 'DeferExecuteTool', params: { toolName: 'mcp__wayang__update_progress', params: { message: '收尾中' } } }))).toEqual({ message: '收尾中', percent: undefined });
    // 顶层的 message 仍然优先：params 里有什么都不看。
    expect(parseProgressReport({ message: '顶层', percent: 10, params: { message: '里层', percent: 20 } })).toEqual({ message: '顶层', percent: 10 });
  });

  it('a malformed params never throws: it is skipped like any unreadable field', () => {
    expect(parseProgressReport(JSON.stringify({ params: 'oops', toolName: 'mcp__wayang__update_progress' }))).toEqual({ message: '', percent: undefined });
    expect(parseProgressReport({ params: 42 })).toEqual({ message: '', percent: undefined });
    expect(parseProgressReport({ params: null })).toEqual({ message: '', percent: undefined });
    expect(parseProgressReport({ params: ['message'] })).toEqual({ message: '', percent: undefined });
    expect(parseProgressReport({ params: { params: 'message' } })).toEqual({ message: '', percent: undefined });
    // Identity only, no arguments at all.
    expect(parseProgressReport({ params: { toolName: 'mcp__wayang__update_progress' } })).toEqual({ message: '', percent: undefined });
    // Same field typing rules and the same clamp one level in.
    expect(parseProgressReport({ params: { message: 42, percent: '40' } })).toEqual({ message: '', percent: undefined });
    expect(parseProgressReport({ params: { message: '  迁移中  ', percent: 150 } })).toEqual({ message: '迁移中', percent: 100 });
    // percent alone under params is still worth showing.
    expect(parseProgressReport({ params: { percent: 40 } })).toEqual({ message: '', percent: 40 });
  });
});

describe('isUpdateProgressTool', () => {
  it('matches exactly the bare name (puppet workers) and the MCP-bridge name (claude-code / ACP workers)', () => {
    expect(isUpdateProgressTool('update_progress')).toBe(true);
    expect(isUpdateProgressTool('mcp__wayang__update_progress')).toBe(true);
  });

  it('other MCP servers, other tools and look-alike names are not routed to the progress row', () => {
    // The MCP bridge only ever injects our own server (`wayang`). A same-named tool on another
    // server is not our progress tool, so there is no generic `mcp__<server>__` prefix stripping.
    expect(isUpdateProgressTool('mcp__wayang_other__update_progress')).toBe(false);
    expect(isUpdateProgressTool('mcp__wayang__list_tasks')).toBe(false);
    expect(isUpdateProgressTool('mcp__wayang__ask_question')).toBe(false);
    expect(isUpdateProgressTool('Bash')).toBe(false);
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

  it('the rendered percent is finite and clamped to 0–100; anything else drops the fragment', () => {
    expect(progressHeadline({ message: '迁移中', percent: 150 })).toBe('迁移中（100%）');
    expect(progressHeadline({ message: '迁移中', percent: -5 })).toBe('迁移中（0%）');
    expect(progressHeadline({ message: '迁移中', percent: NaN })).toBe('迁移中');
    expect(progressHeadline({ message: '迁移中', percent: Number.POSITIVE_INFINITY })).toBe('迁移中');
    expect(progressHeadline({ message: '迁移中' })).toBe('迁移中');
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

  it('header line: Mail icon, the fixed「进度上报」label, the message with its percent, the chevron last — no raw JSON, no tool name', () => {
    renderTool({ callArgs: ARGS, resultText: RESULT });
    const head = byTestId('progress-report', container);
    expect(head.getAttribute('data-state')).toBe('closed');
    expect(head.getAttribute('aria-expanded')).toBe('false');
    expect(byTestId('progress-report-label', container).textContent).toBe('进度上报');
    expect(byTestId('progress-report-text', container).textContent).toBe('正在迁移用户表（40%）');
    // 图标 → 「进度上报」→ message（n%）：箭头是行头的最后一个子元素、紧跟文字。
    expect(head.textContent).toBe('进度上报正在迁移用户表（40%）');
    expect(head.textContent).not.toContain('update_progress');
    expect(head.textContent).not.toContain('{"message"');
    expect(head.textContent).not.toContain('"percent"');
    const icons = [...head.querySelectorAll('svg')];
    expect(icons.map((icon) => icon.getAttribute('class'))).toEqual([
      expect.stringContaining('lucide-mail'),
      expect.stringContaining('lucide-chevron-right'),
    ]);
    expect(head.firstElementChild).toBe(icons[0]);
    expect(head.lastElementChild).toBe(icons[1]);
    expect(icons[0].nextElementSibling).toBe(byTestId('progress-report-label', container));
    expect(byTestId('progress-report-label', container).nextElementSibling).toBe(byTestId('progress-report-text', container));
    // 信封固定蓝色（与 signal-group 同色），完成态不再变绿；文字保持前景色。
    expect(icons[0].getAttribute('class')).toContain('text-sky');
    expect(icons[0].getAttribute('class')).not.toContain('text-success');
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

  it('unreadable arguments leave only the fixed label on the header — no dynamic text, no duplicated label', () => {
    renderTool({ callArgs: 'not json', resultText: RESULT });
    const head = byTestId('progress-report', container);
    expect(queryByTestId('progress-report-text', container)).toBeNull();
    expect(byTestId('progress-report-label', container).textContent).toBe(PROGRESS_FALLBACK_LABEL);
    expect(head.textContent).toBe(PROGRESS_FALLBACK_LABEL);
    // The raw text is still reachable in the card, not lost.
    expect(byTestId('progress-report-card', container).textContent).toContain('not json');
  });

  it('a percent without a message is kept after the label: 「进度上报（n%）」', () => {
    renderTool({ callArgs: JSON.stringify({ percent: 65 }) });
    expect(byTestId('progress-report-text', container).textContent).toBe('（65%）');
    expect(byTestId('progress-report', container).textContent).toBe('进度上报（65%）');
  });

  it('an out-of-range percent from an old transcript is clamped on the header; a non-finite one is left out', () => {
    renderTool({ callArgs: JSON.stringify({ message: '迁移中', percent: 150 }) });
    expect(byTestId('progress-report-text', container).textContent).toBe('迁移中（100%）');
    renderTool({ callArgs: JSON.stringify({ message: '迁移中', percent: -5 }) });
    expect(byTestId('progress-report-text', container).textContent).toBe('迁移中（0%）');
    renderTool({ callArgs: JSON.stringify({ message: '迁移中', percent: NaN }) });
    expect(byTestId('progress-report-text', container).textContent).toBe('迁移中');
    renderTool({ callArgs: JSON.stringify({ message: '迁移中' }) });
    expect(byTestId('progress-report-text', container).textContent).toBe('迁移中');
  });

  it('state colors: sky while loading and when done (never green), destructive on error — with the failed output labelled as such', () => {
    const lead = (): string | null => byTestId('progress-report', container).querySelector('svg')!.getAttribute('class');
    renderTool({ status: 'loading', callArgs: ARGS });
    expect(lead()).toContain('text-sky');
    expect(lead()).not.toContain('text-destructive');
    renderTool({ status: 'completed', callArgs: ARGS });
    expect(lead()).toContain('text-sky');
    expect(lead()).not.toContain('text-success');
    renderTool({ status: 'error', callArgs: ARGS, resultText: 'boom', isError: true });
    expect(lead()).toContain('text-destructive');
    expect(lead()).not.toContain('text-sky');
    expect(byTestId('progress-report-card', container).textContent).toContain('错误输出');
    expect(byTestId('progress-report-card', container).textContent).toContain('boom');
  });

  it('a call with no arguments yet (loading) renders just the label and an empty card', () => {
    renderTool({ status: 'loading' });
    expect(queryByTestId('progress-report-text', container)).toBeNull();
    expect(byTestId('progress-report', container).textContent).toBe(PROGRESS_FALLBACK_LABEL);
    expect(byTestId('progress-report-card', container).textContent).toBe('');
  });

  it('the MCP-prefixed name (claude-code / ACP workers) renders the same dedicated row — no prefix, no raw JSON in the header', () => {
    renderTool({ toolName: 'mcp__wayang__update_progress', callArgs: ARGS, resultText: RESULT });
    const head = byTestId('progress-report', container);
    expect(byTestId('progress-report-text', container).textContent).toBe('正在迁移用户表（40%）');
    expect(head.textContent).toBe('进度上报正在迁移用户表（40%）');
    expect(head.querySelector('svg')?.getAttribute('class')).toContain('lucide-mail');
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

  /** ACP worker 的真实落盘形态：整份 rawInput 的 JSON 字符串，message / percent 在 params 里、外面是 toolName。 */
  it('the ACP transcript shape (arguments nested under params, toolName beside them) drives the header like the flat shape', () => {
    const args = JSON.stringify({ params: { message: '正在迁移用户表', percent: 40 }, toolName: 'mcp__wayang__update_progress' });
    renderTool({ toolName: 'mcp__wayang__update_progress', callArgs: args, resultText: RESULT });
    const head = byTestId('progress-report', container);
    expect(byTestId('progress-report-label', container).textContent).toBe('进度上报');
    expect(byTestId('progress-report-text', container).textContent).toBe('正在迁移用户表（40%）');
    expect(head.textContent).toBe('进度上报正在迁移用户表（40%）');
    expect(head.textContent).not.toContain('"params"');
    expect(head.textContent).not.toContain('mcp__wayang__');
    // 展开后仍是原样的整份参数（数据保真）。
    expect(byTestId('progress-report-card', container).textContent).toContain(args);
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

  it('update_progress gets the dedicated row — Mail icon +「进度上报」+ message（n%）— never the generic tool line', () => {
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
    expect(head.textContent).toBe('进度上报正在迁移用户表（40%）');
    expect(head.querySelector('svg')?.getAttribute('class')).toContain('lucide-mail');
    expect(document.querySelectorAll('.wayang-toolcall-item')).toHaveLength(0);
    expect(document.querySelectorAll('.wayang-progress-report')).toHaveLength(1);
    // Raw JSON only behind the fold.
    expect(byTestId('progress-report-card', container).textContent).toContain(ARGS);
  });

  it('arguments that are not JSON leave only the fixed label on the header', () => {
    act(() => {
      root.render(<AssistantRow item={item([{ kind: 'tool_call', id: 't1', toolName: 'update_progress', text: '{broken' }])} />);
    });
    expect(queryByTestId('progress-report-text', container)).toBeNull();
    expect(byTestId('progress-report', container).textContent).toBe('进度上报');
    expect(document.querySelectorAll('.wayang-toolcall-item')).toHaveLength(0);
  });

  it('unregistered tools keep the generic tool line, in order, next to the progress row', () => {
    act(() => {
      root.render(
        <AssistantRow
          item={item([
            { kind: 'tool_call', id: 't1', toolName: 'some_other_tool', text: '{}' },
            { kind: 'tool_call', id: 't2', toolName: 'update_progress', text: ARGS },
            { kind: 'tool_result', id: 't2', text: RESULT },
            { kind: 'tool_call', id: 't3', toolName: 'SlashCommand', text: '{"command":"ls"}' },
            { kind: 'tool_result', id: 't3', text: 'a.txt' },
          ])}
        />,
      );
    });
    const generic = document.querySelectorAll('.wayang-toolcall-item');
    expect(generic).toHaveLength(2);
    expect(generic[0].textContent).toContain('some_other_tool');
    // The generic line still shows the tool name and its raw arguments, as before.
    expect(generic[1].querySelector('button')!.textContent).toBe('SlashCommand{"command":"ls"}');
    const progress = byTestId('progress-report', container);
    expect(progress.textContent).toBe('进度上报正在迁移用户表（40%）');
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

  it('the MCP-prefixed name gets the dedicated row; other mcp__wayang__ tools, other servers and look-alikes keep the generic line', () => {
    act(() => {
      root.render(
        <AssistantRow
          item={item([
            { kind: 'tool_call', id: 't1', toolName: 'mcp__wayang__some_other_tool', text: '{}' },
            { kind: 'tool_call', id: 't2', toolName: 'mcp__wayang__update_progress', text: ARGS },
            { kind: 'tool_result', id: 't2', text: RESULT },
            { kind: 'tool_call', id: 't3', toolName: 'my_update_progress', text: ARGS },
            // Same short name on another server: not our tool, generic line.
            { kind: 'tool_call', id: 't4', toolName: 'mcp__wayang_other__update_progress', text: ARGS },
          ])}
        />,
      );
    });
    expect(byTestId('progress-report', container).textContent).toBe('进度上报正在迁移用户表（40%）');
    expect(document.querySelectorAll('.wayang-progress-report')).toHaveLength(1);
    // The generic line still shows those names as recorded — the progress row is routed by exact name only.
    const generic = document.querySelectorAll('.wayang-toolcall-item');
    expect(generic).toHaveLength(3);
    expect(generic[0].querySelector('button')!.textContent).toContain('mcp__wayang__some_other_tool');
    expect(generic[1].querySelector('button')!.textContent).toContain('my_update_progress');
    expect(generic[2].querySelector('button')!.textContent).toContain('mcp__wayang_other__update_progress');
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
    expect(byTestId('progress-report', container).textContent).toBe(`进度上报${MESSAGE}`);
    expect(document.querySelectorAll('.wayang-toolcall-item')).toHaveLength(0);
    expect(container.textContent).not.toContain('mcp__wayang__');
    expect(byTestId('progress-report-card', container).textContent).toContain(`Progress reported: ${MESSAGE}`);
  });
});
