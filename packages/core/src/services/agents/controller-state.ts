import { join } from 'node:path';
import type { ConversationEntry, ConversationIndex, InquireQuestion, PendingInquiry, SystemEntry, TurnView } from '@wayang-ai/protocol';
import { isCompactMarker } from '@wayang-ai/protocol';
import type { Logger } from '../../infra/logger';
import { BaseWayangState } from '../../infra/state/base-state';
import { JSONFileHelper } from '../../infra/state/persistence/json-file';
import { JSONLFileHelper } from '../../infra/state/persistence/jsonl-file';
import { ConversationIndexBuilder } from '../conversation/conversation-index';
import { DEFAULT_CONTEXT_WINDOW_TOKENS, recentTokenBudget } from './context-manager';
import type { TurnEnvelope } from './utils/entry-envelope';
import { estimateEntryTokens } from './utils/estimate-tokens';
import type { SystemContext } from '../../infra/system-context';


interface ControllerRuntimeState {
  session: { id: string; startedAt: number };
  /** Controller's private scratchpad — persists across context compaction. */
  notebook: string;
  /** Pending ask_user_question call (all its questions + the one on screen) — null when none. */
  pendingInquiry: PendingInquiry | null;
}

interface DynamicState {
  /** Entries currently being streamed — cleared when step completes. */
  streamingEntries: ConversationEntry[];
  /** Whether the controller LLM is currently processing — ephemeral, never persisted. */
  busy: boolean;
  /**
   * Turn lineage of the controller run in flight — set at the start of each
   * run(), read by the add_task tool (via getTurnContext) to stamp tasks.
   * Ephemeral, never persisted.
   */
  currentTurn: TurnEnvelope | null;
  /**
   * True while the controller is compacting its context (a summarizer call that
   * runs outside a turn). Ephemeral, never persisted. The TUI shows
   * "compacting…" and refuses ESC for the duration: the compaction is not
   * cancellable, and aborting it would leave the loop re-triggering it.
   */
  compacting: boolean;
}

interface ControllerStateData {
  runtimeState: ControllerRuntimeState;
  conversation: ConversationEntry[];
  compactSummary: string | null;
  /** Transient UI state — not persisted. */
  dynamicState: DynamicState;
}

export class ControllerAgentState extends BaseWayangState {
  private jsonFile: JSONFileHelper;
  private jsonlFile: JSONLFileHelper;
  private readonly logger: Logger;
  /** In-memory turn index — built in restore(), fed incrementally on append. */
  private convIndex: ConversationIndexBuilder | null = null;
  /** In-memory resolver of the pending ask_user_question call, plus the answers gathered so far — never persisted. */
  private inquiryResolver: ((answers: string[]) => void) | null = null;
  private inquiryAnswers: string[] = [];

  constructor(ctx: SystemContext) {
    const jsonFile = new JSONFileHelper(join(ctx.sessionDir, 'runtime-state.json'));
    const jsonlFile = new JSONLFileHelper(join(ctx.sessionDir, 'conversation.jsonl'));

    const initialData: ControllerStateData = {
      runtimeState: {
        session: { id: '', startedAt: 0 },
        notebook: '',
        pendingInquiry: null,
      },
      conversation: [],
      compactSummary: null,
      dynamicState: { streamingEntries: [], busy: false, currentTurn: null, compacting: false },
    };

    super(initialData, [
      { path: 'runtimeState', helper: jsonFile },
      { path: 'conversation', helper: jsonlFile },
    ]);

    this.jsonFile = jsonFile;
    this.jsonlFile = jsonlFile;
    this.logger = ctx.logger;
  }

  /**
   * Append with turn-index feeding: mechanical envelope fields (v / parentId,
   * compaction-boundary aware) are stamped by BaseWayangState.append via the
   * shared conversation-envelope module — the single source of truth. This
   * override only feeds the in-memory turn index incrementally.
   */
  append(path: string, entry: unknown): void {
    super.append(path, entry);
    if (path === 'conversation' && this.convIndex) {
      this.convIndex.onAppend(entry as ConversationEntry);
    }
  }

  /** Read the full persisted conversation (all JSONL lines, ignoring the in-memory window). */
  readFullConversation(): ConversationEntry[] {
    return this.jsonlFile.read() as ConversationEntry[];
  }

  /** Read-only turn index (live view; callers must not mutate). */
  getConversationIndex(): ConversationIndex {
    return this.convIndex?.getIndex() ?? { turns: [], byEntryId: new Map() };
  }

  /** Look up one turn by id. */
  getTurn(turnId: string): TurnView | undefined {
    return this.convIndex?.getTurn(turnId);
  }

  /**
   * Restore runtime state + conversation from disk. `windowTokens` scales the
   * recent-entry budget kept before the last compact marker (see
   * recentTokenBudget); omitted, the default 256k window keeps the historical
   * 20k budget. The controller agent passes its ContextManager's window so
   * the restore budget and the compaction threshold agree.
   */
  async restore(windowTokens?: number): Promise<void> {
    // Restore runtime state from JSON
    const runtimeState = this.jsonFile.read() as ControllerRuntimeState | null;
    if (runtimeState) {
      this.data.runtimeState = runtimeState;
    }
    // A pending inquiry never survives a restart: the resolver that would
    // settle the tool call lived only in memory, so what is on disk is a
    // question nothing can answer any more (and possibly in the old
    // single-question shape). Drop it rather than show a dead prompt.
    this.data.runtimeState.pendingInquiry = null;

    // Restore conversation from JSONL
    const allEntries = this.jsonlFile.read() as ConversationEntry[];

    // Structural marker check: only system entries carrying compactMeta count.
    // Legacy subtype='compact' records without it must not trigger windowing.
    const compactIdx = allEntries.findLastIndex(isCompactMarker);

    if (compactIdx === -1) {
      // No compaction — load everything
      this.data.conversation = allEntries;
      this.data.compactSummary = null;
    } else {
      // Walk backwards from the marker to fill the token budget.
      // estimateEntryTokens counts tool call arguments and tool result outputs
      // too, so heavy tool entries push the window start forward.
      let budget = recentTokenBudget(windowTokens ?? DEFAULT_CONTEXT_WINDOW_TOKENS);
      let cutIdx = 0;
      for (let i = compactIdx - 1; i >= 0; i--) {
        budget -= estimateEntryTokens(allEntries[i]);
        if (budget <= 0) {
          cutIdx = i + 1;
          break;
        }
      }
      this.data.conversation = allEntries.slice(cutIdx);
      // Expose a legacy summary for the upper layer (ControllerAgent.restore
      // wires it into ContextManager.restoreCompact). Current-format markers
      // carry a summaryEntryUuid instead: their summary is a `user` entry that
      // is already inside the windowed conversation, so there is nothing to
      // inject into the system prompt. Memory-only: 'compactSummary' is not a
      // persisted path, so this never touches disk.
      // (findLastIndex's guard does not narrow the indexed element — assert it.)
      const marker = allEntries[compactIdx] as SystemEntry;
      this.data.compactSummary = marker.compactMeta?.summaryEntryUuid === undefined
        ? marker.content
        : null;
    }

    this.logger.info({
      entryCount: this.data.conversation.length,
      totalEntries: allEntries.length,
    }, 'ControllerAgentState restored');

    // Build the in-memory turn index from the FULL persisted history (the
    // in-memory conversation may be a compact window). Live appends are fed
    // incrementally by the append() override — no full rebuilds.
    this.convIndex = new ConversationIndexBuilder(allEntries);
  }

  /**
   * Park an ask_user_question call and return a Promise that settles with one
   * answer per question once the user has answered or skipped all of them.
   * The questions are shown one at a time: `runtimeState.pendingInquiry`
   * carries the whole list plus the index of the one on screen.
   */
  askInquiry(questions: InquireQuestion[]): Promise<string[]> {
    return new Promise<string[]>((resolve) => {
      this.inquiryResolver = resolve;
      this.inquiryAnswers = [];
      this.set('runtimeState.pendingInquiry', { questions, index: 0 });
    });
  }

  /**
   * Record the user's answer for the question on screen and move to the next
   * one; the call settles when that was the last. Answers arrive one at a
   * time through the same RPC whether typed, picked, or `[SKIPPED]`.
   */
  resolveInquiry(answer: string): void {
    const pending = this.data.runtimeState.pendingInquiry;
    if (!pending || this.inquiryResolver === null) return;
    this.inquiryAnswers.push(answer);
    const next = pending.index + 1;
    if (next < pending.questions.length) {
      this.set('runtimeState.pendingInquiry', { questions: pending.questions, index: next });
      return;
    }
    const settle = this.inquiryResolver;
    this.inquiryResolver = null;
    this.set('runtimeState.pendingInquiry', null);
    settle(this.inquiryAnswers);
  }
}
