/**
 * RPC v1 protocol — transport-agnostic message envelopes.
 *
 * 0.5 uses newline-delimited JSON over stdio; the same message set is
 * intended for WebSocket when the WebUI lands (0.6). See
 * docs/develop/v0.5-server-rpc-design.md §3.
 */

// --- Messages ---

export interface RpcRequest {
  id: number;
  method: string;
  params?: Record<string, unknown>;
}

export interface RpcSuccess {
  id: number;
  result: unknown;
}

export interface RpcFailure {
  id: number;
  /** JSON-RPC error envelope; `data` is an optional structured payload (design 4.1 热更引用清单). */
  error: { code: number; message: string; data?: unknown };
}

export type RpcResponse = RpcSuccess | RpcFailure;

export interface RpcNotification {
  method: string;
  params: Record<string, unknown>;
}

export type RpcMessage = RpcRequest | RpcResponse | RpcNotification;

export const RPC_ERROR = {
  STAGE_NOT_REACHED: -32003,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32002,
  INTERNAL: -32000,
} as const;

/**
 * Error carrying an RPC error code — thrown by handlers to surface structured
 * errors. `data` rides along in the failure envelope's `error.data` (the
 * JSON-RPC standard slot), e.g. the reference list that blocks a config
 * removal; older clients simply ignore it.
 */
/** `submit_input` request params. `uuid` is optional (issue #158): legacy callers omit it. */
export interface SubmitInputParams {
  text: string;
  uuid?: string;
}

/**
 * `submit_input` response. Legacy calls (no `uuid`) get `{}`. Calls carrying a
 * UUID get `{ uuid, status }` (issue #158): `accepted` = the unread signal is
 * durably in `signals.json`; `committed` = a formal user row with that UUID
 * already exists and matched the text.
 */
export interface SubmitInputResult {
  uuid?: string;
  status?: 'accepted' | 'committed';
}

export class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
    /** Optional structured payload surfaced as `error.data` on the wire. */
    readonly data?: unknown,
  ) {
    super(message);
  }
}

export function isRpcRequest(msg: RpcMessage): msg is RpcRequest {
  return 'method' in msg && 'id' in msg;
}

export function isRpcResponse(msg: RpcMessage): msg is RpcResponse {
  return 'id' in msg && !('method' in msg);
}

// --- Methods (client → server) ---

export const PROTOCOL_VERSION = 1;

export type SessionIdentity = { sessionId: string; sessionDir: string; workspaceDir: string };
export type Progress = { stage: 'initiated' } | { stage: 'configLoaded' } | ({ stage: 'sessionStarted' } & SessionIdentity);
export type HelloResult = Progress & {
  protocolVersion: number; serverVersion: string; serverId: string; instanceId: string; capabilities: string[];
};
export type BootFailure = {
  instanceId: string; phase: 'config' | 'session';
  code: 'CONFIG_MISSING' | 'CONFIG_INVALID' | 'SESSION_NOT_FOUND' | 'SESSION_LOCKED' | 'INTERNAL';
  message: string; data?: Record<string, unknown>;
};

export interface SessionPreviewMessage {
  role: 'user' | 'assistant';
  text: string;
}

export const METHOD = {
  HELLO: 'hello',
  LIST_SESSIONS: 'list_sessions',
  GET_LATEST_SESSION: 'get_latest_session',
  ACTIVATE_SESSION: 'activate_session',
  LIST_SKILLS: 'list_skills',
  SUBMIT_INPUT: 'submit_input',
  RESOLVE_INQUIRY: 'resolve_inquiry',
  LIST_TASKS: 'list_tasks',
  LIST_ENDED_WORKERS: 'list_ended_workers',
  GET_WORKER_RECORD: 'get_worker_record',
  CANCEL_TASK: 'cancel_task',
  UPDATE_TASK: 'update_task',
  RESPOND_PERMISSION: 'respond_permission',
  RESPOND_WORKER_INQUIRY: 'respond_worker_inquiry',
  CHAT_WORKER: 'chat_worker',
  DISPOSE_WORKER: 'dispose_worker',
  PERFORM_COMPACTION: 'perform_compaction',
  ABORT_CONTROLLER: 'abort_controller',
  GET_STATUS: 'get_status',
  GET_SNAPSHOT: 'get_snapshot',
  SUBSCRIBE: 'subscribe',
  UNSUBSCRIBE: 'unsubscribe',
  SHUTDOWN: 'shutdown',
  /** Read-only: list turns of the controller conversation (limit/offset). */
  CONVERSATION_LIST_TURNS: 'conversation_list_turns',
  /** Read-only: one turn of the controller conversation by turnId. */
  CONVERSATION_GET_TURN: 'conversation_get_turn',
  /** Read-only: one page of a conversation (the controller's or a worker's), by cursor. */
  LIST_READ: 'list_read',
  /** Read-only: the cursor of an entry or of a turn's first entry in a conversation. */
  LIST_LOCATE: 'list_locate',
  // --- Runtime config hot-update (monorepo-design 4.1 运行时热更) ---
  /** updateProvider(name, patch) — declared-value only, effective next turn/spawn. */
  UPDATE_PROVIDER: 'update_provider',
  /** updateModel(name, patch) — declared-value only, effective next turn/spawn. */
  UPDATE_MODEL: 'update_model',
  /** addProvider(name, def) — strict duplicate-name rejection. */
  ADD_PROVIDER: 'add_provider',
  /** addModel(name, def) — strict duplicate-name rejection. */
  ADD_MODEL: 'add_model',
  /** removeProvider(name) — rejected with a reference list when still referenced. */
  REMOVE_PROVIDER: 'remove_provider',
  /** removeModel(name) — rejected with a reference list when still bound. */
  REMOVE_MODEL: 'remove_model',
  /**
   * updateControllerModel({model?, reasoningEffort?, requestParams?}) — next turn. A null
   * effort or requestParams deletes the field.
   */
  UPDATE_CONTROLLER_MODEL: 'update_controller_model',
  /** updateWorkerSettings(patch) — next spawn. A null effort or requestParams deletes the field. */
  UPDATE_WORKER_SETTINGS: 'update_worker_settings',
} as const;

// --- Notifications (server → client) ---

export const NOTIFY = {
  READY: 'ready',
  FAILED: 'server.failed',
  STATE_EVENT: 'state.event',
} as const;

/**
 * Subscribable state targets exposed over RPC. `worker` addresses one live
 * worker instance's state — the request names it with `workerId`.
 */
export const RPC_TARGETS = ['controllerAgent', 'signalQueue', 'engine', 'worker'] as const;
export type RpcTarget = (typeof RPC_TARGETS)[number];
