/**
 * RemoteSupervisor — client-side facade presenting the same surface the
 * TUI consumed from the in-process Supervisor, but backed by RPC.
 *
 * `getSnapshot` is served from the RemoteStateStore cache (undefined
 * until the first subscribe response lands — TUI components tolerate
 * that with `?? fallback` defaults).
 */

import { RemoteSubscribable, type RpcClient, type RemoteStateStore } from '@wayang-ai/protocol/rpc/rpc-client';
import { METHOD } from '@wayang-ai/protocol/rpc/protocol';
import type {
  ActiveWorkerInfo,
  CompactionOutcome,
  ContextUsage,
  ListLocation,
  ListLocateRequest,
  ListPage,
  ListReadRequest,
  NewSignalInput,
  TaskDetail,
} from '@wayang-ai/protocol';
import type { WorkspaceRef } from '../infra/workspace-registry';

/**
 * State path of the controller's context usage snapshot. Single shared literal
 * for the facade below and the TUI status bar subscription.
 */
export const CONTEXT_USAGE_STATE_PATH = 'dynamicState.contextUsage';

export interface RemoteSupervisorHooks {
  /** Terminate the server child process (graceful, then force-kill). */
  stop: () => Promise<void>;
}

export class RemoteSupervisor {
  readonly ctx: {
    workspaceDir: string;
    /**
     * Workspace identities this session has touched. Empty until the client
     * resolves them (bootstrap reads them from session meta before connecting);
     * the TUI renders a single-workspace session from `workspaceDir`, so an
     * empty array is a benign "no summary" state.
     */
    workspaces: ReadonlyArray<WorkspaceRef>;
  };
  readonly controllerAgent: RemoteSubscribable & {
    abort(): void;
    /**
     * What the compaction did; `skipped` when there was nothing to compact.
     * Resolves once it ran: right away when the controller is idle, after the
     * turn in flight ends when it was busy (the wait has no upper bound — a
     * caller with a request timeout must not wait on it).
     */
    performCompaction(): Promise<{ outcome: CompactionOutcome }>;
  };
  readonly signalQueue: RemoteSubscribable & {
    enqueue(sig: NewSignalInput): void;
  };
  readonly engine: RemoteSubscribable & {
    /**
     * One live worker's subscribable state (issue #124), e.g. to follow its
     * conversation: `worker(workerId).subscribe('conversation', cb, { limit })`.
     */
    worker(workerId: string): RemoteSubscribable;
    list(status?: TaskDetail['status']): Promise<TaskDetail[]>;
    listEndedWorkers(query: import('@wayang-ai/protocol').WorkerQuery): Promise<import('@wayang-ai/protocol').WorkerPage>;
    getWorkerRecord(workerId: string): Promise<import('@wayang-ai/protocol').WorkerDetail | null>;
    cancel(taskId: string): Promise<void>;
    getActiveWorkers(): ActiveWorkerInfo[];
  };
  readonly sessionManager: { onUserInput(_text: string): void };

  constructor(
    private readonly rpc: RpcClient,
    store: RemoteStateStore,
    workspaceDir: string,
    private readonly hooks: RemoteSupervisorHooks,
    workspaces: ReadonlyArray<WorkspaceRef> = [],
  ) {
    this.ctx = { workspaceDir, workspaces };

    this.controllerAgent = Object.assign(new RemoteSubscribable(store, 'controllerAgent'), {
      abort: () => {
        void this.rpc.request(METHOD.ABORT_CONTROLLER).catch(() => { /* best effort */ });
      },
      performCompaction: async () => {
        const result = (await this.rpc.request(METHOD.PERFORM_COMPACTION)) as { outcome?: CompactionOutcome };
        // A server older than this result shape answers `{}`: treat it as "it ran".
        return { outcome: result?.outcome ?? 'summarized' };
      },
    });

    this.signalQueue = Object.assign(new RemoteSubscribable(store, 'signalQueue'), {
      enqueue: (sig: NewSignalInput) => {
        if (sig.source !== 'user' || sig.type !== 'input') {
          throw new Error('RemoteSupervisor.signalQueue.enqueue only supports user input signals; use dedicated RPC commands');
        }
        const { text, uuid } = sig.payload as { text: string; uuid?: string };
        void this.rpc.request(METHOD.SUBMIT_INPUT, uuid === undefined ? { text } : { text, uuid })
          .catch(() => { /* server relays errors via signals */ });
      },
    });

    this.engine = Object.assign(new RemoteSubscribable(store, 'engine'), {
      worker: (workerId: string) => new RemoteSubscribable(store, 'worker', { workerId }),
      list: (status?: TaskDetail['status']) =>
        this.rpc.request<TaskDetail[]>(METHOD.LIST_TASKS, status ? { status } : {}),
      listEndedWorkers: (query: import('@wayang-ai/protocol').WorkerQuery) =>
        this.rpc.request<import('@wayang-ai/protocol').WorkerPage>(METHOD.LIST_ENDED_WORKERS, {...query}),
      getWorkerRecord: (workerId: string) =>
        this.rpc.request<import('@wayang-ai/protocol').WorkerDetail | null>(METHOD.GET_WORKER_RECORD, {workerId}),
      cancel: async (taskId: string) => {
        await this.rpc.request(METHOD.CANCEL_TASK, { taskId });
      },
      getActiveWorkers: () => (store.getSnapshot('engine', 'activeWorkers') as ActiveWorkerInfo[] | undefined) ?? [],
    });

    // session bookkeeping for user input happens server-side in submit_input.
    this.sessionManager = { onUserInput: () => { /* handled server-side */ } };
  }

  /**
   * Read one page of a conversation (issue #124): the controller's
   * (`list: 'controller'`) or a worker's (`list: { worker: workerId, taskId? }`).
   * Works for running and for ended workers alike — the conversation outlives
   * the worker. `found: false` means the worker never wrote anything.
   */
  readList(request: ListReadRequest): Promise<ListPage> {
    return this.rpc.request<ListPage>(METHOD.LIST_READ, { ...request });
  }

  /** The cursor of an entry (`id`) or of a turn's first entry (`turnId`) in a conversation. */
  locateList(request: ListLocateRequest): Promise<ListLocation> {
    return this.rpc.request<ListLocation>(METHOD.LIST_LOCATE, { ...request });
  }

  /**
   * Latest context usage snapshot, fetched on demand from the server via
   * GET_SNAPSHOT. Callers use this facade; the state path itself lives in the
   * shared CONTEXT_USAGE_STATE_PATH constant rather than being repeated at
   * each call site. Returns null when the server has no value yet.
   */
  async getContextUsage(): Promise<ContextUsage | null> {
    const res = await this.rpc.request<{ data: ContextUsage | null }>(
      METHOD.GET_SNAPSHOT,
      { target: 'controllerAgent', path: CONTEXT_USAGE_STATE_PATH },
    );
    return res.data ?? null;
  }

  resolveInquiry(answer: string): void {
    void this.rpc.request(METHOD.RESOLVE_INQUIRY, { answer }).catch(() => { /* best effort */ });
  }

  async shutdown(): Promise<void> {
    await this.hooks.stop();
  }
}
