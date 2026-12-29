// @vitest-environment happy-dom
import { Component, act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { observer } from 'mobx-react-lite';
import { byTestId, queryByTestId } from '@/renderer/shared/lib/__tests__/anchors';
import { StoreProvider, createUiStore, useComposerDraft, useUiStore } from '../ui-store';

/**
 * UI store 的注入契约：实例经 `StoreProvider` 注入、没有模块级单例——Provider 外取值直接
 * 报错，Provider 内拿到的是注入的那个实例；取值的 accessor 只有在 observer 组件里才跟得上变化。
 */

/** 把渲染期抛出的错误接住并显示出来（Provider 外调用 hook 的报错走这条）。 */
class Catch extends Component<{ children: ReactNode }, { message: string | null }> {
  state = { message: null as string | null };

  static getDerivedStateFromError(error: unknown) {
    return { message: error instanceof Error ? error.message : String(error) };
  }

  render() {
    return this.state.message === null ? this.props.children : <div data-testid="caught">{this.state.message}</div>;
  }
}

const Probe = observer(function Probe() {
  return <div data-testid="probe">{useComposerDraft().text}</div>;
});

describe('UiStore — injected through StoreProvider', () => {
  let root: Root;
  let container: HTMLElement;

  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    // React 把 error boundary 接住的错误也报给 console.error；这里只断言 boundary 接到的消息。
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  });

  it('useUiStore outside a StoreProvider throws', () => {
    act(() => {
      root.render(
        <Catch>
          <Probe />
        </Catch>,
      );
    });
    expect(byTestId('caught', container).textContent).toContain('StoreProvider');
    expect(queryByTestId('probe', container)).toBeNull();
  });

  it('inside the provider the hook hands back the injected instance', () => {
    const store = createUiStore();
    let seen: unknown = 'not read';
    const Reader = observer(function Reader() {
      seen = useUiStore();
      return null;
    });
    act(() => {
      root.render(
        <StoreProvider store={store}>
          <Reader />
        </StoreProvider>,
      );
    });
    expect(seen).toBe(store);
  });

  it('createUiStore builds a fresh instance every time — no shared singleton', () => {
    const first = createUiStore();
    const second = createUiStore();
    expect(first).not.toBe(second);
    expect(first.sessionView).not.toBe(second.sessionView);
    first.sessionView.setComposerDraft({ text: 'only in the first', state: null });
    expect(second.sessionView.composerText).toBe('');
  });

  it('useComposerDraft follows the store inside an observer', () => {
    const store = createUiStore();
    act(() => {
      root.render(
        <StoreProvider store={store}>
          <Probe />
        </StoreProvider>,
      );
    });
    const shown = (): string | null | undefined => byTestId('probe', container).textContent;
    expect(shown()).toBe('');
    // Enter a session first: the first entry never resets (a restored draft belongs to it);
    // the switch to s-2 below is what clears.
    act(() => store.sessionView.enterSession('s-1'));
    act(() => store.sessionView.setComposerDraft({ text: '草稿', state: null }));
    expect(shown()).toBe('草稿');
    act(() => store.sessionView.enterSession('s-2'));
    expect(shown()).toBe('');
  });
});
