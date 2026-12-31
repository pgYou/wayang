/**
 * RpcClient — request/response correlation plus notification dispatch,
 * with a remote Subscribable facade on top.
 *
 * Subscription model: for a snapshot field, server events carry the FULL
 * value at the subscribed path (see BaseWayangState.notify), so the client
 * keeps a per-path cache and overwrites on every event — idempotent, no
 * merging. `getSnapshot` is served from that cache; until the first
 * subscribe completes it returns undefined, which TUI components already
 * tolerate via `?? fallback`.
 *
 * A list field (a conversation, issue #124) differs: the subscribe response
 * is a tail page and later events are deltas. The store forwards them as they
 * come and leaves the applying to the subscriber; `getSnapshot` is the last
 * payload, not a merged value.
 */

import type { RpcTransport, TransportErrorEvent } from './transport';
import { isRpcResponse, METHOD, NOTIFY, type RpcMessage, type RpcNotification, type RpcFailure } from './protocol';
import type { Subscribable } from '../types/subscribable';
import type { StateEvent } from '../types/state';

/**
 * A failed RPC request, surfaced to the caller with the wire error intact:
 * `code` and (when present) the structured `data` payload — e.g. the
 * reference list that blocks a config removal (design 4.1). The message
 * string matches the pre-structured-error format.
 */
export class RpcRequestError extends Error {
  constructor(readonly error: RpcFailure['error']) {
    super(`RPC ${error.code}: ${error.message}`);
    this.name = 'RpcRequestError';
  }
}

export interface RpcClientOptions {
  /** Invoked when the underlying channel fails or the peer goes away. */
  onTransportError?: (event: TransportErrorEvent) => void;
}

export class RpcClient {
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private notificationHandlers = new Map<string, Set<(params: Record<string, unknown>) => void>>();

  constructor(
    private readonly transport: RpcTransport,
    options: RpcClientOptions = {},
  ) {
    transport.onMessage((msg) => this.dispatch(msg));
    transport.onError((event) => {
      // The channel is gone: no response can ever arrive, so fail fast
      // instead of leaving callers waiting for a reply that cannot come.
      const err = new Error(
        `RPC transport ${event.reason}${event.error ? `: ${event.error.message}` : ''}`,
      );
      const pending = [...this.pending.values()];
      this.pending.clear();
      for (const entry of pending) entry.reject(err);
      options.onTransportError?.(event);
    });
  }

  request<T = unknown>(method: string, params?: Record<string, unknown>, onResponse?: (value: T) => void): Promise<T> {
    // Once the channel is gone no reply can ever arrive, and `send` silently
    // drops frames on a closed transport — reject immediately instead of
    // leaving the caller waiting forever.
    if (this.transport.isClosed()) {
      return Promise.reject(new Error('RPC transport closed: cannot send request'));
    }
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, {
        resolve: (v) => {
          // Register subscriptions before the codec dispatches the next frame.
          try {
            onResponse?.(v as T);
            resolve(v as T);
          } catch (err) { reject(err); }
        },
        reject,
      });
      this.transport.send({ id, method, params });
    });
  }

  /** Underlying channel characteristics (private pipe vs named endpoint). */
  get capabilities(): RpcTransport['capabilities'] {
    return this.transport.capabilities;
  }

  /** Subscribe to a server→client notification. Returns an unsubscribe fn. */
  on(method: string, handler: (params: Record<string, unknown>) => void): () => void {
    let set = this.notificationHandlers.get(method);
    if (!set) {
      set = new Set();
      this.notificationHandlers.set(method, set);
    }
    set.add(handler);
    return () => set?.delete(handler);
  }

  close(): void {
    this.notificationHandlers.clear();
    this.transport.close();
  }

  private dispatch(msg: RpcMessage): void {
    if (isRpcResponse(msg)) {
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      this.pending.delete(msg.id);
      if ('error' in msg) entry.reject(new RpcRequestError(msg.error));
      else entry.resolve(msg.result);
      return;
    }
    const notification = msg as RpcNotification;
    const handlers = this.notificationHandlers.get(notification.method);
    if (!handlers) return;
    for (const h of handlers) h(notification.params ?? {});
  }
}

// ---------------------------------------------------------------------------
// Remote subscribable state
// ---------------------------------------------------------------------------

export interface RemoteSubscribeOptions {
  /** For the `worker` target: which worker instance's state. */
  workerId?: string;
  /** A reconnecting view must clear its previous value even when the path is unset. */
  emitEmpty?: boolean;
  /** For a list field: how many entries the opening tail page carries. */
  limit?: number;
}

interface SubscriptionEntry {
  subscriptionId: string;
  target: string;
  path: string;
  options: RemoteSubscribeOptions;
  /** `${target}:${path}`, with the worker id in between for a worker target. */
  key: string;
  data: unknown;
  listeners: Set<(event: StateEvent) => void>;
  /** Guard against subscribe responses arriving after local teardown. */
  settled: boolean;
  ready?: Promise<void>;
}

/** Owns all remote subscriptions of one client, keyed by target:path. */
export class RemoteStateStore {
  private entries = new Map<string, SubscriptionEntry>();
  private byId = new Map<string, SubscriptionEntry>();

  private readonly offEvents: () => void;

  dispose(): void {
    this.offEvents();
    for (const [key, entry] of this.entries) this.teardown(entry, key);
  }

  constructor(private readonly rpc: RpcClient) {
    this.offEvents = rpc.on(NOTIFY.STATE_EVENT, (params) => {
      const entry = this.byId.get(String(params.subscriptionId));
      if (!entry) return;
      entry.data = params.data;
      const event: StateEvent = { type: 'set', path: entry.path, data: params.data, prev: undefined };
      for (const listener of entry.listeners) listener(event);
    });
  }

  subscribe(
    target: string,
    path: string,
    callback: (event: StateEvent) => void,
    options: RemoteSubscribeOptions = {},
  ): () => void {
    const key = subscriptionKey(target, path, options);
    const existing = this.entries.get(key);
    const entry: SubscriptionEntry = existing ?? {
      subscriptionId: '', target, path, options, key, data: undefined, listeners: new Set(), settled: false,
    };
    entry.listeners.add(callback);
    if (!existing) {
      this.entries.set(key, entry);
      entry.ready = this.connect(entry, key);
      void entry.ready.catch(() => {
        this.teardown(entry, key);
      });
    }
    return () => {
      entry.listeners.delete(callback);
      if (entry.listeners.size === 0) this.teardown(entry, key);
    };
  }

  getSnapshot(target: string, path: string, options: RemoteSubscribeOptions = {}): unknown {
    return this.entries.get(subscriptionKey(target, path, options))?.data;
  }

  async initialized(): Promise<void> {
    await Promise.all([...this.entries.values()].map(entry => entry.ready));
  }

  private async connect(entry: SubscriptionEntry, key: string): Promise<void> {
    await this.rpc
      .request<{ subscriptionId: string; data: unknown }>(METHOD.SUBSCRIBE, {
        target: entry.target,
        path: entry.path,
        ...(entry.options.workerId !== undefined && { workerId: entry.options.workerId }),
        ...(entry.options.limit !== undefined && { limit: entry.options.limit }),
      }, (res) => {
        // Local listeners may have gone away (or a retry happened) while in flight.
        if (!res?.subscriptionId || !('data' in res)) throw new Error('Invalid subscribe response');
        if (this.entries.get(key) !== entry) {
          void this.rpc.request(METHOD.UNSUBSCRIBE, { subscriptionId: res.subscriptionId }).catch(() => {});
          return;
        }
        entry.subscriptionId = res.subscriptionId;
        entry.settled = true;
        this.byId.set(res.subscriptionId, entry);
        // null encodes an unset path.
        if (res.data !== null && res.data !== undefined) {
          entry.data = res.data;
        }
        if (entry.listeners.size === 0) {
          this.teardown(entry, key);
          return;
        }
        if (entry.data !== undefined || entry.options.emitEmpty) {
          const event: StateEvent = { type: 'set', path: entry.path, data: entry.data, prev: undefined };
          for (const listener of entry.listeners) listener(event);
        }
      });
  }

  private teardown(entry: SubscriptionEntry, key: string): void {
    if (this.entries.get(key) !== entry) return;
    this.entries.delete(key);
    if (!entry.settled || !entry.subscriptionId) return;
    this.byId.delete(entry.subscriptionId);
    void this.rpc.request(METHOD.UNSUBSCRIBE, { subscriptionId: entry.subscriptionId }).catch(() => { /* best effort */ });
  }
}

/** One subscription's cache key: the target, the worker id when there is one, and the path. */
function subscriptionKey(target: string, path: string, options: RemoteSubscribeOptions): string {
  return options.workerId === undefined ? `${target}:${path}` : `${target}:${options.workerId}:${path}`;
}

/**
 * Subscribable facade bound to one server-side target (e.g. 'controllerAgent',
 * or 'worker' pinned to one workerId).
 */
export class RemoteSubscribable implements Subscribable {
  constructor(
    private readonly store: RemoteStateStore,
    private readonly target: string,
    private readonly defaultOptions: RemoteSubscribeOptions = {},
  ) {}

  subscribe(
    path: string,
    callback: (event: StateEvent) => void,
    options: RemoteSubscribeOptions = {},
  ): () => void {
    return this.store.subscribe(this.target, path, callback, { ...this.defaultOptions, ...options });
  }

  getSnapshot<T>(path: string): T {
    return this.store.getSnapshot(this.target, path, this.defaultOptions) as T;
  }
}
