// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import type { DisplayItem } from '@/renderer/shared/lib/display';
import { byTestId, allByTestId, queryByTestId } from '@/renderer/shared/lib/__tests__/anchors';

/**
 * controller 问用户（ask_user_question，以及老会话里的 inquire）在时间线上的记录：
 * 一张可折叠的「问 → 答」卡。worker ⇄ controller 的成对事件行见 paired-events.test。
 * Collapse 的内容常驻 DOM（靠高度裁切），所以展开后的内容用 data-state 无关的方式断言。
 */

vi.mock('@/renderer/shared/components/ui/badge', () => ({
  Badge: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
}));

import { AssistantRow } from '@/renderer/main-window/pages/chat/rows/assistant-row';
import { AskRecordItem, parseAskRecord } from '@/renderer/main-window/pages/chat/rows/ask-records';
import { EMPTY_PAIR_LOOKUPS } from '@/renderer/main-window/pages/chat/rows/paired-events-model';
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

  it('the header keeps the shared line form: the chevron follows the text, not pushed to the line end', () => {
    act(() => {
      root.render(
        <AskRecordItem
          tool={tool({ callArgs: askArgs([{ message: '迁移方式？', type: 'select' }]), resultText: JSON.stringify([{ question: '迁移方式？', answer: '灰度' }]) })}
        />,
      );
    });
    const head = byTestId('ask-record', container);
    // 图标 → 「向用户提问」→「n 题已回答」→ 箭头：箭头是行头的最后一个子元素、紧跟文字。
    const icons = [...head.querySelectorAll('svg')];
    expect(icons.map((icon) => icon.getAttribute('class'))).toEqual([expect.stringContaining('lucide-circle-check'), expect.stringContaining('lucide-chevron-right')]);
    expect(head.lastElementChild).toBe(icons[1]);
    expect(icons[1].getAttribute('class')).not.toContain('ml-auto');
    // 可截断的是状态文字，箭头不会被长状态挤掉。
    expect(byTestId('ask-record-status', container).className).toContain('min-w-0');
  });

  it('without a question to show there is no chevron', () => {
    act(() => {
      root.render(<AskRecordItem tool={tool({ callArgs: 'not json', resultText: '' })} />);
    });
    const head = byTestId('ask-record', container);
    // Only the status icon; nothing to fold, so the header does not turn.
    expect(head.querySelectorAll('svg')).toHaveLength(1);
    expect(head.getAttribute('aria-expanded')).toBe('false');
  });

  it('while the user is still answering it says so instead of showing empty answers', () => {
    act(() => {
      root.render(<AskRecordItem tool={tool({ status: 'loading', callArgs: askArgs([{ message: '迁移方式？', type: 'select' }]) })} />);
    });
    expect(byTestId('ask-record-status', container).textContent).toBe('等待回答…');
    expect(byTestId('ask-record-row', container).textContent).toBe('问迁移方式？');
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

  it('ask_user_question and respond_inquiry get dedicated rows; unregistered tools stay generic', () => {
    act(() => {
      root.render(
        <AssistantRow
          item={item([
            { kind: 'tool_call', id: 't1', toolName: 'some_other_tool', text: '{}' },
            { kind: 'tool_call', id: 't2', toolName: 'ask_user_question', text: askArgs([{ message: '迁移方式？', type: 'select' }]) },
            { kind: 'tool_result', id: 't2', text: JSON.stringify([{ question: '迁移方式？', answer: '灰度' }]) },
            { kind: 'tool_call', id: 't3', toolName: 'respond_inquiry', text: JSON.stringify({ inquiryId: 'inq-7xvt', answer: '先删 7 天前的' }) },
          ])}
          pairs={EMPTY_PAIR_LOOKUPS}
        />,
      );
    });
    expect(document.querySelectorAll('.wayang-toolcall-item')).toHaveLength(1);
    expect(byTestId('ask-record-status', container).textContent).toBe('1 题已回答');
    expect(byTestId('ask-record-row', container).textContent).toBe('问迁移方式？答灰度');
    expect(byTestId('worker-answer', container).textContent).toContain('先删 7 天前的');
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
            { kind: 'tool_call', id: 't2', toolName: 'some_other_tool', text: '{}' },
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
