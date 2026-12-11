// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { byTestId } from '@/renderer/shared/lib/__tests__/anchors';
import { LinePath } from '../line-parts';

/**
 * LinePath（issue #130 §3.2）：单行路径展示——按最后一个 `/` 拆头尾两段，头段截断、
 * 尾段不收缩，完整值在 title 上。头尾两段拼起来必须等于原路径（省略交给 CSS）。
 */

describe('LinePath', () => {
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

  const render = (value: string): void => {
    act(() => {
      root.render(<LinePath value={value} testId="line-path" />);
    });
  };
  const el = (): HTMLElement => byTestId('line-path', container);
  const spans = (): NodeListOf<HTMLSpanElement> => el().querySelectorAll('span');

  it('head + tail concatenate to the original path; the full value sits on title', () => {
    render('/Users/x/src/wayang-ai/packages/core');
    expect(el().textContent).toBe('/Users/x/src/wayang-ai/packages/core');
    expect(el().getAttribute('title')).toBe('/Users/x/src/wayang-ai/packages/core');
    // 头段 min-w-0 truncate（放不下时自己出省略号），尾段不收缩——最具体的一段始终可见。
    expect(spans().length).toBe(2);
    expect(spans()[0].getAttribute('class')).toContain('truncate');
    expect(spans()[1].getAttribute('class')).toContain('shrink-0');
    expect(spans()[0].textContent).toBe('/Users/x/src/wayang-ai/packages');
    expect(spans()[1].textContent).toBe('/core');
  });

  it('boundary: the root dir, a value without a slash, and a trailing slash', () => {
    // 根目录：头段为空，整段都是尾段。
    render('/');
    expect(el().textContent).toBe('/');
    expect(el().getAttribute('title')).toBe('/');
    expect(spans().length).toBe(1);
    // 不含斜杠：无从拆分，整段原样。
    render('wayang-ai');
    expect(el().textContent).toBe('wayang-ai');
    expect(el().getAttribute('title')).toBe('wayang-ai');
    expect(spans().length).toBe(1);
    // 以斜杠结尾：尾段就是那个斜杠，头段是其余全部。
    render('/a/b/');
    expect(el().textContent).toBe('/a/b/');
    expect(el().getAttribute('title')).toBe('/a/b/');
    expect(spans()[0].textContent).toBe('/a/b');
    expect(spans()[1].textContent).toBe('/');
  });
});
