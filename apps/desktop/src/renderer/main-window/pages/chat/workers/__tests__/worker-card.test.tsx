// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { byTestId, queryByTestId } from '@/renderer/shared/lib/__tests__/anchors';
import { WorkerCard } from '../worker-card';

/**
 * worker 卡片：三行单行文字——任务名 / emoji 类型 · 已运行 / 更新时间 + 最新进展。
 * 换进展时旧的一行向上推出视窗、新的一行从下沿推进来；第一次出现不动画。
 */

const PROGRESS = { text: '已打包 11 月，共 380 GB', at: new Date(2026, 10, 30, 8, 19).getTime() };
// Pinned to the fixture's day, so its time prints without a date.
const NOW = new Date(2026, 10, 30, 20, 0).getTime();

describe('WorkerCard', () => {
  let root: Root;
  let container: HTMLElement;

  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.spyOn(Date, 'now').mockReturnValue(NOW);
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
  });

  const render = (progress: typeof PROGRESS | null = PROGRESS): ReturnType<typeof vi.fn> => {
    const onClick = vi.fn();
    act(() => {
      root.render(
        <WorkerCard title="重试归档慢查询日志" meta="🧸 puppet · 已运行 3 分 12 秒" progress={progress ?? undefined} onClick={onClick} testId="card" />,
      );
    });
    return onClick;
  };
  const lines = (): HTMLElement[] => Array.from(container.querySelectorAll<HTMLElement>('.wayang-worker-progress__line'));
  const endAnimation = (el: Element): void => {
    act(() => {
      el.dispatchEvent(new Event('animationend', { bubbles: true }));
    });
  };

  it('three lines in order: title, meta, then the progress with its time first', () => {
    render();
    const card = byTestId('card', container);
    expect(card.classList.contains('wayang-worker-card')).toBe(true);
    const [title, meta, progress] = Array.from(card.children) as HTMLElement[];
    expect(title.classList.contains('wayang-worker-card__title')).toBe(true);
    expect(title.textContent).toBe('重试归档慢查询日志');
    expect(meta.classList.contains('wayang-worker-card__meta')).toBe(true);
    expect(meta.textContent).toBe('🧸 puppet · 已运行 3 分 12 秒');
    expect(progress.classList.contains('wayang-worker-progress')).toBe(true);
    expect(progress.children).toHaveLength(1);
    const [time, text] = Array.from(progress.firstElementChild?.children ?? []) as HTMLElement[];
    expect(time.classList.contains('wayang-worker-progress__time')).toBe(true);
    expect(time.textContent).toBe('08:19');
    expect(text.classList.contains('wayang-worker-progress__text')).toBe(true);
    expect(text.textContent).toBe('已打包 11 月，共 380 GB');
  });

  it('the first progress does not animate; a new one pushes the old line out and itself in', () => {
    render();
    expect(lines()).toHaveLength(1);
    expect(lines()[0].classList.contains('wayang-worker-progress__line--in')).toBe(false);

    const next = { text: '磁盘降到 43%，校验压缩包', at: PROGRESS.at + 60_000 };
    act(() => {
      root.render(<WorkerCard title="t" meta="m" progress={next} onClick={() => {}} testId="card" />);
    });
    const [out, incoming] = lines();
    expect(lines()).toHaveLength(2);
    expect(out.classList.contains('wayang-worker-progress__line--out')).toBe(true);
    expect(out.textContent).toContain('已打包 11 月');
    expect(incoming.classList.contains('wayang-worker-progress__line--in')).toBe(true);
    expect(incoming.textContent).toContain('08:20磁盘降到 43%');
    // Both lines live in the same one-line viewport.
    expect(out.parentElement).toBe(incoming.parentElement);
    expect(out.parentElement?.classList.contains('wayang-worker-progress')).toBe(true);

    // The old line is dropped once its exit animation reports finishing.
    endAnimation(out);
    expect(lines()).toHaveLength(1);
    expect(lines()[0].textContent).toContain('磁盘降到 43%');

    // Re-rendering with the same progress changes nothing.
    act(() => {
      root.render(<WorkerCard title="t" meta="m" progress={{ ...next }} onClick={() => {}} testId="card" />);
    });
    expect(lines()).toHaveLength(1);
  });

  it('without a report yet the third line is a placeholder that keeps the height', () => {
    render(null);
    const progress = byTestId('worker-progress', container);
    expect(progress.classList.contains('wayang-worker-progress--empty')).toBe(true);
    expect(progress.textContent).toBe('尚无进展上报');
    expect(queryByTestId('worker-progress-current', container)).toBeNull();
  });

  it('clicking the card opens that worker', () => {
    const onClick = render();
    act(() => {
      byTestId('card', container).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});
