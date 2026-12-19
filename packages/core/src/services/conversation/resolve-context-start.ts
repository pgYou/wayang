/**
 * 恢复时算 LLM 上下文的起点（issue #124）。
 *
 * 对话的记录全在列表里，LLM 每次要的只是其中一段：「起点 → 最后一条正式记录」。
 * 新对话起点是 1；恢复时在这里算一次——找到最后一次压缩标记，从它往前扣 token 预算，
 * 预算扣完的那条的下一条就是起点。controller 和 worker 共用这一份规则。
 *
 * 纯函数：只看记录，不碰列表和文件。
 */

import type { ConversationEntry, SystemEntry } from '@wayang-ai/protocol';
import { isCompactMarker } from '@wayang-ai/protocol';
import { DEFAULT_CONTEXT_WINDOW_TOKENS, recentTokenBudget } from '../agents/context-manager';
import { estimateEntryTokens } from '../agents/utils/estimate-tokens';

export interface ContextStart {
  /** 起点：第几条（从 1 起）。 */
  start: number;
  /**
   * 旧格式的会话把摘要只写在压缩标记里（标记没有 summaryEntryUuid）。
   * 这时把那段摘要交还给上层，放进系统提示词；新格式的会话为 null。
   */
  legacySummary: string | null;
}

export function resolveContextStart(entries: readonly ConversationEntry[], windowTokens?: number): ContextStart {
  // Structural marker check: only system entries carrying compactMeta count.
  // Legacy subtype='compact' records without it must not trigger windowing.
  const compactIdx = entries.findLastIndex(isCompactMarker);
  if (compactIdx === -1) return { start: 1, legacySummary: null };

  // Walk backwards from the marker to fill the token budget.
  // estimateEntryTokens counts tool call arguments and tool result outputs
  // too, so heavy tool entries push the window start forward.
  let budget = recentTokenBudget(windowTokens ?? DEFAULT_CONTEXT_WINDOW_TOKENS);
  let cutIdx = 0;
  for (let i = compactIdx - 1; i >= 0; i--) {
    budget -= estimateEntryTokens(entries[i]);
    if (budget <= 0) {
      cutIdx = i + 1;
      break;
    }
  }

  // Current-format markers carry a summaryEntryUuid instead: their summary is
  // a `user` entry that is already inside the windowed conversation, so there
  // is nothing to inject into the system prompt.
  // (findLastIndex's guard does not narrow the indexed element — assert it.)
  const marker = entries[compactIdx] as SystemEntry;
  const legacySummary = marker.compactMeta?.summaryEntryUuid === undefined ? marker.content : null;
  return { start: cutIdx + 1, legacySummary };
}
