// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { Sender } from '@/renderer/shared/components/ui/sender';
import { byTestId, queryByTestId } from '@/renderer/shared/lib/__tests__/anchors';

/**
 * Sender 在「加载中」的两种行为：
 * - 默认：Enter 被吞掉，只有「停止」；
 * - `submitWhileLoading`：排队发送——Enter 照常提交，「停止」保留，写了内容再多给一个「发送」。
 */

const KEY_ENTER = { key: 'Enter', shiftKey: false, cancelable: true, bubbles: true };
const KEY_ESCAPE = { key: 'Escape', cancelable: true, bubbles: true };

const press = (el: Element, init: KeyboardEventInit): void => {
  act(() => {
    el.dispatchEvent(new KeyboardEvent('keydown', init));
  });
};

/** Type into React's controlled textarea the way a keystroke would (native setter → input event). */
const type = (el: HTMLTextAreaElement, value: string): void => {
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    setter.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
};

describe('Sender while loading', () => {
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

  it('by default Enter is swallowed while loading and only the stop button is there', () => {
    const onSubmit = vi.fn();
    act(() => {
      root.render(<Sender loading onSubmit={onSubmit} onCancel={() => {}} />);
    });
    const textarea = container.querySelector('textarea')!;
    type(textarea, 'queued?');
    press(textarea, KEY_ENTER);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(byTestId('sender-cancel', container)).toBeDefined();
    expect(queryByTestId('sender-submit', container)).toBeNull();
  });

  it('with submitWhileLoading: Enter submits while loading, the stop button stays and the box clears', () => {
    const onSubmit = vi.fn();
    act(() => {
      root.render(<Sender loading submitWhileLoading onSubmit={onSubmit} onCancel={() => {}} />);
    });
    const textarea = container.querySelector('textarea')!;
    type(textarea, '帮我把测试也跑了');
    // A send button shows up next to stop once there is something to send.
    expect(byTestId('sender-submit', container)).toBeDefined();
    expect(byTestId('sender-cancel', container)).toBeDefined();
    press(textarea, KEY_ENTER);
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith('帮我把测试也跑了');
    expect(textarea.value).toBe('');
    // Nothing left to send: back to stop only.
    expect(queryByTestId('sender-submit', container)).toBeNull();
  });

  it('Escape still cancels while loading, whichever submit mode is on', () => {
    const onCancel = vi.fn();
    act(() => {
      root.render(<Sender loading submitWhileLoading onSubmit={() => {}} onCancel={onCancel} />);
    });
    press(container.querySelector('textarea')!, KEY_ESCAPE);
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('an empty line is never submitted', () => {
    const onSubmit = vi.fn();
    act(() => {
      root.render(<Sender loading submitWhileLoading onSubmit={onSubmit} onCancel={() => {}} />);
    });
    press(container.querySelector('textarea')!, KEY_ENTER);
    expect(onSubmit).not.toHaveBeenCalled();
  });
});
