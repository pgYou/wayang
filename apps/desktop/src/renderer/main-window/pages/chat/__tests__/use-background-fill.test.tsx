// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach, type Mock } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { useBackgroundFill, type BackgroundFillOptions } from '../use-background-fill';
import { CONVERSATION_FILL_MAX_BATCHES } from '../use-conversation-stream';

/**
 * 会话窗口后台补齐（docs/develop/desktop-v1.1.1/conversation-window-fill.md §5）：尾部页落地后
 * 300ms 起每隔 200ms 取一批，到目标 / 到头 / 封顶 / 游标不动就停；切会话、卸载取消；前台优先。
 * fill 与落地都用 rerender 模拟（和 use-conversation-stream.test 一样用 createRoot + act）。
 */

function Probe(props: BackgroundFillOptions): null {
  useBackgroundFill(props);
  return null;
}

const TARGET = 1000;

describe('useBackgroundFill', () => {
  let root: Root;
  let container: HTMLElement;
  let fill: Mock<() => void>;

  const props = (over: Partial<BackgroundFillOptions> = {}): BackgroundFillOptions => ({
    sessionId: 's-1',
    hasEarlier: true,
    loadingEarlier: false,
    loadedCount: 200, // 尾部页已落地
    cursor: 'c-200',
    fill,
    ...over,
  });
  const render = (over?: Partial<BackgroundFillOptions>): void => {
    act(() => {
      root.render(<Probe {...props(over)} />);
    });
  };
  const advance = (ms: number): void => {
    act(() => {
      vi.advanceTimersByTime(ms);
    });
  };
  /** 一批落地：在飞 → 落地，loadedCount +200、游标前移。 */
  const land = (loadedCount: number, over: Partial<BackgroundFillOptions> = {}): void => {
    render({ ...over, loadingEarlier: true });
    render({ ...over, loadingEarlier: false, loadedCount, cursor: `c-${loadedCount}` });
  };

  beforeAll(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterAll(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  beforeEach(() => {
    vi.useFakeTimers();
    fill = vi.fn();
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    root = createRoot(container);
    vi.useRealTimers();
  });

  it('分批到目标：300ms 取第一批，之后每 200ms 一批，200→1000 恰好 4 次后不再调', () => {
    render();
    advance(299);
    expect(fill).not.toHaveBeenCalled();
    advance(1);
    expect(fill).toHaveBeenCalledTimes(1);
    for (const count of [400, 600, 800]) {
      land(count);
      advance(199);
      expect(fill).toHaveBeenCalledTimes(count / 200 - 1);
      advance(1);
      expect(fill).toHaveBeenCalledTimes(count / 200);
    }
    land(TARGET);
    advance(10_000);
    expect(fill).toHaveBeenCalledTimes(4);
  });

  it('到头即停：第 2 批后 hasEarlier 变 false → 共 2 次', () => {
    render();
    advance(300);
    land(400);
    advance(200);
    expect(fill).toHaveBeenCalledTimes(2);
    land(600, { hasEarlier: false });
    advance(10_000);
    expect(fill).toHaveBeenCalledTimes(2);
  });

  it('封顶：每批 0 条落地（游标不动、没有在飞）→ 恰好 FILL_MAX_BATCHES 次后停', () => {
    render();
    advance(10_000);
    expect(fill).toHaveBeenCalledTimes(CONVERSATION_FILL_MAX_BATCHES);
  });

  it('游标不动即停：fill 后在飞→落地但游标没变 → 不再调', () => {
    render();
    advance(300);
    expect(fill).toHaveBeenCalledTimes(1);
    render({ loadingEarlier: true });
    render({ loadingEarlier: false });
    advance(10_000);
    expect(fill).toHaveBeenCalledTimes(1);
  });

  it('前台优先：step 时有一批在飞 → 不调 fill，等 200ms 再试；在飞结束后调', () => {
    render({ loadingEarlier: true });
    advance(300);
    expect(fill).not.toHaveBeenCalled();
    advance(200);
    expect(fill).not.toHaveBeenCalled();
    render({ loadingEarlier: false });
    advance(199);
    expect(fill).not.toHaveBeenCalled();
    advance(1);
    expect(fill).toHaveBeenCalledTimes(1);
  });

  it('切会话取消：首批计时中换 sessionId → 旧 timer 清掉，新会话尾部落地后重新等 300ms', () => {
    render();
    advance(100);
    // rehydrate 清空列表，然后新会话的尾部页落地
    render({ sessionId: 's-2', loadedCount: 0, hasEarlier: false, cursor: null });
    advance(200); // 旧 timer 本该在这里（t=300）触发
    expect(fill).not.toHaveBeenCalled();
    render({ sessionId: 's-2', loadedCount: 200, hasEarlier: true, cursor: 'd-200' });
    advance(299);
    expect(fill).not.toHaveBeenCalled();
    advance(1);
    expect(fill).toHaveBeenCalledTimes(1);
  });

  it('卸载取消：unmount 后推进时间不再调 fill', () => {
    render();
    advance(100);
    act(() => {
      root.unmount();
    });
    root = createRoot(container);
    advance(10_000);
    expect(fill).not.toHaveBeenCalled();
  });

  it('空会话不启动：entries 空时不起 timer，尾部页落地后才开始等 300ms', () => {
    render({ loadedCount: 0, hasEarlier: false, cursor: null });
    advance(10_000);
    expect(fill).not.toHaveBeenCalled();
    render({ loadedCount: 200, hasEarlier: true, cursor: 'c-200' });
    advance(299);
    expect(fill).not.toHaveBeenCalled();
    advance(1);
    expect(fill).toHaveBeenCalledTimes(1);
  });

  it('fill 抛错：不冒泡成未捕获异常，视同批失败停住', () => {
    fill.mockImplementationOnce(() => undefined).mockImplementationOnce(() => {
      throw new Error('boom');
    });
    render();
    advance(300);
    expect(fill).toHaveBeenCalledTimes(1);
    land(400);
    advance(200);
    expect(fill).toHaveBeenCalledTimes(2);
    advance(10_000);
    expect(fill).toHaveBeenCalledTimes(2);
  });
});
