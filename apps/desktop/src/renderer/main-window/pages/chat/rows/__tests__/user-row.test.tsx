// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import type { DisplayItem } from '@/renderer/shared/lib/display';
import { UserRow } from '../user-row';

/**
 * 用户消息行的两种形态：controller 会话里的用户气泡（右对齐、灰蓝底、>300px 折叠），和 worker
 * 会话里的任务说明（左对齐、淡灰底、超过 2 行折叠）。两种都允许长串无断点的英文在任意处断行。
 */

// A real timestamp: the row hides the time for epoch-0 entries.
const item = (content: string): DisplayItem => ({ id: 'u1', timestamp: new Date(2026, 10, 30, 8, 19).getTime(), read: true, role: 'user', content });

describe('UserRow', () => {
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

  const render = (content: string, variant?: 'user' | 'prompt'): void => {
    act(() => {
      root.render(<UserRow item={item(content)} variant={variant} />);
    });
  };
  const row = (): HTMLElement => container.querySelector('.wayang-user-row') as HTMLElement;
  const bubble = (): HTMLElement => row().querySelector('[style*="max-height"]') as HTMLElement;

  it('default: the user bubble on the right, sky-tinted, folding at 260px, breaking long tokens anywhere', () => {
    render('HEAD=a8e2c0655520e2be3c07ae52191d04d844c9c55, origin tip 08e73f4');
    expect(row().dataset.variant).toBe('user');
    expect(row().className).toContain('justify-end');
    expect(bubble().className).toContain('bg-sky-soft');
    expect(bubble().className).toContain('wrap-anywhere');
    // The ellipsis clamp lives on the text block inside the bubble, never on the bubble itself
    // (happy-dom lays nothing out, so nothing is tall enough to clamp here — only the split is pinned).
    const text = bubble().firstElementChild as HTMLElement;
    expect(text.className).toContain('whitespace-pre-wrap');
    expect(bubble().className).not.toContain('line-clamp');
    expect(bubble().className).not.toContain('whitespace-pre-wrap');
    expect(bubble().style.maxHeight).toBe('260px');
  });

  it('prompt: the task brief in a worker conversation on the left, light grey, folding after two lines', () => {
    render('归档产物写到仓库 cold/ 目录；需要时用 sudo。', 'prompt');
    expect(row().dataset.variant).toBe('prompt');
    expect(row().className).toContain('justify-start');
    expect(row().className).not.toContain('justify-end');
    expect(bubble().className).toContain('bg-grey-2');
    expect(bubble().className).not.toContain('bg-sky-soft');
    expect(bubble().style.maxHeight).toBe('62px');
    expect(bubble().className).toContain('wrap-anywhere');
  });

  it('the action bar mirrors with the bubble: time and copy on the side the bubble sits on', () => {
    const bar = (): HTMLElement => row().querySelector('.self-stretch') as HTMLElement;
    // Right-aligned user bubble: "show more" on the left, time + copy on the right.
    render('正文');
    expect(bar().className).toContain('flex-row');
    expect(bar().className).not.toContain('flex-row-reverse');
    expect(bar().firstElementChild?.textContent).toBe(''); // no "show more" for a short message
    expect(bar().children[1].textContent).toMatch(/\d{1,2}:\d{2}/);
    // Left-aligned prompt: time + copy on the left, "show more" on the right.
    render('正文', 'prompt');
    expect(bar().className).toContain('flex-row-reverse');
    expect(bar().children[1].textContent).toMatch(/\d{1,2}:\d{2}/);
  });

  it('prompt: while folded the blank line between title and body is dropped; expanded it is the original text', async () => {
    render('迁移订单库\n\n全量导出后导入新实例 orders-new，校验行数。', 'prompt');
    const text = (): string => (bubble().firstElementChild as HTMLElement).textContent ?? '';
    expect(text()).toBe('迁移订单库\n全量导出后导入新实例 orders-new，校验行数。');
    // The user bubble never rewrites its text.
    render('迁移订单库\n\n全量导出后导入新实例。');
    expect(text()).toBe('迁移订单库\n\n全量导出后导入新实例。');
  });
});
