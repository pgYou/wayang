import type { AppendOnlyList } from '../../infra/persistence/append-only-list';
import { conversationToSdkMessages } from './utils/conversation-to-sdk-messages';
import { estimateTokens, estimateConversationTokens, estimateEntryTokens, extractContentText } from './utils/estimate-tokens';
import { EEntryType, ESystemSubtype } from '@wayang-ai/protocol';
import type { ContextBreakdown, ConversationEntry } from '@wayang-ai/protocol';
import { generateId } from '../../utils/id';
import { nowISO } from '../../utils/time';

// --- Configuration Constants ---

/** Default context window budget: 256K tokens (K = 1024 throughout the codebase). */
export const DEFAULT_CONTEXT_WINDOW_TOKENS = 256 * 1024;

/** Trigger compaction at 60% of the context window, reserving 40% for output. */
const COMPACT_THRESHOLD_RATIO = 0.6;

/**
 * Token budget for the retained verbatim zone (issue #95 redesign), scaled to
 * the model's context window.
 *
 * retainedMax = clamp(windowTokens × 25%, 4k, 16k), retainedMin = half of it.
 * The window comes from the model config's contextWindowTokens (injected via
 * the ContextManager deps); the default fallback window (256k, or any window
 * ≥ 64k) clamps to the historical 16k/8k pair, so existing configs keep their
 * behaviour, while smaller windows shrink the zone so the retained history
 * plus the summary can actually fit the window.
 */
export function retainedMaxTokens(windowTokens: number): number {
  return Math.round(Math.min(16_000, Math.max(4_000, windowTokens * 0.25)));
}

export function retainedMinTokens(windowTokens: number): number {
  return retainedMaxTokens(windowTokens) / 2;
}

/**
 * Replay text for the compact marker. It sits between the retained history
 * and the summary entry in the message flow, so the model knows the entries
 * above are recent verbatim history and the user message below summarizes
 * everything older.
 */
export const COMPACT_MARKER_TEXT =
  '[Context compacted] The entries above are the retained recent history. '
  + 'A summary of everything before them follows as the next user message.';

/**
 * Start index of the retained verbatim zone: the newest whole entries whose
 * estimated size lands in [retainedMin, retainedMax] for the manager's window.
 *
 * Turn integrity wins over the budget. An AssistantEntry is atomic — its
 * toolCalls and toolResults live on the same entry — so an entry boundary can
 * never split a tool call from its result; the walk below therefore only ever
 * stops between steps. The newest entry is always kept whole, even when it
 * alone exceeds the upper bound.
 *
 * Returns 0 when nothing can be discarded (the whole conversation fits), which
 * the caller turns into a skipped compaction.
 */
function retainedStartIdx(conversation: ConversationEntry[], minTokens: number, maxTokens: number): number {
  let total = 0;
  let start = conversation.length;
  for (let i = conversation.length - 1; i >= 0; i--) {
    const tokens = estimateEntryTokens(conversation[i]);
    const newest = i === conversation.length - 1;
    if (!newest && (total >= minTokens || total + tokens > maxTokens)) break;
    total += tokens;
    start = i;
  }
  return start;
}

/**
 * Token budget for recent entries to keep alongside the summary on restore.
 * Shared by resolveContextStart (the restore-time start of the LLM zone) so
 * the restored zone and an in-run compaction agree on how much recent context
 * survives.
 *
 * Scaled to the window like the retained zone: clamp(windowTokens × 25%,
 * 4k, 20k). A fixed 20k would already exceed the 60% compaction threshold
 * (19.2k) on a 32k window, forcing a pointless compaction on the first
 * request after restore; ≥80k windows keep the historical 20k budget.
 */
export function recentTokenBudget(windowTokens: number): number {
  return Math.round(Math.min(20_000, Math.max(4_000, windowTokens * 0.25)));
}

/** Maximum retry attempts for the LLM summarizer call. */
export const COMPACT_MAX_RETRIES = 2;

// --- ContextManager ---

/**
 * Where the ContextManager reads the conversation from and appends to: the
 * agent's state. The records live in the list; appends go through the state so
 * they are stamped and announced like every other write.
 */
export interface ConversationSource {
  readonly conversation: AppendOnlyList<ConversationEntry>;
  /** Session id stamped on the compaction marker and the summary entry. */
  readonly sessionId: string;
  appendEntries(entries: readonly ConversationEntry[]): ConversationEntry[];
}

export class ContextManager {
  /** Context window budget (input side) — NOT an output cap. Distinct from the
   *  OpenAI-protocol `max_tokens` (max output tokens); this is the model's
   *  context window the prompt must fit into. */
  private readonly contextWindowTokens: number;

  /**
   * Legacy restore summary — set only by restoreCompact() for sessions whose
   * compaction predates the summary-entry format. Null for every compaction
   * made by the current code (the summary is a conversation entry instead),
   * which keeps it out of the system prompt.
   */
  private compactSummary: string | null = null;

  /**
   * 起点（issue #124）：列表里从第几条到最后一条是给模型的（「起点 → 最后一条正式记录」）。
   * ContextManager 不持有记录，只记这一个位置。
   *
   * - 新对话：1。
   * - 恢复：state 恢复对话时算一次（resolveContextStart），ContextManager 用 adoptStart 接过来。
   * - 压缩：挪到保留的第一条。标记和摘要记录追加在保留区之后。
   * - 截半：挪到倒数第 keep 条。
   *
   * 每次挪起点都不删记录——记录只在列表里，列表只追加。
   */
  private start = 1;

  /**
   * 这一轮压缩从哪儿开始算（「窗口」的起点）。恢复时它和起点相同（恢复算出来的那一段）；
   * 压缩只挪起点、不挪它——所以连续压缩时，摘要覆盖的始终是「恢复出来的那一段到现在」，
   * 和过去内存里的整段对话是同一个范围。
   */
  private windowStart = 1;

  /**
   * Last real provider-reported prompt size (inputTokens of the most recent
   * step), if any. Real usage beats the local estimator — estimators
   * undercount CJK text and tool JSON heavily, and undercounting lets the
   * context grow past the model window without ever triggering compaction.
   */
  private lastReportedTokens: number | null = null;

  constructor(
    private source: ConversationSource,
    private staticPrompt: string,
    contextWindowTokens?: number,
  ) {
    // Only a positive finite budget is meaningful — 0/negative/NaN would make
    // isFull() true on every loop (compact forever). Config validation rejects
    // those up front; this is the runtime backstop.
    this.contextWindowTokens =
      typeof contextWindowTokens === 'number' && Number.isFinite(contextWindowTokens) && contextWindowTokens > 0
        ? contextWindowTokens
        : DEFAULT_CONTEXT_WINDOW_TOKENS;
  }

  // --- Public API ---

  /**
   * System prompt: the static prompt, plus the legacy compaction summary
   * section when a pre-summary-entry-format session was restored. Current
   * compactions put the summary in a `user` entry inside getMessages(), so the
   * system prompt carries no summary for them.
   */
  getSystemPrompt(): string {
    return this.staticPrompt + this.summarySection();
  }

  /**
   * The text getSystemPrompt() appends for a legacy restored summary (''
   * otherwise). Only the restore path sets compactSummary; compact() leaves it
   * null so the summary is never duplicated between prompt and messages.
   */
  private summarySection(): string {
    return this.compactSummary ? `\n\n[Conversation Summary]\n${this.compactSummary}` : '';
  }

  /** 这份对话。 */
  get conversation(): AppendOnlyList<ConversationEntry> {
    return this.source.conversation;
  }

  /**
   * Build messages for the LLM: the conversation from the start position on —
   * the retained recent entries, followed (after a compaction) by the compact
   * marker and the summary entry. Everything before the start is covered by
   * the summary.
   *
   * 现读现转，不留缓存：读的动作是列表内存里的一次数组切片，拿到的是那一刻的引用数组，
   * 不碰文件、不复制记录。
   */
  getMessages() {
    return conversationToSdkMessages(this.zoneEntries());
  }

  /** 给模型的那一段：起点到最后一条正式记录。待转正的那条读不到。 */
  zoneEntries(): ConversationEntry[] {
    return this.source.conversation.readFrom(this.start);
  }

  /** 那一段有多少条。 */
  zoneLength(): number {
    const count = this.source.conversation.count();
    return Math.max(0, count - this.start + 1);
  }

  /** 压缩拿去做摘要的那一段：从窗口起点到最后一条正式记录。 */
  windowEntries(): ConversationEntry[] {
    return this.source.conversation.readFrom(this.windowStart);
  }

  /** 那一段有多少条。 */
  windowLength(): number {
    const count = this.source.conversation.count();
    return Math.max(0, count - this.windowStart + 1);
  }

  /** 起点现在在第几条。 */
  getStart(): number {
    return this.start;
  }

  /** 接过恢复时算好的起点（state 恢复对话时算的）：给模型的那一段和压缩的窗口都从这儿开始。 */
  adoptStart(start: number): void {
    this.start = this.windowStart = Math.max(1, Math.floor(start));
  }

  /** Record the provider-reported prompt size (inputTokens) of the latest step. */
  reportRealUsage(inputTokens: number): void {
    if (typeof inputTokens === 'number' && Number.isFinite(inputTokens) && inputTokens > 0) {
      this.lastReportedTokens = inputTokens;
    }
  }

  /**
   * 截半：起点挪到倒数第 `keep` 条，给模型的那一段只剩最新的这些。
   * 记录一条不删——页面上的历史不受影响，列表的长度不变。
   * The real-usage high-water mark is cleared, so the next loop does not
   * judge the context full again on a stale value and truncate repeatedly.
   *
   * Returns the number of entries that dropped out of the LLM zone (0 when nothing was cut).
   */
  truncateHistory(keep: number): number {
    const keepCount = Math.max(0, Math.floor(keep));
    const count = this.source.conversation.count();
    const newStart = keepCount > 0 ? Math.max(1, count - keepCount + 1) : count + 1;
    const removed = newStart - this.start;
    if (removed <= 0) return 0;
    // 截半之后留下的这一段就是全部：下次压缩从这儿开始算。
    this.start = this.windowStart = newStart;
    this.lastReportedTokens = null;
    return removed;
  }

  /** Check if context exceeds the compaction threshold. */
  isFull(): boolean {
    // Real reported usage beats the estimate — max() covers the gap before
    // the first real usage arrives and right after a compaction.
    const effective = Math.max(this.getEstimatedTokens(), this.lastReportedTokens ?? 0);
    return effective > this.contextWindowTokens * COMPACT_THRESHOLD_RATIO;
  }

  /** Get the configured context window budget (tokens). */
  getContextWindowTokens(): number {
    return this.contextWindowTokens;
  }

  /**
   * Estimate the current context size: system prompt (static part + summary
   * section) + the messages getMessages() would send. Counted the same way as
   * getContextBreakdown(), so the two always agree. Read-only — never trims
   * or mutates history.
   */
  getEstimatedTokens(): number {
    return (
      estimateTokens(this.staticPrompt) +
      estimateTokens(this.summarySection()) +
      estimateConversationTokens(this.getMessages())
    );
  }

  /**
   * Estimate the current context size, split by prompt group.
   *
   * Classifies the exact ModelMessage[] getMessages() would send, so the split
   * is consistent with the wire format by construction — signal labels, the
   * body text kept alongside the skip_reply tool call (since #96 the replay
   * keeps both; only body-less entries are hidden, and only at the display
   * layer) and the synthesized orphan tool results all come from the same
   * conversion. Groups are mutually exclusive, so `total` equals their sum:
   *
   * - user messages (including replayed worker signals) share the user group
   * - assistant text/reasoning never absorbs tool payloads
   * - tool call arguments and tool results are counted on their own
   * - the compaction summary is counted from the section the system prompt
   *   carries (it is not repeated in the messages)
   *
   * Read-only — never trims, mutates or appends anything.
   */
  getContextBreakdown(): ContextBreakdown {
    const messages = this.getMessages();

    const breakdown: ContextBreakdown = {
      systemPrompt: estimateTokens(this.staticPrompt),
      user: 0,
      assistant: 0,
      toolCalls: 0,
      toolResults: 0,
      compactSummary: estimateTokens(this.summarySection()),
      total: 0,
    };

    for (const message of messages) {
      switch (message.role) {
        case 'user':
        case 'system':
          // Replayed worker signals are inbound context — same group as user
          // input.
          for (const text of extractContentText(message.content).texts) {
            breakdown.user += estimateTokens(text);
          }
          break;

        case 'assistant': {
          const { texts, toolCalls } = extractContentText(message.content);
          for (const text of texts) {
            breakdown.assistant += estimateTokens(text);
          }
          for (const call of toolCalls) {
            breakdown.toolCalls += estimateTokens(call);
          }
          break;
        }

        case 'tool': {
          for (const result of extractContentText(message.content).toolResults) {
            breakdown.toolResults += estimateTokens(result);
          }
          break;
        }
      }
    }

    breakdown.total =
      breakdown.systemPrompt +
      breakdown.user +
      breakdown.assistant +
      breakdown.toolCalls +
      breakdown.toolResults +
      breakdown.compactSummary;

    return breakdown;
  }

  /**
   * Restore the compaction state of a legacy session (the format that kept the
   * summary only in the system prompt): the state layer hands the summary back
   * and it goes into the system prompt.
   *
   * Current-format sessions never call this — their summary already sits inside
   * the LLM zone as a `user` entry and is replayed as-is.
   */
  restoreCompact(summary: string): void {
    this.compactSummary = summary;
  }

  /** Get the cached compaction summary, or null if no compaction is active. */
  getCompactSummary(): string | null {
    return this.compactSummary;
  }

  /**
   * Compact the conversation: summarize ALL entries, keep the newest ones as
   * the verbatim zone, and append a compact marker followed by the summary as
   * a `user` entry (issue #95 redesign).
   *
   * Storage stays append-only — nothing is modified or removed. The summary is
   * deliberately NOT put in the system prompt: it travels through the message
   * flow, so providers that reject requests without a `user` message stay
   * happy and the model reads the summary right after the retained history it
   * summarizes.
   *
   * Skipped (no marker, no state change) when the retained zone would cover the
   * whole conversation: nothing would be discarded, and the summary would only
   * duplicate history that is already sent verbatim.
   *
   * @param meta Optional provenance recorded on the marker (model name).
   * @returns skipped=true when nothing was compacted; keptEntries is the number
   *          of entries the retained zone holds.
   */
  async compact(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- public callback surface: summarizer implementations read heterogeneous entries defensively
    summarizer: (entries: any[]) => Promise<string>,
    meta?: { model?: string },
  ): Promise<{ skipped: boolean; keptEntries: number }> {
    // 摘要覆盖的是整个窗口（恢复出来的那一段到现在），不只是给模型的那一段。
    const window = this.windowEntries();
    if (window.length < 4) return { skipped: true, keptEntries: window.length };

    const keepStartIdx = retainedStartIdx(
      window,
      retainedMinTokens(this.contextWindowTokens),
      retainedMaxTokens(this.contextWindowTokens),
    );
    // The whole conversation fits the retained budget — a summary would only
    // repeat what is already sent verbatim, so leave everything untouched.
    if (keepStartIdx === 0) return { skipped: true, keptEntries: window.length };

    // Range of entries covered by the summary. Captured before the
    // marker/summary appends below.
    const fromEntryId = window[0]?.uuid;
    const toEntryId = window[window.length - 1]?.uuid;
    const summarizedTokenCount = estimateConversationTokens(window);
    const keptEntries = window.length - keepStartIdx;
    // 起点以压缩这一刻列表的位置为准：摘要要跑一会儿，期间列表可能还在长。
    const windowStart = this.windowStart;

    const summary = await summarizer(window);

    // A legacy restored summary is folded into the new summary by the
    // summarizer input (compactContext passes it in), so it must not stay in
    // the system prompt as well.
    this.compactSummary = null;
    // The pre-compaction real usage is stale — the next call sends the summary
    // instead. Let the next real usage re-arm it.
    this.lastReportedTokens = null;

    const markerTs = nowISO();
    const sessionId = this.source.sessionId;
    const summaryEntryUuid = generateId('u');

    // Append the compact marker — a normal system entry persisted to JSONL.
    // The marker is a chain boundary: parentId stays null (the shared
    // applyAppendEnvelope in the state layer) and the summary entry anchors to
    // null too.
    const marker: ConversationEntry = {
      type: EEntryType.System,
      uuid: generateId('compact'),
      parentUuid: null,
      sessionId,
      timestamp: markerTs,
      subtype: ESystemSubtype.Compact,
      content: COMPACT_MARKER_TEXT,
      // System entries are point-in-time events: startedAt/endedAt share the
      // marker's creation moment.
      startedAt: markerTs,
      endedAt: markerTs,
      compactMeta: {
        summarizedTokenCount,
        ...(fromEntryId !== undefined && { fromEntryId }),
        ...(toEntryId !== undefined && { toEntryId }),
        ...(meta?.model !== undefined && { model: meta.model }),
        createdAt: markerTs,
        summaryEntryUuid,
      },
    };
    // The summary rides as a user entry so the message flow itself carries a
    // user turn — the constraint the GLM MaaS gateway enforces (issue #95).
    // Its text starts with [Conversation Summary] so readers can identify it.
    const summaryEntry: ConversationEntry = {
      type: EEntryType.User,
      uuid: summaryEntryUuid,
      parentUuid: null,
      sessionId,
      timestamp: markerTs,
      actor: { kind: 'system', id: 'compaction' },
      startedAt: markerTs,
      endedAt: markerTs,
      message: { role: 'user', content: `[Conversation Summary]\n${summary}` },
    };
    // 标记和摘要一次写完，只发一条变更。
    this.source.appendEntries([marker, summaryEntry]);

    // The retained zone: from its first entry to the end of the list (the
    // marker and the summary were appended right behind it).
    this.start = windowStart + keepStartIdx;

    return { skipped: false, keptEntries };
  }
}
