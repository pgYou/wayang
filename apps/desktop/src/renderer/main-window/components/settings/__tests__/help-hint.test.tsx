// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { act, type ReactNode } from 'react';
import { HelpHint } from '../field-controls';

/**
 * 标签旁的说明入口（issue #163）：一个问号图标，悬停 / 聚焦浮出 `content`，Esc 或离开关掉。
 * 浮层经 Portal 挂在 body 上——这里按文档找，不在容器里找。
 */

vi.mock('lucide-react', () => ({
  CircleHelpIcon: () => <span data-icon="circle-help" />,
}));

let root: Root | null = null;
let container: HTMLElement | null = null;

beforeEach(() => {
  (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

const render = (node: ReactNode): void => {
  act(() => root!.render(node));
};
/** Tooltip 的 150ms 开启延迟走真实计时器：等它一下。 */
const waitForOpen = async (): Promise<void> => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 250));
  });
};

describe('HelpHint', () => {
  it('renders an icon that opens the content on hover, verbatim, and closes on Escape', async () => {
    render(<HelpHint content={<span data-testid="help-body">单位毫秒，默认 30 分钟</span>} />);
    const hint = container!.querySelector<HTMLElement>('[data-slot="help-hint"]')!;
    expect(hint).not.toBeNull();
    expect(hint.tabIndex).toBe(0);
    expect(hint.getAttribute('aria-label')).toBe('查看说明');
    expect(hint.querySelector('[data-icon="circle-help"]')).not.toBeNull();
    expect(document.querySelector('[role="tooltip"]')).toBeNull();

    act(() => hint.dispatchEvent(new Event('pointerover', { bubbles: true })));
    await waitForOpen();
    const tip = document.querySelector<HTMLElement>('[role="tooltip"]');
    expect(tip).not.toBeNull();
    expect(container!.contains(tip)).toBe(false);
    // content 原样渲染（不是字符串化）。
    expect(tip!.querySelector('[data-testid="help-body"]')!.textContent).toBe('单位毫秒，默认 30 分钟');

    act(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(document.querySelector('[role="tooltip"]')).toBeNull();
  });

  it('opens on keyboard focus and closes on blur', async () => {
    render(<HelpHint content="一句说明" />);
    const hint = container!.querySelector<HTMLElement>('[data-slot="help-hint"]')!;
    // 聚焦是即时的，不等悬停延迟。
    act(() => hint.focus());
    expect(document.querySelector('[role="tooltip"]')?.textContent).toBe('一句说明');
    act(() => hint.blur());
    expect(document.querySelector('[role="tooltip"]')).toBeNull();
  });
});
