import { roleModelProblem } from '../services/config/model-resolution';
/**
 * WayangServer — headless logic process core.
 *
 * Boots a Supervisor (zero ink/react dependencies) and exposes it over
 * RPC v1. All interactive UX (onboard, session select) stays in the
 * client; the server receives decisions as options.
 */

import { Supervisor } from '../services/supervisor';
import { getSession } from '../infra/session-helpers';
import { RpcServer } from '@wayang-ai/protocol/rpc/rpc-server';
import { createStreamTransport } from '@wayang-ai/protocol/rpc/transport';
import { METHOD, NOTIFY, RpcError, RPC_ERROR, type RpcTarget, type SubmitInputResult } from '@wayang-ai/protocol/rpc/protocol';
import { isMessageUuid } from '@wayang-ai/protocol';
import { UserInputUuidError, type UserInputAcceptance } from '../services/signal/signal-queue';
import type { ConversationEntry, ListPage } from '@wayang-ai/protocol';
import {
  DEFAULT_PAGE_LIMIT,
  ListCursorError,
  MAX_PAGE_LIMIT,
  type AppendOnlyList,
  type ListPageOptions,
} from '../infra/persistence/append-only-list';
import { CONVERSATION_PATH } from '../services/agents/agent-state';
import { entryMatchesType } from '../services/conversation/list-read';
import { locateTurn } from '../services/conversation/turn-index';
import { parseConfigUpdateRequest } from '@wayang-ai/protocol';
import { serializeTurnView, summarizeTurn, DEFAULT_TURN_TEXT_LIMIT } from '../services/conversation/turn-serialize';
import { ConfigUpdateService, applyConfigUpdate } from '../services/config/config-update';
import type { Subscribable } from '@wayang-ai/protocol/types/subscribable';
import type { StoragePaths, TaskDetail, WayangConfig, WorkspacePolicy } from '@wayang-ai/protocol';
import type { ControllerReadLimit } from '../services/agents/utils/turn-read-budget';

export interface WayangServerOptions {
  /**
   * Fully resolved config object injected by the host (design 4.1 改造一).
   * The server never reads a config file, never consults env vars for its
   * config and never prompts — it consumes the declared configuration as
   * given.
   */
  config: WayangConfig;
  /** Wayang home dir (the `~/.wayang` equivalent, parent of `sessions/`). */
  dataDir: string;
  workspaceDir: string;
  /**
   * Injected storage paths (monorepo-design 4.2 改造二). Optional — omitted,
   * the Supervisor applies the CLI defaults (log/cache = session dir).
   */
  storagePaths?: StoragePaths;
  /**
   * Injected workspace anchors (monorepo-design 4.2 改造二). Optional —
   * omitted, the Supervisor applies the CLI defaults.
   */
  workspacePolicy?: WorkspacePolicy;
  /**
   * Controller per-turn read budget (issue #122 §2.5), validated at the
   * `serverMain` entry and forwarded VERBATIM (unset stays unset — the
   * controller assembly point applies core's default).
   */
  controllerReadLimit?: ControllerReadLimit;
  /** Session decision made by the client: new, or resume a specific id. */
  session: { mode: 'new' } | { mode: 'resume'; sessionId: string };
  /** Sessionless inherit: surface unfinished tasks as a signal on resume. */
  injectPreviousTasks?: boolean;
  logLevel?: string;
}

export async function runWayangServer(
  options: WayangServerOptions,
  io: { stdin: import('node:stream').Readable; stdout: import('node:stream').Writable } = process,
): Promise<void> {
  const config = options.config;

  let resume: { sessionId: string; sessionDir: string } | undefined;
  if (options.session.mode === 'resume') {
    const existing = getSession(options.dataDir, options.session.sessionId);
    if (!existing) throw new Error(`Session "${options.session.sessionId}" not found.`);
    resume = { sessionId: existing.sessionId, sessionDir: existing.sessionDir };
  }

  const supervisor = new Supervisor({
    config,
    workspaceDir: options.workspaceDir,
    logLevel: options.logLevel,
    resume,
    dataDir: options.dataDir,
    storagePaths: options.storagePaths,
    workspacePolicy: options.workspacePolicy,
    controllerReadLimit: options.controllerReadLimit,
    injectPreviousTasks: options.injectPreviousTasks,
  });

  await supervisor.restore();
  await supervisor.start();

  const transport = createStreamTransport(io.stdin, io.stdout);
  const rpc = new RpcServer(transport);

  type FixedTarget = Exclude<RpcTarget, 'worker'>;
  const fixedTargets: Record<FixedTarget, Subscribable> = {
    controllerAgent: supervisor.controllerAgent,
    signalQueue: supervisor.signalQueue,
    engine: supervisor.engine,
  };
  /** `worker` addresses one live worker instance, named by `workerId` in the request. */
  const workerIdOf = (params: Record<string, unknown>): string => requiredString(params, 'workerId');
  const resolveTarget = (params: Record<string, unknown>): Subscribable => {
    if (params.target === 'worker') {
      const workerId = workerIdOf(params);
      const worker = supervisor.engine.getWorkerState(workerId);
      if (!worker) throw new RpcError(RPC_ERROR.INVALID_PARAMS, `Unknown worker: ${workerId}`);
      return worker;
    }
    const target = params.target === undefined ? undefined : fixedTargets[params.target as FixedTarget];
    if (!target) throw new RpcError(RPC_ERROR.INVALID_PARAMS, `Unknown target: ${String(params.target)}`);
    return target;
  };

  // --- Conversations as lists (issue #124) ---
  // One conversation is one AppendOnlyList that lives as long as the session.
  // Reading it needs no agent: a worker's conversation stays readable after
  // the worker is gone.

  type ListRef = { kind: 'controller' } | { kind: 'worker'; workerId: string; taskId?: string };

  function parseListRef(value: unknown): ListRef {
    if (value === 'controller') return { kind: 'controller' };
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
      const ref = value as { worker?: unknown; taskId?: unknown };
      if (typeof ref.worker === 'string' && ref.worker.length > 0) {
        return { kind: 'worker', workerId: ref.worker, ...(typeof ref.taskId === 'string' && { taskId: ref.taskId }) };
      }
    }
    throw new RpcError(RPC_ERROR.INVALID_PARAMS, 'Param list must be "controller" or { worker: workerId, taskId? }');
  }

  /** The list a request names; undefined when nothing proves the conversation exists. */
  function resolveList(ref: ListRef): AppendOnlyList<ConversationEntry> | undefined {
    if (ref.kind === 'controller') return supervisor.controllerAgent.conversationList;
    return supervisor.engine.resolveWorkerConversation(ref.workerId, ref.taskId);
  }

  /** The entry being generated, when the conversation's agent is live and showing one. */
  function resolvePending(ref: ListRef): ConversationEntry | null {
    if (ref.kind === 'controller') return supervisor.controllerAgent.pendingEntry();
    return supervisor.engine.getWorkerAgentState(ref.workerId)?.pendingEntry() ?? null;
  }

  /** A page the way clients receive it: the list's page plus the entry being generated. */
  function readPage(ref: ListRef, options: ListPageOptions = {}): ListPage {
    const list = resolveList(ref);
    if (list === undefined) return { entries: [], pending: null, before: null, after: null, found: false };
    let page;
    try {
      page = list.readPage(options);
    } catch (err) {
      if (err instanceof ListCursorError) throw new RpcError(RPC_ERROR.INVALID_PARAMS, err.message);
      throw err;
    }
    return {
      entries: page.entries,
      pending: resolvePending(ref),
      before: page.before,
      after: page.after,
      found: true,
    };
  }

  // --- Subscriptions ---

  interface Subscription {
    unsubscribe: () => void;
    target: string;
    path: string;
    /** The request's workerId, for a `worker` target. */
    workerId?: string;
    /** A list field: events carry deltas, the opening snapshot is a tail page. */
    list: boolean;
    limit: number;
  }
  const subscriptions = new Map<string, Subscription>();
  let nextSubscriptionId = 1;

  rpc.register(METHOD.SUBSCRIBE, (params) => {
    const path = requiredString(params, 'path');
    const list = path === CONVERSATION_PATH;
    const limit = list ? optionalInt(params, 'limit', DEFAULT_PAGE_LIMIT, 1, MAX_PAGE_LIMIT) : 0;
    const target = resolveTarget(params);
    const targetName = String(params.target);
    const workerId = targetName === 'worker' ? workerIdOf(params) : undefined;
    const subscriptionId = `sub-${nextSubscriptionId++}`;

    if (list) {
      // Snapshot-then-subscribe, both synchronous — no event can slip between:
      // the opening tail page is delivered inside subscribe() and goes back
      // as this request's response; only later deltas become events.
      let opening: unknown;
      const unsubscribe = target.subscribe(path, (event) => {
        if (opening === undefined) {
          opening = event.data;
          return;
        }
        rpc.notify(NOTIFY.STATE_EVENT, { subscriptionId, target: params.target, ...(workerId !== undefined && { workerId }), path, data: event.data });
      }, { limit });
      subscriptions.set(subscriptionId, { unsubscribe, target: targetName, path, workerId, list, limit });
      return { subscriptionId, data: opening ?? null };
    }

    // Snapshot field: the value at the path, then every change of it.
    const data = target.getSnapshot(path);
    const unsubscribe = target.subscribe(path, (event) => {
      rpc.notify(NOTIFY.STATE_EVENT, { subscriptionId, target: params.target, path, data: event.data });
    });
    subscriptions.set(subscriptionId, { unsubscribe, target: targetName, path, list: false, limit: 0 });
    return { subscriptionId, data: data === undefined ? null : data };
  });

  rpc.register(METHOD.UNSUBSCRIBE, (params) => {
    const id = requiredString(params, 'subscriptionId');
    subscriptions.get(id)?.unsubscribe();
    subscriptions.delete(id);
    return {};
  });

  // A worker instance is gone: its conversation is final. Everyone watching it
  // gets one closing tail page, then the subscription ends — a client only ever
  // receives a tail snapshot (at the start and at the close) or a delta.
  supervisor.ctx.hooks.on('worker:removed', ({ workerId }) => {
    for (const [id, subscription] of subscriptions) {
      if (subscription.workerId !== workerId) continue;
      subscriptions.delete(id);
      subscription.unsubscribe();
      rpc.notify(NOTIFY.STATE_EVENT, {
        subscriptionId: id,
        target: 'worker',
        workerId,
        path: subscription.path,
        data: subscription.list
          ? { ...readPage({ kind: 'worker', workerId }, { limit: subscription.limit }), pending: null, closed: true }
          : null,
      });
    }
  });

  // --- Commands ---

  rpc.register(METHOD.SUBMIT_INPUT, (params): SubmitInputResult => {
    const text = requiredString(params, 'text');
    const uuid = optionalMessageUuid(params);
    const checkController = () => {
      const model = supervisor.ctx.controllerModel;
      const problem = model && roleModelProblem(model, 'Controller');
      if (problem) throw new RpcError(RPC_ERROR.INVALID_PARAMS, problem, { uuid, reason: 'rejected' });
    };
    if (uuid === undefined) {
      checkController();
      // Legacy call (no UUID): unchanged behaviour and response.
      supervisor.signalQueue.enqueue({ source: 'user', type: 'input', payload: { text } });
      supervisor.sessionManager.onUserInput(text);
      return {};
    }
    // Issue #158 §2: dedup after validation, before enqueue — one synchronous
    // call stack owns check + placeholder + durable unread write.
    let outcome: UserInputAcceptance;
    try {
      outcome = supervisor.signalQueue.submitUserInput({ text, uuid }, checkController);
    } catch (err) {
      if (err instanceof UserInputUuidError) {
        const code = err.kind === 'rejected' ? RPC_ERROR.INVALID_PARAMS
          : err.kind === 'conflict' ? RPC_ERROR.INVALID_PARAMS
          : RPC_ERROR.INTERNAL;
        throw new RpcError(code, err.message, { uuid, reason: err.kind });
      }
      throw err;
    }
    // A duplicate hit skips signal allocation, wake-up and onUserInput.
    if (!outcome.duplicate) supervisor.sessionManager.onUserInput(text);
    return { uuid, status: outcome.status };
  });

  rpc.register(METHOD.RESOLVE_INQUIRY, (params) => {
    supervisor.resolveInquiry(requiredString(params, 'answer'));
    return {};
  });

  rpc.register(METHOD.LIST_TASKS, (params) => {
    const status = typeof params.status === 'string' ? (params.status as TaskDetail['status']) : undefined;
    return supervisor.engine.list(status);
  });

  rpc.register(METHOD.CANCEL_TASK, (params) => {
    supervisor.engine.cancel(requiredString(params, 'taskId'));
    return {};
  });

  rpc.register(METHOD.UPDATE_TASK, (params) => {
    supervisor.engine.updatePending(
      requiredString(params, 'taskId'),
      (params.updates ?? {}) as Partial<Pick<TaskDetail, 'description' | 'priority'>>,
    );
    return {};
  });

  rpc.register(METHOD.RESPOND_PERMISSION, (params) => {
    const status = supervisor.engine.resolvePermission(
      requiredString(params, 'requestId'),
      params.approved === true,
      typeof params.reason === 'string' ? params.reason : undefined,
    );
    // `resolved` kept for old clients; `status` carries the distinguishable
    // terminal states of issue #69 (already-resolved / expired / worker-closed / not-found).
    return { resolved: status === 'resolved', status };
  });

  rpc.register(METHOD.RESPOND_WORKER_INQUIRY, (params) => {
    const status = supervisor.engine.resolveInquiry(
      requiredString(params, 'inquiryId'),
      requiredString(params, 'answer'),
    );
    return { status };
  });

  rpc.register(METHOD.CHAT_WORKER, (params) => {
    const status = supervisor.engine.sendMessageToWorker(
      requiredString(params, 'workerId'),
      requiredString(params, 'message'),
    );
    return { status };
  });

  rpc.register(METHOD.DISPOSE_WORKER, (params) => {
    supervisor.engine.abortByWorkerId(requiredString(params, 'workerId'));
    return {};
  });

  rpc.register(METHOD.PERFORM_COMPACTION, async () => {
    // On the user's behalf: runs right away when idle, or after the turn in
    // flight ends (queued) — this call resolves either way once it ran, so
    // a client that waits (the CLI's /compact) still gets the outcome. On
    // `skipped` nothing changed and no marker lands in the list.
    const result = await supervisor.controllerAgent.requestCompaction();
    return { outcome: result.outcome };
  });

  rpc.register(METHOD.ABORT_CONTROLLER, () => {
    supervisor.controllerAgent.abort();
    return {};
  });

  rpc.register(METHOD.GET_STATUS, () => ({
    sessionId: supervisor.ctx.sessionId,
    sessionDir: supervisor.ctx.sessionDir,
    workspaceDir: supervisor.ctx.workspaceDir,
    busy: supervisor.controllerAgent.getSnapshot<boolean>('dynamicState.busy') ?? false,
    running: supervisor.engine.getRunningCount(),
    pending: supervisor.engine.list('pending').length,
    activeWorkers: supervisor.engine.getActiveWorkers(),
  }));

  rpc.register(METHOD.GET_SNAPSHOT, (params) => {
    const path = requiredString(params, 'path');
    // A list field has no single value: its snapshot is the tail page — of the
    // conversation the target names. A worker target is resolved first, so an
    // unknown worker is INVALID_PARAMS here as on every other path.
    if (path === CONVERSATION_PATH) {
      if (params.target !== 'worker') return { data: readPage({ kind: 'controller' }) };
      resolveTarget(params);
      return { data: readPage({ kind: 'worker', workerId: workerIdOf(params) }) };
    }
    const target = resolveTarget(params);
    const data = target.getSnapshot(path);
    return { data: data === undefined ? null : data };
  });

  // --- Read-only conversation index (WebUI / audit) ---

  rpc.register(METHOD.CONVERSATION_LIST_TURNS, (params) => {
    const index = supervisor.getConversationIndex();
    const limit = optionalInt(params, 'limit', 50, 1, 500);
    const offset = optionalInt(params, 'offset', 0, 0, Number.MAX_SAFE_INTEGER);
    const turns = index.turns
      .slice(offset, offset + limit)
      .map(view => summarizeTurn(view, { maxTextLength: optionalInt(params, 'previewLength', 200, 1, 2000) }));
    return { total: index.turns.length, offset, limit, turns };
  });

  rpc.register(METHOD.CONVERSATION_GET_TURN, (params) => {
    const turnId = requiredString(params, 'turnId');
    const view = supervisor.getTurn(turnId);
    if (!view) {
      throw new RpcError(RPC_ERROR.INVALID_PARAMS, `Unknown turnId: ${turnId}`);
    }
    return serializeTurnView(view, {
      // Optional — falls back to the serializer's DEFAULT_TURN_TEXT_LIMIT.
      maxTextLength: optionalInt(params, 'maxTextLength', DEFAULT_TURN_TEXT_LIMIT, 1, 100_000),
    });
  });

  // --- Conversations as lists: read a page, locate an entry or a turn ---

  rpc.register(METHOD.LIST_READ, (params) => {
    const ref = parseListRef(params.list);
    const page = readPage(ref, {
      ...(params.before != null && { before: optionalCursor(params, 'before') }),
      ...(params.from != null && { from: optionalCursor(params, 'from') }),
      limit: optionalInt(params, 'limit', DEFAULT_PAGE_LIMIT, 1, MAX_PAGE_LIMIT),
    });
    // The page window is decided first; the type filter only narrows what is
    // returned, so the cursors still describe where to continue.
    const type = params.type;
    if (typeof type === 'string') {
      page.entries = page.entries.filter((entry) => entryMatchesType(entry, type));
    }
    return page;
  });

  rpc.register(METHOD.LIST_LOCATE, (params) => {
    const ref = parseListRef(params.list);
    const list = resolveList(ref);
    if (list === undefined) return { cursor: null, found: false };
    const id = params.id;
    const turnId = params.turnId;
    if (typeof id === 'string' && id.length > 0) {
      return { cursor: list.locate(id), found: true };
    }
    if (typeof turnId === 'string' && turnId.length > 0) {
      const span = locateTurn(list, turnId);
      return { cursor: span === undefined ? null : list.cursorAt(span.start), found: true };
    }
    throw new RpcError(RPC_ERROR.INVALID_PARAMS, 'Pass either "id" or "turnId"');
  });

  rpc.register(METHOD.SHUTDOWN, () => {
    // Resolve first so the response frame is written synchronously, then
    // exit from a macrotask — microtask continuation (response send) runs first.
    setImmediate(() => {
      void supervisor
        .shutdown()
        .catch(() => { /* best effort */ })
        .finally(() => process.exit(0));
    });
    return {};
  });

  // --- Runtime config hot-update (monorepo-design 4.1 运行时热更) ---
  // The service mutates the supervisor's live declared config in place; the
  // per-turn (controller) / per-spawn (worker) resolution boundaries pick
  // the new values up lazily. Failures reject with a structured payload
  // (duplicate names, removal blockers, validator errors).

  const configUpdates = new ConfigUpdateService(config);
  const updateRoutes: ReadonlyArray<[string, Parameters<typeof parseConfigUpdateRequest>[0]]> = [
    [METHOD.UPDATE_PROVIDER, 'update_provider'],
    [METHOD.UPDATE_MODEL, 'update_model'],
    [METHOD.ADD_PROVIDER, 'add_provider'],
    [METHOD.ADD_MODEL, 'add_model'],
    [METHOD.REMOVE_PROVIDER, 'remove_provider'],
    [METHOD.REMOVE_MODEL, 'remove_model'],
    [METHOD.UPDATE_CONTROLLER_MODEL, 'update_controller_model'],
    [METHOD.UPDATE_WORKER_SETTINGS, 'update_worker_settings'],
  ];
  for (const [wireMethod, requestMethod] of updateRoutes) {
    rpc.register(wireMethod, (params) => {
      const request = parseConfigUpdateRequest(requestMethod, params);
      return applyConfigUpdate(configUpdates, request);
    });
  }

  rpc.notify(NOTIFY.READY, {
    sessionId: supervisor.ctx.sessionId,
    sessionDir: supervisor.ctx.sessionDir,
    workspaceDir: supervisor.ctx.workspaceDir,
  });

  // SIGTERM (external kill) and SIGINT (Ctrl+C in a foreground server):
  // graceful shutdown like the old bootstrap path. shutdown() releases the
  // session lock, so a signalled server never leaves it to expire.
  const onSignal = (): void => {
    void supervisor
      .shutdown()
      .catch(() => { /* best effort */ })
      .finally(() => process.exit(0));
  };
  process.on('SIGTERM', onSignal);
  process.on('SIGINT', onSignal);
}

/** Optional `uuid` param (issue #158): undefined when absent, else it must be a canonical message UUID. */
function optionalMessageUuid(params: Record<string, unknown>): string | undefined {
  const value = params.uuid;
  if (value === undefined || value === null) return undefined;
  if (!isMessageUuid(value)) {
    throw new RpcError(RPC_ERROR.INVALID_PARAMS, 'Param uuid must be a canonical UUID v4 string', { uuid: value, reason: 'rejected' });
  }
  return value;
}

function requiredString(params: Record<string, unknown>, key: string): string {
  const value = params[key];
  if (typeof value !== 'string' || value.length === 0) {
    throw new RpcError(RPC_ERROR.INVALID_PARAMS, `Missing required string param: ${key}`);
  }
  return value;
}

/** Optional opaque cursor param: absent, null or a non-empty string. */
function optionalCursor(params: Record<string, unknown>, key: string): string {
  const value = params[key];
  if (typeof value !== 'string' || value.length === 0) {
    throw new RpcError(RPC_ERROR.INVALID_PARAMS, `Param ${key} must be a non-empty cursor string`);
  }
  return value;
}

/** Optional integer param with default and inclusive bounds. Rejects non-integers. */
function optionalInt(
  params: Record<string, unknown>,
  key: string,
  defaultValue: number | undefined,
  min: number,
  max: number,
): number {
  const raw = params[key];
  if (raw === undefined || raw === null) {
    if (defaultValue === undefined) {
      throw new RpcError(RPC_ERROR.INVALID_PARAMS, `Missing required number param: ${key}`);
    }
    return defaultValue;
  }
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < min || raw > max) {
    throw new RpcError(RPC_ERROR.INVALID_PARAMS, `Param ${key} must be an integer in [${min}, ${max}]`);
  }
  return raw;
}
