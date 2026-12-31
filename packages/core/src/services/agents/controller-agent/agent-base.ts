// ControllerAgentBase: the ControllerAgent fields (original declaration
// order), constructor (incl. the beforeLLM/afterLLM logging hooks), restore,
// context-usage tracking, compaction and the queued-compaction request. The
// turn execution and the public facade live in the layers above
// (turn-run.ts / controller-agent.ts).

import { BaseAgent } from '../base-agent';
import { ContextManager } from '../context-manager';
import type { ControllerAgentState } from '../controller-state';
import type { ToolSet } from 'ai';
import type { Logger } from '../../../infra/logger';
import { EEntryType, ESystemSubtype, type ContextUsage } from '@wayang-ai/protocol';
import type { ConversationEntry } from '@wayang-ai/protocol/types/conversation';
import { lastStepUsage, normalizeStepUsage, predatesLastCompaction } from '../../conversation/list-read';
import { buildLlmCallStartPayload, debugLoggingEnabled } from '../utils/llm-call-logging';
import { recordToolCalls, ToolCallRecorder } from '../utils/tool-call-recorder';
import { wrapReadBudget, TurnReadBudget } from '../utils/turn-read-budget';
import { TitleRepairTracker } from './tool-call-repair';
import type { ResolvedModel } from '../../config/model-resolution';
import { compactContext, truncateHistoryHalf, MAX_COMPACTIONS_PER_RUN } from '../context/compaction';
import type { CompactionResult } from '../context/compaction';

import { buildControllerSystemPrompt, logPromptInjection, promptInjectionOf } from '../prompts/index';
import { resolveWorkspaceRef } from '../../../infra/workspace-registry';
import { SystemContext } from '../../../infra/system-context';
import { generateId } from '../../../utils/id';
import { nowISO } from '../../../utils/time';
import { formatLlmError } from '../../../utils/llm-error';

export class ControllerAgentBase extends BaseAgent {
  protected readonly state: ControllerAgentState;
  protected readonly contextManager: ContextManager;
  protected readonly tools: ToolSet;
  protected readonly logger: Logger;
  protected readonly ctx: SystemContext;
  /** Live tool execution records — merged into entries at step finish. */
  protected readonly recorder: ToolCallRecorder;
  /**
   * Per-turn read budget for the read tools (issue #122 §2.5); undefined when
   * the limit is null (no budget layer). Reset at each turn boundary in
   * turn-run.ts, next to recorder.beginTurn().
   */
  protected readonly readBudget?: TurnReadBudget;
  /**
   * Markers for add_task calls whose title was auto-completed by the repair
   * hook (issue #133). Created in create() and injected into the tool layer
   * (isTitleAutoCompleted) AND here — the same shared-dependency pattern as
   * `recorder`. Undefined when not wired (feature off): turn-run then skips
   * the repair hook and add_task skips its note.
   */
  protected readonly titleRepairTracker?: TitleRepairTracker;
  /**
   * Formal entries just appended to the conversation (issue #158): the queue
   * releases the UUID signals' protection through it. Injected by `create()`
   * as a direct call, not a lifecycle hook — the protection release is core
   * flow (AGENTS.md: hooks are for non-core side effects only). Undefined when
   * not wired; turn-run still emits `conversation:appended` as a notification.
   */
  protected readonly onEntriesAppended?: (entries: ConversationEntry[]) => void;
  /**
   * Summarizing compactions since restore. The worker's per-run budget is
   * per task; the controller's analog is the session: a context that keeps
   * refilling past every compaction must not summarize forever, so past the
   * shared MAX_COMPACTIONS_PER_RUN limit performCompaction() degrades to
   * half-truncation. A no-op (skipped) compaction never burns budget.
   */
  private compactionsSinceRestore = 0;
  /**
   * The compaction in flight, if any. `performCompaction()` has three callers
   * that can overlap — the controller loop at the top of an iteration, the
   * `perform_compaction` RPC (the desktop's context ring) and the CLI's
   * /compact — and without this each one started its own summarizer over the
   * same history, and whichever finished first cleared `compacting` while the
   * others were still running. Concurrent callers now wait for the one run.
   */
  private compactionInFlight: Promise<CompactionResult> | null = null;
  /**
   * A turn is between run() entry and exit. Set by turn-run.ts; read by
   * requestCompaction() to decide between running now and queueing.
   */
  protected turnInFlight = false;
  /**
   * Callers of requestCompaction() whose compaction is queued (a turn was
   * running). Resolved by the loop's gate with the outcome of the compaction
   * that satisfies them; rejected when that compaction throws or the session
   * shuts down first.
   */
  private compactionWaiters: Array<{ resolve: (r: CompactionResult) => void; reject: (e: Error) => void }> = [];
  /**
   * Compaction failures already written to the conversation by the idle path
   * of requestCompaction(). The loop's gate joins that same run, so its catch
   * sees the same throw — it asks consumeReportedCompactionFailure() first
   * and stays silent, keeping one error line per failed compaction.
   */
  private reportedCompactionFailures = new WeakSet<object>();
  /**
   * Registry slug of the workspace this controller executes in (the process
   * workspace). Stamped on every controller turn envelope so its entries are
   * attributable to a directory, matching worker entries. Resolved once at
   * construction; undefined only when the context carries no workspace dir.
   */
  protected readonly workspaceSlug?: string;

  constructor(
    ctx: SystemContext,
    state: ControllerAgentState,
    model: ResolvedModel,
    tools: ToolSet,
    skills: import('../../skills/registry').SkillRegistry,
    recorder: ToolCallRecorder = new ToolCallRecorder(),
    /**
     * Startup rules section (home + cwd AGENTS.md), already rendered by
     * `loadControllerRules()` in `create()`. Passed in rather than read here
     * so the files are touched exactly once per process and the prompt never
     * changes mid-session.
     */
    controllerRules?: string,
    /**
     * Per-turn read budget (issue #122 §2.5): undefined → no budget layer.
     * Applied INSIDE recordToolCalls, so an over-limit call is still recorded
     * as a failed tool call in the transcript — visible on the timeline, but
     * it never executes.
     */
    readBudget?: TurnReadBudget,
    /** see {@link titleRepairTracker} — optional, feature wiring (issue #133). */
    titleRepairTracker?: TitleRepairTracker,
    /** see {@link onEntriesAppended} — optional, feature wiring (issue #158). */
    onEntriesAppended?: (entries: ConversationEntry[]) => void,
  ) {
    super(model);
    this.ctx = ctx;
    this.state = state;
    this.recorder = recorder;
    this.readBudget = readBudget;
    this.titleRepairTracker = titleRepairTracker;
    this.onEntriesAppended = onEntriesAppended;
    this.tools = recordToolCalls(
      readBudget !== undefined ? wrapReadBudget(tools, readBudget) : tools,
      recorder,
    );
    this.logger = ctx.logger;
    // The controller runs in the process workspace; resolve its registry slug
    // once (read-only once the session's startup workspace is registered) so
    // each turn envelope can carry it.
    this.workspaceSlug = ctx.workspaceDir
      ? resolveWorkspaceRef(ctx.storagePaths.dataDir, ctx.workspaceDir).slug
      : undefined;

    // The controller's one prompt injection (issue #120): its `config.controller.prompt`.
    const injection = promptInjectionOf(this.ctx.config.controller.prompt);
    const systemPrompt = buildControllerSystemPrompt(this.ctx, skills, { rules: controllerRules, injection });
    logPromptInjection(this.logger, 'controller', injection, systemPrompt);

    this.contextManager = new ContextManager(
      state,
      systemPrompt,
      // Undefined stays undefined — ContextManager owns the 256k default.
      model.contextWindowTokens,
    );
    this.setHooks({
      beforeLLM: ({ messageCount, messages }) => {
        // Zero-cost when DEBUG is off (issue #52): the level check precedes
        // any payload work, so a disabled level never walks the messages.
        // Default payload is metadata only (model / message count / token
        // estimate); WAYANG_LOG_PROMPTS=1 adds the full sanitized messages.
        if (!debugLoggingEnabled(this.logger)) return;
        this.logger.debug(
          buildLlmCallStartPayload(messages, messageCount, this.resolvedModel.modelName),
          'LLM call start',
        );
      },
      afterLLM: ({ step, usage, durationMs }) => {
        this.logger.info({ agent: 'controller', step, usage, durationMs }, 'LLM call done');
      },
    });

    // Shutdown (SIGTERM, the SHUTDOWN RPC — which is also how the desktop
    // switches sessions: stop this server, boot the next) ends a queued
    // compaction request: the loop never reaches its gate again, so nobody
    // would resolve the waiters.
    this.ctx.abortController.signal.addEventListener('abort', () =>
      this.failQueuedCompaction(new Error('Compaction request dropped: the session is shutting down')),
    );
  }

  /** Restore persisted state (conversation, runtime). Called by Supervisor. */
  async restore(): Promise<void> {
    // The restore window and the compaction threshold must agree on the
    // window: pass the context manager's (the model's, or the 256k default).
    await this.state.restore(this.contextManager.getContextWindowTokens());
    this.compactionsSinceRestore = 0;
    // The LLM zone starts where the restore put it — the records all stay in
    // the list; the context manager only holds the start position. A restored
    // compaction needs nothing else: its summary rides on the marker inside
    // the zone and is shaped into the request by the converter.
    this.contextManager.adoptStart(this.state.contextStart);
    // Seed the compaction check with the last real prompt size, so the cold
    // start check (supervisor) sees real usage instead of only the estimate.
    // Skipped when a compaction happened after that step — its usage
    // describes the pre-compaction prompt and would re-trigger compaction.
    const seeded = lastStepUsage(this.state.conversation, { since: 'lastCompaction' });
    if (seeded) this.contextManager.reportRealUsage(seeded.inputTokens);
    // Seed the status bar's context usage from the restored history.
    this.updateContextUsage(seeded ? { inputTokens: seeded.inputTokens } : undefined);
  }

  /**
   * Refresh dynamicState.contextUsage for the status bar.
   *
   * Prefers the real prompt size reported by the provider (inputTokens of the
   * step that just finished); falls back to the local estimate when usage is
   * unavailable. Ratio stays raw (not clamped to 1) so over-budget states
   * remain visible. dynamicState is never persisted.
   *
   * `startedAt` (the step's) guards against a turn that overlapped a
   * compaction: a step that began before the last marker measured the
   * pre-compaction prompt, so its usage is dropped rather than written over
   * the estimate the compaction just refreshed.
   */
  protected updateContextUsage(stepUsage?: { inputTokens?: number; startedAt?: string }): void {
    const contextWindowTokens = this.contextManager.getContextWindowTokens();
    const reported = stepUsage?.inputTokens;
    const predatesCompaction = predatesLastCompaction(
      this.state.conversation.readAll(),
      stepUsage?.startedAt,
    );
    const hasReported = !predatesCompaction
      && typeof reported === 'number' && Number.isFinite(reported) && reported > 0;
    if (hasReported) {
      // Feed the real prompt size to the context manager so compaction
      // triggers on real usage, not the (under)estimator.
      this.contextManager.reportRealUsage(reported);
    }
    const usedTokens = hasReported ? reported : this.contextManager.getEstimatedTokens();
    // Last provider usage: prefer the newest assistant entry in the conversation
    // (which already covers the step that just finished AND restore), falling
    // back to the step usage handed in when the entry has no usage yet. Same
    // guard as usedTokens: a step that predates the last marker measured the
    // pre-compaction prompt and is skipped on both routes.
    const lastUsage = lastStepUsage(this.state.conversation, { since: 'lastCompaction' })
      ?? (predatesCompaction ? undefined : normalizeStepUsage(stepUsage));
    const usage: ContextUsage = {
      usedTokens,
      contextWindowTokens,
      ratio: contextWindowTokens > 0 ? usedTokens / contextWindowTokens : 0,
      source: hasReported ? 'usage' : 'estimate',
      breakdown: this.contextManager.getContextBreakdown(),
      ...(lastUsage && { lastUsage }),
    };
    this.state.set('dynamicState.contextUsage', usage);
  }

  /** Check if context needs compaction. */
  needsCompaction(): boolean {
    return this.contextManager.isFull();
  }

  /**
   * Whether a compaction is running right now — whichever caller started it
   * (the loop, the desktop's context ring, the CLI's /compact). The loop
   * waits on this before processing signals: a turn that starts mid-compaction
   * would run on the pre-compaction context and, when its step ends, write
   * that stale prompt size over the fresh estimate.
   */
  hasCompactionInFlight(): boolean {
    return this.compactionInFlight !== null;
  }

  /**
   * A compaction the user asked for is queued: a turn was running when the
   * request came in, so it was only flagged (dynamicState.compactionQueued —
   * the UIs say "本轮结束后压缩"); the loop's gate runs it after the turn.
   */
  hasCompactionQueued(): boolean {
    return this.state.get('dynamicState.compactionQueued') === true;
  }

  /**
   * Compaction on the user's behalf (the desktop's context ring, the CLI's
   * /compact — both through the perform_compaction RPC). Never alongside a
   * turn: a compaction rewrites the history a running step still reads, and
   * that step's usage would then be written over the fresh estimate.
   *   - idle → runs right away (performCompaction), as before;
   *   - a compaction already in flight → joins it;
   *   - a turn in flight → only flagged; the loop's gate runs it once the
   *     turn ends, and the returned promise settles with that run's outcome.
   * A requested run that changes nothing (`skipped`) is said in the
   * conversation — no marker lands in the list, and a caller that does not
   * wait for the outcome (the desktop button) has nothing else to show.
   */
  requestCompaction(): Promise<CompactionResult> {
    if (this.compactionInFlight !== null) return this.compactionInFlight;
    if (this.turnInFlight) {
      this.state.set('dynamicState.compactionQueued', true);
      return new Promise<CompactionResult>((resolve, reject) => {
        this.compactionWaiters.push({ resolve, reject });
      });
    }
    return this.performCompaction().then(
      (result) => {
        if (result.outcome === 'skipped') this.announceSkippedCompaction();
        return result;
      },
      (err: unknown) => {
        // The loop's catch may see this same throw (its gate joins the run in
        // flight) — marked so that it does not write a second error line.
        this.reportError(formatLlmError(err));
        if (typeof err === 'object' && err !== null) this.reportedCompactionFailures.add(err);
        throw err;
      },
    );
  }

  /**
   * True once, for a compaction failure the idle path of requestCompaction()
   * already reported: the loop's catch then skips its own error line.
   */
  consumeReportedCompactionFailure(err: unknown): boolean {
    if (typeof err !== 'object' || err === null) return false;
    return this.reportedCompactionFailures.delete(err);
  }

  /**
   * The loop's gate finished the compaction a queued request was waiting for:
   * clear the flag and hand every waiter the outcome. The automatic
   * compaction satisfies a queued request just the same — one run for both.
   */
  settleQueuedCompaction(result: CompactionResult): void {
    if (this.compactionWaiters.length === 0) return;
    this.state.set('dynamicState.compactionQueued', false);
    if (result.outcome === 'skipped') this.announceSkippedCompaction();
    for (const waiter of this.compactionWaiters.splice(0)) waiter.resolve(result);
  }

  /**
   * The gate's compaction threw (the loop's catch reports the error): the
   * waiters learn that instead of hanging. Also the shutdown path with the
   * reason swapped — the loop never reaches its gate again.
   */
  failQueuedCompaction(reason: Error): void {
    if (this.compactionWaiters.length === 0) return;
    this.state.set('dynamicState.compactionQueued', false);
    for (const waiter of this.compactionWaiters.splice(0)) waiter.reject(reason);
  }

  /** A user-requested compaction that had nothing to do — a notice line, not an error. */
  private announceSkippedCompaction(): void {
    const ts = nowISO();
    this.state.appendEntry({
      type: EEntryType.System,
      uuid: generateId('sys-notice'),
      parentUuid: null,
      sessionId: this.ctx.sessionId,
      timestamp: ts,
      subtype: ESystemSubtype.Notice,
      content: '上下文还不需要压缩：最近的对话都还在保留区里，没有可压缩的内容。',
      startedAt: ts,
      endedAt: ts,
    });
  }

  /** Surface an error in the UI as a system conversation entry. */
  reportError(message: string): void {
    const errTs = nowISO();
    const entry: ConversationEntry = {
      type: EEntryType.System,
      uuid: generateId('err'),
      parentUuid: null,
      sessionId: this.ctx.sessionId,
      timestamp: errTs,
      subtype: ESystemSubtype.Error,
      content: `${message}\n详情: ${this.ctx.logFilePath}`,
      // Point-in-time event: startedAt/endedAt share the recording moment.
      startedAt: errTs,
      endedAt: errTs,
    };
    // The state attaches it to the current turn, so the error is grouped with
    // the run that failed (reportError fires from the controller loop's catch
    // path, before any later turn begins).
    this.state.appendEntry(entry);
  }

  /**
   * Run compaction — uses the LLM to summarize conversation entries.
   *
   * Retries up to COMPACT_MAX_RETRIES times on failure.
   * Falls back to truncating half of the history in memory (file preserved).
   * The flow itself lives in the shared context/compaction layer (#90) — the
   * controller only supplies its state, context manager, model and logger.
   *
   * Guards shared with the worker: past MAX_COMPACTIONS_PER_RUN summarizing
   * compactions (session-lifetime here) the summarizer is not called again —
   * the compaction degrades to half-truncation with a warn. When even a
   * successful compaction leaves the context above the threshold (window too
   * small for the session), a warn carries the estimate and the window.
   *
   * Re-entrant: while one compaction is running, every call waits for that
   * one (see `compactionInFlight`) instead of starting another.
   *
   * Resolves with what was done. `skipped` means nothing changed — too few
   * entries, or the retained zone already covers the whole conversation — and
   * no marker lands in the list, so a caller acting on the user's behalf (the
   * desktop's compaction button, the CLI's /compact) has to say so itself.
   */
  performCompaction(): Promise<CompactionResult> {
    if (this.compactionInFlight !== null) return this.compactionInFlight;
    const run = this.runCompaction().finally(() => {
      this.compactionInFlight = null;
    });
    this.compactionInFlight = run;
    return run;
  }

  private async runCompaction(): Promise<CompactionResult> {
    // Ephemeral UI state: the TUI shows "compacting…" and turns ESC into a
    // no-op. Reset in finally so a summarizer failure cannot leave the flag
    // stuck on after the truncation fallback returns.
    this.state.set('dynamicState.compacting', true);
    this.logger.info(
      {
        compactions: this.compactionsSinceRestore,
        limit: MAX_COMPACTIONS_PER_RUN,
        estimatedTokens: this.contextManager.getEstimatedTokens(),
        contextWindowTokens: this.contextManager.getContextWindowTokens(),
        modelName: this.resolvedModel.modelName,
      },
      'Compaction started',
    );
    let result: CompactionResult;
    try {
      if (this.compactionsSinceRestore >= MAX_COMPACTIONS_PER_RUN) {
        this.logger.warn(
          { compactions: this.compactionsSinceRestore, limit: MAX_COMPACTIONS_PER_RUN },
          'Compaction limit reached — truncating history instead of summarizing',
        );
        result = truncateHistoryHalf({
          contextManager: this.contextManager,
          logger: this.logger,
        });
      } else {
        result = await compactContext({
          contextManager: this.contextManager,
          model: this.model,
          modelName: this.resolvedModel.modelName,
          logger: this.logger,
        });
      }
      // A no-op (too few entries / retained zone covers everything) must
      // not burn the session budget — same rule as the worker's per-run one.
      if (result.outcome !== 'skipped') this.compactionsSinceRestore++;
      // Refresh the status bar / `/context` right away instead of waiting for
      // the next LLM step to report usage.
      this.updateContextUsage();
      if (this.contextManager.isFull()) {
        this.logger.warn(
          {
            estimatedTokens: this.contextManager.getEstimatedTokens(),
            contextWindowTokens: this.contextManager.getContextWindowTokens(),
          },
          'Context still exceeds the compaction threshold after compaction — the model window may be too small for this session',
        );
      }
    } finally {
      this.state.set('dynamicState.compacting', false);
    }
    return result;
  }
}
