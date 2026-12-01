// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { byTestId } from '@/renderer/shared/lib/__tests__/anchors';
import { clampSideWidth, useWorkerPanel, SIDE_MAX_WIDTH, SIDE_MIN_WIDTH, type WorkerPanelController } from '../use-worker-panel';

/**
 * 卡片面板与侧边页的开关状态：hover 出悬浮、离开延迟收起、点击固定 / 收起；侧边页的 tab。
 * 计时全部走假时钟。
 */

let latest: WorkerPanelController;

function Harness() {
  const panel = useWorkerPanel();
  latest = panel;
  return (
    <div>
      <button
        type="button"
        data-testid="indicator"
        onMouseEnter={panel.indicatorProps.onMouseEnter}
        onMouseLeave={panel.indicatorProps.onMouseLeave}
        onClick={panel.indicatorProps.onClick}
      >
        indicator
      </button>
      <button type="button" data-testid="floating" onMouseEnter={panel.floatingProps.onMouseEnter} onMouseLeave={panel.floatingProps.onMouseLeave}>
        floating
      </button>
      <button type="button" data-testid="pin" onClick={panel.pin}>
        pin
      </button>
      <button type="button" data-testid="close" onClick={panel.close}>
        close
      </button>
      <button type="button" data-testid="open-a" onClick={() => panel.openWorker('a')}>
        open a
      </button>
      <button type="button" data-testid="open-b" onClick={() => panel.openWorker('b')}>
        open b
      </button>
      <button type="button" data-testid="tab-a" onClick={() => panel.selectTab('a')}>
        tab a
      </button>
      <button type="button" data-testid="close-tab-a" onClick={() => panel.closeTab('a')}>
        close a
      </button>
      <button type="button" data-testid="close-tab-b" onClick={() => panel.closeTab('b')}>
        close b
      </button>
      <button type="button" data-testid="reset" onClick={panel.reset}>
        reset
      </button>
    </div>
  );
}

describe('useWorkerPanel', () => {
  let root: Root;
  let container: HTMLElement;

  beforeEach(() => {
    vi.useFakeTimers();
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root.render(<Harness />);
    });
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.useRealTimers();
  });

  const fire = (testId: string, type: 'mouseover' | 'mouseout' | 'click'): void => {
    act(() => {
      const related = type === 'click' ? undefined : document.body;
      byTestId(testId, container).dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, relatedTarget: related }));
    });
  };
  const advance = (ms: number): void => {
    act(() => {
      vi.advanceTimersByTime(ms);
    });
  };

  it('starts hidden; hovering the indicator floats the panel, leaving hides it after the delay', () => {
    expect(latest.mode).toBe('hidden');
    expect(latest.floatingMounted).toBe(false);

    fire('indicator', 'mouseover');
    expect(latest.mode).toBe('floating');
    expect(latest.floatingMounted).toBe(true);
    expect(latest.floatingClosing).toBe(false);

    fire('indicator', 'mouseout');
    advance(179);
    expect(latest.mode).toBe('floating');
    advance(1);
    expect(latest.mode).toBe('hidden');
    // It fades out first, then unmounts.
    expect(latest.floatingClosing).toBe(true);
    expect(latest.floatingMounted).toBe(true);
    advance(180);
    expect(latest.floatingMounted).toBe(false);
    expect(latest.floatingClosing).toBe(false);
  });

  it('moving from the indicator into the panel keeps it; leaving the panel starts the delay again', () => {
    fire('indicator', 'mouseover');
    fire('indicator', 'mouseout');
    advance(100);
    fire('floating', 'mouseover');
    advance(500);
    expect(latest.mode).toBe('floating');
    fire('floating', 'mouseout');
    advance(180);
    expect(latest.mode).toBe('hidden');
  });

  it('hovering while pinned changes nothing; hovering again once hidden floats again', () => {
    fire('indicator', 'click');
    expect(latest.mode).toBe('pinned');
    fire('indicator', 'mouseout');
    advance(1000);
    expect(latest.mode).toBe('pinned');
    fire('indicator', 'click');
    expect(latest.mode).toBe('hidden');
    fire('indicator', 'mouseover');
    expect(latest.mode).toBe('floating');
  });

  it('the pin turns a floating panel into a pinned one; close returns to hover-only', () => {
    fire('indicator', 'mouseover');
    fire('pin', 'click');
    expect(latest.mode).toBe('pinned');
    advance(180);
    expect(latest.floatingMounted).toBe(false);
    fire('close', 'click');
    expect(latest.mode).toBe('hidden');
  });

  it('side page: one tab per worker, the opened one active; closing the active one moves left', () => {
    expect(latest.side).toEqual({ tabs: [], activeTab: null });
    expect(latest.sideOpen).toBe(false);
    fire('open-a', 'click');
    expect(latest.side).toEqual({ tabs: ['a'], activeTab: 'a' });
    expect(latest.sideOpen).toBe(true);
    advance(0);
    expect(latest.sideMounted).toBe(true);
    fire('open-b', 'click');
    expect(latest.side).toEqual({ tabs: ['a', 'b'], activeTab: 'b' });
    // Opening a worker that already has a tab just switches to it.
    fire('open-a', 'click');
    expect(latest.side).toEqual({ tabs: ['a', 'b'], activeTab: 'a' });
    fire('tab-a', 'click');
    fire('close-tab-a', 'click');
    expect(latest.side).toEqual({ tabs: ['b'], activeTab: 'b' });
    fire('close-tab-b', 'click');
    expect(latest.side).toEqual({ tabs: [], activeTab: null });
    expect(latest.sideOpen).toBe(false);
    // The page stays mounted until its width transition is over.
    expect(latest.sideMounted).toBe(true);
    advance(320);
    expect(latest.sideMounted).toBe(false);
  });

  it('closing an unknown tab or selecting the active one is a no-op', () => {
    fire('open-a', 'click');
    const before = latest.side;
    fire('close-tab-b', 'click');
    fire('tab-a', 'click');
    expect(latest.side).toBe(before);
  });

  it('reset clears the panel and the tabs (new session)', () => {
    fire('open-a', 'click');
    fire('indicator', 'click');
    fire('reset', 'click');
    expect(latest.mode).toBe('hidden');
    expect(latest.side).toEqual({ tabs: [], activeTab: null });
  });
});

describe('clampSideWidth', () => {
  it('keeps the side page inside its range and leaves the conversation room', () => {
    expect(clampSideWidth(200, 1180)).toBe(SIDE_MIN_WIDTH);
    expect(clampSideWidth(900, 1180)).toBe(SIDE_MAX_WIDTH);
    expect(clampSideWidth(333.6, 1180)).toBe(334);
    expect(clampSideWidth(600, 900)).toBe(480);
  });
});
