// --- Signal (SignalQueue) ---

export type SignalStatus = 'unread' | 'read' | 'discarded';
export type SignalSource = 'user' | 'worker' | 'system';
export type SignalType = 'input' | 'completed' | 'failed' | 'progress' | 'cancelled' | 'task_cancelled' | 'task_queued' | 'worker_started' | 'heartbeat' | 'permission_request' | 'worker_inquiry' | 'inquiry_timeout' | 'message_undelivered' | 'previous_session_tasks';

/**
 * Canonical form of a message UUID (issue #158): RFC 4122 version 4, lowercase
 * or uppercase hex, 36 chars. Anything else submitted explicitly is rejected.
 */
export const MESSAGE_UUID_PATTERN = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-4[0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$/;

/** Whether `value` is a well-formed message UUID (see `MESSAGE_UUID_PATTERN`). */
export function isMessageUuid(value: unknown): value is string {
  return typeof value === 'string' && value.length === 36 && MESSAGE_UUID_PATTERN.test(value);
}

/** User input signal payload. */
export interface InputSignalPayload {
  /** Raw text from user. */
  text: string;
  /**
   * Message UUID chosen by the client (issue #158). The formal `UserEntry`
   * reuses it, so the desktop can reconcile its optimistic row, the queued
   * signal and the committed record by the same key. Absent on legacy callers
   * — the server then generates one as before.
   */
  uuid?: string;
}

/** Worker task completed signal payload. */
export interface CompletedSignalPayload {
  executionBrief?: string;
  taskId: string;
  workerId: string;
  /** Task title for display context. */
  taskTitle: string;
  /** Worker type label (e.g. 'puppet', 'claude-code'). */
  workerType?: string;
  /** Display emoji for the worker type. */
  emoji?: string;
  /** Brief summary of completed work. */
  summary?: string;
  /**
   * How the completion was produced (issue #131): 'done' = the worker called
   * done; 'natural' = the run ended without done/fail and the final step was
   * classified a natural finish. Absent on explicit done results.
   */
  completionSource?: 'done' | 'natural';
  /** finishReason of the run's last step, natural finishes only. */
  finishReason?: string;
}

/** Worker task failed signal payload. */
export interface FailedSignalPayload {
  executionBrief?: string;
  taskId: string;
  workerId: string;
  /** Task title for display context. */
  taskTitle: string;
  /** Worker type label (e.g. 'puppet', 'claude-code'). */
  workerType?: string;
  /** Display emoji for the worker type. */
  emoji?: string;
  /** Error description. */
  error: string;
}

/** Worker progress report signal payload. */
export interface ProgressSignalPayload {
  workerId: string;
  taskId: string;
  /** Task title for UI display. */
  taskTitle: string;
  /** Worker type label (e.g. 'puppet', 'claude-code'). */
  workerType?: string;
  /** Display emoji for the worker type. */
  emoji?: string;
  /** Human-readable progress message. */
  message: string;
  /**
   * Epoch ms of the worker's newest conversation entry when this progress was
   * emitted (issue #16) — lets the controller judge liveness from the signal.
   */
  lastActivityAt?: number | null;
  /** Name of the worker's most recent tool call, when known. */
  currentTool?: string | null;
}

/** Worker task cancelled signal payload. */
export interface CancelledSignalPayload {
  taskId: string;
  workerId: string;
  /** Worker type label. */
  workerType?: string;
  /** Display emoji for the worker type. */
  emoji?: string;
}

/**
 * Dispatched task cancelled by the user/controller. Distinct from
 * `cancelled` (idle worker disposal): here the task itself terminated as
 * cancelled — a terminal outcome, but not a failure.
 */
export interface TaskCancelledSignalPayload {
  executionBrief?: string;
  taskId: string;
  /** Worker executing the task, when the cancel hit a running task. */
  workerId?: string;
  /** Task title for display context. */
  taskTitle?: string;
  /** Worker type label (e.g. 'puppet', 'claude-code'). */
  workerType?: string;
  /** Display emoji for the worker type. */
  emoji?: string;
}

/**
 * Dispatched task could not start yet — every concurrency slot is busy, so the
 * task waits in the pending queue (issue #30). Emitted exactly once per task,
 * at add() time, when the task is not scheduled immediately. No worker exists
 * yet, hence no workerId. A later worker_started signal announces the start.
 */
export interface TaskQueuedSignalPayload {
  taskId: string;
  /** Task title for display context. */
  taskTitle: string;
  /** Worker type the task will run on (e.g. 'puppet', 'claude-code'). */
  workerType?: string;
  /** Display emoji for the worker type. */
  emoji?: string;
  /** Human-readable reason for display. */
  message: string;
}

/**
 * A worker actually began executing a task (issue #30): either a fresh worker
 * was spawned, or an idle multi-stage worker was reused for a follow-up stage.
 * Emitted exactly once per task start.
 */
export interface WorkerStartedSignalPayload {
  taskId: string;
  workerId: string;
  /** Task title for display context. */
  taskTitle: string;
  /** Worker type label (e.g. 'puppet', 'claude-code'). */
  workerType?: string;
  /** Display emoji for the worker type. */
  emoji?: string;
  /** Human-readable start description for display. */
  message: string;
  /** True when an idle multi-stage worker was reused instead of a fresh spawn. */
  reused: boolean;
}

/** System heartbeat signal payload — periodic check-in while workers are running. */
export interface HeartbeatSignalPayload {
  /** Human-readable reason for the heartbeat. */
  reason: string;
  /** Milliseconds since the last loop wake. */
  idleSinceMs: number;
  /** Snapshot of currently active workers. */
  workers: Array<{
    workerId: string;
    taskId: string;
    taskTitle: string;
    workerType: string;
    /** How long this worker has been running (ms). */
    runningForMs: number;
    /** Epoch ms of the worker's newest conversation entry (null = none yet). */
    lastActivityAt?: number | null;
    /** Milliseconds since that entry — the stall indicator (issue #16). */
    lastActivityAgoMs?: number | null;
    /** Name of the worker's most recent tool call, when known. */
    currentTool?: string | null;
  }>;
  /** Number of pending (queued) tasks. */
  pendingTaskCount: number;
}

/** Worker requesting permission for a sensitive tool operation. */
export interface PermissionRequestSignalPayload {
  /** Unique ID for matching request → response. */
  requestId: string;
  workerId: string;
  taskId: string;
  /** Task title for display context. */
  taskTitle: string;
  /** Worker type label (e.g. 'puppet', 'claude-code'). */
  workerType?: string;
  /** Display emoji for the worker type. */
  emoji?: string;
  /** Tool name that triggered the permission check. */
  toolName: string;
  /** Arguments passed to the tool. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- payload crosses the worker→controller JSON boundary; arg shapes are tool-specific and read defensively on the controller side
  toolArgs: Record<string, any>;
  /** Human-readable description of what the tool will do. */
  description: string;
  /** Policy rule that produced this request (`sensitive-list`, `outside-all`, …). */
  matchedRule?: string;
  /** Concrete sensitive-list entry that matched (e.g. `.ssh`, `.docker/config.json`). */
  matchedEntry?: string;
  /** Which sensitive rule produced the hit (`segment`, `pair`, `config-dir`, …). */
  matchedSource?: string;
  /** Canonical (realpath-normalized) target the verdict was made about. */
  resolvedPath?: string;
  /** What the tool would do with the target. */
  operation?: 'read' | 'write' | 'exec';
  /** True when the request comes from the sensitive list. */
  sensitive?: boolean;
  /** How the target was judged (`unknown` = the command's semantics are unknown). */
  access?: 'read' | 'write' | 'unknown';
}

/** Worker asking the controller a blocking question mid-task (ask_question). */
export interface WorkerInquirySignalPayload {
  /** Unique ID for matching question → response. */
  inquiryId: string;
  workerId: string;
  taskId: string;
  /** Task title for display context. */
  taskTitle: string;
  /** Worker type label (e.g. 'puppet', 'claude-code'). */
  workerType?: string;
  /** Display emoji for the worker type. */
  emoji?: string;
  /** The question the worker needs answered to proceed. */
  question: string;
  /** Optional context: what was tried / where execution is stuck. */
  context?: string;
}

/** A pending worker inquiry timed out — the worker continued on its own judgment. */
export interface InquiryTimeoutSignalPayload {
  inquiryId: string;
  workerId: string;
  taskId: string;
  taskTitle: string;
  workerType?: string;
  emoji?: string;
  /** The original question, for display. */
  question: string;
}

/** Messages the controller sent that the worker never read before its run ended. */
export interface MessageUndeliveredSignalPayload {
  workerId: string;
  /** Task the worker was running, if resolvable at emission time. */
  taskId?: string;
  taskTitle?: string;
  workerType?: string;
  emoji?: string;
  /** Undelivered message contents. */
  messages: string[];
  /** Why they were not delivered. */
  reason: 'task_finished' | 'worker_disposed';
}

/** Snapshot of an unfinished task carried over from a previous session. */
export interface PreviousSessionTask {
  taskId: string;
  title: string;
  description: string;
  status: 'pending' | 'running';
}

/**
 * System signal injected at sessionless resume: tasks that were pending or
 * running when the previous session ended. The controller decides whether to
 * re-dispatch them, treat them as stale, or ask the user. Workers are NOT
 * auto-resumed — this is purely informational.
 */
export interface PreviousSessionTasksSignalPayload {
  /** Session these tasks came from. */
  sessionId: string;
  /** When that session was last active (ms epoch). */
  lastActiveAt: number;
  /** Unfinished task snapshots (pending + running from the previous session). */
  tasks: PreviousSessionTask[];
}

/** Discriminated union of all signal payloads by SignalType. */
export type SignalPayloadMap = {
  input: InputSignalPayload;
  completed: CompletedSignalPayload;
  failed: FailedSignalPayload;
  progress: ProgressSignalPayload;
  cancelled: CancelledSignalPayload;
  task_cancelled: TaskCancelledSignalPayload;
  task_queued: TaskQueuedSignalPayload;
  worker_started: WorkerStartedSignalPayload;
  heartbeat: HeartbeatSignalPayload;
  permission_request: PermissionRequestSignalPayload;
  worker_inquiry: WorkerInquirySignalPayload;
  inquiry_timeout: InquiryTimeoutSignalPayload;
  message_undelivered: MessageUndeliveredSignalPayload;
  previous_session_tasks: PreviousSessionTasksSignalPayload;
};

/** Turn lineage fields a signal producer can attach. All optional. */
export interface SignalTurnLineage {
  /** Turn that produced this signal (e.g. the worker's execution turn). */
  turnId?: string;
  /** Root user turn of the chain this signal belongs to. */
  rootTurnId?: string;
  /** What produced this signal — typically the task id for worker signals. */
  causationId?: string;
}

/** A typed signal where payload corresponds to the signal type. */
export type TypedControllerSignal = {
  [K in SignalType]: {
    id: string;
    status: SignalStatus;
    source: SignalSource;
    type: K;
    payload: SignalPayloadMap[K];
    timestamp: number;
  } & SignalTurnLineage;
}[SignalType];

/**
 * ControllerSignal — the primary signal type.
 * Discriminated on `type` field; payload is typed accordingly.
 */
export type ControllerSignal = TypedControllerSignal;

/** Input type for SignalQueue.enqueue() — auto-assigned fields omitted. */
export type NewSignalInput = {
  [K in SignalType]: {
    source: SignalSource;
    type: K;
    payload: SignalPayloadMap[K];
  } & SignalTurnLineage;
}[SignalType];

/**
 * Type-safe accessor for signal payload fields.
 * Use when narrowing by `sig.type` is not ergonomic (e.g. after source-based branching).
 */
export function getSignalField<K extends keyof (InputSignalPayload & CompletedSignalPayload & FailedSignalPayload & ProgressSignalPayload & CancelledSignalPayload)>(
  sig: ControllerSignal,
  field: K,
): string | undefined {
  // Payload interfaces carry no index signature; route through unknown for the
  // defensive field read.
  return (sig.payload as unknown as Record<string, unknown>)[field] as string | undefined;
}
