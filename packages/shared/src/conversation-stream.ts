/**
 * 一份对话在客户端的样子（issue #124）。
 *
 * 对话在 server 上是一份只能往后追加的列表。客户端订阅它时先拿到尾部一页，之后只收增量；
 * 往上翻再按游标取更早的一页。这里是两端（CLI TUI、桌面）共用的一份状态和几条应用规则，
 * 不碰界面：
 *  - 快照（开头或收尾给的那一页）：合并进已加载的记录。
 *  - `appended`：接到尾部（按 uuid 去重）。
 *  - `pending`：正在生成的那一条，设上或清掉。
 *  - `committed`：待转正的那条转正了，按 uuid 原位变成正式记录。
 */

import type { ConversationEntry, ListChange, ListPage } from '@wayang-ai/protocol';

export interface ConversationStream {
  /** 已加载的记录，旧到新：往上翻取回来的页，加上尾部。 */
  entries: ConversationEntry[];
  /** 正在生成的那一条（还没写进文件）；没有就 null。 */
  pending: ConversationEntry | null;
  /** 已加载的这些里第一条的游标；到头了（没有更早的）就是 null。 */
  before: string | null;
  /** 这份对话的订阅已经结束（worker 走了，收到了收尾的那一页）：不会再有事件。 */
  closed: boolean;
}

export const EMPTY_CONVERSATION_STREAM: ConversationStream = { entries: [], pending: null, before: null, closed: false };

/**
 * 还有没有更早的记录可以取——只看游标。`closed` 只说明不会再有事件：worker 结束时
 * server 推的收尾页本身是一页尾部，长任务里更早的记录还在，照旧按游标读（对话比
 * worker 活得久，`list_read` 不需要 worker 在）。把收尾当成到头，长任务就只剩尾部那一页。
 */
export function hasEarlier(stream: ConversationStream): boolean {
  return stream.before !== null;
}

/** 这次给的是一页（开头或收尾的快照），不是增量。 */
export function isListPage(data: unknown): data is ListPage {
  return typeof data === 'object' && data !== null && Array.isArray((data as { entries?: unknown }).entries);
}

/** 应用一次事件：快照或增量。状态没变时返回原对象。 */
export function applyConversationEvent(stream: ConversationStream, data: unknown): ConversationStream {
  if (isListPage(data)) {
    return {
      entries: mergeLoaded(stream.entries, data.entries ?? []),
      pending: data.pending ?? null,
      before: data.before ?? null,
      closed: data.closed === true,
    };
  }
  return applyChange(stream, data as ListChange);
}

function applyChange(stream: ConversationStream, change: ListChange): ConversationStream {
  let entries = stream.entries;
  let pending = stream.pending;

  if (change.appended !== undefined && change.appended.length > 0) {
    // 重放或重复投递时同一条可能已经在了：按 uuid 去重。
    const known = new Set(entries.map((e) => e.uuid));
    const fresh = change.appended.filter((e) => !known.has(e.uuid));
    if (fresh.length > 0) entries = [...entries, ...fresh];
  }

  if (change.committed !== undefined) {
    const committed = change.committed;
    const index = entries.findIndex((e) => e.uuid === committed.uuid);
    entries = index === -1 ? [...entries, committed] : entries.map((e, i) => (i === index ? committed : e));
    if (pending?.uuid === committed.uuid) pending = null;
  }

  if ('pending' in change) pending = change.pending ?? null;

  if (entries === stream.entries && pending === stream.pending) return stream;
  return { ...stream, entries, pending };
}

/**
 * 把一页快照并进已加载的记录。列表只追加，所以两种记录要分开对待：
 *  - 页里没有、又排在重合部分之前的，是往上翻取回来的更早记录，留在前面；
 *  - 页里没有、又排在重合部分之后的，是这一页之后新追加的，留在后面。
 * 没有重合（比如刚换了一个空会话）就以这一页为准，更早取回来的照旧接在前面。
 */
function mergeLoaded(old: ConversationEntry[], incoming: ConversationEntry[]): ConversationEntry[] {
  if (old.length === 0) return incoming;
  // A tail page is only ever empty when the list is empty. Records are never
  // removed from a list, so whatever was loaded belonged to another list.
  if (incoming.length === 0) return [];
  const incomingIds = new Set(incoming.map((e) => e.uuid));
  const anchorOld = old.findIndex((e) => incomingIds.has(e.uuid));
  if (anchorOld === -1) {
    return [...old.filter((e) => !incomingIds.has(e.uuid)), ...incoming];
  }
  const anchorIncoming = incoming.findIndex((e) => e.uuid === old[anchorOld].uuid);
  const older = old.slice(0, anchorOld);
  const tailStart = anchorOld + (incoming.length - anchorIncoming);
  const newer = old.slice(tailStart).filter((e) => !incomingIds.has(e.uuid));
  return [...older, ...incoming, ...newer];
}

/** 往上翻取回来一页：接在最前面，游标换成这一页的 `before`。 */
export function prependConversationPage(stream: ConversationStream, page: ListPage): ConversationStream {
  const known = new Set(stream.entries.map((e) => e.uuid));
  const older = (page.entries ?? []).filter((e) => !known.has(e.uuid));
  return {
    ...stream,
    entries: older.length > 0 ? [...older, ...stream.entries] : stream.entries,
    before: page.before ?? null,
  };
}
