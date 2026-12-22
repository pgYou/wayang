import { useCallback, useSyncExternalStore } from 'react';

/**
 * 滚动位置状态（页面级共享）：atBottom（距底 <64px）与 scrollToBottom。
 * ChatArea 消费内部滚动容器；chat-page 把「非底部时回底」接线给
 * Composer 悬浮卡内锚定的回底按钮。
 */
const atBottomListeners = new Set<() => void>();
let atBottomState = true;
let scrollBottomAction: (() => void) | null = null;

function setAtBottomState(next: boolean): void {
  if (atBottomState === next) return;
  atBottomState = next;
  for (const listener of atBottomListeners) listener();
}

function subscribeAtBottom(listener: () => void): () => void {
  atBottomListeners.add(listener);
  return () => {
    atBottomListeners.delete(listener);
  };
}

/**
 * 订阅 atBottom 状态并取得 scrollToBottom（未挂载 ChatArea 前为 no-op）。
 * 走 useSyncExternalStore，不用 useState + useEffect 订阅：ChatArea 是消费者的子组件，它的挂载
 * effect 先于消费者的订阅跑，吸底压底后同步重算的 atBottom 可能在没人订阅时就翻转了——useState 在
 * 渲染时取的值停在旧状态上，之后同一个值不再通知，回底按钮就一直留着。useSyncExternalStore 在
 * 订阅时重读快照，不存在这段空窗。
 */
export function useAtBottom(): { atBottom: boolean; scrollToBottom: () => void } {
  const atBottom = useSyncExternalStore(subscribeAtBottom, () => atBottomState);
  const scrollToBottom = useCallback((): void => {
    scrollBottomAction?.();
  }, []);
  return { atBottom, scrollToBottom };
}

/** ChatArea 注册回底动作（scrollToBottom 的消费端在 chat-area.tsx 的吸底 effect 里）。 */
export function registerScrollToBottom(action: (() => void) | null): void {
  scrollBottomAction = action;
}

export { setAtBottomState };
