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
import { METHOD, NOTIFY, RpcError, RPC_ERROR, type RpcTarget } from '@wayang-ai/protocol/rpc/protocol';
import { parseConfigUpdateRequest } from '@wayang-ai/protocol';
import { serializeTurnView, summarizeTurn, DEFAULT_TURN_TEXT_LIMIT } from '../services/conversation/turn-serialize';
import { readWorkerTranscript } from '../services/worker-transcript';
import { ConfigUpdateService, applyConfigUpdate } from '../services/config/config-update';
import type { Subscribable } from '@wayang-ai/protocol/types/subscribable';
import type { PromptInjections, StoragePaths, TaskDetail, WayangConfig, WorkspacePolicy } from '@wayang-ai/protocol';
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
  /**
   * Host prompt injection (issue #120), validated at the `serverMain` entry
   * and forwarded VERBATIM (unset stays unset — no host layer).
   */
  prompts?: PromptInjections;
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
    prompts: options.prompts,
    injectPreviousTasks: options.injectPreviousTasks,
  });

  await supervisor.restore();
  await supervisor.start();

  const transport = createStreamTransport(io.stdin, io.stdout);
  const rpc = new RpcServer(transport);

  const targets: Record<RpcTarget, Subscribable> = {
    controllerAgent: supervisor.controllerAgent,
    signalQueue: supervisor.signalQueue,
    engine: supervisor.engine,
  };
  const resolveTarget = (name: unknown): Subscribable => {
    const target = targets[name as RpcTarget];
    if (!target) throw new RpcError(RPC_ERROR.INVALID_PARAMS, `Unknown target: ${String(name)}`);
    return target;
  };

  // --- Subscriptions ---

  const subscriptions = new Map<string, () => void>();
  let nextSubscriptionId = 1;

  rpc.register(METHOD.SUBSCRIBE, (params) => {
    const target = resolveTarget(params.target);
    const path = requiredString(params, 'path');
    // Snapshot-then-subscribe, both synchronous — no event can slip between
    // (JS single thread), so clients always see a monotonic value stream.
    const data = target.getSnapshot(path);
    const subscriptionId = `sub-${nextSubscriptionId++}`;
    subscriptions.set(subscriptionId, target.subscribe(path, (event) => {
      rpc.notify(NOTIFY.STATE_EVENT, { subscriptionId, target: params.target, path, data: event.data });
    }));
    return { subscriptionId, data: data === undefined ? null : data };
  });

  rpc.register(METHOD.UNSUBSCRIBE, (params) => {
    const id = requiredString(params, 'subscriptionId');
    subscriptions.get(id)?.();
    subscriptions.delete(id);
    return {};
  });

  // --- Commands ---

  rpc.register(METHOD.SUBMIT_INPUT, (params) => {
    const text = requiredString(params, 'text');
    supervisor.signalQueue.enqueue({ source: 'user', type: 'input', payload: { text } });
    supervisor.sessionManager.onUserInput(text);
    return {};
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
    await supervisor.controllerAgent.performCompaction();
    return {};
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
    const target = resolveTarget(params.target);
    const data = target.getSnapshot(requiredString(params, 'path'));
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

  // --- Worker conversation (the desktop worker view): live while the engine tracks
  // the worker, its on-disk transcript afterwards. Polled with an entry offset. ---

  rpc.register(METHOD.WORKER_CONVERSATION, params => {
    const workerId = requiredString(params, 'workerId');
    const offset = optionalInt(params, 'offset', 0, 0, Number.MAX_SAFE_INTEGER);
    const live = supervisor.engine.getWorkerConversationByWorkerId(workerId);
    if (live !== undefined) {
      return { entries: live.slice(offset), total: live.length, head: live[0]?.uuid ?? null, found: true };
    }
    // No longer tracked. The transcript lives under the worker instance's OWN id,
    // which the task remembers (workerTranscriptId); the given id is the fallback.
    const taskId = params.taskId;
    const task = typeof taskId === 'string' ? supervisor.engine.list().find(t => t.id === taskId) : undefined;
    const entries = readWorkerTranscript(supervisor.ctx.sessionDir, task?.workerTranscriptId ?? workerId);
    return {
      entries: entries?.slice(offset) ?? [],
      total: entries?.length ?? 0,
      head: entries?.[0]?.uuid ?? null,
      found: entries !== null,
    };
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

function requiredString(params: Record<string, unknown>, key: string): string {
  const value = params[key];
  if (typeof value !== 'string' || value.length === 0) {
    throw new RpcError(RPC_ERROR.INVALID_PARAMS, `Missing required string param: ${key}`);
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
