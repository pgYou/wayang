// ClaudeWorkerStream: SDK stream message processing — assistant/user/result
// messages, buffered tool steps, the idle progress fallback and the usage
// record. Extends ClaudeWorkerPermissionGate.

import type { SDKMessage, SDKResultSuccess, SDKResultError, SDKAssistantMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { EEntryType } from '@wayang-ai/protocol';
import type { AssistantEntry, ConversationEntry, ToolCallRecord } from '@wayang-ai/protocol/types/conversation';
import { toolUseBlockToRecord, toolResultBlockToRecord, type SdkToolUseBlock, type SdkToolResultBlock } from '../utils/claude-tool-records';
import { ProgressFallbackTracker } from '../progress-fallback';
import { generateId } from '../../../utils/id';
import { nowISO } from '../../../utils/time';
import { ClaudeWorkerPermissionGate } from './worker-permission';

export class ClaudeWorkerStream extends ClaudeWorkerPermissionGate {
  // --- Stream message processing ---

  protected processStreamMessage(message: SDKMessage): void {
    if (message.type === 'assistant') {
      this.handleAssistantMessage(message);
    } else if (message.type === 'user') {
      this.handleUserMessage(message);
    } else if (message.type === 'result') {
      this.handleResultMessage(message);
    }
    // Ignore other message types (system, status, stream events, etc.)
  }

  /** Append one entry to the conversation; the state stamps the current turn. */
  private appendConversationEntry(entry: ConversationEntry): void {
    this.state.appendEntry(entry);
  }

  /**
   * Start the run's idle progress fallback (progress-fallback.ts). Assistant
   * texts sealed from here on are its candidates; 3 minutes without a report
   * emits the latest one once through `onProgress`. No sink → no fallback.
   */
  protected startProgressFallback(onProgress?: (msg: string) => void): void {
    this._replySeq = 0;
    const tracker: ProgressFallbackTracker<number> | null = onProgress
      ? new ProgressFallbackTracker<number>({
          canFire: () => this._progressFallback === tracker && this.progressGuardsOpen(),
          emit: (message) => onProgress(message),
          isAfter: (a, b) => a > b,
        })
      : null;
    this._progressFallback = tracker;
    tracker?.start();
  }

  /**
   * Drop the pending fallback: cancel the timer. Called when a result
   * supersedes the pending text, when the run is aborted, and when the stream
   * loop exits (all paths — the run is over, so nothing may be delivered
   * afterwards).
   */
  protected stopProgressFallback(): void {
    this._progressFallback?.stop();
  }

  /**
   * An explicit `update_progress` (the SDK MCP tool calls this; the message
   * is already length-validated). Same sink as the fallback, so the call
   * restarts the idle window and the text sealed before it is never replayed.
   * Returns false when the run is no longer in progress.
   */
  protected reportProgress(message: string): boolean {
    if (!this._progressFallback || !this.runInProgress()) return false;
    this._progressFallback.report(message);
    return true;
  }

  /** The run is alive: stream open, not aborted (a result only ends a turn). */
  private runInProgress(): boolean {
    return this._progressFallback !== null && !this._streamEnded && !this.abortController.signal.aborted;
  }

  /**
   * Fallback guard: run alive AND the current turn undecided. A result ends
   * the turn's progress — the pending text is the result's duplicate, never a
   * fallback candidate — and the gate reopens only when the next turn opens
   * (beginTurnProgress). `_terminalResult` is deliberately NOT consulted: it
   * is the result of record and stays set across the turn boundary (it used
   * to gate this, which left every turn after the first unarmed).
   */
  private progressGuardsOpen(): boolean {
    return this.runInProgress() && this.turnInFlight();
  }

  /** A prompt is in the CLI's hands that no result has answered yet. */
  protected turnInFlight(): boolean {
    return this._turnsOpened > this._resultsReceived;
  }

  /**
   * The next turn opens — its prompt is in the CLI's hands, so the 3-minute
   * safety net must cover it from its first moment. Per-turn reset, the
   * claude-code counterpart of ACP's resetTurnProgress + noteNewMessage:
   * `start()` drops the previous turn's candidate (its last text duplicates
   * its result and is never progress for the new turn) and opens a fresh idle
   * window. Arming is the tracker's own canFire check, so this is a no-op
   * once the run is over or aborted.
   */
  protected beginTurnProgress(): void {
    this._progressFallback?.start();
  }

  protected handleAssistantMessage(msg: SDKAssistantMessage): void {
    // Split the message's content blocks: text becomes the entry's text,
    // tool_use blocks become its toolCalls (puppet-shaped records).
    const textParts: string[] = [];
    const toolCalls: ToolCallRecord[] = [];
    const ts = nowISO();
    for (const block of msg.message.content) {
      if (block.type === 'text') {
        textParts.push(block.text);
      } else if (block.type === 'tool_use') {
        const record = toolUseBlockToRecord(block as SdkToolUseBlock, ts);
        this.state.reportTool?.(record);
        toolCalls.push(record);
      }
    }
    const text = textParts.join('\n');

    // Nothing sayable and nothing ran — not worth an entry (existing behavior).
    if (!text && toolCalls.length === 0) return;

    const entry: AssistantEntry = {
      type: EEntryType.Assistant,
      uuid: generateId('a'),
      parentUuid: null,
      sessionId: this.ctx.sessionId,
      timestamp: ts,
      ...(msg.message.model && { model: { model: msg.message.model } }),
      startedAt: ts,
      message: {
        role: 'assistant',
        content: text,
        usage: {
          inputTokens: msg.message.usage?.input_tokens ?? 0,
          outputTokens: msg.message.usage?.output_tokens ?? 0,
          ...(msg.message.usage?.cache_read_input_tokens != null && {
            cachedInputTokens: msg.message.usage.cache_read_input_tokens,
          }),
        },
      },
      ...(toolCalls.length > 0 && { toolCalls }),
    };

    if (this._pendingToolSteps.length > 0 || toolCalls.length > 0) {
      // A tool-carrying step must wait for its results (they arrive in a
      // later user message) so text + toolCalls + toolResults land on ONE
      // entry. Steps without tools queue only while older steps are still
      // waiting — that keeps file order == arrival order in every case.
      // endedAt is stamped at flush time (when the step's results landed).
      this._pendingToolSteps.push(entry);
    } else {
      // Pure text step — nothing to wait for, write it now.
      entry.endedAt = ts;
      this.appendConversationEntry(entry);
    }

    // Idle fallback candidate: the sealed assistant text is reported only when
    // nothing was reported for PROGRESS_FALLBACK_MS — no per-message delivery.
    if (text.trim()) {
      this._progressFallback?.noteReplySealed(text, ++this._replySeq);
    }
  }

  /**
   * SDK user messages carry the tool_result blocks for the preceding
   * assistant step's tool_use calls. Each result is merged into the buffered
   * entry that issued the matching id; completed steps are then written,
   * oldest first.
   *
   * User messages WITHOUT tool_result blocks (echoes of the task prompt or of
   * controller messages this worker itself injected) are ignored — the task
   * entry is written by run() and controller messages are audited elsewhere,
   * so writing them here would duplicate entries.
   */
  private handleUserMessage(msg: SDKUserMessage): void {
    const content = msg.message.content;
    if (!Array.isArray(content)) return;
    const ts = nowISO();

    for (const block of content) {
      if (!block || (block as SdkToolResultBlock).type !== 'tool_result') continue;
      const resultBlock = block as SdkToolResultBlock;
      // Find the buffered step that issued this tool_use id.
      const owner = this._pendingToolSteps.find(
        (step) => step.toolCalls?.some((tc) => tc.toolCallId === resultBlock.tool_use_id),
      );
      if (!owner) {
        // No buffered step owns this id (duplicate or late result) — drop it
        // with a debug log rather than inventing an entry for it.
        this.logger.debug(
          { toolUseId: resultBlock.tool_use_id },
          'tool_result with no matching pending tool_use — dropped',
        );
        continue;
      }
      const call = owner.toolCalls!.find((tc) => tc.toolCallId === resultBlock.tool_use_id)!;
      const result = toolResultBlockToRecord(resultBlock, call.toolName, ts);
      // The SDK attaches one receipt to the message, not to each block.
      const receipt = msg.tool_use_result;
      if (call.toolName === 'Write' && !result.isError && content.length === 1 &&
          receipt && typeof receipt === 'object' && 'filePath' in receipt && typeof receipt.filePath === 'string' &&
          'type' in receipt && (receipt.type === 'create' || receipt.type === 'update')) {
        result.fileOperations = [{ path: receipt.filePath, operation: receipt.type === 'create' ? 'create' : 'modify' }];
      }
      this.state.reportTool?.(result);
      (owner.toolResults ??= []).push(result);
      // Close the matching call record (the entry is still unwritten, so this
      // is not a post-hoc mutation of persisted data).
      call.status = result.status;
      call.endedAt = ts;
    }

    this.flushCompletedToolSteps();
  }

  /**
   * Write buffered steps whose tool calls have ALL received results, from the
   * head of the queue (order-preserving). Steps still missing results stay
   * buffered — a later user message or the end-of-stream flush resolves them.
   */
  private flushCompletedToolSteps(): void {
    while (this._pendingToolSteps.length > 0) {
      const head = this._pendingToolSteps[0];
      const callIds = new Set(head.toolCalls?.map((tc) => tc.toolCallId) ?? []);
      const resultIds = new Set(head.toolResults?.map((tr) => tr.toolCallId) ?? []);
      let complete = true;
      for (const id of callIds) {
        if (!resultIds.has(id)) {
          complete = false;
          break;
        }
      }
      if (!complete) break;
      this._pendingToolSteps.shift();
      head.endedAt = nowISO();
      this.appendConversationEntry(head);
    }
  }

  /**
   * End-of-stream fallback: write every still-buffered step so nothing is
   * lost. Tool calls that never received a result (abort, CLI death mid-tool)
   * are marked 'cancelled' instead of claiming to run forever.
   */
  protected flushAllToolSteps(): void {
    if (this._pendingToolSteps.length === 0) return;
    const ts = nowISO();
    for (const entry of this._pendingToolSteps) {
      const resultIds = new Set(entry.toolResults?.map((tr) => tr.toolCallId) ?? []);
      for (const tc of entry.toolCalls ?? []) {
        if (!resultIds.has(tc.toolCallId)) {
          tc.status = 'cancelled';
          if (tc.endedAt === undefined) tc.endedAt = ts;
        }
      }
      entry.endedAt = ts;
      this.appendConversationEntry(entry);
    }
    this._pendingToolSteps = [];
  }

  private handleResultMessage(msg: SDKResultSuccess | SDKResultError): void {
    // Turn end (ACP's noteTurnEnd): the result supersedes the pending progress
    // — the last assistant text usually duplicates it. Counting the result
    // closes the turn's gate first, so the hook arms nothing; it only stamps
    // the turn end on the tracker's window. The message queue is NOT flushed
    // here: leftover controller messages are reported by the engine
    // (message_undelivered) instead of vanishing silently.
    this._resultsReceived += 1;
    this.stopProgressFallback();
    this._progressFallback?.noteTurnEnd();

    if (msg.subtype === 'success') {
      this._terminalResult = {
        status: 'completed',
        summary: msg.result,
      };
    } else {
      this._terminalResult = {
        status: 'failed',
        error: msg.errors.join('\n') || `Claude Code error: ${msg.subtype}`,
      };
    }

    // A prompt handed over during the turn (the SDK pulls eagerly and the CLI
    // parks it for the turn boundary) runs as the NEXT turn right now — the
    // common multi-turn path. Reset the safety net for it; a message that only
    // races in later is handled where the prompt iterator delivers it.
    if (this.turnInFlight()) this.beginTurnProgress();

    // Wake a prompt iterator that may be parked in `_messageResolve`. It
    // re-evaluates: a message that raced in before this result was processed
    // is still delivered as its own turn; otherwise the iterator returns
    // done, which makes SDK streamInput end and endInput() close the child's
    // stdin (issue #15 — without this wake the CLI waits for stdin EOF and
    // the stream never finishes).
    if (this._messageResolve) {
      const resolve = this._messageResolve;
      this._messageResolve = null;
      resolve();
    }

    // Record usage in runtime state
    const prev = this.state.get<Record<string, unknown>>('runtimeState');
    this.state.set('runtimeState', {
      ...prev,
      usage: {
        inputTokens: msg.usage.input_tokens,
        outputTokens: msg.usage.output_tokens,
        costUsd: msg.total_cost_usd,
        turns: msg.num_turns,
        durationMs: msg.duration_ms,
      },
    });

    this.logger.info(
      {
        subtype: msg.subtype,
        turns: msg.num_turns,
        costUsd: msg.total_cost_usd,
        durationMs: msg.duration_ms,
      },
      'ClaudeCodeWorker result',
    );
  }
}
