// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { act, type ButtonHTMLAttributes, type TextareaHTMLAttributes } from 'react';
import {
  INQUIRE_OTHER_OPTION,
  INQUIRE_CUSTOM_ANSWER_PREFIX,
  INQUIRE_SKIPPED_ANSWER,
  type InquireQuestion,
  type PendingInquiry,
} from '@wayang-ai/protocol';
import { byTestId, allByTestId, queryByTestId } from '@/renderer/shared/lib/__tests__/anchors';

/**
 * ask_user_question 的回答面板：多题逐题显示、答案暂存本地答完最后一题才一次性按序送出
 * （送出前可「上一步」回改）、选项竖排、最后一项是「其他（自行输入）」且行内输入、default 灰底
 * 标出但不抢焦点、跳过与关闭、进度 n/m。
 *
 * UI shim 约定同向导测试：Button / IconButton / Textarea / Badge 是「能用」的
 * 原生替身（测试锚点照常透传；Button 的 variant 记到 data-variant 上，默认项另带 data-default）。
 * MarkdownContent 替身只回显源文本——这里钉的是「问题原文交给了 Markdown 渲染」。
 */

vi.mock('@/renderer/shared/components/ui/button', () => ({
  Button: ({ children, variant, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: string }) => (
    <button {...props} data-variant={variant}>{children}</button>
  ),
}));

vi.mock('@/renderer/shared/components/ui/icon-button', () => ({
  IconButton: ({ children, label, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) => (
    <button {...props} aria-label={label}>{children}</button>
  ),
}));

vi.mock('@/renderer/shared/components/ui/textarea', () => ({
  Textarea: (props: TextareaHTMLAttributes<HTMLTextAreaElement>) => <textarea {...props} />,
}));

vi.mock('@/renderer/shared/components/ui/badge', () => ({
  Badge: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
}));

vi.mock('@/renderer/main-window/pages/chat/markdown/markdown-content', () => ({
  MarkdownContent: ({ content }: { content: string }) => <div data-testid="md">{content}</div>,
}));

import { AskPanel } from '@/renderer/main-window/pages/chat/parts/ask-panel';

const select = (overrides?: Partial<InquireQuestion>): InquireQuestion => ({
  message: '用哪种方式？',
  type: 'select',
  options: ['一次性迁移', '灰度分批'],
  ...overrides,
});

const pending = (questions: InquireQuestion[], index = 0): PendingInquiry => ({ questions, index });

const click = (el: Element): void => {
  act(() => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  });
};
const keydown = (el: Element, key: string, extra: KeyboardEventInit = {}): void => {
  act(() => {
    el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...extra }));
  });
};
const type = (el: HTMLTextAreaElement, value: string): void => {
  act(() => {
    // Bypass React's value tracker so the controlled input sees the change.
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
    setter?.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
};

describe('AskPanel', () => {
  let root: Root;
  let container: HTMLElement;
  const answers: string[] = [];
  const onAnswer = (answer: string): void => {
    answers.push(answer);
  };

  const render = (p: PendingInquiry): void => {
    act(() => {
      root.render(<AskPanel pending={p} onAnswer={onAnswer} />);
    });
  };

  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    answers.length = 0;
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

  it('shows the question as markdown source, the progress, and select options stacked with Other last', () => {
    render(pending([select({ message: '用哪种方式？**含迁移**' }), { message: '继续？', type: 'confirm' }]));
    expect(byTestId('md', container).textContent).toBe('用哪种方式？**含迁移**');
    expect(byTestId('ask-progress', container).textContent).toBe('1/2');
    const options = allByTestId('ask-option', container);
    expect(options.map((option) => option.textContent)).toEqual(['一次性迁移', '灰度分批', INQUIRE_OTHER_OPTION]);
    // 跳过与关闭都在。
    expect(byTestId('ask-skip', container)).toBeTruthy();
    expect(byTestId('ask-close', container).getAttribute('aria-label')).toBeTruthy();
  });

  it('picking an option answers with the option text', () => {
    render(pending([select()]));
    click(allByTestId('ask-option', container)[1]);
    expect(answers).toEqual(['灰度分批']);
  });

  it('the option named by default is marked (grey background) — none is a filled primary button', () => {
    render(pending([select({ default: '灰度分批' })]));
    const options = allByTestId('ask-option', container);
    expect(options.map((option) => option.hasAttribute('data-default'))).toEqual([false, true, false]);
    // 实心主色在一竖排选项里太重：所有选项同一变体，默认项只靠灰底区分。
    expect(options.every((option) => option.getAttribute('data-variant') === 'outline')).toBe(true);
  });

  it('Other expands an inline input under its row while every option stays; 确认 (or Enter) sends the text with the Other prefix', () => {
    render(pending([select()]));
    click(allByTestId('ask-option', container)[2]);
    // 行内展开：选项列表不消失。
    expect(allByTestId('ask-option', container).map((option) => option.textContent)).toEqual(['一次性迁移', '灰度分批', INQUIRE_OTHER_OPTION]);
    const input = byTestId('ask-input', container) as HTMLTextAreaElement;
    // Empty input cannot be submitted.
    expect(byTestId('ask-other-submit', container).hasAttribute('disabled')).toBe(true);
    keydown(input, 'Enter');
    expect(answers).toEqual([]);

    type(input, '  svelte, actually  ');
    expect(byTestId('ask-other-submit', container).hasAttribute('disabled')).toBe(false);
    // Shift+Enter is a line break, not a submit.
    keydown(input, 'Enter', { shiftKey: true });
    expect(answers).toEqual([]);
    keydown(input, 'Enter');
    expect(answers).toEqual([`${INQUIRE_CUSTOM_ANSWER_PREFIX}svelte, actually`]);
  });

  it('clicking the Other row again collapses the inline input; picking a preset answers directly and drops the draft', () => {
    render(pending([select()]));
    click(allByTestId('ask-option', container)[2]);
    type(byTestId('ask-input', container) as HTMLTextAreaElement, 'draft text');
    click(allByTestId('ask-option', container)[2]);
    expect(queryByTestId('ask-input', container)).toBeNull();
    click(allByTestId('ask-option', container)[2]);
    type(byTestId('ask-input', container) as HTMLTextAreaElement, 'draft text');
    click(allByTestId('ask-option', container)[0]);
    expect(answers).toEqual(['一次性迁移']);
  });

  it('allowOther=false drops the Other row', () => {
    render(pending([select({ allowOther: false })]));
    expect(allByTestId('ask-option', container).map((option) => option.textContent)).toEqual(['一次性迁移', '灰度分批']);
  });

  it('confirm answers Yes / No (界面写「是 / 否」); default marks the one it names', () => {
    // 两道 confirm：答完即收起，单题连点两次只送第一条，所以 Yes / No 各在一题里验。
    render(pending([
      { message: '继续？', type: 'confirm', default: 'No' },
      { message: '再继续？', type: 'confirm', default: 'Yes' },
    ]));
    const [yes, no] = allByTestId('ask-option', container);
    expect([yes.textContent, no.textContent]).toEqual(['是', '否']);
    expect([yes.hasAttribute('data-default'), no.hasAttribute('data-default')]).toEqual([false, true]);
    click(no);
    // 第一题只暂存在本地，什么都不送。
    expect(answers).toEqual([]);
    const [yes2, no2] = allByTestId('ask-option', container);
    expect([yes2.hasAttribute('data-default'), no2.hasAttribute('data-default')]).toEqual([true, false]);
    click(yes2);
    expect(answers).toEqual(['No', 'Yes']);
  });

  it('a text question is prefilled with default and Enter submits it; an Enter while an IME is composing does not', () => {
    render(pending([{ message: '备注？', type: 'text', default: '先不动' }]));
    const input = byTestId('ask-input', container) as HTMLTextAreaElement;
    expect(input.value).toBe('先不动');
    keydown(input, 'Enter', { isComposing: true });
    expect(answers).toEqual([]);
    keydown(input, 'Enter');
    expect(answers).toEqual(['先不动']);
  });

  it('the skip button records [SKIPPED] for the question on screen and moves on', () => {
    render(pending([select(), { message: '继续？', type: 'confirm' }]));
    click(byTestId('ask-skip', container));
    expect(byTestId('ask-progress', container).textContent).toBe('2/2');
    // 只记在本地：还没到最后一题，什么都不送。
    expect(answers).toEqual([]);
    click(byTestId('ask-skip', container));
    expect(answers).toEqual([INQUIRE_SKIPPED_ANSWER, INQUIRE_SKIPPED_ANSWER]);
  });

  it('close sends [SKIPPED] for every question when none was answered locally — pending.index does not shorten the list', () => {
    render(pending([{ message: 'A', type: 'text' }, { message: 'B', type: 'text' }, { message: 'C', type: 'text' }, { message: 'D', type: 'text' }], 1));
    expect(byTestId('ask-progress', container).textContent).toBe('1/4');
    click(byTestId('ask-close', container));
    // core 一条都还没收到：四题都得补齐它才 settle。
    expect(answers).toEqual([INQUIRE_SKIPPED_ANSWER, INQUIRE_SKIPPED_ANSWER, INQUIRE_SKIPPED_ANSWER, INQUIRE_SKIPPED_ANSWER]);
  });

  it('close sends the answers already given, then [SKIPPED] for the rest', () => {
    render(pending([select({ allowOther: false }), { message: '继续？', type: 'confirm' }, { message: '备注？', type: 'text' }]));
    click(allByTestId('ask-option', container)[1]);
    click(byTestId('ask-close', container));
    expect(answers).toEqual(['灰度分批', INQUIRE_SKIPPED_ANSWER, INQUIRE_SKIPPED_ANSWER]);
  });

  it('answering moves to the next question locally — pending.index is never consulted again and nothing is sent yet', () => {
    render(pending([select({ allowOther: false }), { message: '第二题', type: 'text' }]));
    click(allByTestId('ask-option', container)[0]);
    expect(byTestId('ask-progress', container).textContent).toBe('2/2');
    expect(byTestId('md', container).textContent).toBe('第二题');
    expect((byTestId('ask-input', container) as HTMLTextAreaElement).value).toBe('');
    expect(answers).toEqual([]);
    expect(byTestId('ask-back', container)).toBeTruthy();
  });

  it('上一步 goes back to the earlier question (offered from the second one on) and re-answering overwrites the local answer', () => {
    render(pending([select({ allowOther: false, message: 'Q1' }), select({ allowOther: false, message: 'Q2' }), select({ allowOther: false, message: 'Q3' })]));
    expect(queryByTestId('ask-back', container)).toBeNull();
    click(allByTestId('ask-option', container)[0]);
    expect(byTestId('ask-back', container)).toBeTruthy();
    click(allByTestId('ask-option', container)[1]);
    expect(byTestId('ask-progress', container).textContent).toBe('3/3');
    click(byTestId('ask-back', container));
    expect(byTestId('ask-progress', container).textContent).toBe('2/3');
    expect(byTestId('md', container).textContent).toBe('Q2');
    click(byTestId('ask-back', container));
    expect(queryByTestId('ask-back', container)).toBeNull();
    expect(byTestId('md', container).textContent).toBe('Q1');
    click(allByTestId('ask-option', container)[1]);
    click(allByTestId('ask-option', container)[0]);
    expect(byTestId('md', container).textContent).toBe('Q3');
    // 中途回退从未触发送出。
    expect(answers).toEqual([]);
    click(allByTestId('ask-option', container)[1]);
    expect(answers).toEqual(['灰度分批', '一次性迁移', '灰度分批']);
  });

  it('nothing reaches onAnswer until the last question; then every answer goes out at once, in question order', () => {
    render(pending([select({ allowOther: false }), { message: '继续？', type: 'confirm' }, { message: '备注？', type: 'text' }]));
    click(allByTestId('ask-option', container)[1]);
    click(byTestId('ask-skip', container));
    expect(answers).toEqual([]);
    const input = byTestId('ask-input', container) as HTMLTextAreaElement;
    type(input, '先这么办');
    click(byTestId('ask-submit', container));
    expect(answers).toEqual(['灰度分批', INQUIRE_SKIPPED_ANSWER, '先这么办']);
  });

  it('once the last answer is sent the panel folds at once — 跳过 / 关闭 / an option clicked afterwards do not reach onAnswer again', () => {
    render(pending([select({ allowOther: false }), { message: '继续？', type: 'confirm' }]));
    // 第二题（末题）在屏时的节点，送出后拿来连点。
    const skip = byTestId('ask-skip', container);
    const close = byTestId('ask-close', container);
    const option = allByTestId('ask-option', container)[0];
    click(allByTestId('ask-option', container)[0]);
    click(allByTestId('ask-option', container)[0]);
    expect(answers).toEqual(['一次性迁移', 'Yes']);
    // 送出即收起：面板已经不在，随后的连点（旧节点已游离，到不了 React 的根监听）不再多送一条。
    expect(queryByTestId('ask-panel', container)).toBeNull();
    click(skip);
    click(close);
    click(option);
    expect(answers).toEqual(['一次性迁移', 'Yes']);
  });

  it('a skipped question can still be answered properly after going back', () => {
    render(pending([{ message: 'A', type: 'text' }, { message: '继续？', type: 'confirm' }]));
    click(byTestId('ask-skip', container));
    click(byTestId('ask-back', container));
    type(byTestId('ask-input', container) as HTMLTextAreaElement, '补上的答案');
    keydown(byTestId('ask-input', container), 'Enter');
    click(allByTestId('ask-option', container)[0]);
    expect(answers).toEqual(['补上的答案', 'Yes']);
  });

  it('nothing in the panel takes focus when it mounts — not the default option', () => {
    render(pending([select({ default: '灰度分批' })]));
    const options = allByTestId('ask-option', container);
    expect(options).not.toContain(document.activeElement);
    expect(document.activeElement).toBe(document.body);
  });

  it('options carry no keydown handler — Space / Enter / Escape on one (and Escape on the panel) send nothing and stay on the question', () => {
    render(pending([select({ allowOther: false }), { message: '继续？', type: 'confirm' }]));
    const option = allByTestId('ask-option', container)[0];
    keydown(option, ' ');
    keydown(option, 'Enter');
    keydown(option, 'Escape');
    keydown(byTestId('ask-panel', container), 'Escape');
    expect(answers).toEqual([]);
    expect(byTestId('ask-progress', container).textContent).toBe('1/2');
  });

  it('option rows wrap long labels instead of overflowing: h-auto + min-h-8, whitespace-normal, break-words, text-left', () => {
    render(pending([select({ allowOther: false })]));
    for (const option of allByTestId('ask-option', container)) {
      const classes = option.className.split(/\s+/);
      expect(classes).toEqual(expect.arrayContaining(['h-auto', 'min-h-8', 'whitespace-normal', 'break-words', 'text-left']));
      expect(classes).not.toContain('whitespace-nowrap');
      expect(classes).not.toContain('h-8');
    }
  });

  it('renders nothing when there is no question to show', () => {
    render({ questions: [], index: 0 });
    expect(container.textContent).toBe('');
  });

  it('its height lands on the chat column as --composer-height — the same measurement the composer card goes through', () => {
    const callbacks: (() => void)[] = [];
    const disconnect = vi.fn();
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: () => void) {
          callbacks.push(callback);
        }
        observe = vi.fn();
        disconnect = disconnect;
      },
    );
    try {
      // Nothing on screen first (no questions): no observer until the panel actually mounts.
      act(() => {
        root.render(
          <div className="wayang-chat-column">
            <AskPanel pending={{ questions: [], index: 0 }} onAnswer={onAnswer} />
          </div>,
        );
      });
      expect(callbacks).toHaveLength(0);
      act(() => {
        root.render(
          <div className="wayang-chat-column">
            <AskPanel pending={pending([select()])} onAnswer={onAnswer} />
          </div>,
        );
      });
      expect(callbacks).toHaveLength(1);
      const column = container.querySelector('.wayang-chat-column') as HTMLElement;
      byTestId('ask-panel', container).getBoundingClientRect = () => ({ height: 318 }) as DOMRect;
      act(() => {
        callbacks[0]();
      });
      expect(column.style.getPropertyValue('--composer-height')).toBe('318px');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
