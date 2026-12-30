import { useCallback, useState, useSyncExternalStore, type SetStateAction } from 'react';
import { useOptionalUiStore } from '@/renderer/main-window/stores/ui-store';
import { useNavigation } from './timeline-navigation';

const noop = (): void => undefined;

export function useRowExpansion(key?: string) {
  const store = useOptionalUiStore()?.sessionView;
  // 只有 controller 时间线提供导航。worker 和单独挂载的卡片仍使用局部状态。
  const navigation = useNavigation();
  const session = navigation && key ? store : undefined;
  const [local, setLocal] = useState(false);
  const subscribe = useCallback((notify: () => void) =>
    session && key ? session.subscribeRowExpansion(key, notify) : noop, [session, key]);
  const open = useSyncExternalStore(subscribe, () => session && key ? session.isRowExpanded(key) : local);

  const setOpen = useCallback((next: SetStateAction<boolean>) => {
    if (!session || !key) return setLocal(next);
    session.setRowExpanded(key, typeof next === 'function' ? next(session.isRowExpanded(key)) : next);
  }, [session, key]);
  return [open, setOpen] as const;
}
