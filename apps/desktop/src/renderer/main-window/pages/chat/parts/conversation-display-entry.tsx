import { memo } from 'react';
import type { DisplayItem } from '@/renderer/shared/lib/display';
import type { PairLookups } from '../rows/paired-events-model';
import { renderRow } from '../rows/render-row';
import type { ConversationDisplayEntry as Entry } from '../signal-groups';
import { SignalGroup } from './signal-group';

/** React key：普通行用它自己的 id，组用组 id。 */
export function conversationEntryKey(entry: Entry): string {
  return entry.kind === 'row' ? entry.item.id : 'group:' + entry.id;
}

/** 一个块之后紧跟的那一条的角色（下一个块的第一行；最后一个块看流式行 / 未读信号）。 */
export function leadingRole(entry: Entry): DisplayItem['role'] {
  return entry.kind === 'row' ? entry.item.role : entry.items[0].role;
}

export interface ConversationDisplayEntryProps {
  entry: Entry;
  /** signal 组：当前是否展开（普通行忽略）。 */
  open: boolean;
  onOpenChange: (id: string, open: boolean) => void;
  pairs: PairLookups;
  /** 块里最后一行后面跟着的角色：决定这一行是不是 assistant 块尾（操作栏只在这里渲染）。 */
  followingRole: DisplayItem['role'] | undefined;
  /** 拼接序列里最后一条 assistant 的 id（操作栏常驻展示）。 */
  pinnedAssistantId: string | undefined;
  /** signal 组：是否还在进行中（「历时」走表）；普通行忽略。 */
  live: boolean;
}

/**
 * 时间线里的一个块：一行，或一个 signal 组（组内行照常平铺）。
 * memo 住是为了流式更新：块的 props 在那期间都不变——块对象来自 memo 化的分组结果，pairs
 * 引用稳定（use-pair-lookups），开合是布尔——于是整条时间线只有真正变化的块会重渲染，
 * 而不是 ChatArea 每渲染一次、每个块都跟着跑一遍。
 */
export const ConversationDisplayEntry = memo(function ConversationDisplayEntry({ entry, open, onOpenChange, pairs, followingRole, pinnedAssistantId, live }: ConversationDisplayEntryProps) {
  const options = (id: string) => ({ latestAssistant: id === pinnedAssistantId, pairs });
  if (entry.kind === 'row') {
    return renderRow(entry.item, followingRole !== 'assistant', options(entry.item.id));
  }
  const lastIndex = entry.items.length - 1;
  return (
    <SignalGroup id={entry.id} items={entry.items} open={open} onOpenChange={onOpenChange} live={live}>
      {!entry.headerOnly && entry.items.map((item, offset) =>
        // 块内不是最后一行：下一行就在同一个组里。
        renderRow(item, (offset === lastIndex ? followingRole : entry.items[offset + 1].role) !== 'assistant', options(item.id)),
      )}
    </SignalGroup>
  );
});
