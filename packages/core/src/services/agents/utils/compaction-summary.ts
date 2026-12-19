// 压缩摘要在请求里的样子（issue #124 第 6 章）。
//
// 摘要存在标记上，是标记的正文。它不是任何人说过的话，所以存储里没有「用户消息」；
// 只在发请求时拼成一条 user 消息，放在最前面。原因两条：智谱网关要求请求里至少有一条
// user；摘要在最后一条时模型会去回复它，在最前面不会。

import { EEntryType, isCompactMarker, isCompactionSummary } from '@wayang-ai/protocol';
import type { ConversationEntry, SystemEntry } from '@wayang-ai/protocol';

/** 0.9.9 – 1.0.1 格式在那条摘要记录正文开头的标记行。标记自己的正文不带它，拼请求时再加。 */
export const COMPACT_SUMMARY_PREFIX = '[Conversation Summary]';

export interface CompactSummaryRef {
  /** 摘要正文，不带开头的标记行。 */
  text: string;
  /** 0.9.9 – 1.0.1 格式：摘要所在的那条 user 记录。 */
  entryUuid?: string;
}

/** 0.9.9 – 1.0.1 格式的摘要记录正文：去掉开头的标记行。 */
function linkedSummaryText(content: string): string {
  return content.startsWith(COMPACT_SUMMARY_PREFIX)
    ? content.slice(COMPACT_SUMMARY_PREFIX.length).replace(/^\s+/, '')
    : content;
}

function lastMarker(entries: readonly ConversationEntry[]): SystemEntry | undefined {
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (isCompactMarker(entry)) return entry;
  }
  return undefined;
}

/**
 * 这一段记录里最后一次压缩的摘要；没压缩过就是 null。
 *
 * 只认最后一个标记——最新的摘要生成时已经带上了更早的那份，再取就是重复。
 * 标记有两种：正文就是摘要（0.9.9 之前和现在），或者 `compactMeta.summaryEntryUuid`
 * 指向后面一条 user 记录（0.9.9 – 1.0.1）。
 */
export function lastCompactSummary(entries: readonly ConversationEntry[]): CompactSummaryRef | null {
  const marker = lastMarker(entries);
  if (marker === undefined) return null;

  const linkedId = marker.compactMeta?.summaryEntryUuid;
  if (linkedId === undefined) {
    const text = marker.content.trim();
    return text ? { text } : null;
  }
  const linked = entries.find((entry) => entry.uuid === linkedId);
  return linked !== undefined && linked.type === EEntryType.User && isCompactionSummary(linked)
    ? { text: linkedSummaryText(linked.message.content), entryUuid: linkedId }
    : null;
}

/**
 * 请求里摘要那条 user 消息的正文：开头说清它是什么，后面的历史比它新，别重跑已经做过的操作。
 * 只存在于请求里，不落盘。
 */
export function compactSummaryMessage(summary: string): string {
  return `${COMPACT_SUMMARY_PREFIX} This is a summary of the conversation before the recent history that follows. `
    + 'It was produced from the earlier conversation and is background, not a new request. '
    + 'The history after it is newer and more precise — trust it over this summary where they disagree. '
    + 'Use the summary to build on work that is already done: do not re-run an operation that already succeeded '
    + 'just because you do not remember its result, and re-inspect the necessary state first if the summary is '
    + 'not enough to continue safely.\n\n'
    + summary;
}
