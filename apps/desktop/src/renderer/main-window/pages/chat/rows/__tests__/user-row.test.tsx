// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import type { DisplayItem } from '@/renderer/shared/lib/display';
import { byTestId, queryByTestId } from '@/renderer/shared/lib/__tests__/anchors';
import { UserRow } from '../user-row';
import { SkillCatalogProvider } from '../../prompt-editor/use-skill-catalog';

/**
 * 用户消息行的两种形态：controller 会话里的用户气泡（右对齐、灰蓝底、>300px 折叠成 4 行），和
 * worker 会话里的任务说明（左对齐、淡灰底、超过 2 行折叠）。两种都允许长串无断点的英文在任意处断行。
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
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  const render = (content: string, variant?: 'user' | 'prompt'): void => {
    act(() => {
      root.render(<UserRow item={item(content)} variant={variant} />);
    });
  };
  // happy-dom lays nothing out (scrollHeight is always 0): stand in for the measured bubble height.
  const measured = (px: number): void => {
    vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockReturnValue(px);
  };
  const row = (): HTMLElement => container.querySelector('.wayang-user-row') as HTMLElement;
  const bubble = (): HTMLElement => byTestId('user-row-bubble', container);
  const textBlock = (): HTMLElement => bubble().firstElementChild as HTMLElement;
  const toggle = (): HTMLElement | null => queryByTestId('user-row-toggle', container);

  it('default: the user bubble on the right, sky-tinted, breaking long tokens anywhere', () => {
    render('HEAD=a8e2c0655520e2be3c07ae52191d04d844c9c55, origin tip 08e73f4');
    expect(row().dataset.variant).toBe('user');
    expect(row().className).toContain('justify-end');
    expect(bubble().className).toContain('bg-sky-soft');
    expect(bubble().className).toContain('wrap-anywhere');
    // The ellipsis clamp lives on the text block inside the bubble, never on the bubble itself
    // (happy-dom lays nothing out, so nothing is tall enough to clamp here — only the split is pinned).
    expect(textBlock().className).toContain('whitespace-pre-wrap');
    expect(bubble().className).not.toContain('line-clamp');
    expect(bubble().className).not.toContain('whitespace-pre-wrap');
    // A message that never folds is not height-capped: a cap would cut its tail with no way to expand.
    expect(bubble().style.maxHeight).toBe('');
  });

  it('a long message folds to 107px — four lines — clamped to four lines, with a toggle to expand', () => {
    vi.useFakeTimers();
    measured(400);
    render('迁移方案：\n全量导出后导入新实例，\n校验行数与索引，\n再切流量。\n\n补充：回滚时把旧库设为只读。');
    expect(bubble().style.maxHeight).toBe('107px');
    expect(textBlock().className).toContain('line-clamp-4');
    expect(textBlock().className).toContain('whitespace-pre-wrap');
    expect(toggle()?.textContent).toBe('显示更多');

    // Expand: the cap eases to the measured height and the clamp goes before the text reflows.
    act(() => {
      toggle()!.click();
    });
    expect(bubble().style.maxHeight).toBe('400px');
    expect(textBlock().className).not.toContain('line-clamp');
    expect(toggle()?.textContent).toBe('收起');

    // Collapse: the cap returns at once; the ellipsis waits for the 300ms collapse animation to end.
    act(() => {
      toggle()!.click();
    });
    expect(bubble().style.maxHeight).toBe('107px');
    expect(textBlock().className).not.toContain('line-clamp-4');
    act(() => {
      vi.advanceTimersByTime(319);
    });
    expect(textBlock().className).not.toContain('line-clamp-4');
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(textBlock().className).toContain('line-clamp-4');
  });

  it('the fold threshold stays at 300px: a message exactly 300px tall shows in full', () => {
    measured(300);
    render('正好压线的消息');
    expect(toggle()).toBeNull();
    expect(bubble().style.maxHeight).toBe('');
    expect(textBlock().className).not.toContain('line-clamp');
  });

  it('the fold threshold stays at 300px: one pixel over folds to four lines', () => {
    measured(301);
    render('刚过线的消息');
    expect(toggle()?.textContent).toBe('显示更多');
    expect(bubble().style.maxHeight).toBe('107px');
    expect(textBlock().className).toContain('line-clamp-4');
  });

  it('prompt: the task brief in a worker conversation on the left, light grey, folding after two lines', () => {
    measured(100);
    render('归档产物写到仓库 cold/ 目录；需要时用 sudo。', 'prompt');
    expect(row().dataset.variant).toBe('prompt');
    expect(row().className).toContain('justify-start');
    expect(row().className).not.toContain('justify-end');
    expect(bubble().className).toContain('bg-grey-2');
    expect(bubble().className).not.toContain('bg-sky-soft');
    expect(bubble().className).toContain('wrap-anywhere');
    // Still a two-line fold at 62px: the user bubble's four lines did not leak into this variant.
    expect(bubble().style.maxHeight).toBe('62px');
    expect(textBlock().className).toContain('line-clamp-2');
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

/** 气泡里的 skill 引用（issue 128 2.11）：`@skill 名字` 且名字认识才画成块，和 composer 里的外观一致。 */
describe('UserRow — skill chips', () => {
  let root: Root;
  let container: HTMLElement;
  const skills = [{ name: 'release-check', description: '发布前检查' }];
  const chipNames = (): (string | null)[] =>
    [...container.querySelectorAll('.wayang-mention')].map((element) => element.getAttribute('data-mention-skill'));

  const renderWithSkills = (content: string, variant?: 'user' | 'prompt'): void => {
    act(() => {
      root.render(
        <SkillCatalogProvider initialSkills={skills}>
          <UserRow item={item(content)} variant={variant} />
        </SkillCatalogProvider>,
      );
    });
  };

  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('a known "@skill name" becomes a chip; the text around it stays, in order', () => {
    renderWithSkills('按 @skill release-check 检查');
    expect(chipNames()).toEqual(['release-check']);
    const chip = container.querySelector('.wayang-mention') as HTMLElement;
    expect(chip.textContent).toBe('release-check');
    // 气泡里的块用白底变体（气泡底色比输入框深）；和编辑器里的块是同一组类名。
    expect(chip.classList.contains('wayang-mention--on-bubble')).toBe(true);
    expect(byTestId('user-row-bubble', container).textContent).toBe('按 release-check 检查');
  });

  it('an unknown name is left as plain text — no chip', () => {
    renderWithSkills('按 @skill no-such-skill 检查');
    expect(chipNames()).toEqual([]);
    expect(byTestId('user-row-bubble', container).textContent).toBe('按 @skill no-such-skill 检查');
  });

  it('without a skill list nothing is drawn as a chip', () => {
    renderWithSkills('@skill release-check');
    expect(chipNames()).toEqual(['release-check']);
  });

  it('the worker task brief (prompt variant) draws the chip the same way', () => {
    renderWithSkills('跑 @skill release-check，然后汇报', 'prompt');
    expect(chipNames()).toEqual(['release-check']);
  });

  it('copy still copies the raw message, "@skill name" included', () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    renderWithSkills('按 @skill release-check 检查');
    const copy = container.querySelector('[aria-label="复制消息"]') as HTMLElement;
    act(() => {
      copy.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
    expect(writeText).toHaveBeenCalledWith('按 @skill release-check 检查');
  });
});
