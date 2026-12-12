// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { Composer } from '../composer';
import { StoreProvider, createUiStore, type UiStore } from '@/renderer/main-window/stores/ui-store';
import { byTestId } from '@/renderer/shared/lib/__tests__/anchors';

/**
 * 输入栏卡片的高度要落到对话列容器上（--composer-height）：对话列表的底部留白据此算
 * （chat-page.scss 的 --chat-bottom），卡片长高（多行输入）列表就多让出多少。
 * happy-dom 的 ResizeObserver 是空壳（observe 什么都不做）：换成能手动触发的 mock，
 * 卡片高度经 getBoundingClientRect 给。
 * 草稿在 UI store 里（不在组件本地 state）：文件级 mock 对两组测试同样生效。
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
  let store: UiStore;

  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    // 草稿在 UI store 里：Composer 必须包在 StoreProvider 里渲染（与 App.tsx 的接线一致）。
    store = createUiStore();
  });

  afterEach(() => {
    if (mounted) act(() => root.unmount());
    container.remove();
  });

  const render = (): void => {
    act(() => {
      root.render(
        <StoreProvider store={store}>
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
          </div>
        </StoreProvider>,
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

/**
 * 草稿不在 Composer 的本地 state，而在 UI store 里：组件被卸载（切到设置页、被 AskPanel
 * 顶替）草稿不丢，用同一个 store 重挂载即恢复；提交先清空再上交；换会话由
 * `enterSession` 重置，输入框跟着清空。
 */
describe('Composer — the draft lives in the UI store', () => {
  let root: Root;
  let container: HTMLElement;
  let store: UiStore;
  /** 上层 onSubmit 被调用那一刻 store 里的草稿——钉住「先清空、再上交」的顺序。 */
  let draftAtSubmit: string[];
  let mounted = false;
  // 上层的 onSubmit（类型由实现推断）。它被调用时才读 store 与 draftAtSubmit，两者已在前置里就位。
  const onSubmit = vi.fn((_text: string) => {
    draftAtSubmit.push(store.sessionView.composerDraft);
  });

  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    store = createUiStore();
    draftAtSubmit = [];
    onSubmit.mockClear();
  });

  afterEach(() => {
    if (mounted) act(() => root.unmount());
    container.remove();
  });

  const mount = (): void => {
    act(() => {
      root.render(
        <StoreProvider store={store}>
          <div className="wayang-chat-column">
            <Composer
              busy={false}
              connection={{ phase: 'ready' }}
              activeWorkers={[]}
              tasks={{ pending: [], running: [], completed: [] }}
              contextUsage={null}
              onSubmit={onSubmit}
              onAbort={() => {}}
            />
          </div>
        </StoreProvider>,
      );
    });
    mounted = true;
  };
  const unmount = (): void => {
    act(() => root.unmount());
    // React 的 root 卸载后不能再更新：重挂载走同一容器上的新 root（store 还是同一个）。
    root = createRoot(container);
    mounted = false;
  };
  /** Sender 的输入框（语义类名是它的测试锚点；sender.tsx 不为本改动加 data-testid）。 */
  const textarea = (): HTMLTextAreaElement => container.querySelector('.wayang-sender-textarea') as HTMLTextAreaElement;
  const type = (text: string): void => {
    const el = textarea();
    // React 的 onChange 监听 input 事件；值要先经原生 setter 写进去（绕开 React 的值跟踪），
    // React 才认得出「值变了」。
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(el, text);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const submit = (): void => {
    act(() => {
      byTestId('sender-submit', container).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
  };

  it('typed text survives an unmount and is back on remounting with the same store', () => {
    mount();
    act(() => type('先写一半，去趟设置页'));
    expect(textarea().value).toBe('先写一半，去趟设置页');

    unmount();
    // 组件没了，草稿还在 store 里。
    expect(store.sessionView.composerDraft).toBe('先写一半，去趟设置页');

    mount();
    expect(textarea().value).toBe('先写一半，去趟设置页');
  });

  it('submitting clears the draft first, then hands the trimmed text to the page', () => {
    mount();
    act(() => type('  把日志库清理一下  '));
    submit();
    expect(draftAtSubmit).toEqual(['']);
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith('把日志库清理一下');
    expect(store.sessionView.composerDraft).toBe('');
    expect(textarea().value).toBe('');
    // 清空后没有可提交的内容：发送按钮禁用。
    expect((byTestId('sender-submit', container) as HTMLButtonElement).disabled).toBe(true);
  });

  it('the input is controlled by the store: a change from elsewhere shows up in the textarea', () => {
    mount();
    act(() => store.sessionView.setComposerDraft('来自 store'));
    expect(textarea().value).toBe('来自 store');
  });

  it('entering another session empties the composer on screen', () => {
    mount();
    act(() => type('上一场没发出去的'));
    act(() => store.sessionView.enterSession('s-2'));
    expect(textarea().value).toBe('');
    expect(store.sessionView.composerDraft).toBe('');
  });
});
