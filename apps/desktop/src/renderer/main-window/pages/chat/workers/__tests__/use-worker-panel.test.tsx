// @vitest-environment happy-dom
import { observer } from 'mobx-react-lite';
import { StoreProvider, createUiStore } from '@/renderer/main-window/stores/ui-store';
import { clampSideWidth, SIDE_MAX_WIDTH, SIDE_MIN_WIDTH } from '@/renderer/main-window/components/side-panel';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { byTestId } from '@/renderer/shared/lib/__tests__/anchors';
import { useWorkerPanel, type WorkerPanelController } from '../use-worker-panel';

/**
 * 卡片面板与侧边页的开关状态：hover 出悬浮、离开延迟收起、点击打开列表；侧边页的 tab。
 * 计时全部走假时钟。
 */

let latest: WorkerPanelController;

const Harness = observer(function Harness() {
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
      <button type="button" data-testid="toggle" onClick={panel.toggleSide}>toggle</button>
    </div>
  );
});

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
      root.render(<StoreProvider store={createUiStore()}><Harness /></StoreProvider>);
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

  it('opens a single list tab and keeps it through collapse', () => {
    fire('indicator', 'mouseover');
    fire('indicator', 'click');
    fire('indicator', 'click');
    expect(latest.mode).toBe('hidden');
    expect(latest.side.tabs).toMatchObject([{ kind: 'workers', segment: 'active' }]);
    fire('toggle', 'click');
    expect(latest.sideOpen).toBe(false);
    expect(latest.sideMounted).toBe(true);
    advance(320);
    expect(latest.sideMounted).toBe(false);
    fire('toggle', 'click');
    expect(latest.side.activeTab).toBe('workers');
  });

  it('deduplicates worker tabs, closes to the left and falls back to Home', () => {
    const { sideTabs } = createUiStore().sessionView;
    for (const workerId of ['a', 'b', 'b']) sideTabs.open({ kind: 'worker', workerId });
    expect(sideTabs.tabs).toHaveLength(2);
    sideTabs.close('worker:b');
    expect(sideTabs.activeTab).toBe('worker:a');
    sideTabs.close('worker:a');
    expect(sideTabs.activeTab).toBeNull();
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
