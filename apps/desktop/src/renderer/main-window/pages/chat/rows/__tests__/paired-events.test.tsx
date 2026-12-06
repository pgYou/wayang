// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { act, useState } from 'react';
import {
  ESignalSubtype,
  type ControllerSignal,
  type InquiryTimeoutSignalPayload,
  type PermissionRequestSignalPayload,
  type WorkerInquirySignalPayload,
} from '@wayang-ai/protocol/types';
import type { DisplayItem, DisplaySection } from '@/renderer/shared/lib/display';
import { signalToDisplayItem } from '@/renderer/shared/lib/display';
import { byTestId, allByTestId, queryByTestId } from '@/renderer/shared/lib/__tests__/anchors';
import { AssistantRow } from '@/renderer/main-window/pages/chat/rows/assistant-row';
import { SignalRow } from '@/renderer/main-window/pages/chat/rows/signal-row';
import { SignalGroup } from '@/renderer/main-window/pages/chat/parts/signal-group';
import { StopFollowingProvider } from '@/renderer/main-window/pages/chat/use-stop-following';
import { formatToolCall } from '@/renderer/main-window/pages/chat/rows/paired-events';
import { inView } from '@/renderer/main-window/pages/chat/rows/paired-event-line';
import {
  buildPairLookups,
  parsePermissionDecision,
  parseWorkerAnswer,
  requestState,
  responseState,
  type PairLookups,
  type PairResponse,
} from '@/renderer/main-window/pages/chat/rows/paired-events-model';

/**
 * 成对事件行（worker 提问 / 权限申请 ⇄ controller 回应）：
 * - 行头是 controller 工具行的样子——语义图标 + 胶囊标签 + 摘要，颜色说状态；
 * - 展开卡只摆这一行自己的正文，次要信息（背景、原始调用）默认折叠；回应卡带一个
 *   跳转锚点回到被回应的那一行（视线外才滚动，并闪一下）；
 * - 两半靠 ChatArea 的双向索引互相找到对方：请求行的状态跟着回应走。
 * Collapse 的内容常驻 DOM（靠高度裁切），所以折叠态用开关的 data-state 断言。
 */

const click = (el: Element): void => {
  act(() => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  });
};

/** 行头状态色：语义图标上的那个颜色类。 */
const leadTone = (head: HTMLElement): string => {
  const cls = head.querySelector('svg')?.getAttribute('class') ?? '';
  return (
    ['text-sky', 'text-success', 'text-destructive'].find((tone) => cls.split(/\s+/).includes(tone)) ?? 'muted'
  );
};

/** 胶囊不染色：透明底、深色字——状态色只落在图标上。 */
const capsule = (head: HTMLElement): string => {
  const cls = head.querySelector('[data-slot="badge"]')?.getAttribute('class') ?? '';
  if (/bg-(?:success|destructive|primary)/.test(cls)) return 'tinted';
  return cls.includes('bg-transparent') ? 'clear' : cls;
};

const signal = (type: string, payload: unknown): ControllerSignal =>
  ({ type, payload, source: 'worker', status: 'unread', timestamp: 0, id: `sig-${type}` }) as unknown as ControllerSignal;

const questionItem = (over: Partial<WorkerInquirySignalPayload> = {}): DisplayItem =>
  signalToDisplayItem(
    signal('worker_inquiry', {
      inquiryId: 'inq-7xvt',
      workerId: 'w1',
      taskId: 'task-1',
      taskTitle: '清理日志库',
      workerType: 'claude-code',
      emoji: '🤖',
      question: '要删旧索引吗？这张表有 **8000 万行**。',
      context: '磁盘快满了，删索引前想确认一下。',
      ...over,
    } as WorkerInquirySignalPayload),
  )!;

const timeoutItem = (): DisplayItem =>
  signalToDisplayItem(
    signal('inquiry_timeout', {
      inquiryId: 'inq-7xvt',
      workerId: 'w1',
      taskId: 'task-1',
      taskTitle: '清理日志库',
      workerType: 'claude-code',
      emoji: '🤖',
      question: '要删旧索引吗？这张表有 **8000 万行**。',
    } as InquiryTimeoutSignalPayload),
  )!;

const permissionItem = (over: Partial<PermissionRequestSignalPayload> = {}): DisplayItem =>
  signalToDisplayItem(
    signal('permission_request', {
      requestId: 'perm-a1b2',
      workerId: 'w1',
      taskId: 'task-1',
      taskTitle: '清理日志库',
      workerType: 'claude-code',
      emoji: '🤖',
      toolName: 'Bash',
      toolArgs: { command: 'rm -rf build' },
      description: 'Execute shell command: rm -rf build',
      ...over,
    } as PermissionRequestSignalPayload),
  )!;

const step = (sections: DisplayItem['sections']): DisplayItem => ({ id: 'a1', timestamp: 0, read: true, role: 'assistant', content: '', sections });

/** One tool call paired with its result (no result = still running). */
const call = (
  id: string,
  toolName: string,
  args: unknown,
  result?: { text: string; isError?: boolean },
): DisplaySection[] => [
  { kind: 'tool_call', id, toolName, text: JSON.stringify(args) },
  ...(result ? [{ kind: 'tool_result' as const, id, text: result.text, isError: result.isError }] : []),
];

const answered = (result: { text: string; isError?: boolean } = { text: 'Answer delivered' }): PairLookups =>
  buildPairLookups([questionItem(), step(call('t1', 'respond_inquiry', { inquiryId: 'inq-7xvt', answer: '先删 30 天前的' }, result))]);

const decided = (approved: boolean, result?: { text: string; isError?: boolean }): PairLookups =>
  buildPairLookups([permissionItem(), step(call('t1', 'respond_permission', { requestId: 'perm-a1b2', approved }, result))]);

describe('paired event model', () => {
  it('reads a respond_* call as far as it is well-formed', () => {
    expect(parsePermissionDecision(JSON.stringify({ requestId: 'perm-a1b2', approved: false, reason: '不在范围内' }))).toEqual({
      requestId: 'perm-a1b2',
      approved: false,
      reason: '不在范围内',
    });
    // A blank reason is no reason; anything malformed is simply absent.
    expect(parsePermissionDecision(JSON.stringify({ requestId: 'perm-a1b2', approved: true, reason: '  ' }))).toEqual({
      requestId: 'perm-a1b2',
      approved: true,
      reason: undefined,
    });
    expect(parsePermissionDecision('{"requestId": "perm-a1b2", "appro')).toEqual({ requestId: undefined, approved: undefined, reason: undefined });
    expect(parseWorkerAnswer('nope')).toEqual({ inquiryId: undefined, answer: undefined });
  });

  it('state: nothing yet is pending, a timeout is final, otherwise the response decides', () => {
    expect(requestState(undefined)).toBe('pending');
    expect(requestState(undefined, true)).toBe('expired');
    const ok: PairResponse = { status: 'completed', approved: true };
    expect(requestState(ok)).toBe('ok');
    expect(requestState(ok, true)).toBe('expired');
    expect(responseState({ status: 'loading' })).toBe('pending');
    expect(responseState({ status: 'completed', approved: false })).toBe('rejected');
    expect(responseState({ status: 'completed' })).toBe('ok');
    expect(responseState({ status: 'error' })).toBe('rejected');
  });

  it('buildPairLookups indexes both halves both ways; a retried response is the latest one that got through', () => {
    const pairs = buildPairLookups([
      questionItem(),
      permissionItem(),
      step(call('t1', 'list_tasks', {}, { text: '[]' })),
      step(call('t2', 'respond_inquiry', { inquiryId: 'inq-7xvt', answer: 'late' }, { text: '[ERROR] not found', isError: true })),
      // Arguments still streaming: no id to index under.
      step([{ kind: 'tool_call', id: 't3', toolName: 'respond_inquiry', text: '{"inquiryId": "inq-9' }]),
      step(call('t4', 'respond_permission', { requestId: 'perm-a1b2', approved: false, reason: 'no' }, { text: 'Permission denied' })),
      // The controller retried: the retry got through, a duplicate afterwards bounced.
      step(call('t5', 'respond_inquiry', { inquiryId: 'inq-7xvt', answer: 'retry' }, { text: 'Answer delivered' })),
      step(call('t6', 'respond_inquiry', { inquiryId: 'inq-7xvt', answer: 'retry' }, { text: '[ERROR] already resolved', isError: true })),
      step(call('t7', 'respond_permission', { requestId: 'perm-a1b2', approved: false }, { text: '[ERROR] already responded', isError: true })),
      timeoutItem(),
    ]);
    expect(pairs.inquiries.get('inq-7xvt')).toMatchObject({
      question: '要删旧索引吗？这张表有 **8000 万行**。',
      context: '磁盘快满了，删索引前想确认一下。',
      taskTitle: '清理日志库',
      emoji: '🤖',
    });
    expect(pairs.permissions.get('perm-a1b2')).toMatchObject({ toolName: 'Bash', description: 'Execute shell command: rm -rf build' });
    expect(pairs.answers.size).toBe(1);
    expect(pairs.answers.get('inq-7xvt')).toEqual({ status: 'completed', answer: 'retry', resultText: 'Answer delivered' });
    expect(pairs.decisions.get('perm-a1b2')).toEqual({ status: 'completed', approved: false, reason: 'no', resultText: 'Permission denied' });
    expect([...pairs.timedOut]).toEqual(['inq-7xvt']);
  });

  it('formatToolCall keeps short args on one line and expands long ones', () => {
    expect(formatToolCall('Bash', { command: 'rm -rf build' })).toBe('Bash {"command":"rm -rf build"}');
    const long = formatToolCall('Write', { file_path: '/a/b/c.ts', content: 'x'.repeat(80) });
    expect(long).toContain('\n');
    expect(formatToolCall('Tool', undefined)).toBe('Tool {}');
  });
});

describe('worker question rows (signal side)', () => {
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

  it('collapsed: a tool-line style header — capsule, then「task · question」— waiting in sky', () => {
    act(() => {
      root.render(<SignalRow item={questionItem()} />);
    });
    const head = byTestId('worker-question', container);
    expect(head.className).toContain('h-6');
    // The line's own text is neutral grey; the state colour lives on the icon only.
    expect(head.className).toContain('text-muted-foreground');
    expect(head.getAttribute('data-state')).toBe('closed');
    expect(head.textContent).toContain('🤖');
    expect(head.textContent).toContain('提问');
    expect(head.textContent).toContain('清理日志库');
    // Markdown markers are dropped on a one-line header.
    expect(head.textContent).toContain('要删旧索引吗？这张表有 8000 万行。');
    expect(head.textContent).not.toContain('**');
    expect(head.querySelectorAll('svg')).toHaveLength(2); // 语义图标 + 折叠箭头，没有状态图标
    expect(leadTone(head)).toBe('text-sky');
    expect(capsule(head)).toBe('clear');
    expect(container.querySelector('.wayang-signal-row')).toBeNull();
  });

  it('expanded: the question in full; context is folded until asked for; a footer names task, worker and handle', () => {
    act(() => {
      root.render(<SignalRow item={questionItem()} />);
    });
    click(byTestId('worker-question', container));
    expect(byTestId('worker-question', container).getAttribute('data-state')).toBe('open');
    expect(byTestId('worker-question-text', container).textContent).toBe('要删旧索引吗？这张表有 8000 万行。');
    const toggle = byTestId('worker-question-context-toggle', container);
    expect(toggle.getAttribute('data-state')).toBe('closed');
    click(toggle);
    expect(toggle.getAttribute('data-state')).toBe('open');
    expect(byTestId('worker-question-context-text', container).textContent).toBe('磁盘快满了，删索引前想确认一下。');
    expect(byTestId('paired-event-task', container).textContent).toBe('清理日志库 · claude-code · #7xvt');
    // The answer lives on its own row — the question card does not repeat it.
    expect(container.textContent).not.toContain('先删 30 天前的');
  });

  it('the header turns green once the controller answered', () => {
    act(() => {
      root.render(<SignalRow item={questionItem()} pairs={answered()} />);
    });
    const head = byTestId('worker-question', container);
    expect(leadTone(head)).toBe('text-success');
    expect(capsule(head)).toBe('clear');
  });

  it('a timed-out question greys out; the timeout signal is its own row that says so up front', () => {
    const items = [questionItem(), timeoutItem()];
    const pairs = buildPairLookups(items);
    act(() => {
      root.render(
        <>
          <SignalRow item={items[0]} pairs={pairs} />
          <SignalRow item={items[1]} pairs={pairs} />
        </>,
      );
    });
    expect(items[1].subtype).toBe(ESignalSubtype.InquiryTimeout);
    const question = byTestId('worker-question', container);
    expect(leadTone(question)).toBe('muted');
    expect(capsule(question)).toBe('clear');
    const notice = byTestId('inquiry-timeout', container);
    expect(notice.textContent).toContain('提问超时，worker 已自行继续');
    expect(leadTone(notice)).toBe('muted');
    expect(byTestId('inquiry-timeout-question', container).textContent).toBe('要删旧索引吗？这张表有 8000 万行。');
    // The context lives on the question signal; the timeout row finds it through the index.
    click(byTestId('inquiry-timeout-context-toggle', container));
    expect(byTestId('inquiry-timeout-context-text', container).textContent).toContain('磁盘快满了');
  });

  it('a late answer that bounced does not turn a timed-out question red', () => {
    const pairs = buildPairLookups([
      questionItem(),
      timeoutItem(),
      step(call('t1', 'respond_inquiry', { inquiryId: 'inq-7xvt', answer: 'late' }, { text: '[ERROR] not found', isError: true })),
    ]);
    act(() => {
      root.render(<SignalRow item={questionItem()} pairs={pairs} />);
    });
    expect(leadTone(byTestId('worker-question', container))).toBe('muted');
  });
});

describe('permission request rows (signal side)', () => {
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

  it('collapsed: shield icon, 「权限申请」 capsule, then「task · description」; expanded: the description, the call folded, the footer', () => {
    act(() => {
      root.render(<SignalRow item={permissionItem()} />);
    });
    const head = byTestId('permission-request', container);
    expect(head.textContent).toContain('🤖');
    expect(head.textContent).toContain('权限申请');
    expect(head.textContent).toContain('清理日志库 · Execute shell command: rm -rf build');
    expect(leadTone(head)).toBe('text-sky');
    click(head);
    expect(byTestId('permission-request-description', container).textContent).toBe('Execute shell command: rm -rf build');
    const toggle = byTestId('permission-request-call-toggle', container);
    expect(toggle.getAttribute('data-state')).toBe('closed');
    click(toggle);
    expect(toggle.getAttribute('data-state')).toBe('open');
    expect(byTestId('permission-request-call-args', container).textContent).toBe('Bash {"command":"rm -rf build"}');
    expect(byTestId('paired-event-task', container).textContent).toBe('清理日志库 · claude-code · #a1b2');
  });

  it('green once approved, red once denied (icon only) — the decision itself stays on its own row', () => {
    act(() => {
      root.render(<SignalRow item={permissionItem()} pairs={decided(true, { text: 'Permission granted' })} />);
    });
    expect(leadTone(byTestId('permission-request', container))).toBe('text-success');
    act(() => {
      root.render(<SignalRow item={permissionItem()} pairs={decided(false, { text: 'Permission denied' })} />);
    });
    const head = byTestId('permission-request', container);
    expect(leadTone(head)).toBe('text-destructive');
    // Only the icon takes the state colour — the text on the line stays neutral.
    expect(head.className).not.toContain('text-destructive');
    expect(container.textContent).not.toContain('Permission denied');
  });

  it('a permission_request entry without structured data (old sessions) keeps the generic row', () => {
    const legacy: DisplayItem = { id: 's1', timestamp: 0, read: true, role: 'signal', subtype: ESignalSubtype.PermissionRequest, content: 'run it', taskTitle: 'T1' };
    act(() => {
      root.render(<SignalRow item={legacy} />);
    });
    expect(container.querySelector('.wayang-signal-row')).not.toBeNull();
    expect(queryByTestId('permission-request', container)).toBeNull();
  });

  it('other signals keep the generic compact row: a small type tag, no status dot in front', () => {
    const item: DisplayItem = { id: 's1', timestamp: 0, read: true, role: 'signal', subtype: ESignalSubtype.WorkerCompleted, content: 'done', taskTitle: 'T1', emoji: '🤖' };
    act(() => {
      root.render(<SignalRow item={item} />);
    });
    const row = container.querySelector<HTMLElement>('.wayang-signal-row')!;
    expect(row).not.toBeNull();
    expect(container.querySelector('.wayang-paired-event')).toBeNull();
    expect(row.querySelector('.rounded-full')).toBeNull();
    expect(row.textContent).toContain('完成');
    const tag = row.querySelector('[data-slot="badge"]')!;
    expect(tag.className).toContain('h-4');
    expect(tag.className).toContain('text-[11px]');
    expect(tag.className).toContain('bg-success/10');
  });
});

describe('controller response rows (assistant side)', () => {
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

  it('respond_inquiry and respond_permission get paired rows; unregistered tools stay generic — even with unreadable arguments', () => {
    act(() => {
      root.render(
        <AssistantRow
          item={step([
            ...call('t1', 'some_other_tool', {}, { text: '[]' }),
            ...call('t2', 'respond_inquiry', { inquiryId: 'inq-7xvt', answer: 'ok' }, { text: 'delivered' }),
            ...call('t3', 'respond_permission', { requestId: 'perm-a1b2', approved: true }, { text: 'granted' }),
            ...call('t4', 'respond_permission', 'not json yet'),
          ])}
        />,
      );
    });
    expect(document.querySelectorAll('.wayang-toolcall-item')).toHaveLength(1);
    expect(allByTestId('worker-answer', container)).toHaveLength(1);
    const decisions = allByTestId('permission-decision', container);
    expect(decisions).toHaveLength(2);
    // Arguments still streaming: no decision to show yet, so the capsule stays neutral and says only what it is.
    expect(decisions[1].textContent).not.toContain('批准');
    expect(leadTone(decisions[1])).toBe('text-sky');
  });

  it('reply: capsule「回复 🤖 提问」, the answer as the summary; the card shows the answer itself and a way back to the question', () => {
    const pairs = answered();
    act(() => {
      root.render(<AssistantRow item={step(call('t1', 'respond_inquiry', { inquiryId: 'inq-7xvt', answer: '先删 **30 天**前的' }, { text: 'delivered' }))} pairs={pairs} />);
    });
    const head = byTestId('worker-answer', container);
    expect(head.textContent).toBe('回复🤖提问先删 30 天前的');
    expect(head.getAttribute('data-state')).toBe('closed');
    expect(leadTone(head)).toBe('text-success');
    expect(capsule(head)).toBe('clear');
    click(head);
    expect(byTestId('worker-answer-reply', container).textContent).toBe('先删 30 天前的');
    expect(byTestId('worker-answer-jump', container).textContent).toBe('查看提问');
    expect(byTestId('paired-event-task', container).textContent).toBe('清理日志库 · claude-code · #7xvt');
    // The question lives on its own row: nothing here repeats it.
    expect(container.textContent).not.toContain('要删旧索引吗');
  });

  it('reply that did not get through: red icon, the error shown in the card', () => {
    act(() => {
      root.render(
        <AssistantRow
          item={step(call('t1', 'respond_inquiry', { inquiryId: 'gone', answer: 'x' }, { text: '[ERROR] Inquiry gone not found', isError: true }))}
        />,
      );
    });
    const head = byTestId('worker-answer', container);
    expect(leadTone(head)).toBe('text-destructive');
    // Only the icon takes the state colour — the text on the line stays neutral.
    expect(head.className).not.toContain('text-destructive');
    click(head);
    expect(byTestId('worker-answer-error', container).textContent).toBe('[ERROR] Inquiry gone not found');
    // No request found for that id: the card holds the answer, the error and the way back — no task line.
    expect(byTestId('worker-answer-reply', container).textContent).toBe('x');
    expect(queryByTestId('paired-event-task', container)).toBeNull();
  });

  it('approved: shield-check, green, capsule「批准 🤖 权限申请」, the request as the summary; the card holds the decision and a way back', () => {
    const pairs = decided(true, { text: 'Permission granted for request perm-a1b2.' });
    act(() => {
      root.render(<AssistantRow item={step(call('t1', 'respond_permission', { requestId: 'perm-a1b2', approved: true }, { text: 'Permission granted for request perm-a1b2.' }))} pairs={pairs} />);
    });
    const head = byTestId('permission-decision', container);
    expect(head.textContent).toBe('批准🤖权限申请Execute shell command: rm -rf build');
    expect(leadTone(head)).toBe('text-success');
    expect(capsule(head)).toBe('clear');
    click(head);
    expect(byTestId('permission-decision-text', container).textContent).toBe('已批准');
    expect(byTestId('permission-decision-jump', container).textContent).toBe('查看申请');
    // The request lives on its own row; a granted note says nothing the green line has not said.
    expect(container.textContent).not.toContain('Permission granted');
    expect(byTestId('paired-event-task', container).textContent).toBe('清理日志库 · claude-code · #a1b2');
  });

  it('denied: shield-x, red, capsule「拒绝」, the reason as the summary and spelled out in the card', () => {
    const pairs = decided(false, { text: 'Permission denied for request perm-a1b2: 不在范围内.' });
    act(() => {
      root.render(
        <AssistantRow
          item={step(call('t1', 'respond_permission', { requestId: 'perm-a1b2', approved: false, reason: '不在范围内' }, { text: 'Permission denied for request perm-a1b2: 不在范围内.' }))}
          pairs={pairs}
        />,
      );
    });
    const head = byTestId('permission-decision', container);
    expect(head.textContent).toBe('拒绝🤖权限申请不在范围内');
    expect(leadTone(head)).toBe('text-destructive');
    expect(capsule(head)).toBe('clear');
    click(head);
    expect(byTestId('permission-decision-text', container).textContent).toBe('已拒绝 · 不在范围内');
  });

  it('the jump anchor flashes the request row, and scrolls only when that row is out of view', () => {
    const scroller = { top: 100, bottom: 900 } as DOMRect;
    expect(inView({ top: 200, bottom: 224 } as DOMRect, scroller)).toBe(true);
    // Tucked under the header's fade at the top, under the floating composer at the bottom.
    expect(inView({ top: 120, bottom: 144 } as DOMRect, scroller)).toBe(false);
    expect(inView({ top: 870, bottom: 894 } as DOMRect, scroller)).toBe(false);

    const originalComputed = globalThis.getComputedStyle;
    const scrollIntoView = vi.fn();
    // happy-dom lays nothing out: the scroller and the row report the boxes we hand them.
    const scrollerEl = document.createElement('div');
    scrollerEl.getBoundingClientRect = () => scroller;
    // The rows move under it — and it has to be in the document: the jump looks the row up globally.
    document.body.appendChild(scrollerEl);
    scrollerEl.appendChild(container);
    // The component reads the global getComputedStyle: stub that, not window's own property.
    vi.stubGlobal(
      'getComputedStyle',
      (el: Element) => (el === scrollerEl ? { overflowY: 'auto' } : originalComputed(el)),
    );
    vi.useFakeTimers();
    try {
      const pairs = answered();
      act(() => {
        root.render(
          <>
            <SignalRow item={questionItem()} pairs={pairs} />
            <AssistantRow
              item={step(call('t1', 'respond_inquiry', { inquiryId: 'inq-7xvt', answer: '先删 30 天前的' }, { text: 'Answer delivered' }))}
              pairs={pairs}
            />
          </>,
        );
      });
      const target = byTestId('worker-question', container).closest<HTMLElement>('.wayang-paired-event')!;
      let rowBox = { top: 200, bottom: 224 };
      target.getBoundingClientRect = () => rowBox as DOMRect;
      target.scrollIntoView = scrollIntoView;
      expect(target.getAttribute('data-pair')).toBe('inquiry:inq-7xvt');
      click(byTestId('worker-answer', container));

      // Out of view: scroll it to the middle, then flash (the flash clears once it has played).
      rowBox = { top: 0, bottom: 24 };
      click(byTestId('worker-answer-jump', container));
      expect(scrollIntoView).toHaveBeenCalledTimes(1);
      expect(scrollIntoView.mock.calls[0][0]).toMatchObject({ block: 'center' });
      expect(target.hasAttribute('data-flash')).toBe(true);
      act(() => {
        vi.advanceTimersByTime(1400);
      });
      expect(target.hasAttribute('data-flash')).toBe(false);

      // Already in view: flash only.
      rowBox = { top: 200, bottom: 224 };
      click(byTestId('worker-answer-jump', container));
      expect(scrollIntoView).toHaveBeenCalledTimes(1);
      expect(target.hasAttribute('data-flash')).toBe(true);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
      scrollerEl.remove();
    }
  });

  it('the request row sits in a collapsed signal group: the jump opens it first, then scrolls and flashes', async () => {
    const originalComputed = globalThis.getComputedStyle;
    const scrollIntoView = vi.fn();
    const scrollerEl = document.createElement('div');
    scrollerEl.getBoundingClientRect = () => ({ top: 100, bottom: 900 }) as DOMRect;
    document.body.appendChild(scrollerEl);
    scrollerEl.appendChild(container);
    vi.stubGlobal(
      'getComputedStyle',
      (el: Element) => (el === scrollerEl ? { overflowY: 'auto' } : originalComputed(el)),
    );
    vi.useFakeTimers();
    try {
      const pairs = answered();
      /** The request row lives in a collapsed group; whoever owns the group opens it on request. */
      function Timeline() {
        const [open, setOpen] = useState(false);
        return (
          <>
            <SignalGroup id="q" items={[questionItem()]} open={open} onOpenChange={(_id, next) => setOpen(next)}>
              <SignalRow item={questionItem()} pairs={pairs} />
            </SignalGroup>
            <AssistantRow
              item={step(call('t1', 'respond_inquiry', { inquiryId: 'inq-7xvt', answer: '先删 30 天前的' }, { text: 'Answer delivered' }))}
              pairs={pairs}
            />
          </>
        );
      }
      act(() => {
        root.render(<Timeline />);
      });
      const target = byTestId('worker-question', container).closest<HTMLElement>('.wayang-paired-event') as HTMLElement;
      const group = target.closest<HTMLElement>('.wayang-signal-group') as HTMLElement;
      expect(group.getAttribute('data-state')).toBe('closed');
      // Out of view once it is on screen.
      target.getBoundingClientRect = () => ({ top: 0, bottom: 24 }) as DOMRect;
      target.scrollIntoView = scrollIntoView;

      click(byTestId('worker-answer-jump', container));
      // Asked to open right away; the scroll waits for the expand animation.
      expect(group.getAttribute('data-state')).toBe('open');
      expect(scrollIntoView).not.toHaveBeenCalled();

      await act(async () => {
        vi.advanceTimersByTime(360);
      });
      expect(scrollIntoView).toHaveBeenCalledTimes(1);
      expect(scrollIntoView.mock.calls[0][0]).toMatchObject({ block: 'center' });
      expect(target.hasAttribute('data-flash')).toBe(true);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
      scrollerEl.remove();
    }
  });

  it('the jump anchor reports the intent to stop following before it locates the row — the same intent as scrolling up', () => {
    const originalComputed = globalThis.getComputedStyle;
    const scrollIntoView = vi.fn();
    const stopFollowing = vi.fn();
    const scrollerEl = document.createElement('div');
    scrollerEl.getBoundingClientRect = () => ({ top: 100, bottom: 900 }) as DOMRect;
    document.body.appendChild(scrollerEl);
    scrollerEl.appendChild(container);
    vi.stubGlobal(
      'getComputedStyle',
      (el: Element) => (el === scrollerEl ? { overflowY: 'auto' } : originalComputed(el)),
    );
    vi.useFakeTimers();
    try {
      const pairs = answered();
      act(() => {
        root.render(
          <StopFollowingProvider value={stopFollowing}>
            <SignalRow item={questionItem()} pairs={pairs} />
            <AssistantRow
              item={step(call('t1', 'respond_inquiry', { inquiryId: 'inq-7xvt', answer: '先删 30 天前的' }, { text: 'Answer delivered' }))}
              pairs={pairs}
            />
          </StopFollowingProvider>,
        );
      });
      const target = byTestId('worker-question', container).closest<HTMLElement>('.wayang-paired-event')!;
      target.getBoundingClientRect = () => ({ top: 0, bottom: 24 }) as DOMRect;
      target.scrollIntoView = scrollIntoView;
      click(byTestId('worker-answer', container));
      click(byTestId('worker-answer-jump', container));
      // Out of view: the row is scrolled to — but the chat area heard the intent first, so the
      // streamed chunk right behind the jump does not drag the list back down.
      expect(scrollIntoView).toHaveBeenCalledTimes(1);
      expect(stopFollowing).toHaveBeenCalledTimes(1);
      expect(stopFollowing.mock.invocationCallOrder[0]).toBeLessThan(scrollIntoView.mock.invocationCallOrder[0]);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
      scrollerEl.remove();
    }
  });

  it('the jump anchor is a no-op once its request row is gone (compacted context): following stays on, nothing scrolls', () => {
    // happy-dom's Element#scrollIntoView is a no-op, so spy on the prototype: any element scrolling would count.
    const scrollIntoView = vi.spyOn(Element.prototype, 'scrollIntoView');
    const stopFollowing = vi.fn();
    try {
      // The response outlived the question it answers: no rendered row carries the data-pair anchor any more.
      act(() => {
        root.render(
          <StopFollowingProvider value={stopFollowing}>
            <AssistantRow
              item={step(call('t1', 'respond_inquiry', { inquiryId: 'inq-7xvt', answer: '先删 30 天前的' }, { text: 'Answer delivered' }))}
              pairs={answered()}
            />
          </StopFollowingProvider>,
        );
      });
      expect(document.querySelector('[data-pair]')).toBeNull();
      click(byTestId('worker-answer', container));
      click(byTestId('worker-answer-jump', container));
      // Neither half of the jump fires — the same guard as the turn-nav dots: the lock stays open
      // (no back-to-bottom button lights up) and the list does not move.
      expect(stopFollowing).not.toHaveBeenCalled();
      expect(scrollIntoView).not.toHaveBeenCalled();
    } finally {
      scrollIntoView.mockRestore();
    }
  });

  it('a decision that arrived too late: red icon and the expiry error in the card', () => {
    act(() => {
      root.render(
        <AssistantRow
          item={step(call('t1', 'respond_permission', { requestId: 'perm-a1b2', approved: true }, { text: '[ERROR] Permission request perm-a1b2 expired', isError: true }))}
        />,
      );
    });
    const head = byTestId('permission-decision', container);
    expect(head.textContent).toContain('批准');
    expect(leadTone(head)).toBe('text-destructive');
    click(head);
    expect(byTestId('permission-decision-error', container).textContent).toBe('[ERROR] Permission request perm-a1b2 expired');
  });
});
