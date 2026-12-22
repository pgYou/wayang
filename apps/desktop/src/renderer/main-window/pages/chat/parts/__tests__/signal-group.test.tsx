// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { ESignalSubtype } from '@wayang-ai/protocol/types/conversation';
import type { DisplayItem } from '@/renderer/shared/lib/display';
import { byTestId } from '@/renderer/shared/lib/__tests__/anchors';
import { SignalGroup } from '../signal-group';
import { REVEAL_ITEM_EVENT, revealGroupOf } from '../../signal-groups';

/**
 * Signal 组的壳（parts/signal-group）：一行组头（Activity 图标、概要、历时、箭头），
 * 展开后行照常平铺；组头吸顶。Collapse 的内容常驻 DOM，所以收起态用 data-state 断言。
 */

const signal = (id: string, subtype: ESignalSubtype, timestamp: number): DisplayItem => ({
  id,
  timestamp,
  read: true,
  role: 'signal',
  subtype,
  content: '',
});

const ITEMS = [signal('s1', ESignalSubtype.PermissionRequest, 1_000), signal('s2', ESignalSubtype.WorkerCompleted, 144_000)];

const click = (el: Element): void => {
  act(() => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  });
};

type OpenChange = (id: string, open: boolean) => void;

describe('SignalGroup', () => {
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
    vi.useRealTimers();
  });

  const render = (open: boolean, onOpenChange: OpenChange = vi.fn()): void => {
    act(() => {
      root.render(
        <SignalGroup id="s1" items={ITEMS} open={open} onOpenChange={onOpenChange}>
          <div data-testid="row-body">组内的一行</div>
        </SignalGroup>,
      );
    });
  };

  it('collapsed: one muted header line — Activity icon first, the summary with its duration, the chevron last', () => {
    render(false);
    const group = byTestId('signal-group', container);
    expect(group.getAttribute('data-state')).toBe('closed');
    const toggle = byTestId('signal-group-toggle', container);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.textContent).toContain('处理 1 次权限审批，1 个任务完成');
    expect(toggle.textContent).toContain('历时 2 分 23 秒');
    expect(toggle.getAttribute('title')).toBe('处理 1 次权限审批，1 个任务完成');
    const icons = [...toggle.querySelectorAll('svg')];
    expect(icons.map((icon) => icon.getAttribute('class'))).toEqual([expect.stringContaining('lucide-activity'), expect.stringContaining('lucide-chevron-right')]);
    expect(toggle.firstElementChild).toBe(icons[0]);
    expect(toggle.lastElementChild).toBe(icons[1]);
    // The chevron points right while closed; the header is sticky-ready but draws no divider.
    expect(icons[1].getAttribute('class')).not.toContain('rotate-90');
    const bar = toggle.parentElement as HTMLElement;
    expect(bar.className).toContain('sticky');
    expect(bar.className).not.toContain('border-b');
  });

  it('the rows stay in the DOM while collapsed, so nothing opened inside is lost', () => {
    render(false);
    expect(byTestId('row-body', container).textContent).toBe('组内的一行');
  });

  it('the header toggles the group through onOpenChange(id, open)', () => {
    const onOpenChange = vi.fn<OpenChange>();
    render(false, onOpenChange);
    click(byTestId('signal-group-toggle', container));
    expect(onOpenChange).toHaveBeenCalledTimes(1);
    expect(onOpenChange).toHaveBeenCalledWith('s1', true);
  });

  it('open: chevron turned down, the header sticks with a divider under it, the rows laid out', () => {
    render(true);
    const group = byTestId('signal-group', container);
    expect(group.getAttribute('data-state')).toBe('open');
    const toggle = byTestId('signal-group-toggle', container);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(toggle.lastElementChild?.getAttribute('class')).toContain('rotate-90');
    const bar = toggle.parentElement as HTMLElement;
    // 吸顶贴着滚动容器的 padding-top（24px），也就是 header 下沿渐隐遮罩之下；偏移本身为 0
    //（Chromium 从内容区算 top，容器的 padding 已经把组头顶在那里了）。底色不透明。
    expect(bar.className).toContain('top-0');
    expect(bar.className).toContain('bg-background');
    expect(bar.className).toContain('border-b');
    // 组内的行与列本身同一个 12px 间距，不套卡片。
    const rows = byTestId('row-body', container).parentElement as HTMLElement;
    expect(rows.className).toContain('gap-3');
  });

  it('a reveal event bubbling up from a row asks to open the group', () => {
    const onOpenChange = vi.fn<OpenChange>();
    render(false, onOpenChange);
    act(() => {
      byTestId('row-body', container).dispatchEvent(new CustomEvent(REVEAL_ITEM_EVENT, { bubbles: true }));
    });
    expect(onOpenChange).toHaveBeenCalledWith('s1', true);
  });

  it('revealGroupOf: nothing to do outside a group or in an open one; a closed group is asked to open and settles', async () => {
    vi.useFakeTimers();
    const onOpenChange = vi.fn<OpenChange>();
    render(false, onOpenChange);
    const row = byTestId('row-body', container);
    const group = byTestId('signal-group', container);

    // Closed group: the event goes out, the promise settles once the expand animation is over.
    let settled = false;
    let opening = revealGroupOf(row);
    expect(opening).not.toBeNull();
    void opening?.then(() => {
      settled = true;
    });
    expect(onOpenChange).toHaveBeenCalledWith('s1', true);
    expect(settled).toBe(false);
    act(() => {
      vi.advanceTimersByTime(359);
    });
    expect(settled).toBe(false);
    // The settle lands as a microtask: let it run inside the act scope.
    await act(async () => {
      vi.advanceTimersByTime(1);
    });
    expect(settled).toBe(true);

    // transitionend ends the wait early.
    opening = revealGroupOf(row);
    let early = false;
    void opening?.then(() => {
      early = true;
    });
    await act(async () => {
      group.dispatchEvent(new Event('transitionend', { bubbles: true }));
    });
    expect(early).toBe(true);

    // Open group / no group at all: null, and the caller goes ahead synchronously.
    act(() => {
      root.render(
        <SignalGroup id="s1" items={ITEMS} open onOpenChange={onOpenChange}>
          <div data-testid="row-body">组内的一行</div>
        </SignalGroup>,
      );
    });
    expect(revealGroupOf(byTestId('row-body', container))).toBeNull();
    const loose = document.createElement('div');
    document.body.appendChild(loose);
    try {
      expect(revealGroupOf(loose)).toBeNull();
    } finally {
      loose.remove();
    }
  });
});

/**
 * 贴顶检测：组头前的哨兵滚过滚动容器内容区的上沿（容器上沿 + padding-top）→ 组头标记为
 * 贴顶（wayang-signal-group-stuck：往上铺一条页面底色的阴影，盖住遮罩与组头之间漏出的行）。
 * 只在展开时观察；没贴顶时组头上面是上一行的下半截，不能盖。
 */
describe('SignalGroup — stuck header', () => {
  interface Observed {
    callback: IntersectionObserverCallback;
    options: IntersectionObserverInit | undefined;
    observe: ReturnType<typeof vi.fn>;
    disconnect: ReturnType<typeof vi.fn>;
  }
  let observers: Observed[];
  let root: Root;
  let container: HTMLElement;
  let scroller: HTMLElement;

  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    observers = [];
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        observe = vi.fn();
        disconnect = vi.fn();
        constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
          observers.push({ callback, options, observe: this.observe, disconnect: this.disconnect });
        }
      },
    );
    // A scroller that pads its top by 24px: the header sticks at its content top (48 + 24).
    scroller = document.createElement('div');
    document.body.appendChild(scroller);
    // happy-dom lays nothing out: the scroller reports the box we hand it.
    scroller.getBoundingClientRect = () => ({ top: 48, bottom: 713 }) as DOMRect;
    container = document.createElement('div');
    scroller.appendChild(container);
    root = createRoot(container);
    const originalComputed = globalThis.getComputedStyle;
    vi.stubGlobal(
      'getComputedStyle',
      (el: Element) => (el === scroller ? { overflowY: 'auto', paddingTop: '24px' } : originalComputed(el)),
    );
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    scroller.remove();
    vi.unstubAllGlobals();
  });

  const renderAt = (open: boolean): void => {
    act(() => {
      root.render(
        <SignalGroup id="s1" items={ITEMS} open={open} onOpenChange={vi.fn()}>
          <div>组内的一行</div>
        </SignalGroup>,
      );
    });
  };
  /** One observer report: the sentinel's top edge, against a scroller whose top edge is at 48. */
  const report = (index: number, top: number): void => {
    const entry = { boundingClientRect: { top }, rootBounds: { top: 48 } } as unknown as IntersectionObserverEntry;
    act(() => {
      observers[index].callback([entry], {} as IntersectionObserver);
    });
  };
  const shadowed = (): boolean => byTestId('signal-group-bar', container).classList.contains('wayang-signal-group-stuck');

  it('open: the sentinel is watched against the scroller; stuck once it rises above the content top', () => {
    renderAt(true);
    expect(observers).toHaveLength(1);
    const sentinel = byTestId('signal-group', container).firstElementChild as HTMLElement;
    expect(sentinel.getAttribute('aria-hidden')).toBe('true');
    expect(observers[0].observe).toHaveBeenCalledWith(sentinel);
    expect(observers[0].options?.root).toBe(scroller);
    // The watch starts at the content top, not the scrollport top: a zero-height target keeps a
    // ratio of 1 while it sits in the scroller's top padding, so without the negative rootMargin
    // no report would come in while the header is already stuck.
    expect(observers[0].options?.rootMargin).toBe('-24px 0px 0px 0px');
    expect(shadowed()).toBe(false);

    // Resting exactly on the content top (48 + 24): nothing has passed under the header yet.
    report(0, 72);
    expect(shadowed()).toBe(false);
    // Still inside the scrollport, but above the content top: the header is stuck.
    report(0, 60);
    expect(shadowed()).toBe(true);
    // Scrolled back down: resting again.
    report(0, 140);
    expect(shadowed()).toBe(false);
    // The group still below the viewport: the sentinel is outside the watch area, not stuck.
    report(0, 900);
    expect(shadowed()).toBe(false);
  });

  it('closed: nothing is watched and nothing is shadowed', () => {
    renderAt(false);
    expect(observers).toHaveLength(0);
    expect(shadowed()).toBe(false);
  });

  it('closing the group stops watching and drops the shadow', () => {
    renderAt(true);
    report(0, 60);
    expect(shadowed()).toBe(true);
    renderAt(false);
    expect(observers[0].disconnect).toHaveBeenCalledTimes(1);
    expect(shadowed()).toBe(false);
  });
});

/**
 * live 组的「历时」走表（docs/develop/desktop-v1.1.1/elapsed-timer-realtime.md §3.2–3.3）：
 * live 时按「首行 → now」现算、每 500ms 一拍；live 翻 false 定格回「末 − 首」；
 * 1 秒门槛与时间戳校验在 live 下照旧。
 */
describe('SignalGroup live duration', () => {
  const T0 = 1_700_000_000_000;
  const at = (id: string, timestamp: number): DisplayItem => signal(id, ESignalSubtype.WorkerProgress, timestamp);
  const LIVE_ITEMS = [at('s1', T0), at('s2', T0 + 2_000)];
  let root: Root;
  let container: HTMLElement;

  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.useFakeTimers();
    // 挂载时刻 = 首行之后 3.5s：一拍后整 4 秒。
    vi.setSystemTime(T0 + 3_500);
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

  const render = (items: DisplayItem[], live: boolean): void => {
    act(() => {
      root.render(
        <SignalGroup id={items[0]?.id ?? 's1'} items={items} open={false} onOpenChange={vi.fn()} live={live}>
          <div data-testid="row-body">组内的一行</div>
        </SignalGroup>,
      );
    });
  };
  const duration = (): string => byTestId('signal-group-toggle', container).textContent ?? '';

  it('live: ticks every 500ms from the first row to now; live off freezes it back on last − first and clears the timer', () => {
    render(LIVE_ITEMS, true);
    expect(duration()).toContain('历时 3 秒');
    // 假时钟是整拍：3.5s → 4.0s → 4.5s → 5.0s，文案按整秒向下取整，所以每两拍翻一个数。
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(duration()).toContain('历时 4 秒');
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(duration()).toContain('历时 4 秒');
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(duration()).toContain('历时 5 秒');

    // 停表：回到 末−首；之后时间再走也不变（interval 已清）。
    render(LIVE_ITEMS, false);
    expect(duration()).toContain('历时 2 秒');
    act(() => {
      vi.advanceTimersByTime(5_000);
    });
    expect(duration()).toContain('历时 2 秒');
  });

  it('live keeps the gates: under a second since the first row, or a bad timestamp, shows nothing', () => {
    render([at('s1', T0 + 3_000), at('s2', T0 + 3_200)], true);
    expect(duration()).not.toContain('历时');
    // 过 1 秒才出现。
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(duration()).toContain('历时 1 秒');

    render([{ ...at('s1', Number.NaN) }, at('s2', T0 + 2_000)], true);
    expect(duration()).not.toContain('历时');
  });
});
