// ClaudeWorkerRun: the SDK query() run loop — per-run reset, prompt
// iterable (controller-message boundary delivery), the ask_question and
// update_progress MCP tools, abort. Extends ClaudeWorkerStream.

import type { SDKUserMessage, SdkMcpToolDefinition, Options } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import type { TaskDetail, WorkerResult } from '@wayang-ai/protocol';
import { EEntryType, ESystemSubtype } from '@wayang-ai/protocol';
import { applyTurnEnvelope } from '../utils/entry-envelope';
import {
  MAX_PROGRESS_CHARS,
  validateProgressMessage,
} from '../progress-fallback';
import { generateId } from '../../../utils/id';
import { nowISO } from '../../../utils/time';
import { buildThirdPartyRowPrefix } from '../prompts/index';
import { resolveMaxTurns } from '../max-turns';
import { ClaudeWorkerStream } from './worker-stream';
import { loadClaudeAgentSdk, probeCliVersion, resolveClaudeCli } from './worker-cli';

/** Stream-close timeout for SDK MCP calls — must exceed the 5-min inquiry timeout. */
const INQUIRY_STREAM_CLOSE_TIMEOUT_MS = 360_000;

export class ClaudeWorkerRun extends ClaudeWorkerStream {
  async run(
    task: TaskDetail & { workerId: string },
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- IWorkerInstance.run's tools param (public interface); heterogeneous zod-inferred tool set, see common.ts
    _tools: Record<string, any>,
    onProgress?: (msg: string) => void,
  ): Promise<WorkerResult> {
    // Reset per-run state. A multi-stage worker's run() is called more than
    // once; without this reset a stale terminal result from the previous stage
    // would short-circuit the new stage.
    this._terminalResult = null;
    this._streamEnded = false;
    this._inputClosed = false;
    this._runInFlight = true;
    this._pendingToolSteps = [];
    // The task prompt is the first turn and is in flight from here on (the SDK
    // pulls it as the very first prompt), so the progress gate starts open.
    this._turnsOpened = 1;
    this._resultsReceived = 0;
    // Idle progress net for this run: the sealed assistant texts are its
    // candidates; the explicit update_progress tool below reports through it.
    this.startProgressFallback(onProgress);

    // Set task info in state
    this.state.set('runtimeState.task', { id: task.id, description: task.description });

    // Turn identity: one worker run = one turn. The engine passes the task's
    // execution turn id; rootTurnId is inherited from the task; the task is
    // the direct cause of this activation.
    const turnEnv = this.buildTurnEnv(task);
    this._currentTurnEnv = turnEnv;

    // Write initial user entry. The task prompt is written by the orchestration
    // engine, not the human user — actor reflects that.
    const promptTs = nowISO();
    this.state.append('conversation', applyTurnEnvelope({
      type: EEntryType.User,
      uuid: generateId('u'),
      parentUuid: null,
      sessionId: this.ctx.sessionId,
      timestamp: promptTs,
      actor: { kind: 'system', id: 'engine', taskId: task.id },
      // Delivery of the task prompt completes at write time.
      endedAt: promptTs,
      message: { role: 'user', content: task.description },
    } as import('@wayang-ai/protocol/types/conversation').ConversationEntry, turnEnv));

    try {
      // SDK is a runtime import: it ships inlined with the desktop bundle and
      // as a dependency of the CLI package, so a load failure means a broken
      // build/install — still wrapped as our own message; see worker-cli.
      const sdk = await loadClaudeAgentSdk();
      // `workers.<id>.cliPath` → absolute path the SDK spawns directly (bare
      // command names / unset are resolved against PATH + common install
      // dirs). Never leave it unset: the SDK would then look up its own
      // bundled cli.js, which does not exist in the desktop build.
      const cli = resolveClaudeCli(this.config.cliPath);
      await probeCliVersion(cli, this.logger);

      // Permission mode: 'default' when canUseTool is wired (below) so tool
      // permission checks actually route to our handler — under
      // 'bypassPermissions' the CLI never calls canUseTool, and the
      // dangerous-command gate silently never fires (verified against the
      // real CLI; see scripts/poc-interrupt-permission.mjs). Without signal
      // context there is no handler — keep bypass.
      const wirePermissions = Boolean(this._signalQueue && this._runContext);

      // NOTE: project rules (AGENTS.md / CLAUDE.md) are deliberately NOT
      // injected into this worker's prompt, unlike the puppet worker. The SDK
      // session below runs without `settingSources`, which keeps it in
      // isolated mode — it never auto-loads CLAUDE.md (or other settings)
      // from the workspace, so injecting rules here would be duplication,
      // not coverage. Do not add settingSources without removing the puppet
      // worker's injection (or deduplicating both paths).
      // Turn cap: `workers.<id>.maxTurns`, resolved by the SAME function as
      // the puppet worker (unset / invalid = unlimited, one warn on invalid).
      // Infinity omits the SDK option entirely — no cap is armed, and the
      // old `?? 1000` fallback is gone (v0.9.7).
      const maxTurns = resolveMaxTurns(this.config.maxTurns, this.logger, 'maxTurns');
      const options: Options = {
        cwd: this.workspaceDir,
        permissionMode: (wirePermissions ? 'default' : 'bypassPermissions') as 'default' | 'bypassPermissions',
        abortController: this.abortController,
        // SDK MCP calls (ask_question blocks up to 5 min waiting for the
        // controller) far exceed the default 60s stream-close timeout — raise
        // it (see sdk.d.ts createSdkMcpServer note). NOTE: the SDK REPLACES
        // the child env with this object (`{...options.env ?? process.env}`
        // in cli.js) — spread process.env or the child loses PATH/HOME and
        // ~/.claude resolution breaks.
        env: {
          ...process.env,
          CLAUDE_CODE_STREAM_CLOSE_TIMEOUT: String(INQUIRY_STREAM_CLOSE_TIMEOUT_MS),
        },
      };
      if (maxTurns !== Infinity) options.maxTurns = maxTurns;
      options.pathToClaudeCodeExecutable = cli;
      // issue #88: `workers.<id>.model`, resolved by the engine. The SDK's
      // option is literally `model` (see @anthropic-ai/claude-agent-sdk
      // Options.model); undefined keeps the CLI's default model.
      if (this.resolvedModel) {
        options.model = this.resolvedModel.modelName;
      }
      // In-process SDK MCP server: the Wayang tools Claude Code sees in its
      // real tool catalog. update_progress rides on the engine's onProgress
      // sink (same semantics as the ACP bridge), ask_question on the blocking
      // inquiry channel; whichever is wired gets served.
      const mcpTools: SdkMcpToolDefinition[] = [];
      if (onProgress) mcpTools.push(this.buildUpdateProgressMcpTool());
      if (this._askController) mcpTools.push(this.buildAskControllerMcpTool());
      if (mcpTools.length > 0) {
        options.mcpServers = {
          wayang: sdk.createSdkMcpServer({
            name: 'wayang',
            version: '1.0.0',
            tools: mcpTools,
          }),
        };
      }

      // Wire canUseTool for permission control if signal context is set
      if (wirePermissions) {
        options.canUseTool = (toolName: string, input: Record<string, unknown>) =>
          this.handleCanUseTool(toolName, input);
      }

      // Diagnostics: the SDK's stderr callback is otherwise discarded, leaving
      // CLI-side failures (bad args, auth, MCP startup) invisible in our logs.
      // Only non-empty chunks are logged to avoid flooding the log with blanks.
      options.stderr = (data: string) => {
        const text = String(data).trimEnd();
        if (!text.trim()) return;
        this.logger.debug({ workerId: this.id }, `[claude stderr] ${text}`);
      };

      const stream = sdk.query({
        prompt: this.buildPromptIterable(task.description),
        options,
      });

      try {
        for await (const message of stream) {
          if (this.abortController.signal.aborted) break;
          this.processStreamMessage(message);
          // NOTE: a result message does NOT end the run. With an AsyncIterable
          // prompt the CLI answers EVERY prompt (the initial task plus each
          // controller message delivered via the prompt iterator) with its own
          // result and keeps the session open until the iterable reports
          // done. Keep consuming so follow-up turns are actually processed
          // and the LAST result becomes the result of record; the stream ends
          // once buildPromptIterable returns done (a result arrived with
          // nothing queued — issue #15).
        }
      } finally {
        // The stream loop has exited (natural end, error, or abort). Reported
        // to the controller via get_worker_status so a hung-but-finished
        // worker is visible. Input is closed too — nothing can be delivered
        // to a dead session, so acceptMessage must fail from here on.
        this._streamEnded = true;
        this._inputClosed = true;
        // A progress fallback armed just before the exit would otherwise fire
        // minutes later, after the worker is gone — drop it. This covers every
        // exit path (natural end, abort, stream error).
        this.stopProgressFallback();
        // Steps still buffered (abort, CLI death mid-tool) must not vanish —
        // write them, marking tool calls that never got a result 'cancelled'.
        this.flushAllToolSteps();
      }
    } catch (err) {
      this.logger.error({ err, taskId: task.id }, 'ClaudeCodeWorker query error');
      // The run is dead (query setup or stream failure) — no input can be
      // delivered anymore.
      this._inputClosed = true;
      if (!this._terminalResult) {
        this._terminalResult = {
          status: 'failed',
          error: (err as { message?: string }).message ?? String(err),
        };
      }
    }

    // Fallback: if no result was set (e.g. abort), mark as failed
    if (!this._terminalResult) {
      this._terminalResult = {
        status: 'failed',
        error: this.abortController.signal.aborted ? 'Aborted' : 'No result received from Claude Code',
      };
    }

    // Cleanup. Pending permission requests are denied; the message queue is
    // deliberately NOT flushed — the engine reports leftovers as
    // message_undelivered, and an idle (multi-stage) worker may still read
    // them at its next stage.
    this.permissionHandler.cleanup();

    // Write final result entry. Point-in-time event: startedAt/endedAt share
    // the recording moment.
    const resultTs = nowISO();
    this.state.append('conversation', applyTurnEnvelope({
      type: EEntryType.System,
      uuid: generateId('s'),
      parentUuid: null,
      sessionId: this.ctx.sessionId,
      timestamp: resultTs,
      subtype: this._terminalResult.status === 'completed' ? ESystemSubtype.TaskResult : ESystemSubtype.Error,
      content: this._terminalResult.summary ?? this._terminalResult.error ?? '',
      startedAt: resultTs,
      endedAt: resultTs,
    } as import('@wayang-ai/protocol/types/conversation').ConversationEntry, turnEnv));

    // Run over. Past this point the worker is idle (a multi-stage worker
    // accepts messages again — they fold into the next stage's prompt) or
    // about to be disposed by the engine.
    this._runInFlight = false;

    return this._terminalResult;
  }

  abort(): void {
    this.abortController.abort();
    // Cancel the pending progress fallback now: the stream loop only notices
    // the abort on its next iteration, which may be long after the caller
    // asked for it (a parked SDK call).
    this.stopProgressFallback();
    this.permissionHandler.cleanup();
    this.flushMessageQueue();
  }

  // --- Prompt as AsyncIterable (supports follow-up messages) ---

  private buildPromptIterable(initialPrompt: string): AsyncIterable<SDKUserMessage> {
    return {
      [Symbol.asyncIterator]: () => {
        let sentInitial = false;
        return {
          next: async () => {
            // First yield: the initial task prompt. Messages that arrived
            // while the worker was idle (between stages) are folded in here —
            // otherwise they would wait out the new task's whole first turn.
            if (!sentInitial) {
              sentInitial = true;
              const leftovers = this._messageQueue.splice(0, this._messageQueue.length);
              const leftoverText = leftovers.map(m => `[Controller message] ${m}`).join('\n\n');
              const prefix = buildThirdPartyRowPrefix(this.ctx.config, this.config, this.promptInjection, this.skills, this.logger, { workerId: this.id });
              const content = leftoverText
                ? `${prefix}${initialPrompt}\n\n${leftoverText}`
                : `${prefix}${initialPrompt}`;
              return {
                value: {
                  type: 'user' as const,
                  message: { role: 'user' as const, content },
                  parent_tool_use_id: null,
                } satisfies SDKUserMessage,
                done: false,
              };
            }
            // Subsequent yields: controller messages from the queue.
            //
            // Boundary-delivery semantics: a message is handed over ONLY
            // when the SDK pulls the next prompt. The CLI pulls eagerly and
            // parks pulled prompts in an internal queue that it drains
            // strictly between turns — one full query (every tool_use →
            // tool_result cycle) per prompt — so handing a message over at
            // ANY time lands it at the next turn boundary and can never cut
            // a tool call in progress. There is deliberately no interrupt():
            // interrupting mid-tool_use aborts the turn with an orphaned
            // tool_use and the CLI kills the session with
            // error_during_execution (verified against the real CLI — see
            // docs/develop/v0.6-design.md §6.1).
            while (true) {
              if (this.abortController.signal.aborted) {
                this._inputClosed = true;
                return { value: undefined, done: true };
              }
              if (this._terminalResult) {
                // A result has arrived for the latest turn. A message that
                // raced in before the result was processed still gets its
                // own turn; with nothing pending the session is over —
                // return done so the SDK ends input and closes the child's
                // stdin (issue #15: parking here left the stream open and
                // the worker hung forever after its result).
                if (this._messageQueue.length === 0) {
                  this._inputClosed = true;
                  return { value: undefined, done: true };
                }
              } else if (this._messageQueue.length === 0) {
                // No result yet and nothing to deliver — park until a
                // controller message arrives or a result wakes us.
                await new Promise<void>((resolve) => {
                  this._messageResolve = resolve;
                });
                continue;
              }
              break; // queue non-empty → deliver at the next turn boundary
            }
            const msg = this._messageQueue.shift()!;
            // Every prompt handed over is a turn the CLI answers with its own
            // result. Handed over with nothing else in flight (the result
            // race above), it opens the next turn right now: per-turn progress
            // reset. A mid-turn delivery needs no reset — the turn in flight
            // keeps its gate and window, and its result resets for the parked
            // prompt (handleResultMessage).
            const wasInFlight = this.turnInFlight();
            this._turnsOpened += 1;
            if (!wasInFlight) this.beginTurnProgress();
            return {
              value: {
                type: 'user' as const,
                message: { role: 'user' as const, content: `[Controller message] ${msg}` },
                parent_tool_use_id: null,
              } satisfies SDKUserMessage,
              done: false,
            };
          },
        };
      },
    };
  }

  /**
   * update_progress as an in-process SDK MCP tool, the same surface the ACP
   * bridge serves (`acp/mcp-schemas.ts`): message-only, a non-empty string of
   * at most MAX_PROGRESS_CHARS characters (JS `.length`) — an empty or longer
   * message is an MCP `isError` result and is NOT reported (the details belong
   * in the final summary). Reports through the run's progress tracker (idle
   * window reset), which emits via the engine's onProgress sink.
   */
  private buildUpdateProgressMcpTool(): SdkMcpToolDefinition {
    return {
      name: 'update_progress',
      description:
        `Report progress for the current task with one short message (at most ${MAX_PROGRESS_CHARS} characters). `
        + 'This is the PRIMARY progress channel: call it when entering a new phase, finishing a sub-deliverable, '
        + 'recovering from an error. A longer or empty message is rejected with an error and not reported — put the details '
        + 'in your final summary instead. Plain assistant text is only a fallback (reported when nothing was '
        + 'reported for 3 minutes).',
      inputSchema: {
        message: z.string().describe(`Progress description (at most ${MAX_PROGRESS_CHARS} characters)`),
      },
      handler: async (args: { [x: string]: unknown }) => {
        // Shared rule for all three channels (non-empty, at most 200 characters
        // by JS `.length`): a bad message is an isError result, never a truncation.
        const message = typeof args.message === 'string' ? args.message : '';
        const error = validateProgressMessage(message);
        if (error) {
          return { content: [{ type: 'text' as const, text: error }], isError: true };
        }
        if (!this.reportProgress(message)) {
          return {
            content: [{ type: 'text' as const, text: '[ERROR] update_progress: the run is no longer in progress — nothing was reported.' }],
            isError: true,
          };
        }
        return { content: [{ type: 'text' as const, text: `Progress reported: ${message}` }] };
      },
    };
  }

  /**
   * ask_question as an in-process SDK MCP tool: visible in Claude Code's
   * real tool catalog (no prompt-convention virtual tools); the handler runs
   * host-side and blocks on the engine's blocking-request registry.
   */
  private buildAskControllerMcpTool(): SdkMcpToolDefinition {
    return {
      name: 'ask_question',
      description:
        'Ask the controller a question and WAIT for the answer. Use ONLY when blocked: ' +
        'execution cannot continue as instructed, or continuing would risk significant wasted work. ' +
        'Do NOT use it for decisions you can make yourself.',
      inputSchema: {
        question: z.string().max(500).describe('The specific question you need answered to proceed'),
        context: z.string().max(1000).optional().describe('What you tried and where you are stuck'),
      },
      handler: async (args: { [x: string]: unknown }) => {
        const question = String(args.question ?? '');
        const context = args.context !== undefined ? String(args.context) : undefined;
        const answer = await this._askController!(question, context);
        // Audit record in the worker's conversation (display/audit only —
        // never read back for context). Covers timeouts too: the notice IS
        // the answer of record.
        this.recordInquiryAudit(question, answer);
        return { content: [{ type: 'text' as const, text: answer }] };
      },
    };
  }

  /** Write one ask_question Q&A into the worker conversation (audit only). */
  private recordInquiryAudit(question: string, answer: string): void {
    const ts = nowISO();
    this.state.append('conversation', applyTurnEnvelope({
      type: EEntryType.System,
      uuid: generateId('s'),
      parentUuid: null,
      sessionId: this.ctx.sessionId,
      timestamp: ts,
      subtype: ESystemSubtype.Inquiry,
      content: `ask_question: ${question}\ncontroller: ${answer}`,
      startedAt: ts,
      endedAt: ts,
    } as import('@wayang-ai/protocol/types/conversation').ConversationEntry, this._currentTurnEnv ?? undefined));
  }
}
