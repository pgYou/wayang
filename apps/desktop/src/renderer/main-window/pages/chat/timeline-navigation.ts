import { createContext, useContext, type RefObject } from 'react';
import { pairKey } from './rows/paired-events-model';
import type { ConversationDisplayEntry } from './signal-groups';

/** The active turn stays mounted starting at the latest user entry. */
export function countVirtualizableEntries(displayEntries: readonly ConversationDisplayEntry[], busy: boolean): number {
  if (!busy) return displayEntries.length;
  for (let i = displayEntries.length - 1; i >= 0; i--) {
    const displayEntry = displayEntries[i];
    if (displayEntry.kind === 'row' && displayEntry.item.role === 'user') return i;
  }
  return 0;
}

export function indexConversationEntries(displayEntries: readonly ConversationDisplayEntry[], count: number) {
  const turns = new Map<string, number>();
  const pairs = new Map<string, number>();
  for (let i = 0; i < count; i++) {
    const displayEntry = displayEntries[i];
    if (displayEntry.kind === 'group' && displayEntry.headerOnly) continue;
    for (const item of displayEntry.kind === 'group' ? displayEntry.items : [displayEntry.item]) {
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

/** Closed groups contribute one header. Expanded members share the parent virtualizer. */
export function conversationWindow(groupedEntries: ConversationDisplayEntry[], historyEnd: number, openGroups: ReadonlySet<string>, directRenderLimit: number) {
  const history = groupedEntries.slice(0, historyEnd);
  const count = history.reduce((size, entry) => size + (entry.kind === 'group' ? entry.items.length : 1), 0);
  const collapsedPairs = new Map<string, string>();
  if (count <= directRenderLimit) return { displayEntries: groupedEntries, virtualEntryCount: 0, collapsedPairs };
  const rows: typeof groupedEntries = [];
  for (const entry of history) {
    if (entry.kind === 'row') { rows.push(entry); continue; }
    rows.push({ ...entry, headerOnly: true });
    if (openGroups.has(entry.id)) {
      entry.items.forEach((item, offset) => rows.push({ kind: 'row', item, index: entry.index + offset, groupId: entry.id }));
    } else {
      for (const key of indexConversationEntries([entry], 1).pairs.keys()) {
        if (!collapsedPairs.has(key)) collapsedPairs.set(key, entry.id);
      }
    }
  }
  return { displayEntries: rows.concat(groupedEntries.slice(historyEnd)), virtualEntryCount: rows.length, collapsedPairs };
}

export interface TimelineNavigation {
  revealPair?: (key: string) => void;
  turnStart: (id: string) => number | undefined;
  jump: (kind: 'turn' | 'pair', id: string, onMounted?: () => void) => boolean;
}

const Navigation = createContext<RefObject<TimelineNavigation | null> | null>(null);
export const NavigationProvider = Navigation.Provider;
export const useNavigation = () => useContext(Navigation);
