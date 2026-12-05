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
import { byTestId, allByTestId } from '@/renderer/shared/lib/__tests__/anchors';

/**
 * ask_user_question 的回答面板：多题逐题显示、选项竖排、最后一项是「其他（自行
 * 输入）」、default 是主按钮并获得焦点、跳过与关闭、进度 n/m。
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

  it('the option named by default is marked (grey background) and takes focus — none is a filled primary button', () => {
    render(pending([select({ default: '灰度分批' })]));
    const options = allByTestId('ask-option', container);
    expect(options.map((option) => option.hasAttribute('data-default'))).toEqual([false, true, false]);
    // 实心主色在一竖排选项里太重：所有选项同一变体，默认项只靠灰底区分。
    expect(options.every((option) => option.getAttribute('data-variant') === 'outline')).toBe(true);
    expect(document.activeElement).toBe(options[1]);
  });

  it('Other switches to free input; the answer goes back with the Other prefix', () => {
    render(pending([select()]));
    click(allByTestId('ask-option', container)[2]);
    const input = byTestId('ask-input', container) as HTMLTextAreaElement;
    // Empty input cannot be submitted.
    expect(byTestId('ask-submit', container).hasAttribute('disabled')).toBe(true);
    keydown(input, 'Enter');
    expect(answers).toEqual([]);

    type(input, '  svelte, actually  ');
    expect(byTestId('ask-submit', container).hasAttribute('disabled')).toBe(false);
    // Shift+Enter is a line break, not a submit.
    keydown(input, 'Enter', { shiftKey: true });
    expect(answers).toEqual([]);
    keydown(input, 'Enter');
    expect(answers).toEqual([`${INQUIRE_CUSTOM_ANSWER_PREFIX}svelte, actually`]);
  });

  it('allowOther=false drops the Other row', () => {
    render(pending([select({ allowOther: false })]));
    expect(allByTestId('ask-option', container).map((option) => option.textContent)).toEqual(['一次性迁移', '灰度分批']);
  });

  it('confirm answers Yes / No (界面写「是 / 否」); default marks the one it names', () => {
    render(pending([{ message: '继续？', type: 'confirm', default: 'No' }]));
    const [yes, no] = allByTestId('ask-option', container);
    expect([yes.textContent, no.textContent]).toEqual(['是', '否']);
    expect([yes.hasAttribute('data-default'), no.hasAttribute('data-default')]).toEqual([false, true]);
    click(no);
    click(yes);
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

  it('Esc skips the question on screen; the skip button does the same', () => {
    render(pending([select(), { message: '继续？', type: 'confirm' }]));
    keydown(allByTestId('ask-option', container)[0], 'Escape');
    expect(answers).toEqual([INQUIRE_SKIPPED_ANSWER]);
    click(byTestId('ask-skip', container));
    expect(answers).toEqual([INQUIRE_SKIPPED_ANSWER, INQUIRE_SKIPPED_ANSWER]);
  });

  it('close skips every question still open, the one on screen included', () => {
    render(pending([{ message: 'A', type: 'text' }, { message: 'B', type: 'text' }, { message: 'C', type: 'text' }, { message: 'D', type: 'text' }], 1));
    expect(byTestId('ask-progress', container).textContent).toBe('2/4');
    click(byTestId('ask-close', container));
    expect(answers).toEqual([INQUIRE_SKIPPED_ANSWER, INQUIRE_SKIPPED_ANSWER, INQUIRE_SKIPPED_ANSWER]);
  });

  it('moves to the next question when the pending index changes, without carrying input over', () => {
    render(pending([select({ allowOther: false }), { message: '第二题', type: 'text' }]));
    click(byTestId('ask-close', container));
    render(pending([{ message: '第一题', type: 'text' }, { message: '第二题', type: 'text' }], 1));
    expect(byTestId('ask-progress', container).textContent).toBe('2/2');
    expect(byTestId('md', container).textContent).toBe('第二题');
    expect((byTestId('ask-input', container) as HTMLTextAreaElement).value).toBe('');
  });

  it('renders nothing when the index points past the list', () => {
    render({ questions: [select()], index: 3 });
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
      // Nothing on screen first (index past the list): no observer until the panel actually mounts.
      act(() => {
        root.render(
          <div className="wayang-chat-column">
            <AskPanel pending={{ questions: [select()], index: 3 }} onAnswer={onAnswer} />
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
