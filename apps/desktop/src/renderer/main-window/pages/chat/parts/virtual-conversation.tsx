import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import type { ConversationDisplayEntry } from '../signal-groups';
import { indexConversationEntries, useNavigation } from '../timeline-navigation';
import { sessionHeights } from '../timeline-heights';
import { useStopFollowing } from '../use-stop-following';
import { conversationEntryKey } from './conversation-display-entry';

interface VirtualConversationProps {
  displayEntries: readonly ConversationDisplayEntry[];
  count: number;
  scroller: HTMLElement | null;
  pinned: RefObject<boolean>;
  sessionId?: string;
  renderEntry: (displayEntry: ConversationDisplayEntry, index: number) => ReactNode;
}

/** Virtualizes the committed conversation entries before the active turn. The current turn and outbox follow in normal flow. */
export function VirtualConversation({ displayEntries, count, scroller, pinned, sessionId, renderEntry }: VirtualConversationProps) {
  const container = useRef<HTMLDivElement>(null);
  const [margin, setMargin] = useState(24);
  const [heights] = useState(() => sessionHeights(sessionId));
  const addresses = useMemo(() => indexConversationEntries(displayEntries, count), [displayEntries, count]);
  const getItemKey = useCallback((i: number) => conversationEntryKey(displayEntries[i]), [displayEntries]);
  const navigation = useNavigation();
  const stopFollowing = useStopFollowing();

  // Freeze estimates already used above the viewport. New pages can use newer
  // samples without silently changing the height of unrelated, unseen rows.
  const [estimates] = useState(() => new Map<string, number>());
  const list = useVirtualizer<HTMLElement, HTMLDivElement>({
    count,
    getScrollElement: () => scroller,
    getItemKey,
    gap: 12,
    overscan: 8,
    scrollMargin: margin,
    scrollPaddingStart: 48,
    directDomUpdates: true,
    initialRect: { width: 0, height: 800 },
    initialOffset: () => pinned.current ? Number.MAX_SAFE_INTEGER : scroller?.scrollTop ?? 0,
    estimateSize: (i) => {
      const key = getItemKey(i);
      const size = estimates.get(key) ?? heights.estimate(displayEntries[i]);
      estimates.set(key, size);
      return size;
    },
    measureElement: (element, entry) => {
      const displayEntry = displayEntries[Number(element.dataset.index)];
      const size = entry?.borderBoxSize[0]?.blockSize ?? element.getBoundingClientRect().height;
      if (!size) return heights.estimate(displayEntry);
      heights.record(displayEntry, size);
      return size;
    },
  });
  const attach = useCallback((node: HTMLDivElement | null) => {
    container.current = node;
    list.containerRef(node);
  }, [list]);

  // The earlier-page button sits outside the sizer and disappears on page one.
  useLayoutEffect(() => {
    const node = container.current;
    if (!node || !scroller) return;
    const offset = node.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
    if (offset !== margin) setMargin(offset);
  }, [scroller, count, margin]);

  useLayoutEffect(() => {
    const node = container.current;
    if (!node || !scroller) return;
    let timer: number | undefined;
    const resize = (): void => {
      if (!heights.resize(node.clientWidth)) return;
      const top = scroller.scrollTop;
      const anchor = list.getVirtualItemForOffset(top);
      const offset = anchor ? top - anchor.start : 0;
      estimates.clear();
      // Seed visible rows before invalidating the list. Otherwise they are
      // briefly estimated and the first ResizeObserver delivery compensates
      // the partially visible anchor itself, shifting the reader a second time.
      for (const [key, element] of list.elementsCache) {
        const size = element.getBoundingClientRect().height;
        if (element.isConnected && size > 0) estimates.set(String(key), size);
      }
      list.measure();
      for (const element of list.elementsCache.values()) {
        if (element.isConnected) list.measureElement(element);
      }
      if (pinned.current) scroller.scrollTop = scroller.scrollHeight;
      else if (anchor) scroller.scrollTop = list.measurementsCache[anchor.index].start + offset;
      // Chrome may defer the native scroll event to the next frame. Sync the
      // range now so the resized, still visible cards are not transiently unmounted.
      if (top !== scroller.scrollTop) scroller.dispatchEvent(new Event('scroll'));
    };
    resize();
    let width = node.clientWidth;
    const observer = new ResizeObserver(() => {
      if (width === node.clientWidth) return;
      width = node.clientWidth;
      window.clearTimeout(timer);
      timer = window.setTimeout(resize, 150);
    });
    observer.observe(node);
    return () => {
      observer.disconnect();
      window.clearTimeout(timer);
    };
  }, [scroller, heights, estimates, pinned, list]);

  useLayoutEffect(() => {
    if (!navigation || !scroller) return;
    let frame = 0;
    navigation.current = {
      turnStart: (id) => {
        const index = addresses.turns.get(id);
        return index === undefined ? undefined : list.measurementsCache[index]?.start;
      },
      jump: (kind, id, mounted) => {
        const index = (kind === 'turn' ? addresses.turns : addresses.pairs).get(id);
        if (index === undefined) return false;
        stopFollowing();
        cancelAnimationFrame(frame);
        list.scrollToIndex(index, { align: kind === 'turn' ? 'start' : 'center' });
        if (mounted) {
          const deadline = performance.now() + 1000;
          const wait = (): void => {
            if (list.elementsCache.get(getItemKey(index))?.isConnected) mounted();
            else if (performance.now() < deadline) frame = requestAnimationFrame(wait);
          };
          frame = requestAnimationFrame(wait);
        }
        return true;
      },
    };
    return () => {
      cancelAnimationFrame(frame);
      navigation.current = null;
    };
  }, [navigation, scroller, addresses, getItemKey, list, stopFollowing]);

  return (
    <div ref={attach} className="relative w-full" data-testid="virtual-conversation">
      {list.getVirtualItems().map(({ index, key }) => (
        <div key={key} data-index={index} ref={list.measureElement} className="absolute top-0 left-0 w-full">
          {renderEntry(displayEntries[index], index)}
        </div>
      ))}
    </div>
  );
}
