/**
 * 桌面本地待发表（issue #158 §2.1 / §3）：按下发送的同一帧写入，正文立即上屏；
 * 之后按消息 UUID 与服务端的排队信号、正式记录对账。只存在于 Renderer 内存。
 *
 * - `queued`：点击时已知 Controller 在生成或压缩 → 第一帧就进待处理分区。
 * - `state`：`sending`（等待 RPC 结果）→ `accepted`（服务端已接收）| `failed`。
 * - `scope`：条目所属的视图/会话身份。懒新会话期用本地视图 id（`local:<n>`，此时 server
 *   还在旧会话上，status.sessionId 不可信），会话创建后改绑 `session:<id>`；ChatArea 只按
 *   当前身份取条目——切会话后上一场的待发行不会渲染到新会话的时间线，切回去还在。
 * - 正式记录接管后 `remove`；`committed` 集合记住已转正的 UUID，防止旧快照复活灰行。
 */
export type PendingInputState = 'sending' | 'accepted' | 'failed';

export interface PendingInput {
  uuid: string;
  text: string;
  createdAt: number;
  queued: boolean;
  state: PendingInputState;
  /** View/session identity this entry belongs to — see the module doc. */
  scope: string;
  /** For `failed`: why, in the user's terms. */
  error?: string;
  /** `unknown` failures keep the text copyable and allow a same-UUID retry. */
  retryable: boolean;
}

const listeners = new Set<() => void>();
let items: PendingInput[] = [];
/** Current lazy-new-session local view token; `null` = identity is the server session. */
let localView: string | null = null;
/** `local:<n>` per lazy view, so an abandoned view's entries never resurface. */
let localViewSeq = 0;
const committed = new Set<string>();
/** Per-scope snapshots; dropped on every mutation so `forScope` stays referentially stable between changes. */
const scopeSnapshots = new Map<string, readonly PendingInput[]>();
/** An empty scope reads as this one reference, so a session switch between two empty scopes changes nothing downstream. */
const EMPTY: readonly PendingInput[] = [];

function emit(): void {
  scopeSnapshots.clear();
  for (const fn of listeners) fn();
}

export const pendingOutbox = {
  subscribe(fn: () => void): () => void {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
  /** Entries of one scope (normally the current one, see `scopeFor`). Stable until the outbox changes. */
  forScope(scope: string): readonly PendingInput[] {
    let snapshot = scopeSnapshots.get(scope);
    if (snapshot === undefined) {
      const found = items.filter((p) => p.scope === scope);
      snapshot = found.length === 0 ? EMPTY : found;
      scopeSnapshots.set(scope, snapshot);
    }
    return snapshot;
  },
  /** Every entry regardless of scope (tests / diagnostics). */
  all(): readonly PendingInput[] {
    return items;
  },
  /** The scope a new entry gets, and the one ChatArea filters by, for the session the store reports. */
  scopeFor(sessionId: string | undefined): string {
    return localView ?? `session:${sessionId ?? 'none'}`;
  },
  /**
   * 懒新会话的本地视图开始（beginNewSession）：之后的 add 归一个新的本地视图 id。
   * server 未动、status.sessionId 还是旧会话的，不能拿它当身份。
   */
  beginLocalView(): void {
    localView = `local:${++localViewSeq}`;
    emit();
  },
  /** 懒新会话落成真实会话：本地视图期的条目改绑会话 id。不在本地视图期则无事。 */
  bindLocalView(sessionId: string): void {
    if (localView === null) return;
    const from = localView;
    const to = `session:${sessionId}`;
    localView = null;
    items = items.map((p) => (p.scope === from ? { ...p, scope: to } : p));
    emit();
  },
  /** 放弃本地视图（切到历史会话等）：它的条目没有可落的会话，一并丢弃。 */
  abandonLocalView(): void {
    if (localView === null) return;
    const from = localView;
    localView = null;
    items = items.filter((p) => p.scope !== from);
    emit();
  },
  isCommitted(uuid: string): boolean {
    return committed.has(uuid);
  },
  /** UUIDs whose formal row already took over; the reconcile skips them even under an old unread snapshot. */
  committedUuids(): ReadonlySet<string> {
    return committed;
  },
  add(input: { uuid: string; text: string; queued: boolean; scope: string }): void {
    items = [...items.filter((p) => p.uuid !== input.uuid), { ...input, createdAt: Date.now(), state: 'sending', retryable: true }];
    committed.delete(input.uuid);
    emit();
  },
  markAccepted(uuid: string): void {
    if (!items.some((p) => p.uuid === uuid && p.state !== 'accepted')) return;
    items = items.map((p) => (p.uuid === uuid ? { ...p, state: 'accepted' as const } : p));
    emit();
  },
  markFailed(uuid: string, error: string, retryable: boolean): void {
    if (!items.some((p) => p.uuid === uuid)) return;
    items = items.map((p) => (p.uuid === uuid ? { ...p, state: 'failed' as const, error, retryable } : p));
    emit();
  },
  /** The formal user row landed: the local item is done. */
  remove(uuid: string): void {
    committed.add(uuid);
    if (!items.some((p) => p.uuid === uuid)) return;
    items = items.filter((p) => p.uuid !== uuid);
    emit();
  },
  clear(): void {
    items = [];
    localView = null;
    committed.clear();
    emit();
  },
};

/** Markdown-ish length cap for the inline failure hint; the full text stays on the row. */
export function describeSendFailure(result: { ok: false; reason: string; message: string }): { error: string; retryable: boolean } {
  switch (result.reason) {
    case 'rejected':
      return { error: '发送被拒绝', retryable: false };
    case 'conflict':
      return { error: 'UUID 冲突：这条消息已以不同内容提交', retryable: false };
    default:
      return { error: '发送结果未知', retryable: true };
  }
}

import { useCallback, useSyncExternalStore } from 'react';

/** Reactive read of one scope's entries (`pendingOutbox.scopeFor(sessionId)` in practice). */
export function usePendingOutbox(scope: string): readonly PendingInput[] {
  const getSnapshot = useCallback(() => pendingOutbox.forScope(scope), [scope]);
  return useSyncExternalStore(pendingOutbox.subscribe, getSnapshot, getSnapshot);
}
