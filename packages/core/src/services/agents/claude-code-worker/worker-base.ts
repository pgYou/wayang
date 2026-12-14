// ClaudeWorkerBase: the ClaudeCodeWorker fields (original declaration order),
// constructor, turn-envelope builder and base state / messaging surface.

import type { WorkerConfig, WorkerResult, TaskDetail, PromptInjection } from '@wayang-ai/protocol';
import type { WorkerLiveStatus } from '@wayang-ai/protocol/types/worker';
import type { Logger } from '../../../infra/logger';
import type { StateEvent } from '../../../infra/state/base-state';
import type { AssistantEntry } from '@wayang-ai/protocol/types/conversation';
import { WorkerState } from '../worker-state';
import { type TurnEnvelope } from '../utils/entry-envelope';
import { generateId } from '../../../utils/id';
import { SystemContext } from '../../../infra/system-context';
import { resolveWorkspaceRef } from '../../../infra/workspace-registry';
import type { WorkspaceRef } from '../../../infra/workspace-registry';
import type { SignalQueue } from '../../signal/signal-queue';
import {
  PermissionTransport,
  type PermissionResolutionStatus,
} from '../../permission/permission-transport';
import type { PermissionMiddlewareResult } from '../../tools/permission-middleware';
import type { WorkerAccessScope } from '../../tools/permission-rules';
import type { ApprovalMemory } from '../../permission/approval-memory';
import type { ApprovalMemoryMode } from '@wayang-ai/protocol/types/config';
import { DEFAULT_APPROVAL_MEMORY } from '../../../infra/permission/permission-config';
import type { SkillRegistry } from '../../skills/registry';
import type { SignalTurnLineage } from '@wayang-ai/protocol';
import type { ResolvedModel } from '../../config/model-resolution';
import type { ProgressFallbackTracker } from '../progress-fallback';

export class ClaudeWorkerBase {
  readonly id: string;
  protected readonly config: WorkerConfig;
  protected readonly state: WorkerState;
  /** Workspace this worker executes in — fixed at construction (IWorkerInstance). */
  readonly workspaceDir: string;
  protected readonly logger: Logger;
  protected readonly abortController = new AbortController();
  /**
   * Result of record: the LAST turn's result (a multi-turn run overwrites it
   * turn by turn), returned by run() and reported by getLiveStatus. It stays
   * set across a turn boundary, so it cannot tell whether the CURRENT turn is
   * still undecided — that is what the two turn counters below are for.
   */
  protected _terminalResult: WorkerResult | null = null;
  /** True once the SDK message stream of the current run has closed (issue #16). */
  protected _streamEnded = false;
  /**
   * Turns handed to the CLI this run: the task prompt plus every controller
   * message the prompt iterator delivered. The CLI answers each with one result
   * (`_resultsReceived`), so `_turnsOpened > _resultsReceived` means a turn is
   * in flight — the progress gate of worker-stream.ts (progressGuardsOpen).
   */
  protected _turnsOpened = 0;
  /** SDK result messages processed this run — one per turn the CLI answered. */
  protected _resultsReceived = 0;

  // --- Controller messaging via streamInput ---
  protected _messageQueue: string[] = [];
  protected _messageResolve: ((value: void) => void) | null = null;
  /**
   * True while run() is executing. Controller messages are rejected once the
   * run's input has closed (see `_inputClosed`), but idle multi-stage workers
   * (no run in flight) keep accepting — the next stage folds them into its
   * opening prompt.
   */
  protected _runInFlight = false;
  /**
   * True once the prompt iterator reported done for the current run: the
   * session can no longer take input (a turn result arrived with nothing
   * queued, or the run was aborted). Further acceptMessage calls fail
   * explicitly instead of pretending to queue.
   */
  protected _inputClosed = false;

  // --- Tool-call recording (see utils/claude-tool-records.ts) ---
  /**
   * Assistant steps buffered while their tool results are still in flight.
   * The SDK stream splits one LLM step across two messages (assistant
   * tool_use → user tool_result), but the schema stores a step atomically on
   * one AssistantEntry and storage is append-only — so the entry waits in
   * memory until its results arrive (or the stream ends). FIFO order is kept:
   * only the head is flushed, so the file order always matches arrival order.
   */
  protected _pendingToolSteps: AssistantEntry[] = [];

  // --- ask_question via in-process SDK MCP server ---
  protected _askController: ((question: string, context?: string) => Promise<string>) | null = null;

  // --- Permission control via canUseTool ---
  /**
   * The worker's permission transport: the shared pending registry the
   * canUseTool gate waits on and the engine's respond_permission path settles
   * (permission-transport.ts) — the same spine the puppet middleware and the
   * ACP bridge use. The gate adapts the transport's `PermissionAnswer` onto
   * the SDK's `PermissionResult` (see worker-permission.ts).
   */
  protected readonly _pendingPermissions = new PermissionTransport();

  /**
   * Exposed for engine to resolve pending permission requests.
   *
   * The approval here is a bare `allow` — the controller has no tool input to
   * echo, and this method is not where the tool call is known. The gate that
   * awaited the answer (`requestPermission`) attaches the original `input` as
   * `updatedInput` before handing the result to the SDK, which the CLI's reply
   * schema requires.
   */
  readonly permissionHandler: PermissionMiddlewareResult = {
    resolvePermission: (
      requestId: string,
      approved: boolean,
      reason?: string,
    ): PermissionResolutionStatus =>
      // Settle + #69 status in one call — 'resolved', or the terminal state an
      // earlier settle left ('already-resolved' / 'expired' / 'worker-closed'),
      // or 'not-found' for an id this worker never parked.
      this._pendingPermissions.resolve(requestId, approved, reason),
    cleanup: () => {
      this._pendingPermissions.cleanup();
    },
    wrappedTools: {}, // not used for ClaudeCodeWorker
  };

  // Signal context set during run()
  protected _signalQueue: SignalQueue | null = null;
  protected _runContext: { workerId: string; taskId: string; taskTitle: string; workerType?: string; emoji?: string } | null = null;
  /**
   * Shared permission policy scope for this run (workspace, task allowedDirs,
   * userHome, config). Provided by the engine via setSignalContext so the
   * canUseTool callback judges access exactly like a puppet worker's
   * permission middleware does. Null until wired; a fallback scope derived
   * from the worker's own directory is used when absent.
   */
  protected _accessScope: WorkerAccessScope | null = null;
  /**
   * Task-scoped approval-memory store (#46/#58), injected by the engine via
   * setSignalContext and shared with the puppet permission middleware. Null
   * when a worker is driven directly (tests): no grants are then reused or
   * remembered, so the standalone gate keeps asking every time.
   */
  protected _approvalGrants: ApprovalMemory | null = null;
  /** `permission.approvalMemory` for this run (default `'task'`). */
  protected _approvalMemoryMode: ApprovalMemoryMode = DEFAULT_APPROVAL_MEMORY;
  /** Session directory this worker belongs to (workspace-registry lookup). */
  private readonly sessionDir: string;
  /** Turn lineage for permission-request signals emitted by this worker. */
  protected _turnLineage: SignalTurnLineage = {};
  /** Turn lineage stamped on entries written by the run in flight. */
  protected _currentTurnEnv: TurnEnvelope | null = null;

  /**
   * Idle progress fallback of the run in flight (progress-fallback.ts): every
   * sealed assistant text is its candidate; 3 minutes without an explicit
   * update_progress (MCP tool) or a fallback reports the latest one once. A
   * result / abort / stream end cancels the pending fire. Null outside a run.
   */
  protected _progressFallback: ProgressFallbackTracker<number> | null = null;
  /** Reply counter — the position of each sealed assistant text in the run. */
  protected _replySeq = 0;

  protected readonly ctx: SystemContext;
  protected readonly skills: SkillRegistry;
  /**
   * Resolved `workers.<id>.model` (issue #88), when the row declares one.
   * Handed to the SDK's `model` option; undefined keeps the CLI default.
   */
  protected readonly resolvedModel?: ResolvedModel;
  /**
   * The host's prompt injection (issue #120) — the outermost of this
   * worker's prompt layers. Unset → no host layer; the user's role-level
   * tuning and the row's own `prompt` are read at each run.
   */
  protected readonly promptInjection?: PromptInjection;
  /**
   * Registry identity of the workspace this worker executes in, resolved once
   * at construction. Feeds the `workspaceSlug` on turn envelopes (and the
   * runtime-state stamp) so entries stay attributable to a directory.
   */
  private readonly workspaceRef?: WorkspaceRef;

  /**
   * Turn identity: one worker run = one turn. The engine passes the task's
   * execution turn id; rootTurnId is inherited from the task; the task is
   * the direct cause of this activation.
   */
  protected buildTurnEnv(task: TaskDetail & { workerId: string }): TurnEnvelope {
    // The task's own workspace stamp wins (add_task resolves it through the
    // registry); otherwise fall back to the directory this worker was built
    // for. Both are known here, so entries never leave `workspaceSlug` unset.
    const workspaceSlug = task.workspace?.slug ?? this.workspaceRef?.slug;
    return {
      turnId: task.executionTurnId ?? generateId('turn'),
      ...((task.rootTurnId ?? task.turnId) !== undefined && { rootTurnId: task.rootTurnId ?? task.turnId }),
      causationId: task.id,
      actor: { kind: 'worker', id: task.workerId, taskId: task.id },
      ...(workspaceSlug !== undefined && { workspaceSlug }),
    };
  }

  constructor(
    config: WorkerConfig,
    sessionDir: string,
    workspaceDir: string,
    ctx: SystemContext,
    skills: SkillRegistry,
    model?: ResolvedModel,
    promptInjection?: PromptInjection,
  ) {
    this.id = generateId('cw');
    this.ctx = ctx;
    this.config = config;
    this.workspaceDir = workspaceDir;
    this.sessionDir = sessionDir;
    this.logger = ctx.logger;
    this.skills = skills;
    this.resolvedModel = model;
    this.promptInjection = promptInjection;
    // Workspace identity is stamped into runtime-state (see WorkerState) and
    // reused for the turn envelope's `workspaceSlug`.
    this.workspaceRef = resolveWorkspaceRef(ctx.storagePaths.dataDir, workspaceDir);
    this.state = new WorkerState(
      sessionDir,
      this.id,
      ctx.logger,
      this.workspaceRef,
    );
  }

  /** Set signal context for permission requests. Called by engine before run(). */
  setSignalContext(deps: {
    signalQueue: SignalQueue;
    workerId: string;
    taskId: string;
    taskTitle: string;
    workerType?: string;
    emoji?: string;
    /** Turn lineage attached to signals emitted by this worker. */
    turnLineage?: SignalTurnLineage;
    /**
     * Shared permission policy scope (workspace / taskAllowedDirs / userHome /
     * config). The engine supplies the exact scope it uses for puppet workers,
     * so canUseTool reaches the same allow/ask/deny verdicts. Omitted only by
     * direct construction (tests) — a scope derived from this worker's own
     * directory is then used.
     */
    accessScope?: WorkerAccessScope;
    /** Task-scoped approval-memory store (#46/#58), shared with the puppet gate. */
    grants?: ApprovalMemory;
    /** Whether grants are remembered at all (`permission.approvalMemory`). */
    approvalMemory?: ApprovalMemoryMode;
  }): void {
    this._signalQueue = deps.signalQueue;
    this._runContext = deps;
    this._turnLineage = deps.turnLineage ?? {};
    this._accessScope = deps.accessScope ?? null;
    this._approvalGrants = deps.grants ?? null;
    this._approvalMemoryMode = deps.approvalMemory ?? DEFAULT_APPROVAL_MEMORY;
  }

  /** Get state for UI rendering. */
  getState(): WorkerState {
    return this.state;
  }

  /**
   * Live run flags (issue #16): `resultReceived` flips as soon as the SDK result
   * message lands, `streamEnded` when the message loop exits. The gap between
   * them is exactly the #15 window where the controller saw nothing.
   */
  getLiveStatus(): WorkerLiveStatus {
    return { resultReceived: this._terminalResult !== null, streamEnded: this._streamEnded };
  }

  /** Get conversation entries. */
  getConversation(): import('@wayang-ai/protocol/types/conversation').ConversationEntry[] {
    return this.state.get<import('@wayang-ai/protocol/types/conversation').ConversationEntry[]>('conversation') ?? [];
  }

  // --- Subscribable ---

  subscribe(path: string, callback: (event: StateEvent) => void): () => void {
    return this.state.on(path, callback);
  }

  getSnapshot<T>(path: string): T {
    return this.state.get(path);
  }

  /**
   * Accept a message from the controller. The message is queued and handed
   * to the SDK only when it pulls the next prompt: the CLI parks pulled
   * prompts in an internal queue that it drains strictly BETWEEN turns, so
   * delivery always lands on a turn boundary — a tool call in progress is
   * never cut off (the v0.6 interrupt delivery did exactly that and killed
   * the session with an orphaned tool_use; see docs/develop/v0.6-design.md
   * §6.1 — the hazard is any unclosed tool_use, not just a pending
   * permission).
   *
   * Returns false when delivery is impossible: the run's input has closed
   * (final result received) or the worker was aborted. Idle multi-stage
   * workers (no run in flight) always accept — the next stage folds the
   * message into its opening prompt.
   */
  acceptMessage(message: string): boolean {
    if (this.abortController.signal.aborted) return false;
    if (this._runInFlight && this._inputClosed) return false;
    this._messageQueue.push(message);
    if (this._messageResolve) {
      this._messageResolve();
      this._messageResolve = null;
    }
    this.logger.info({ workerId: this.id }, 'Controller message accepted');
    return true;
  }

  /** Unread controller messages (non-destructive) — engine reports these when the run ends. */
  pendingMessages(): string[] {
    return [...this._messageQueue];
  }

  /**
   * Provide the engine-backed ask_question implementation. Once set, the
   * worker exposes it to Claude Code as an in-process SDK MCP tool.
   */
  setInquirySupport(ask: (question: string, context?: string) => Promise<string>): void {
    this._askController = ask;
  }

  protected flushMessageQueue(): void {
    this._messageQueue.length = 0;
    if (this._messageResolve) {
      this._messageResolve();
      this._messageResolve = null;
    }
  }
}
