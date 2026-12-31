import { SideLayout } from './side-pages';
import { createContext, createElement, useContext, type ReactNode } from 'react';
import { SessionViewStore } from './session-view-store';

/**
 * UiStore — 主窗口 UI store 的根。只放窗口内、需要活过持有它的组件实例的客户端状态
 * （判定与约定见 `apps/desktop/AGENTS.md`「UI store（MobX）」）。
 *
 * - 不写 `wayangStore`，也不把服务端数据抄进来：两个 store 之间只有 `App.tsx` 里那一处
 *   身份订阅（连接状态的 sessionId → `sessionView.enterSession`）。
 * - 类 + `StoreProvider` 注入，不导出可变的模块级单例：实例由 `App.tsx` 用惰性初始化建一次；
 *   测试自己 `createUiStore()`，与 WayangStore 可用假 bridge 构造的做法一致。
 */
export class UiStore {
  readonly sideLayout = new SideLayout();
  /** 当前会话的视图状态：换会话时整组重置。 */
  readonly sessionView = new SessionViewStore();
}

export function createUiStore(): UiStore {
  return new UiStore();
}

const UiStoreContext = createContext<UiStore | null>(null);

/** 把 store 实例注入子树（`App.tsx` 在 `page` 外包一层）。 */
export function StoreProvider({ store, children }: { store: UiStore; children: ReactNode }) {
  return createElement(UiStoreContext.Provider, { value: store }, children);
}

/** 可独立于主窗口挂载的行组件允许没有 StoreProvider。 */
export function useOptionalUiStore(): UiStore | null {
  return useContext(UiStoreContext);
}

/** 取注入的 store。只能在 `StoreProvider` 内调用，Provider 外直接报错。 */
export function useUiStore(): UiStore {
  const store = useOptionalUiStore();
  if (store === null) {
    throw new Error('useUiStore must be used within <StoreProvider>: the main-window UI store is injected, there is no module-level singleton.');
  }
  return store;
}

/**
 * composer 草稿（发送文本 + 编辑器状态）。取值的 accessor：必须在 `observer` 组件内调用，
 * 草稿变化才会触发重渲染。
 */
export function useComposerDraft(): { text: string; state: string | null } {
  const { composerState, composerText } = useUiStore().sessionView;
  return { text: composerText, state: composerState };
}
