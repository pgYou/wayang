/**
 * 桌面本地待发表（issue #158 §2.1 / §3）：按下发送的同一帧写入，正文立即上屏；
 * 之后按消息 UUID 与服务端的排队信号、正式记录对账。只存在于 Renderer 内存。
 *
 * - `queued`：点击时已知 Controller 在生成或压缩 → 第一帧就进待处理分区。
 * - `state`：`sending`（等待 RPC 结果）→ `accepted`（服务端已接收）| `failed`。
 * - 正式记录接管后 `remove`；`committed` 集合记住已转正的 UUID，防止旧快照复活灰行。
 */
export type PendingInputState = 'sending' | 'accepted' | 'failed';

export interface PendingInput {
  uuid: string;
  text: string;
  createdAt: number;
  queued: boolean;
  state: PendingInputState;
  /** For `failed`: why, in the user's terms. */
  error?: string;
  /** `unknown` failures keep the text copyable and allow a same-UUID retry. */
  retryable: boolean;
}

const listeners = new Set<() => void>();
let items: PendingInput[] = [];
const committed = new Set<string>();

function emit(): void {
  for (const fn of listeners) fn();
}

export const pendingOutbox = {
  subscribe(fn: () => void): () => void {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
  getSnapshot(): readonly PendingInput[] {
    return items;
  },
  isCommitted(uuid: string): boolean {
    return committed.has(uuid);
  },
  add(input: { uuid: string; text: string; queued: boolean }): void {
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

import { useSyncExternalStore } from 'react';

/** Reactive read of the outbox for React components. */
export function usePendingOutbox(): readonly PendingInput[] {
  return useSyncExternalStore(pendingOutbox.subscribe, pendingOutbox.getSnapshot, pendingOutbox.getSnapshot);
}
