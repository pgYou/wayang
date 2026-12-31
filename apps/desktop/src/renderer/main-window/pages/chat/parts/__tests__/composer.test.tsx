// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { Composer } from '../composer';
import { StoreProvider, createUiStore, type UiStore } from '@/renderer/main-window/stores/ui-store';
import { byTestId } from '@/renderer/shared/lib/__tests__/anchors';
import { $createSkillMentionNode } from '../../prompt-editor/SkillMentionNode';
import {
  chips,
  editorOf,
  insert,
  press,
  sendText,
  type as typeInto,
} from '../../prompt-editor/__tests__/editor-harness';
import { KEY } from '../../prompt-editor/__tests__/editor-harness';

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
  let draftAtSubmit: { text: string; state: string | null }[];
  let mounted = false;
  const onSubmit = vi.fn((_text: string) => {
    draftAtSubmit.push({ text: store.sessionView.composerText, state: store.sessionView.composerState });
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
  /** composer 里的编辑器（Lexical 把实例挂在可编辑区元素上）。 */
  const editor = (): ReturnType<typeof editorOf> => editorOf(container);
  const type = (text: string): void => typeInto(editor(), text);
  const submit = (): void => {
    act(() => {
      byTestId('sender-submit', container).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
  };

  it('typed text survives an unmount and is back on remounting with the same store', () => {
    mount();
    act(() => type('先写一半，去趟设置页'));
    expect(store.sessionView.composerText).toBe('先写一半，去趟设置页');

    unmount();
    mount();
    expect(sendText(editor())).toBe('先写一半，去趟设置页');
  });

  it('a skill chip survives the unmount as well — the draft keeps the editor state, not just text', () => {
    mount();
    act(() => {
      type('按 ');
      insert(editor(), () => [$createSkillMentionNode('release-check', '发布前检查')]);
    });
    expect(store.sessionView.composerText).toBe('按 @skill release-check');
    expect(store.sessionView.composerState).toContain('"skill-mention"');

    unmount();
    mount();
    expect(sendText(editor())).toBe('按 @skill release-check');
    expect(chips(container)).toEqual(['release-check']);
  });

  it('submitting clears the draft first, then hands the trimmed text to the page', async () => {
    mount();
    act(() => type('  帮我跑一下测试  '));
    submit();
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith('帮我跑一下测试');
    expect(draftAtSubmit).toEqual([{ text: '', state: null }]);
    // 输入框随之清空，发送按钮熄掉。
    expect(sendText(editor())).toBe('');
    expect((byTestId('sender-submit', container) as HTMLButtonElement).disabled).toBe(true);

    // Enter 发送走同一条路。
    act(() => type('再来一次'));
    await press(editor(), KEY.enter);
    expect(onSubmit).toHaveBeenLastCalledWith('再来一次');
    expect(sendText(editor())).toBe('');
  });

  it('the input is controlled by the store: a change from elsewhere shows up in the editor', () => {
    mount();
    act(() => type('我打的'));
    act(() => store.sessionView.setComposerDraft({ text: '从别处写进来的', state: null }));
    expect(sendText(editor())).toBe('从别处写进来的');
  });

  it('entering another session empties the composer on screen', () => {
    mount();
    // The first entry never resets (a restored draft belongs to it); the switch is what clears.
    act(() => store.sessionView.enterSession('s-1'));
    act(() => type('只属于上一个会话'));
    act(() => store.sessionView.enterSession('s-2'));
    expect(sendText(editor())).toBe('');
  });
});

// --- issue #101: the controller compacting is not "busy", but the reader must see it ---

describe('Composer — the status line while the controller compacts its context', () => {
  let root: Root;
  let container: HTMLElement;
  let store: UiStore;

  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    store = createUiStore();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const render = (props: { busy: boolean; compacting?: boolean }): void => {
    act(() => {
      root.render(
        <StoreProvider store={store}>
          <div className="wayang-chat-column">
            <Composer
              busy={props.busy}
              compacting={props.compacting}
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
  };
  /** The status chip: the dot plus its label ("思考中" / "压缩中" / "已连接"). */
  const statusChip = (): HTMLElement => container.querySelector('.wayang-composer-float .rounded-md.bg-grey-2') as HTMLElement;

  it('idle: the connection label, a steady dot', () => {
    render({ busy: false });
    expect(statusChip().textContent).toBe('已连接');
    expect(statusChip().querySelector('.animate-pulse')).toBeNull();
    expect(container.textContent).not.toContain('controller 正忙');
  });

  it('compacting: 压缩中 with the pulsing dot; input stays open and says messages queue', () => {
    render({ busy: false, compacting: true });
    expect(statusChip().textContent).toBe('压缩中');
    expect(statusChip().querySelector('.animate-pulse')).not.toBeNull();
    // Not "busy": the editor is still there and messages are queued, not blocked.
    const editor = container.querySelector('[contenteditable="true"]') as HTMLElement;
    expect(editor).not.toBeNull();
    expect(editor.getAttribute('contenteditable')).toBe('true');
    expect(editor.getAttribute('aria-placeholder')).toContain('Enter 发送的消息会先排进待处理区');
    expect(container.querySelector('.wayang-prompt-editor-placeholder')?.textContent).toContain('controller 正忙');
  });

  it('busy wins over compacting in the label', () => {
    render({ busy: true, compacting: true });
    expect(statusChip().textContent).toBe('思考中');
  });
});
