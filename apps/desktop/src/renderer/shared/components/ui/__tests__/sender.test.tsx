// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { Sender } from '@/renderer/shared/components/ui/sender';
import { byTestId, queryByTestId } from '@/renderer/shared/lib/__tests__/anchors';

/**
 * Sender 只管外壳（issue 128 之后输入区由 `input` 给）：加载中给哪些按钮、发送按钮交出去的
 * 文本、点外壳空白处把焦点交回输入区、焦点光环只跟输入区。Enter / Esc 的行为归输入区，
 * 在 prompt-editor 的用例里测。
 */

const input = <div data-testid="input" contentEditable tabIndex={0} />;

describe('Sender', () => {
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

  it('while loading there is only the stop button by default', () => {
    act(() => {
      root.render(<Sender value="排队？" input={input} loading onSubmit={() => {}} onCancel={() => {}} />);
    });
    expect(byTestId('sender-cancel', container)).toBeDefined();
    expect(queryByTestId('sender-submit', container)).toBeNull();
  });

  it('with submitWhileLoading the send button stays next to stop, and only once there is something to send', () => {
    act(() => {
      root.render(<Sender value="  " input={input} loading submitWhileLoading onSubmit={() => {}} onCancel={() => {}} />);
    });
    expect(byTestId('sender-cancel', container)).toBeDefined();
    expect(queryByTestId('sender-submit', container)).toBeNull();

    act(() => {
      root.render(<Sender value=" 帮我把测试也跑了 " input={input} loading submitWhileLoading onSubmit={() => {}} onCancel={() => {}} />);
    });
    expect(byTestId('sender-submit', container)).toBeDefined();
    expect(byTestId('sender-cancel', container)).toBeDefined();
  });

  it('the send button submits the trimmed value, and never when there is nothing to send or it is disabled', () => {
    const onSubmit = vi.fn();
    act(() => {
      root.render(<Sender value="  帮我把测试也跑了  " input={input} onSubmit={onSubmit} onCancel={() => {}} />);
    });
    act(() => {
      byTestId('sender-submit', container).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith('帮我把测试也跑了');

    act(() => {
      root.render(<Sender value="禁用时的内容" input={input} disabled onSubmit={onSubmit} onCancel={() => {}} />);
    });
    expect((byTestId('sender-submit', container) as HTMLButtonElement).disabled).toBe(true);
    act(() => {
      byTestId('sender-submit', container).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('the stop button cancels', () => {
    const onCancel = vi.fn();
    act(() => {
      root.render(<Sender value="" input={input} loading onSubmit={() => {}} onCancel={onCancel} />);
    });
    act(() => {
      byTestId('sender-cancel', container).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('clicking the shell outside the input asks for the input to be focused; clicking the input or a button does not', () => {
    const onRequestInputFocus = vi.fn();
    act(() => {
      root.render(
        <Sender value="x" input={input} onSubmit={() => {}} onCancel={() => {}} onRequestInputFocus={onRequestInputFocus} />,
      );
    });
    const click = (target: Element): void => {
      act(() => {
        target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      });
    };
    click(byTestId('input', container));
    click(byTestId('sender-submit', container));
    expect(onRequestInputFocus).not.toHaveBeenCalled();
    click(container.querySelector('.wayang-sender-actions') as Element);
    click(container.querySelector('.wayang-sender-input-area') as Element);
    expect(onRequestInputFocus).toHaveBeenCalledTimes(2);
  });

  it('the focus ring follows the input area, not the buttons', () => {
    act(() => {
      root.render(<Sender value="x" input={input} onSubmit={() => {}} onCancel={() => {}} />);
    });
    const shell = container.querySelector('.wayang-sender') as HTMLElement;
    expect(shell.className).not.toContain('wayang-sender-focused');
    act(() => {
      byTestId('input', container).dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    });
    expect(shell.className).toContain('wayang-sender-focused');
    act(() => {
      byTestId('input', container).dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    });
    expect(shell.className).not.toContain('wayang-sender-focused');
    act(() => {
      byTestId('sender-submit', container).dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    });
    expect(shell.className).not.toContain('wayang-sender-focused');
  });
});
