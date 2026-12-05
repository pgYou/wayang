// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';

/**
 * Thinking 耗时标签（fake timers）：
 * - 进行中每 500ms 刷新「思考中 Xs」，刻度对齐秒沿——秒数一到就翻，不拖半拍
 *   （起点 startedAt，晚挂载不漂移；≥1m 转 xm ys）；
 * - 同一 mount 内结束：定格；durationMs（权威记录）已知时覆盖为它；
 * - 挂载即完成：有 durationMs →「已思考 Xs」；无（历史数据无 timing）→「已思考」；
 * - 显式 title 传入时完全优先（既有语义保持）。
 */

vi.mock('lucide-react', () => ({
  Brain: (props: Record<string, unknown>) => <span data-icon="brain" {...props} />,
  ChevronRightIcon: (props: Record<string, unknown>) => <span data-icon="chevron" {...props} />,
}));
vi.mock('../collapse', () => ({
  Collapse: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

import { Thinking } from '../thinking';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const headerText = (container: HTMLElement): string =>
  (container.querySelector('.wayang-thinking-header span.select-none') as HTMLElement | null)?.textContent ?? '';

function render(container: HTMLElement, props: React.ComponentProps<typeof Thinking>): Root {
  const root = createRoot(container);
  act(() => {
    root.render(<Thinking {...props} />);
  });
  return root;
}

describe('Thinking — 耗时标签', () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-26T12:00:00Z'));
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(() => {
    act(() => {
      vi.runOnlyPendingTimers();
    });
    vi.useRealTimers();
    container.remove();
  });

  it('进行中每 500ms 看一次表，刻度对齐秒沿：秒数一到就翻', () => {
    // 挂载时已经思考了 300ms：刻度落在 +200 / +700 / +1200 / +1700ms。
    const startedAt = Date.now() - 300;
    render(container, { loading: true, startedAt, children: '推理文本' });
    expect(headerText(container)).toBe('思考中 0s');
    act(() => {
      vi.advanceTimersByTime(199);
    });
    expect(headerText(container)).toBe('思考中 0s');
    act(() => {
      vi.advanceTimersByTime(501); // 越过 1s 沿（+700ms 的那一跳）
    });
    expect(headerText(container)).toBe('思考中 1s');
    act(() => {
      vi.advanceTimersByTime(500); // +1200：1.5s，还是 1s
    });
    expect(headerText(container)).toBe('思考中 1s');
    act(() => {
      vi.advanceTimersByTime(500); // +1700：2s 沿
    });
    expect(headerText(container)).toBe('思考中 2s');
  });

  it('进行中每秒 tick「思考中 Xs」，起点取 startedAt（晚挂载不漂移）', () => {
    // startedAt 比 fake now 早 30s：挂载瞬间就应显示 30s，而不是从 0s 起算。
    const startedAt = Date.now() - 30_000;
    const root = render(container, { loading: true, startedAt, children: '推理文本' });

    expect(headerText(container)).toBe('思考中 30s');

    act(() => {
      vi.advanceTimersByTime(3_000);
    });
    expect(headerText(container)).toBe('思考中 33s');

    // 满 1 分钟切换为 xm ys 格式。
    act(() => {
      vi.advanceTimersByTime(28_000);
    });
    expect(headerText(container)).toBe('思考中 1m 1s');

    act(() => root.unmount());
  });

  it('行头 hover 与时间线行头一致：只把字色转成前景色、不铺底色；行内子元素不自带灰色、跟着行色走', () => {
    const root = render(container, { loading: false, startedAt: Date.now(), durationMs: 1_000, children: '推理文本' });
    const header = container.querySelector('.wayang-thinking-header') as HTMLElement;
    expect(header.className).toContain('h-6');
    expect(header.className).toContain('text-muted-foreground');
    expect(header.className).toContain('transition-colors');
    expect(header.className).toContain('hover:text-foreground');
    expect(header.className).not.toContain('hover:bg-muted');
    // 大脑图标（结束后）、标题、折叠箭头都不自带灰色：hover 转色能作用到它们。
    for (const child of header.children) {
      expect(child.className).not.toContain('text-muted-foreground');
    }
    act(() => root.unmount());
  });

  it('行头与时间线的行同一个形式：大脑图标在最前，折叠箭头跟在文字后面', () => {
    const root = render(container, { loading: true, startedAt: Date.now(), children: '推理文本' });
    const header = container.querySelector('.wayang-thinking-header') as HTMLElement;
    const icons = [...header.querySelectorAll('[data-icon]')];
    expect(icons.map((icon) => icon.getAttribute('data-icon'))).toEqual(['brain', 'chevron']);
    // 图标夹着文字：大脑是第一个子节点，箭头是最后一个。
    expect(header.firstElementChild).toBe(icons[0]);
    expect(header.lastElementChild).toBe(icons[1]);
    // 进行中：大脑带进行色；结束后回到灰字。
    expect(icons[0].classList.contains('text-sky')).toBe(true);
    act(() => {
      root.render(<Thinking loading={false} startedAt={Date.now()} durationMs={1_000} children="推理文本" />);
    });
    expect(container.querySelector('[data-icon="brain"]')?.classList.contains('text-sky')).toBe(false);

    act(() => root.unmount());
  });

  it('同一 mount 内结束：durationMs 已知时定格为权威记录值', () => {
    const root = render(container, { loading: true, startedAt: Date.now(), children: '推理文本' });
    act(() => {
      vi.advanceTimersByTime(5_000);
    });
    expect(headerText(container)).toBe('思考中 5s');

    // 结束：记录的 durationMs=4.2s 覆盖最后一次 tick（5s）。
    act(() => {
      root.render(<Thinking loading={false} startedAt={Date.now()} durationMs={4_200} children="推理文本" />);
    });
    expect(headerText(container)).toBe('已思考 4s');

    // 定格后不再随时间变化。
    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    expect(headerText(container)).toBe('已思考 4s');

    act(() => root.unmount());
  });

  it('挂载即完成：有 durationMs 显示秒数，无 timing 的历史数据退化为「已思考」', () => {
    render(container, { loading: false, durationMs: 65_000, children: '推理文本' });
    expect(headerText(container)).toBe('已思考 1m 5s');

    const legacy = document.createElement('div');
    document.body.appendChild(legacy);
    render(legacy, { loading: false, children: '推理文本' });
    expect(headerText(legacy)).toBe('已思考');
    legacy.remove();
  });

  it('显式 title 传入时完全优先', () => {
    render(container, { loading: true, startedAt: Date.now(), title: '自定义标题', children: '推理文本' });
    expect(headerText(container)).toBe('自定义标题');
  });
});

/**
 * 内容区限高、超出滚动（推理流式长出来时框不能一直往下撑）。
 * happy-dom 没有布局：滚动尺寸由测试给，钉住的是「跟着最新一行 / 不打扰 / 归零」三步。
 */
describe('Thinking — 内容区限高与滚动', () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(() => {
    container.remove();
  });

  const size = (el: HTMLElement, scrollHeight: number): void => {
    Object.defineProperty(el, 'scrollHeight', { get: () => scrollHeight, configurable: true });
    Object.defineProperty(el, 'clientHeight', { get: () => 240, configurable: true });
  };

  it('内容区限高，超出在框内滚动', () => {
    const root = render(container, { loading: true, children: '推理文本' });
    const content = container.querySelector<HTMLElement>('[data-testid="thinking-content"]')!;
    expect(content.className).toContain('max-h-60');
    expect(content.className).toContain('overflow-y-auto');
    act(() => root.unmount());
  });

  it('进行中跟着最新一行；用户往上翻了就不打扰；结束后归零', () => {
    const root = render(container, { loading: true, children: '第一段' });
    const content = container.querySelector<HTMLElement>('[data-testid="thinking-content"]')!;
    size(content, 500);
    content.scrollTop = 260; // pinned to the bottom

    // More reasoning streamed in: stays pinned to the new bottom.
    size(content, 900);
    act(() => {
      root.render(<Thinking loading children="第一段第二段" />);
    });
    expect(content.scrollTop).toBe(900);

    // The user scrolled up to re-read: new text must not yank them back down.
    act(() => {
      content.scrollTop = 200;
      content.dispatchEvent(new Event('scroll'));
    });
    size(content, 1500);
    act(() => {
      root.render(<Thinking loading children="第一段第二段第三段" />);
    });
    expect(content.scrollTop).toBe(200);

    // Done: back to the top, so the next expand starts from the beginning.
    act(() => {
      root.render(<Thinking loading={false} children="第一段第二段第三段" />);
    });
    expect(content.scrollTop).toBe(0);

    act(() => root.unmount());
  });
});

describe('Thinking — 加载指示不在组件里', () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(() => {
    container.remove();
  });

  it('loading 态只变标题和耗时，不画跳动圆点（圆点统一由列表放在尾部）', () => {
    render(container, { loading: true, startedAt: Date.now(), children: '推理文本' });
    expect(headerText(container)).toContain('思考中');
    expect(container.querySelector('.wayang-loading-dots')).toBeNull();
  });

  it('显式传 ReactNode 时仍作为加载区内容渲染', () => {
    const root = render(container, { loading: true, children: '推理文本' });
    act(() => {
      root.render(<Thinking loading={<span data-testid="custom-loader" />} children="推理文本" />);
    });
    expect(container.querySelector('[data-testid="custom-loader"]')).not.toBeNull();
  });
});
