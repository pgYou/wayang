import type { ConversationIndex, InquireQuestion, TurnView } from '@wayang-ai/protocol';
import type { MutableObject } from '../../infra/persistence/mutable-object';
import type { ControllerRuntimeState } from '../../infra/persistence/persistence-manager';
import type { Logger } from '../../infra/logger';
import type { SystemContext } from '../../infra/system-context';
import { AgentState, type AgentDynamicState } from './agent-state';
import { ConversationIndexBuilder } from '../conversation/conversation-index';

interface ControllerStateData {
  runtimeState: ControllerRuntimeState;
  /** 旧格式会话恢复出来的摘要，只在内存里（见 resolveContextStart）。 */
  compactSummary: string | null;
  /** Transient UI state — not persisted. */
  dynamicState: AgentDynamicState;
}

export class ControllerAgentState extends AgentState<ControllerStateData> {
  private readonly runtime: MutableObject<ControllerRuntimeState>;
  private readonly logger: Logger;
  /** 轮次视图按需从列表上建，按列表条数记着：条数没变就不用重建。 */
  private turnIndexBuilder: ConversationIndexBuilder | null = null;
  private indexedCount = -1;
  /** In-memory resolver of the pending ask_user_question call, plus the answers gathered so far — never persisted. */
  private inquiryResolver: ((answers: string[]) => void) | null = null;
  private inquiryAnswers: string[] = [];

  constructor(ctx: SystemContext) {
    super(
      {
        runtimeState: {
          session: { id: '', startedAt: 0 },
          notebook: '',
          pendingInquiry: null,
        },
        compactSummary: null,
        dynamicState: {
          streamingEntries: [],
          busy: false,
          currentTurn: null,
          compacting: false,
          contextUsage: null,
        },
      },
      { conversation: ctx.persistence.controllerConversation, runtime: ctx.persistence.controllerRuntime },
    );
    this.runtime = ctx.persistence.controllerRuntime;
    this.logger = ctx.logger;
  }

  /** Read-only turn index over the whole conversation — built from the list, kept while the list does not grow. */
  getConversationIndex(): ConversationIndex {
    return this.turnIndex().getIndex();
  }

  /** Look up one turn by id. */
  getTurn(turnId: string): TurnView | undefined {
    return this.turnIndex().getTurn(turnId);
  }

  private turnIndex(): ConversationIndexBuilder {
    const count = this.conversation.count();
    if (this.turnIndexBuilder === null || this.indexedCount !== count) {
      this.turnIndexBuilder = new ConversationIndexBuilder(this.conversation.readAll());
      this.indexedCount = count;
    }
    return this.turnIndexBuilder;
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
    const runtimeState = this.runtime.read();
    if (runtimeState) {
      this.data.runtimeState = runtimeState;
    }
    // A pending inquiry never survives a restart: the resolver that would
    // settle the tool call lived only in memory, so what is on disk is a
    // question nothing can answer any more (and possibly in the old
    // single-question shape). Drop it rather than show a dead prompt.
    this.data.runtimeState.pendingInquiry = null;

    // 旧格式的会话把摘要交还给上层：ControllerAgent.restore 把它交给 ContextManager.restoreCompact。
    this.data.compactSummary = this.resolveContext(windowTokens).legacySummary;

    const totalEntries = this.conversation.count();
    this.logger.info(
      { entryCount: totalEntries - this.contextStart + 1, totalEntries },
      'ControllerAgentState restored',
    );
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
