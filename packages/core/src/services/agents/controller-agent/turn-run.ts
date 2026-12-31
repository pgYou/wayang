// ControllerTurnRun: the turn execution loop — run()/_run() (turn identity,
// signal ingestion, the streaming loop and its onStep persistence), the
// user-interrupt record and the streaming entry placeholder. Extends
// ControllerAgentBase.

import { roleModelProblem } from '../../config/model-resolution';
import { ControllerAgentBase } from './agent-base';
import { createAddTaskTitleRepair } from './tool-call-repair';
import { buildAssistantEntry } from '../utils/build-assistant-entry';
import { syncStepTimestamps } from '../utils/entry-envelope';
import { generateId } from '../../../utils/id';
import { nowISO } from '../../../utils/time';
import type { ControllerSignal } from '@wayang-ai/protocol';
import type { AssistantEntry, ConversationEntry } from '@wayang-ai/protocol/types/conversation';
import { EEntryType, ESystemSubtype } from '@wayang-ai/protocol';
import { TurnFinish } from './turn-finish';
import { signalToEntry } from '../utils/signal-to-entry';
import { ensureUserTurn } from '../utils/conversation-to-sdk-messages';
import type { StepHandle } from '../agent-state';

export class ControllerTurnRun extends ControllerAgentBase {
  /**
   * Run the controller agent — streams reasoning and text deltas into the
   * step being generated (the list's pending entry, issue #124) so the UI can
   * show the thinking as it happens instead of one block when the step is over.
   */
  async run(signals: ControllerSignal[]): Promise<{ text: string }> {
    // Fresh abort channel per turn: an abort (ESC / RPC) applies to
    // THIS run only. Without the reset, the agent-lifetime controller stays
    // aborted forever and every later turn would silently return empty.
    this.resetAbortController();
    // Per-turn model resolution (monorepo-design 4.1 改造一/C): re-resolve
    // from the CURRENT declared config at every turn boundary, so a hot
    // update (updateProvider / updateModel / updateControllerModel) takes
    // effect on the next turn — while a turn already running keeps the
    // snapshot its streams were created with. The compaction window in the
    // ContextManager intentionally stays the session-start value: it is a
    // budgeting parameter, not a request parameter.
    const model = this.ctx.controllerModel;
    const problem = roleModelProblem(model, 'Controller');
    if (problem) throw new Error(problem);
    this.refreshModel(model);
    this.state.set('dynamicState.busy', true);
    // From here to the finally a requested compaction is queued, not run
    // (requestCompaction) — the gate runs it after this turn.
    this.turnInFlight = true;
    try {
      return await this._run(signals);
    } finally {
      this.turnInFlight = false;
      this.state.set('dynamicState.busy', false);
    }
  }

  private async _run(signals: ControllerSignal[]): Promise<{ text: string }> {
    const ts = nowISO();

    // --- Turn identity: one controller activation = one turn ---
    // User input starts a new chain (rootTurnId = this turn); a signal-triggered
    // run inherits the signal's rootTurnId (the user turn that started the
    // chain) and records the triggering signal as its cause.
    const turnId = generateId('turn');
    const hasUserInput = signals.some(s => s.type === 'input');
    const rootTurnId = hasUserInput
      ? turnId
      : signals.find(s => s.rootTurnId !== undefined)?.rootTurnId;
    const causationId = signals[0]?.id;
    this.state.beginTurn({
      turnId,
      ...(rootTurnId !== undefined && { rootTurnId }),
      ...(causationId !== undefined && { causationId }),
      actor: { kind: 'controller', id: this.id },
      // Controller entries carry the process workspace's slug so they are
      // attributable to a directory just like worker entries. Undefined only
      // when the context carries no workspace directory.
      ...(this.workspaceSlug !== undefined && { workspaceSlug: this.workspaceSlug }),
    });
    this.recorder.beginTurn();
    // One wake-up = one turn = one read budget (issue #122 §2.5): the count
    // starts over each time the controller is woken, never by a time window.
    this.readBudget?.beginTurn();

    // Append incoming signals to conversation, in one write. Signal entries
    // keep their own lineage (rootTurnId / causationId / actor from the
    // originating worker) and join the consuming turn via turnId — the state
    // stamps what is missing.
    const appended = this.state.appendEntries(signals.map((sig) => signalToEntry(sig, ts, this.ctx.sessionId)));
    // Issue #158: the user rows are on disk — the queue may now release their
    // UUID signals from protection. A direct call: core flow does not ride on
    // lifecycle hooks (AGENTS.md). The hook stays as a pure notification.
    this.onEntriesAppended?.(appended);
    this.ctx.hooks.emit('conversation:appended', { entries: appended });

    // Claim the slot of the step being generated. Nothing is shown until its
    // first patch: a step that ends without any output never appears.
    let step: StepHandle = this.state.beginStep(this.createStreamingEntry());

    // Issue #133 layer 1: add_task title repair hook. MUST be built every
    // turn (not in the constructor): resetAbortController() above gave this
    // run a fresh abort channel and refreshModel() re-resolved the model —
    // the hook closes over both. No tracker (not wired by create()) → no
    // repair; the tools layer skips the note in the same case, so both
    // halves of the feature turn on together.
    const repairToolCall = this.titleRepairTracker !== undefined
      ? createAddTaskTitleRepair({
        tools: this.tools,
        tracker: this.titleRepairTracker,
        model: this.model,
        logger: this.logger,
        abortSignal: this.abortController.signal,
      })
      : undefined;

    const finish = new TurnFinish(signals);
    const system = this.contextManager.getSystemPrompt();
    const gen = this.streamLoop({
      system,
      // The GLM MaaS gateway rejects a request without a single `user` message
      // (issue #95). After a summarizing compaction the summary is the first
      // message; the seed only covers a zone with no user message at all (e.g.
      // after a half-truncation). Seeding is request-only and never touches
      // the persisted conversation.
      messages: ensureUserTurn(this.contextManager.getMessages()),
      tools: finish.track(this.tools),
      maxSteps: 50,
      ...(repairToolCall && { repairToolCall }),
      shouldStop: () => finish.accepted,
      prepareStep: finish.prepareStep(system),
      onStreamError: (err) => {
        // An aborted turn reports AbortError through onError — expected user
        // action, not a provider failure. Keep it out of the error log.
        if (this.abortController.signal.aborted) {
          this.logger.debug({ agent: 'controller', err }, 'LLM stream aborted by user');
          return;
        }
        this.logger.error({ agent: 'controller', err }, 'LLM stream error');
      },
      onStep: (event, meta) => {
        finish.completeStep(event);
        const entry = buildAssistantEntry(event, this.ctx.sessionId, step.uuid, {
          startedAt: meta?.startedAt,
          firstTokenAt: meta?.firstTokenAt,
          temperature: this.resolvedModel.temperature,
          maxOutputTokens: this.resolvedModel.maxOutputTokens,
          reasoningEffort: this.resolvedModel.reasoningEffort,
          recordedToolCalls: (toolCallId) => this.recorder.lookup(toolCallId),
        });
        syncStepTimestamps(entry);
        // The step's slot is committed in place — same uuid, one change. A
        // step finish that lands after the turn was interrupted finds its
        // slot already closed: commit is rejected and nothing is written.
        if (!step.commit(entry)) return;
        // Refresh the status bar's context usage from this step's real usage.
        // The step's start time lets it be skipped if a compaction landed
        // meanwhile: its usage would describe the pre-compaction prompt.
        this.updateContextUsage({ inputTokens: event.usage?.inputTokens, startedAt: entry.startedAt });
        // Claim the next step's slot.
        step = this.state.beginStep(this.createStreamingEntry());
      },
    });

    let fullText = '';
    try {
      for await (const chunk of gen) {
        if (!chunk.text) continue;
        if (chunk.type === 'reasoning') {
          step.patch((draft) => {
            draft.message.reasoning = (draft.message.reasoning ?? '') + chunk.text;
          });
        } else {
          step.patch((draft) => {
            draft.message.content += chunk.text;
          });
          fullText += chunk.text;
        }
      }
    } finally {
      if (this.abortController.signal.aborted) {
        // streamLoop returns cleanly on abort (base-agent catch checks the agent
        // signal), so an aborted turn lands here: record the interrupt before
        // the run unwinds.
        this.recordUserAbort(step);
      } else {
        // The stream is over: the slot claimed for a next step stays unused.
        step.drop();
      }
    }

    if (!this.abortController.signal.aborted) finish.assertComplete();
    return { text: fullText };
  }

  /**
   * Persist a user interrupt (ESC while busy) of the current turn:
   *  - the in-flight step, if the user had already seen anything from it —
   *    text or thinking — becomes a truncated assistant entry
   *    (`interrupted: true`) carrying both, committed in its own place. A step
   *    that had produced neither is dropped: nothing to keep, and an empty
   *    assistant message risks provider rejection on replay. Keeping a
   *    thinking-only step is safe because the replay layer never sends an
   *    interrupted entry's reasoning back and substitutes a placeholder for
   *    missing text (conversation-to-sdk-messages);
   *  - an `interrupted` system marker is always appended (the zero-output
   *    case leaves only this marker), replayed to the next turn as an
   *    explicit [USER INTERRUPT] system message;
   *  - the streaming row is cleared.
   *
   * From here the step's handle is dead: a step finish racing in after this
   * point is rejected by commit (see onStep), so nothing lands behind the
   * interrupt marker — no separate "turn closed" flag needed.
   */
  private recordUserAbort(step: StepHandle): void {
    const ts = nowISO();
    const inFlight = this.state.pendingEntry();
    const abortedStep = inFlight?.type === EEntryType.Assistant ? inFlight : undefined;

    if (abortedStep && hasVisibleOutput(abortedStep)) {
      step.commit({
        ...abortedStep,
        interrupted: true,
        timing: { startedAt: abortedStep.timestamp, endedAt: ts },
        startedAt: abortedStep.timestamp,
        endedAt: ts,
      });
    } else {
      step.drop();
    }

    const marker: ConversationEntry = {
      type: EEntryType.System,
      uuid: generateId('sys-abort'),
      parentUuid: null,
      sessionId: this.ctx.sessionId,
      timestamp: ts,
      subtype: ESystemSubtype.Interrupted,
      content: 'Response interrupted by user.',
      startedAt: ts,
      endedAt: ts,
      actor: { kind: 'user', id: 'user' },
    };
    this.state.appendEntry(marker);
  }

  /** Create a fresh streaming entry placeholder (reasoning starts arriving before any text). */
  private createStreamingEntry(): AssistantEntry {
    return {
      type: EEntryType.Assistant,
      uuid: generateId('s'),
      parentUuid: null,
      sessionId: this.ctx.sessionId,
      timestamp: nowISO(),
      message: { role: 'assistant', content: '', reasoning: '' },
    };
  }
}

/** Whether anything of this step reached the user: some text, or some thinking. */
function hasVisibleOutput(step: AssistantEntry): boolean {
  return Boolean(step.message.content.trim() || step.message.reasoning?.trim());
}
