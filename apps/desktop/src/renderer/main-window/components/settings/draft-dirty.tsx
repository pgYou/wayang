import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

/**
 * 设置页的「未保存改动」登记处。输入类字段（提示词、密钥、目录列表…）是草稿加显式
 * 保存，改动只在各自那一行里知道；离开页面前得有人知道「还有没保存的」，所以每个
 * 草稿项（见 draft-section 的 useDraftSection）把自己的 dirty 报到这里，页面汇总。
 *
 * 没有提供者时报了也是空操作——onboard 向导、单独渲染的卡片和测试都不受影响。
 */
interface DraftDirtyTracker {
  set(id: symbol, dirty: boolean): void;
}

const DraftDirtyContext = createContext<DraftDirtyTracker | null>(null);

/** children 拿到「现在有几项没保存」；返回时它随登记自动更新。 */
export function DraftDirtyProvider({ children }: { children: (dirtyCount: number) => ReactNode }) {
  const [dirtyIds, setDirtyIds] = useState<ReadonlySet<symbol>>(() => new Set());
  const set = useCallback((id: symbol, dirty: boolean) => {
    setDirtyIds((prev) => {
      if (prev.has(id) === dirty) return prev;
      const next = new Set(prev);
      if (dirty) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);
  const tracker = useMemo(() => ({ set }), [set]);
  return <DraftDirtyContext.Provider value={tracker}>{children(dirtyIds.size)}</DraftDirtyContext.Provider>;
}

/** 把一项的 dirty 报给登记处；卸载时自动注销。 */
export function useReportDraftDirty(dirty: boolean): void {
  const tracker = useContext(DraftDirtyContext);
  const id = useRef(Symbol('draft'));
  useEffect(() => {
    if (!tracker) return;
    tracker.set(id.current, dirty);
    return () => tracker.set(id.current, false);
  }, [tracker, dirty]);
}
