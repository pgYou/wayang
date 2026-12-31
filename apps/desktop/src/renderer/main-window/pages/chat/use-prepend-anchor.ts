import { useCallback, useLayoutEffect, useRef, useEffect, type RefObject } from 'react';

/**
 * 往上翻（issue 124）：取上一页时视口不动。
 *
 * 更早的一页接在列表最前面，浏览器会把现有内容整体往下推，读者脚下那一行就跳走了。所以在取回后、插入之前
 * 记下滚动容器的高度和位置，接上来之后把 scrollTop 往下挪同样的差值——视口里看到的还是原来那些内容。
 */
export function usePrependAnchor(
  scrollerRef: RefObject<HTMLElement | null>,
  /** 已加载的第一条的 id：它变了，说明前面接上了更早的一页。 */
  firstKey: string | undefined,
  loadEarlier: (beforePrepend: () => void) => void,
): () => void {
  const anchor = useRef<{ height: number; top: number; from: string | undefined } | null>(null);

  useLayoutEffect(() => {
    const saved = anchor.current;
    const el = scrollerRef.current;
    anchor.current = null;
    if (!saved || !el || firstKey === saved.from) return;
    // VirtualConversation writes the sizer in its child layout effect, before this parent effect.
    el.scrollTop = saved.top + (el.scrollHeight - saved.height);
  }, [firstKey, scrollerRef]);

  return useCallback(() => {
    // The reader can keep scrolling and the tail can grow during the request.
    loadEarlier(() => {
      const el = scrollerRef.current;
      if (el) anchor.current = { height: el.scrollHeight, top: el.scrollTop, from: firstKey };
    });
  }, [scrollerRef, firstKey, loadEarlier]);
}

/**
 * 列表顶部露出来时自动取上一页（点「加载更早」也行）。只在还有更早的、且没有一页在取的时候触发；
 * 根是滚动容器本身，所以「露出来」指的是在它里面滚到了顶。
 */
export function useAutoLoadEarlier(
  sentinelRef: RefObject<HTMLElement | null>,
  scrollerRef: RefObject<HTMLElement | null>,
  enabled: boolean,
  loadEarlier: () => void,
): void {
  const load = useRef(loadEarlier);
  useEffect(() => {
    load.current = loadEarlier;
  }, [loadEarlier]);

  useEffect(() => {
    const sentinel = sentinelRef.current;
    const root = scrollerRef.current;
    if (!enabled || !sentinel || !root || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) load.current();
      },
      { root, rootMargin: '0px 0px 200px 0px' },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [enabled, sentinelRef, scrollerRef]);
}
