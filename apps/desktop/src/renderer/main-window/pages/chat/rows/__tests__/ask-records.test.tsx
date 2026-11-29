// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { ESignalSubtype, type WorkerInquirySignalPayload, type InquiryTimeoutSignalPayload, type ControllerSignal } from '@wayang-ai/protocol/types';
import type { DisplayItem } from '@/renderer/shared/lib/display';
import { signalToDisplayItem } from '@/renderer/shared/lib/display';
import { byTestId, allByTestId, queryByTestId } from '@/renderer/shared/lib/__tests__/anchors';

/**
 * 时间线里的问与答：
 * - controller 问用户（ask_user_question，以及老会话里的 inquire）→ 一张「问 → 答」卡；
 * - controller 回答 worker（respond_inquiry）→「已答复」行，展开能对上原问题；
 * - worker 提问 / 提问超时 → 各自的行，问题全文可见；
 * - 其它工具 / 信号照旧是通用行。
 * Collapse 的内容常驻 DOM（靠高度裁切），所以展开后的内容用 data-state 无关的方式断言。
 */

vi.mock('@/renderer/shared/components/ui/badge', () => ({
  Badge: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
}));

import { AssistantRow } from '@/renderer/main-window/pages/chat/rows/assistant-row';
import { SignalRow } from '@/renderer/main-window/pages/chat/rows/signal-row';
import { AskRecordItem, WorkerAnswerItem, parseAskRecord, parseWorkerAnswer, type WorkerInquiryRef } from '@/renderer/main-window/pages/chat/rows/ask-records';
import type { PairedTool } from '@/renderer/main-window/pages/chat/rows/paired-tool';

const click = (el: Element): void => {
  act(() => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  });
};

const askArgs = (questions: Array<{ message: string; type: string; options?: string[] }>): string =>
  JSON.stringify({ questions });

describe('parseAskRecord', () => {
  it('reads the current shape: a list of questions paired with the JSON result', () => {
    const args = askArgs([
      { message: '迁移方式？', type: 'select', options: ['全量', '灰度'] },
      { message: '停写？', type: 'confirm' },
      { message: '备注', type: 'text' },
    ]);
    const result = JSON.stringify([
      { question: '迁移方式？', answer: '[Other] 按机房' },
      { question: '停写？', answer: 'Yes' },
      { question: '备注', answer: '[SKIPPED]' },
    ]);
    expect(parseAskRecord(args, result)).toEqual({
      pending: false,
      pairs: [
        // The Other prefix is bookkeeping — the answer shows what the user typed.
        { question: '迁移方式？', answer: '按机房', skipped: false },
        { question: '停写？', answer: 'Yes', skipped: false },
        { question: '备注', answer: '', skipped: true },
      ],
    });
  });

  it('reads the legacy single-question shape old sessions carry (tool: inquire)', () => {
    expect(parseAskRecord(JSON.stringify({ message: '继续？', type: 'confirm' }), 'Yes')).toEqual({
      pending: false,
      pairs: [{ question: '继续？', answer: 'Yes', skipped: false }],
    });
    expect(parseAskRecord(JSON.stringify({ message: '继续？', type: 'confirm' }), '[SKIPPED]')?.pairs[0].skipped).toBe(true);
  });

  it('a call without its result yet is pending; arguments that are not a question are null', () => {
    expect(parseAskRecord(askArgs([{ message: 'Q', type: 'text' }]))).toMatchObject({ pending: true });
    expect(parseAskRecord('not json', 'Yes')).toBeNull();
    expect(parseAskRecord(JSON.stringify({ command: 'ls' }), '')).toBeNull();
  });

  it('markdown markers are dropped for the compact card; identifiers keep their underscores', () => {
    const record = parseAskRecord(
      askArgs([{ message: '迁移方式？表很大（约 **8000 万行**），见 [文档](https://example.com)', type: 'select' }]),
      JSON.stringify([{ question: '迁移方式？', answer: '[Other] 用 `pnpm run dev`，ask_user_question 不变' }]),
    );
    expect(record?.pairs[0]).toEqual({
      question: '迁移方式？表很大（约 8000 万行），见 文档',
      answer: '用 pnpm run dev，ask_user_question 不变',
      skipped: false,
    });
    expect(parseAskRecord(askArgs([{ message: '## 标题\n- 第一项', type: 'text' }]))?.pairs[0].question).toBe('标题\n- 第一项');
  });
});

describe('AskRecordItem', () => {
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
    toolName: 'ask_user_question',
    status: 'completed',
    ...overrides,
  });

  it('lists every question with its answer and counts answered / skipped', () => {
    act(() => {
      root.render(
        <AskRecordItem
          tool={tool({
            callArgs: askArgs([{ message: '迁移方式？', type: 'select' }, { message: '停写？', type: 'confirm' }]),
            resultText: JSON.stringify([
              { question: '迁移方式？', answer: '灰度' },
              { question: '停写？', answer: '[SKIPPED]' },
            ]),
          })}
        />,
      );
    });
    expect(byTestId('ask-record-status', container).textContent).toBe('1 题已回答，1 题跳过');
    const rows = allByTestId('ask-record-row', container);
    expect(rows[0].textContent).toBe('问迁移方式？答灰度');
    expect(rows[1].textContent).toBe('问停写？答已跳过');
    expect(byTestId('ask-record-skipped', container).textContent).toBe('已跳过');
  });

  it('is collapsed to its header line by default and toggles on click', () => {
    act(() => {
      root.render(
        <AskRecordItem
          tool={tool({ callArgs: askArgs([{ message: '迁移方式？', type: 'select' }]), resultText: JSON.stringify([{ question: '迁移方式？', answer: '灰度' }]) })}
        />,
      );
    });
    const head = byTestId('ask-record', container);
    // Header only: the Q/A rows live in the collapsible body, not in the button.
    expect(head.textContent).toBe('向用户提问1 题已回答');
    expect(head.getAttribute('data-state')).toBe('closed');
    expect(head.getAttribute('aria-expanded')).toBe('false');
    click(head);
    expect(head.getAttribute('data-state')).toBe('open');
    expect(head.getAttribute('aria-expanded')).toBe('true');
    click(head);
    expect(head.getAttribute('data-state')).toBe('closed');
  });

  it('while the user is still answering it says so instead of showing empty answers', () => {
    act(() => {
      root.render(<AskRecordItem tool={tool({ status: 'loading', callArgs: askArgs([{ message: '迁移方式？', type: 'select' }]) })} />);
    });
    expect(byTestId('ask-record-status', container).textContent).toBe('等待回答…');
    expect(byTestId('ask-record-row', container).textContent).toBe('问迁移方式？');
  });
});

describe('WorkerAnswerItem', () => {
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

  const inquiry: WorkerInquiryRef = { inquiryId: 'inq-7xvt', question: '要删旧索引吗？', context: '磁盘快满了', taskTitle: '清理日志库', workerType: 'claude-code', emoji: '🤖' };

  it('collapsed: says it answered, names the worker and task, carries the question handle', () => {
    act(() => {
      root.render(
        <WorkerAnswerItem
          inquiry={inquiry}
          tool={{ id: 'c1', toolName: 'respond_inquiry', status: 'completed', callArgs: JSON.stringify({ inquiryId: 'inq-7xvt', answer: '删 7 天前的' }), resultText: 'Answer delivered' }}
        />,
      );
    });
    const head = byTestId('worker-answer', container);
    expect(head.textContent).toContain('已答复 worker 提问');
    expect(head.textContent).toContain('清理日志库');
    expect(head.textContent).toContain('#7xvt');
  });

  it('expanded: the worker’s question, its context, and the answer given', () => {
    act(() => {
      root.render(
        <WorkerAnswerItem
          inquiry={inquiry}
          tool={{ id: 'c1', toolName: 'respond_inquiry', status: 'completed', callArgs: JSON.stringify({ inquiryId: 'inq-7xvt', answer: '删 7 天前的' }) }}
        />,
      );
    });
    click(byTestId('worker-answer', container));
    const text = container.textContent ?? '';
    expect(text).toContain('worker 的问题');
    expect(text).toContain('要删旧索引吗？');
    expect(text).toContain('磁盘快满了');
    expect(text).toContain('删 7 天前的');
  });

  it('a failed answer is marked as such and shows the error', () => {
    act(() => {
      root.render(
        <WorkerAnswerItem
          tool={{ id: 'c1', toolName: 'respond_inquiry', status: 'error', isError: true, callArgs: JSON.stringify({ inquiryId: 'gone', answer: 'x' }), resultText: '[ERROR] Inquiry gone not found' }}
        />,
      );
    });
    expect(byTestId('worker-answer', container).textContent).toContain('答复 worker 提问失败');
    click(byTestId('worker-answer', container));
    expect(container.textContent).toContain('[ERROR] Inquiry gone not found');
  });
});

describe('assistant rows route questions and answers to their own rows', () => {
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

  it('ask_user_question and respond_inquiry get dedicated rows; other tools stay generic', () => {
    act(() => {
      root.render(
        <AssistantRow
          item={item([
            { kind: 'tool_call', id: 't1', toolName: 'list_tasks', text: '{}' },
            { kind: 'tool_call', id: 't2', toolName: 'ask_user_question', text: askArgs([{ message: '迁移方式？', type: 'select' }]) },
            { kind: 'tool_result', id: 't2', text: JSON.stringify([{ question: '迁移方式？', answer: '灰度' }]) },
            { kind: 'tool_call', id: 't3', toolName: 'respond_inquiry', text: JSON.stringify({ inquiryId: 'inq-7xvt', answer: '删 7 天前的' }) },
          ])}
          inquiryLookups={new Map([['inq-7xvt', { inquiryId: 'inq-7xvt', question: '要删旧索引吗？', taskTitle: '清理日志库' }]])}
        />,
      );
    });
    expect(document.querySelectorAll('.wayang-toolcall-item')).toHaveLength(1);
    expect(byTestId('ask-record-status', container).textContent).toBe('1 题已回答');
    expect(byTestId('ask-record-row', container).textContent).toBe('问迁移方式？答灰度');
    expect(byTestId('worker-answer', container).textContent).toContain('清理日志库');
  });

  it('a legacy inquire call (old sessions) renders the same card', () => {
    act(() => {
      root.render(
        <AssistantRow
          item={item([
            { kind: 'tool_call', id: 't1', toolName: 'inquire', text: JSON.stringify({ message: '继续？', type: 'confirm' }) },
            { kind: 'tool_result', id: 't1', text: 'Yes' },
          ])}
        />,
      );
    });
    expect(byTestId('ask-record-row', container).textContent).toBe('问继续？答Yes');
  });

  it('the step’s own text comes before its tools — a lead-in is never shown after the ask card', () => {
    act(() => {
      root.render(
        <AssistantRow
          item={item([
            { kind: 'content', id: 'content', text: '接下来会弹出一次 3 连问，请配合作答。' },
            { kind: 'tool_call', id: 't1', toolName: 'ask_user_question', text: askArgs([{ message: '继续？', type: 'confirm' }]) },
            { kind: 'tool_call', id: 't2', toolName: 'list_tasks', text: '{}' },
          ])}
        />,
      );
    });
    const body = container.querySelector('.x-markdown-tiny')!;
    const card = byTestId('ask-record', container);
    const toolLine = document.querySelector('.wayang-toolcall-item')!;
    // Node.DOCUMENT_POSITION_FOLLOWING (4): the card is after the text in document order.
    expect(body.compareDocumentPosition(card) & 4).toBe(4);
    expect(card.compareDocumentPosition(toolLine) & 4).toBe(4);
  });

  it('an ask_user_question call whose arguments are not a question falls back to the generic tool line', () => {
    act(() => {
      root.render(<AssistantRow item={item([{ kind: 'tool_call', id: 't1', toolName: 'ask_user_question', text: 'garbage' }])} />);
    });
    expect(queryByTestId('ask-record', container)).toBeNull();
    expect(document.querySelectorAll('.wayang-toolcall-item')).toHaveLength(1);
  });
});

describe('signal rows for worker questions', () => {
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

  const signal = (type: string, payload: unknown): ControllerSignal =>
    ({ type, payload, source: 'worker', status: 'unread', timestamp: 0, id: `sig-${type}` }) as unknown as ControllerSignal;

  it('a worker question is shown in full with its task, worker and handle; context is one click away', () => {
    const item = signalToDisplayItem(
      signal('worker_inquiry', {
        inquiryId: 'inq-7xvt',
        workerId: 'w1',
        taskId: 'task-1',
        taskTitle: '清理日志库',
        workerType: 'claude-code',
        emoji: '🤖',
        question: '要删旧索引吗？这张表有 8000 万行。',
        context: '磁盘快满了，删索引前想确认一下。',
      } as WorkerInquirySignalPayload),
    )!;
    expect(item.inquiryMeta?.inquiryId).toBe('inq-7xvt');
    act(() => {
      root.render(<SignalRow item={item} />);
    });
    const row = byTestId('worker-question', container);
    expect(row.className).not.toContain('wayang-signal-row');
    expect(byTestId('worker-question-text', container).textContent).toBe('要删旧索引吗？这张表有 8000 万行。');
    expect(row.textContent).toContain('清理日志库');
    expect(row.textContent).toContain('claude-code');
    expect(row.textContent).toContain('#7xvt');
    expect(queryByTestId('worker-question-context', container)).toBeNull();
    click(byTestId('worker-question-context-toggle', container));
    expect(byTestId('worker-question-context', container).textContent).toContain('磁盘快满了');
  });

  it('a timed-out question names the worker, the task and the question that timed out', () => {
    const item = signalToDisplayItem(
      signal('inquiry_timeout', {
        inquiryId: 'inq-ab12',
        workerId: 'w1',
        taskId: 'task-2',
        taskTitle: '迁移数据库',
        workerType: 'puppet',
        emoji: '🧸',
        question: '要不要先停写？',
      } as InquiryTimeoutSignalPayload),
    )!;
    expect(item.subtype).toBe(ESignalSubtype.InquiryTimeout);
    expect(item.content).toBe('要不要先停写？');
    act(() => {
      root.render(<SignalRow item={item} />);
    });
    const row = byTestId('inquiry-timeout', container);
    expect(row.textContent).toContain('提问超时');
    expect(byTestId('inquiry-timeout-question', container).textContent).toBe('要不要先停写？');
    expect(row.textContent).toContain('worker 已自行继续');
  });

  it('other signals keep the generic compact row', () => {
    const item: DisplayItem = { id: 's1', timestamp: 0, read: true, role: 'signal', subtype: ESignalSubtype.WorkerCompleted, content: 'done', taskTitle: 'T1' };
    act(() => {
      root.render(<SignalRow item={item} />);
    });
    expect(document.querySelector('.wayang-signal-row')).not.toBeNull();
    expect(queryByTestId('worker-question', container)).toBeNull();
  });
});

describe('parseWorkerAnswer', () => {
  it('reads inquiryId / answer when well-formed and leaves them undefined otherwise', () => {
    expect(parseWorkerAnswer(JSON.stringify({ inquiryId: 'a1', answer: 'go' }))).toEqual({ inquiryId: 'a1', answer: 'go' });
    expect(parseWorkerAnswer('nope')).toEqual({ inquiryId: undefined, answer: undefined });
    expect(parseWorkerAnswer(JSON.stringify({ inquiryId: 7 }))).toEqual({ inquiryId: undefined, answer: undefined });
  });
});
