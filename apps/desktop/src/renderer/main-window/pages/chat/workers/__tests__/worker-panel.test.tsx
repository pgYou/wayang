// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import type { ActiveWorkerInfo, ConversationEntry } from '@wayang-ai/protocol';
import { EEntryType, ESignalSubtype, type SignalEntry } from '@wayang-ai/protocol/types/conversation';
import { wayangStore } from '@/renderer/shared/lib/store';
import { byTestId, queryByTestId } from '@/renderer/shared/lib/__tests__/anchors';
import { WorkerPanel } from '../worker-panel';
import type { WorkerPanelController } from '../use-worker-panel';

/**
 * worker 卡片面板：悬浮态（一张磨砂半透明的玻璃片）和固定态（占宽度的一栏）。两种形态出的是
 * 同一套卡片、内容都从顶部开始——面板里没有按钮，图钉 / × 在 header 的指示器旁边。
 * 第三行的进展来自 store 里的进度信号。
 */

// 2026-11-30 20:00 local: the fixtures are stamped that day, so times print without a date.
const NOW = new Date(2026, 10, 30, 20, 0).getTime();
/** A conversation slice value as the server sends it: a tail page (issue 124). */
const page = (entries: unknown[]): unknown => ({ entries, pending: null, before: null, after: null, found: true });

const START = new Date(2026, 10, 30, 8, 10).getTime();

const WORKERS: ActiveWorkerInfo[] = [
  { workerId: 'w1', taskId: 't1', startedAt: START, workerType: 'puppet', taskTitle: '重试归档慢查询日志', emoji: '🧸', status: 'running' },
  { workerId: 'w2', taskId: 't2', startedAt: START, workerType: 'claude-code', taskTitle: '给冷数据补建索引', emoji: '🤖', status: 'running' },
];

const progressEntry = (workerId: string, content: string, minute: number): ConversationEntry =>
  ({
    type: EEntryType.Signal,
    subtype: ESignalSubtype.WorkerProgress,
    uuid: `p-${workerId}-${minute}`,
    parentUuid: null,
    sessionId: 's-1',
    timestamp: `2026-11-30T08:${String(minute).padStart(2, '0')}:00.000`,
    workerId,
    taskId: `t-${workerId}`,
    taskTitle: '任务',
    content,
  }) as SignalEntry;

function makeController(overrides: Partial<WorkerPanelController> = {}): WorkerPanelController {
  return {
    mode: 'hidden',
    floatingMounted: false,
    floatingClosing: false,
    side: { tabs: [], activeTab: null },
    sideOpen: false,
    sideMounted: false,
    sideWidth: 400,
    resizing: false,
    indicatorProps: { onMouseEnter: vi.fn(), onMouseLeave: vi.fn(), onClick: vi.fn() },
    floatingProps: { onMouseEnter: vi.fn(), onMouseLeave: vi.fn() },
    pin: vi.fn(),
    close: vi.fn(),
    openWorker: vi.fn(),
    selectTab: vi.fn(),
    closeTab: vi.fn(),
    setSideWidth: vi.fn(),
    setResizing: vi.fn(),
    reset: vi.fn(),
    ...overrides,
  } as WorkerPanelController;
}

describe('WorkerPanel', () => {
  let root: Root;
  let container: HTMLElement;

  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    wayangStore.applyState({ target: 'controllerAgent', path: 'conversation', data: page([]) });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.useRealTimers();
  });

  const render = (controller: WorkerPanelController, workers = WORKERS): void => {
    act(() => {
      root.render(<WorkerPanel panel={controller} workers={workers} />);
    });
  };

  it('hidden: nothing floats; the pinned column is there but closed — and empty, so nothing re-renders while it is hidden', () => {
    render(makeController());
    expect(queryByTestId('worker-panel-floating', container)).toBeNull();
    const pinned = byTestId('worker-panel-pinned', container);
    expect(pinned.dataset.open).toBe('closed');
    expect(pinned.textContent).toBe('');
    expect(container.querySelectorAll('[data-testid^="worker-card-"]')).toHaveLength(0);
    // Showing it mounts the cards; hiding it again takes them back out once the width has settled.
    render(makeController({ mode: 'pinned' }));
    expect(container.querySelectorAll('[data-testid^="worker-card-"]')).toHaveLength(2);
    render(makeController());
    expect(container.querySelectorAll('[data-testid^="worker-card-"]')).toHaveLength(2);
    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(container.querySelectorAll('[data-testid^="worker-card-"]')).toHaveLength(0);
  });

  it('floating: a frosted sheet above the header, carrying the cards; its hover handlers reach the controller', () => {
    const controller = makeController({ mode: 'floating', floatingMounted: true });
    render(controller);
    const floating = byTestId('worker-panel-floating', container);
    expect(floating.classList.contains('wayang-worker-floating')).toBe(true);
    expect(byTestId('worker-list-floating', container)).not.toBeNull();
    // No controls live inside the panel (the pin / × sit next to the indicator in the header):
    // the only buttons are the cards themselves.
    expect(Array.from(floating.querySelectorAll('button')).map((b) => b.dataset.testid)).toEqual(['worker-card-w1', 'worker-card-w2']);

    act(() => {
      floating.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: document.body }));
    });
    expect(controller.floatingProps.onMouseEnter).toHaveBeenCalledTimes(1);
    act(() => {
      floating.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body }));
    });
    expect(controller.floatingProps.onMouseLeave).toHaveBeenCalledTimes(1);
  });

  it('floating with no workers: the sheet says so instead of being an empty bubble', () => {
    render(makeController({ mode: 'floating', floatingMounted: true }), []);
    expect(byTestId('worker-panel-floating-empty', container).textContent).toBe('没有运行中的 worker');
  });

  it('floating, closing: the fade-out class is on', () => {
    render(makeController({ mode: 'pinned', floatingMounted: true, floatingClosing: true }));
    expect(byTestId('worker-panel-floating', container).classList.contains('wayang-worker-floating--closing')).toBe(true);
  });

  it('pinned: the column is open and there is no floating sheet', () => {
    render(makeController({ mode: 'pinned' }));
    expect(queryByTestId('worker-panel-floating', container)).toBeNull();
    const pinned = byTestId('worker-panel-pinned', container);
    expect(pinned.dataset.open).toBe('open');
    expect(pinned.classList.contains('wayang-worker-panel')).toBe(true);
    expect(byTestId('worker-list-pinned', container)).not.toBeNull();
  });

  it('cards: one per worker — title, emoji + type + elapsed, and the latest progress with its time first', () => {
    wayangStore.applyState({
      target: 'controllerAgent',
      path: 'conversation', data: page([progressEntry('w1', '待归档 2.1 TB，按天打包中', 12), progressEntry('w1', '已打包 11 月，共 380 GB', 19)],)
    });
    render(makeController({ mode: 'pinned' }));
    const card = byTestId('worker-card-w1', container);
    expect(card.querySelector('.wayang-worker-card__title')?.textContent).toBe('重试归档慢查询日志');
    expect(card.querySelector('.wayang-worker-card__meta')?.textContent).toBe('🧸 puppet · 已运行 11 小时 50 分');
    const [time, text] = Array.from(byTestId('worker-progress-current', card).children);
    expect(time.textContent).toBe('08:19');
    expect(text.textContent).toBe('已打包 11 月，共 380 GB');
    // A worker that never reported keeps its height with a placeholder.
    expect(byTestId('worker-card-w2', container).querySelector('.wayang-worker-progress--empty')?.textContent).toBe('尚无进展上报');
  });

  it('clicking a card opens that worker', () => {
    const controller = makeController({ mode: 'pinned' });
    render(controller);
    act(() => {
      byTestId('worker-card-w2', container).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
    expect(controller.openWorker).toHaveBeenCalledWith('w2');
  });

  it('pinned with no workers says so instead of showing an empty list', () => {
    render(makeController({ mode: 'pinned' }), []);
    expect(byTestId('worker-panel-pinned-empty', container).textContent).toBe('没有运行中的 worker');
  });
});
