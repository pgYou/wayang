import { roleModelProblem } from '../services/config/model-resolution';
import type { Supervisor } from '../services/supervisor';
import type { RpcServer, RpcHandler } from '@wayang-ai/protocol/rpc/rpc-server';
import { METHOD, NOTIFY, RpcError, RPC_ERROR, type RpcTarget, type SubmitInputResult } from '@wayang-ai/protocol/rpc/protocol';
import { validWorkerQuery, isMessageUuid } from '@wayang-ai/protocol';
import { UserInputUuidError, type UserInputAcceptance } from '../services/signal/signal-queue';
import type { ConversationEntry, ListPage, TaskDetail } from '@wayang-ai/protocol';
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
import { serializeTurnView, summarizeTurn, DEFAULT_TURN_TEXT_LIMIT } from '../services/conversation/turn-serialize';
import type { Subscribable } from '@wayang-ai/protocol/types/subscribable';

export function sessionRoutes(register: (method: string, handler: RpcHandler) => void, rpc: RpcServer) {
  // Bound atomically before the session stage is published.
  let supervisor: Supervisor;
  let offWorker: (() => void) | undefined;
  type FixedTarget = Exclude<RpcTarget, 'worker'>;
  let fixedTargets: Record<FixedTarget, Subscribable>;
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

  register(METHOD.SUBSCRIBE, (params) => {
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

  register(METHOD.UNSUBSCRIBE, (params) => {
    const id = requiredString(params, 'subscriptionId');
    subscriptions.get(id)?.unsubscribe();
    subscriptions.delete(id);
    return {};
  });

  // A worker instance is gone: its conversation is final. Everyone watching it
  // gets one closing tail page, then the subscription ends — a client only ever
  // receives a tail snapshot (at the start and at the close) or a delta.
  const watchWorkers = () => supervisor.ctx.hooks.on('worker:removed', ({ workerId }) => {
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

  register(METHOD.SUBMIT_INPUT, (params): SubmitInputResult => {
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

  register(METHOD.RESOLVE_INQUIRY, (params) => {
    supervisor.resolveInquiry(requiredString(params, 'answer'));
    return {};
  });

  register(METHOD.LIST_TASKS, (params) => {
    const status = typeof params.status === 'string' ? (params.status as TaskDetail['status']) : undefined;
    return supervisor.engine.list(status);
  });

  register(METHOD.LIST_ENDED_WORKERS, params => {
    if (!validWorkerQuery(params)) throw new Error('Invalid worker query');
    return supervisor.engine.listEndedWorkers(params);
  });
  register(METHOD.GET_WORKER_RECORD, params => supervisor.engine.getWorkerRecord(requiredString(params, 'workerId')));

  register(METHOD.CANCEL_TASK, (params) => {
    supervisor.engine.cancel(requiredString(params, 'taskId'));
    return {};
  });

  register(METHOD.UPDATE_TASK, (params) => {
    supervisor.engine.updatePending(
      requiredString(params, 'taskId'),
      (params.updates ?? {}) as Partial<Pick<TaskDetail, 'description' | 'priority'>>,
    );
    return {};
  });

  register(METHOD.RESPOND_PERMISSION, (params) => {
    const status = supervisor.engine.resolvePermission(
      requiredString(params, 'requestId'),
      params.approved === true,
      typeof params.reason === 'string' ? params.reason : undefined,
    );
    // `resolved` kept for old clients; `status` carries the distinguishable
    // terminal states of issue #69 (already-resolved / expired / worker-closed / not-found).
    return { resolved: status === 'resolved', status };
  });

  register(METHOD.RESPOND_WORKER_INQUIRY, (params) => {
    const status = supervisor.engine.resolveInquiry(
      requiredString(params, 'inquiryId'),
      requiredString(params, 'answer'),
    );
    return { status };
  });

  register(METHOD.CHAT_WORKER, (params) => {
    const status = supervisor.engine.sendMessageToWorker(
      requiredString(params, 'workerId'),
      requiredString(params, 'message'),
    );
    return { status };
  });

  register(METHOD.DISPOSE_WORKER, (params) => {
    supervisor.engine.abortByWorkerId(requiredString(params, 'workerId'));
    return {};
  });

  register(METHOD.PERFORM_COMPACTION, async () => {
    // On the user's behalf: runs right away when idle, or after the turn in
    // flight ends (queued) — this call resolves either way once it ran, so
    // a client that waits (the CLI's /compact) still gets the outcome. On
    // `skipped` nothing changed and no marker lands in the list.
    const result = await supervisor.controllerAgent.requestCompaction();
    return { outcome: result.outcome };
  });

  register(METHOD.ABORT_CONTROLLER, () => {
    supervisor.controllerAgent.abort();
    return {};
  });

  register(METHOD.GET_STATUS, () => ({
    sessionId: supervisor.ctx.sessionId,
    sessionDir: supervisor.ctx.sessionDir,
    workspaceDir: supervisor.ctx.workspaceDir,
    busy: supervisor.controllerAgent.getSnapshot<boolean>('dynamicState.busy') ?? false,
    running: supervisor.engine.getRunningCount(),
    pending: supervisor.engine.list('pending').length,
    activeWorkers: supervisor.engine.getActiveWorkers(),
  }));

  register(METHOD.GET_SNAPSHOT, (params) => {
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

  register(METHOD.CONVERSATION_LIST_TURNS, (params) => {
    const index = supervisor.getConversationIndex();
    const limit = optionalInt(params, 'limit', 50, 1, 500);
    const offset = optionalInt(params, 'offset', 0, 0, Number.MAX_SAFE_INTEGER);
    const turns = index.turns
      .slice(offset, offset + limit)
      .map(view => summarizeTurn(view, { maxTextLength: optionalInt(params, 'previewLength', 200, 1, 2000) }));
    return { total: index.turns.length, offset, limit, turns };
  });

  register(METHOD.CONVERSATION_GET_TURN, (params) => {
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

  register(METHOD.LIST_READ, (params) => {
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

  register(METHOD.LIST_LOCATE, (params) => {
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

  return {
    bind(value: Supervisor) {
      supervisor = value;
      fixedTargets = {
        controllerAgent: value.controllerAgent,
        signalQueue: value.signalQueue,
        engine: value.engine,
      };
      offWorker = watchWorkers();
    },
    dispose() {
      offWorker?.();
      for (const sub of subscriptions.values()) sub.unsubscribe();
      subscriptions.clear();
    },
  };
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
