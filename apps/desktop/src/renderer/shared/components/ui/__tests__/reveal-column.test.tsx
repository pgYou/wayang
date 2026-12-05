// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { byTestId } from '@/renderer/shared/lib/__tests__/anchors';
import { RevealColumn } from '../reveal-column';

/**
 * 可展开的一栏：宽度是运行期写上去的（0 ↔ 目标宽度），过渡期间裁切、到位后放开；
 * 内容钉在右缘、宽度钉死（过渡中不重排）。
 */

describe('RevealColumn', () => {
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

  const render = (open: boolean, instant = false): void => {
    act(() => {
      root.render(
        <RevealColumn testId="column" open={open} width={296} instant={instant} className="pinned" innerClassName="inner">
          <div data-testid="content">内容</div>
        </RevealColumn>,
      );
    });
  };
  const column = (): HTMLElement => byTestId('column', container);
  /** The width transition's end, as the browser reports it (propertyName on the event object). */
  const widthTransitionEnd = (): Event => Object.assign(new Event('transitionend', { bubbles: true }), { propertyName: 'width' });
  const settle = (): void => {
    act(() => {
      column().dispatchEvent(widthTransitionEnd());
    });
  };

  it('open at mount: the target width straight away, nothing to clip', () => {
    render(true);
    const el = column();
    expect(el.dataset.open).toBe('open');
    expect(el.dataset.settled).toBe('true');
    expect(el.style.width).toBe('296px');
    expect(el.classList.contains('pinned')).toBe(true);
    const inner = el.firstElementChild as HTMLElement;
    expect(inner.classList.contains('wayang-reveal-column__inner')).toBe(true);
    expect(inner.classList.contains('inner')).toBe(true);
    expect(inner.style.width).toBe('296px');
    expect(byTestId('content', container).textContent).toBe('内容');
  });

  it('closed: zero width and clipped, whatever the transition events say', () => {
    render(false);
    expect(column().dataset.open).toBe('closed');
    expect(column().style.width).toBe('0px');
    settle();
    expect(column().dataset.settled).toBe('false');
  });

  it('toggling animates the width and stays clipped until the width transition ends', () => {
    render(true);
    render(false);
    expect(column().dataset.settled).toBe('false');
    expect(column().style.width).toBe('0px');
    render(true);
    expect(column().style.width).toBe('296px');
    expect(column().dataset.settled).toBe('false');
    settle();
    expect(column().dataset.settled).toBe('true');
  });

  it('ignores transitionend events that bubble up from the content', () => {
    render(true);
    render(false);
    render(true);
    act(() => {
      byTestId('content', container).dispatchEvent(widthTransitionEnd());
    });
    expect(column().dataset.settled).toBe('false');
  });

  it('instant toggles (dragging) skip the transition and count as settled', () => {
    render(true, true);
    expect(column().dataset.instant).toBe('true');
    render(false, true);
    expect(column().style.width).toBe('0px');
    render(true, true);
    expect(column().style.width).toBe('296px');
    expect(column().dataset.settled).toBe('true');
  });

  it('with reduced motion preferred a toggle counts as settled at once — the CSS turns the transition off, so no end event will come', () => {
    const matchMedia = vi.spyOn(window, 'matchMedia').mockReturnValue({ matches: true } as MediaQueryList);
    try {
      render(true);
      render(false);
      render(true);
      expect(column().style.width).toBe('296px');
      expect(column().dataset.instant).toBe('false');
      expect(column().dataset.settled).toBe('true');
    } finally {
      matchMedia.mockRestore();
    }
  });

  it('with widthVar the open width is that CSS variable on both layers, so a media query can drive it', () => {
    act(() => {
      root.render(
        <RevealColumn testId="column" open={false} widthVar="--panel-width">
          <div>内容</div>
        </RevealColumn>,
      );
    });
    expect(column().style.width).toBe('0px');
    act(() => {
      root.render(
        <RevealColumn testId="column" open widthVar="--panel-width">
          <div>内容</div>
        </RevealColumn>,
      );
    });
    expect(column().style.width).toBe('var(--panel-width)');
    expect((column().firstElementChild as HTMLElement).style.width).toBe('var(--panel-width)');
  });

  it('a width change while open is applied to both layers', () => {
    render(true);
    act(() => {
      root.render(
        <RevealColumn testId="column" open width={480}>
          <div>内容</div>
        </RevealColumn>,
      );
    });
    expect(column().style.width).toBe('480px');
    expect((column().firstElementChild as HTMLElement).style.width).toBe('480px');
  });
});
