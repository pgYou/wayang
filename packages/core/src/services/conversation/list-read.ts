/**
 * 读一份对话的快捷方法（issue #124）。
 *
 * 都写成接收 AppendOnlyList 的函数，不挂在 state 上：worker 结束后没有 state，
 * 这些读法还要用——活着的 worker 和结束的 worker 走同一个函数、同一份列表。
 */

import type { ConversationEntry, ContextLastUsage } from '@wayang-ai/protocol';
import { EEntryType, isCompactMarker } from '@wayang-ai/protocol';
import type { AppendOnlyList } from '../../infra/persistence/append-only-list';
import { selectWindow, type TranscriptWindow } from '../worker-transcript/pagination';

/** 一条记录算不算某一类；`tool` 指带工具调用的 assistant 记录。 */
export function entryMatchesType(entry: ConversationEntry, type: string): boolean {
  if (type === 'tool') {
    const calls = (entry as { toolCalls?: unknown }).toolCalls;
    return Array.isArray(calls) && calls.length > 0;
  }
  return entry.type === type;
}

/** 条目类型过滤能取的值。 */
export type ConversationEntryFilter = ConversationEntry['type'] | 'tool';

/**
 * 最后几条记录，旧到新。先按 `type` 过滤、再从最新的往前数：跳过 `offset` 条、取 `limit` 条——
 * 和 read_worker_conversation 的分页口径一致。返回的窗口带总数和起止下标，截断可以明说。
 * 不给 `limit` 就是过滤后的全部。
 */
export function recent(
  list: AppendOnlyList<ConversationEntry>,
  options: { type?: ConversationEntryFilter; offset?: number; limit?: number } = {},
): TranscriptWindow<ConversationEntry> {
  const all = list.readAll();
  const { type } = options;
  const population = type === undefined ? all : all.filter((entry) => entryMatchesType(entry, type));
  return selectWindow(population, options.offset ?? 0, options.limit ?? population.length);
}

/** 最后一条有正文的回复的文本；没有就 null。 */
export function lastReply(list: AppendOnlyList<ConversationEntry>): string | null {
  const entries = list.readAll();
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (entry.type !== EEntryType.Assistant) continue;
    const content = entry.message.content;
    if (content.trim().length > 0) return content;
  }
  return null;
}

/**
 * 最近一次模型上报的用量。
 * `since: 'lastCompaction'`：只认最后一次压缩标记之后的步骤——压缩之前的用量说的是压缩前的
 * 提示词，拿来做种子会把压缩再触发一遍。一条与压缩并发的步骤（标记前开始、标记后才落盘）
 * 位置在标记之后，量的却还是压缩前的提示词，同样不算（见 predatesLastCompaction）。
 */
export function lastStepUsage(
  list: AppendOnlyList<ConversationEntry>,
  options: { since?: 'lastCompaction' } = {},
): ContextLastUsage | undefined {
  const entries = list.readAll();
  const stopAtMarker = options.since === 'lastCompaction';
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (stopAtMarker && isCompactMarker(entry)) {
      return undefined;
    }
    if (entry.type !== EEntryType.Assistant) continue;
    const usage = normalizeStepUsage(entry.message.usage);
    if (!usage) continue;
    if (stopAtMarker && predatesLastCompaction(entries, entry.startedAt)) continue;
    return usage;
  }
  return undefined;
}

/**
 * 这一步是否在最后一次压缩标记之前就开始了。压缩期间仍在跑的那一轮 step 落盘在标记之后，
 * 但它发给模型的提示词是压缩前的：用量不能当作压缩后的用量（覆盖状态条、做重启种子都不行）。
 * 只看列表里最后一个标记：在 lastStepUsage 的回溯里，更靠后的标记早已让它停下。
 */
export function predatesLastCompaction(entries: readonly ConversationEntry[], startedAt: string | undefined): boolean {
  if (startedAt === undefined) return false;
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (!isCompactMarker(entry)) continue;
    const startedMs = Date.parse(startedAt);
    const markerMs = Date.parse(entry.timestamp);
    return Number.isFinite(startedMs) && Number.isFinite(markerMs) && startedMs < markerMs;
  }
  return false;
}

/** Normalize a step usage payload, or undefined when the provider gave none. */
export function normalizeStepUsage(usage?: {
  inputTokens?: number;
  outputTokens?: number;
  cachedInputTokens?: number;
}): ContextLastUsage | undefined {
  if (!usage) return undefined;
  const { inputTokens, outputTokens, cachedInputTokens } = usage;
  if (inputTokens === undefined && outputTokens === undefined && cachedInputTokens === undefined) {
    return undefined;
  }
  return {
    inputTokens: inputTokens ?? 0,
    outputTokens: outputTokens ?? 0,
    cachedInputTokens: cachedInputTokens ?? 0,
  };
}

export interface ConversationStats {
  /** 正式记录的条数。 */
  count: number;
  /** 第一条、最后一条记录的时间；没有记录时为 null。 */
  firstAt: string | null;
  lastAt: string | null;
  /** 有没有待转正的那条。 */
  hasPending: boolean;
  /** 这份对话写没写过东西（哪怕后来文件里一条能解析的都没有）。 */
  written: boolean;
}

/** 一份对话的概况：总条数、首尾两条的时间、有没有待转正的、写没写过。 */
export function conversationStats(list: AppendOnlyList<ConversationEntry>): ConversationStats {
  const count = list.count();
  const first = count > 0 ? list.first() : null;
  const last = count > 0 ? list.last() : null;
  return {
    count,
    firstAt: first?.timestamp ?? null,
    lastAt: last?.timestamp ?? null,
    hasPending: list.pending() !== null,
    written: count > 0 || list.exists(),
  };
}
