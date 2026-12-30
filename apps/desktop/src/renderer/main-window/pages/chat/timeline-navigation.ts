import { createContext, useContext, type RefObject } from 'react';
import { pairKey } from './rows/paired-events-model';
import type { TimelineBlock } from './signal-groups';

/** Only history needs a virtual address. Live rows are always mounted. */
export function historyCount(blocks: readonly TimelineBlock[], busy: boolean): number {
  if (!busy) return blocks.length;
  for (let i = blocks.length - 1; i >= 0; i--) {
    const block = blocks[i];
    if (block.kind === 'row' && block.item.role === 'user') return i;
  }
  return 0;
}

export function indexHistory(blocks: readonly TimelineBlock[], count: number) {
  const turns = new Map<string, number>();
  const pairs = new Map<string, number>();
  for (let i = 0; i < count; i++) {
    const block = blocks[i];
    for (const item of block.kind === 'group' ? block.items : [block.item]) {
      if (item.role === 'user') turns.set(item.id, i);
      if (item.role !== 'signal') continue;
      // A timeout may repeat the original question. Jump to the first request.
      const key = item.inquiryMeta ? pairKey('inquiry', item.inquiryMeta.inquiryId)
        : item.permissionMeta ? pairKey('permission', item.permissionMeta.requestId) : undefined;
      if (key && !pairs.has(key)) pairs.set(key, i);
    }
  }
  return { turns, pairs };
}

export interface TimelineNavigation {
  turnStart: (id: string) => number | undefined;
  jump: (kind: 'turn' | 'pair', id: string, onMounted?: () => void) => boolean;
}

const Navigation = createContext<RefObject<TimelineNavigation | null> | null>(null);
export const NavigationProvider = Navigation.Provider;
export const useNavigation = () => useContext(Navigation);
