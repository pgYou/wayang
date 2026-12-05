// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { Composer } from '../composer';

/**
 * 输入栏卡片的高度要落到对话列容器上（--composer-height）：对话列表的底部留白据此算
 * （chat-page.scss 的 --chat-bottom），卡片长高（多行输入）列表就多让出多少。
 * happy-dom 的 ResizeObserver 是空壳（observe 什么都不做）：换成能手动触发的 mock，
 * 卡片高度经 getBoundingClientRect 给。
 */

type ResizeCallback = () => void;

let resizeCallbacks: ResizeCallback[];
let disconnect: ReturnType<typeof vi.fn>;

beforeEach(() => {
  resizeCallbacks = [];
  disconnect = vi.fn();
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: ResizeCallback) {
        resizeCallbacks.push(callback);
      }
      observe = vi.fn();
      disconnect = disconnect;
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Composer — the card height lands on the chat column', () => {
  let root: Root;
  let container: HTMLElement;
  let mounted = false;

  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    if (mounted) act(() => root.unmount());
    container.remove();
  });

  const render = (): void => {
    act(() => {
      root.render(
        <div className="wayang-chat-column">
          <Composer
            busy={false}
            connection={{ phase: 'ready' }}
            activeWorkers={[]}
            tasks={{ pending: [], running: [], completed: [] }}
            contextUsage={null}
            onSubmit={() => {}}
            onAbort={() => {}}
          />
        </div>,
      );
    });
    mounted = true;
  };
  const cardHeight = (card: HTMLElement, px: number): void => {
    card.getBoundingClientRect = () => ({ height: px }) as DOMRect;
  };

  it('the card is observed; every resize writes its height to the column as --composer-height', () => {
    render();
    const column = container.querySelector('.wayang-chat-column') as HTMLElement;
    const card = column.querySelector('.wayang-composer-float') as HTMLElement;
    expect(resizeCallbacks).toHaveLength(1);
    // First frame, nothing measured yet: nothing written — the column falls back to 144px in CSS.
    expect(column.style.getPropertyValue('--composer-height')).toBe('');

    cardHeight(card, 160.4);
    act(() => {
      resizeCallbacks[0]();
    });
    expect(column.style.getPropertyValue('--composer-height')).toBe('160px');

    // The card grows (multi-line input): the next notification carries the new height.
    cardHeight(card, 220);
    act(() => {
      resizeCallbacks[0]();
    });
    expect(column.style.getPropertyValue('--composer-height')).toBe('220px');
  });

  it('unmounting the card disconnects its observer', () => {
    render();
    expect(disconnect).not.toHaveBeenCalled();
    act(() => {
      root.unmount();
    });
    mounted = false;
    expect(disconnect).toHaveBeenCalledTimes(1);
  });
});
