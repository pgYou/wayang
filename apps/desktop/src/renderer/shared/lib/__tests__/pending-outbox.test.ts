// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { pendingOutbox, describeSendFailure } from '../pending-outbox';

const U = '3f2b8c1e-9d4a-4f6b-8a2c-1e3d5b7a9c0f';
const U2 = '3f2b8c1e-9d4a-4f6b-8a2c-1e3d5b7a9c10';
const U3 = '3f2b8c1e-9d4a-4f6b-8a2c-1e3d5b7a9c11';
const S_A = 'session:s-a';
const S_B = 'session:s-b';
const KEY = 'wayang.pendingOutbox.v1';
const stored = (): unknown[] | null => (localStorage.getItem(KEY) === null ? null : (JSON.parse(localStorage.getItem(KEY)!) as unknown[]));

describe('pendingOutbox (issue #158)', () => {
  beforeEach(() => {
    pendingOutbox.clear();
    pendingOutbox.flush();
  });

  it('adds synchronously in sending state and notifies once per change', () => {
    let n = 0;
    const unsub = pendingOutbox.subscribe(() => { n += 1; });
    pendingOutbox.add({ uuid: U, text: 'hi', queued: false, scope: S_A });
    expect(pendingOutbox.forScope(S_A)).toMatchObject([{ uuid: U, text: 'hi', state: 'sending', queued: false }]);
    pendingOutbox.markAccepted(U);
    expect(pendingOutbox.forScope(S_A)[0].state).toBe('accepted');
    // No-op updates do not notify.
    const before = n;
    pendingOutbox.markAccepted(U);
    pendingOutbox.markFailed('other', 'x', true);
    expect(n).toBe(before);
    unsub();
  });

  it('removing a landed UUID remembers it as committed so an old snapshot cannot revive it', () => {
    pendingOutbox.add({ uuid: U, text: 'hi', queued: true, scope: S_A });
    pendingOutbox.remove(U);
    expect(pendingOutbox.forScope(S_A)).toHaveLength(0);
    expect(pendingOutbox.isCommitted(U)).toBe(true);
    expect([...pendingOutbox.committedUuids()]).toEqual([U]);
    // A fresh deliberate send under the same UUID is a new attempt.
    pendingOutbox.add({ uuid: U, text: 'again', queued: false, scope: S_A });
    expect(pendingOutbox.isCommitted(U)).toBe(false);
    expect(pendingOutbox.committedUuids().size).toBe(0);
  });

  it('entries belong to a session scope: another session does not see them, coming back does', () => {
    pendingOutbox.add({ uuid: U, text: 'hi', queued: false, scope: S_A });
    expect(pendingOutbox.forScope(S_B)).toHaveLength(0);
    expect(pendingOutbox.forScope(S_A)).toMatchObject([{ uuid: U }]);
    // The RPC result arrives by uuid even after the view moved on.
    pendingOutbox.markAccepted(U);
    expect(pendingOutbox.forScope(S_A)[0].state).toBe('accepted');
    // forScope keeps one reference until the outbox changes (useSyncExternalStore).
    const snap = pendingOutbox.forScope(S_A);
    expect(pendingOutbox.forScope(S_A)).toBe(snap);
    pendingOutbox.markFailed(U, 'boom', false);
    expect(pendingOutbox.forScope(S_A)).not.toBe(snap);
    expect(pendingOutbox.forScope(S_B)).toHaveLength(0);
  });

  it('lazy new session: a local view token until the session exists, then bound to its id', () => {
    expect(pendingOutbox.scopeFor('s-a')).toBe(S_A);
    pendingOutbox.beginLocalView();
    // status.sessionId still reports the old server session — it must not be the identity.
    const local = pendingOutbox.scopeFor('s-a');
    expect(local).toMatch(/^local:\d+$/);
    pendingOutbox.add({ uuid: U, text: 'hi', queued: false, scope: local });
    expect(pendingOutbox.forScope(local)).toHaveLength(1);
    expect(pendingOutbox.forScope(S_A)).toHaveLength(0);

    pendingOutbox.bindLocalView('s-b');
    expect(pendingOutbox.scopeFor('s-b')).toBe(S_B);
    expect(pendingOutbox.forScope(local)).toHaveLength(0);
    expect(pendingOutbox.forScope(S_B)).toMatchObject([{ uuid: U }]);
    // Binding outside a local view is a no-op.
    pendingOutbox.bindLocalView('s-c');
    expect(pendingOutbox.scopeFor('s-b')).toBe(S_B);
  });

  it('abandoning a local view drops its entries; a later lazy view gets a fresh token', () => {
    pendingOutbox.add({ uuid: U, text: 'kept', queued: false, scope: S_A });
    pendingOutbox.beginLocalView();
    const first = pendingOutbox.scopeFor('s-a');
    pendingOutbox.add({ uuid: U2, text: 'dropped', queued: true, scope: first });
    pendingOutbox.abandonLocalView();
    expect(pendingOutbox.scopeFor('s-a')).toBe(S_A);
    expect(pendingOutbox.forScope(first)).toHaveLength(0);
    expect(pendingOutbox.all().map((p) => p.uuid)).toEqual([U]);

    pendingOutbox.beginLocalView();
    expect(pendingOutbox.scopeFor('s-a')).not.toBe(first);
    pendingOutbox.abandonLocalView();
    // Nothing to abandon: the real session's entries stay.
    pendingOutbox.abandonLocalView();
    expect(pendingOutbox.forScope(S_A)).toHaveLength(1);
  });

  it('maps refusals to user-facing hints; only unknown is retryable', () => {
    expect(describeSendFailure({ ok: false, reason: 'rejected', message: 'x' })).toEqual({ error: '发送被拒绝', retryable: false });
    expect(describeSendFailure({ ok: false, reason: 'conflict', message: 'x' }).retryable).toBe(false);
    expect(describeSendFailure({ ok: false, reason: 'unknown', message: 'timeout' })).toEqual({ error: '发送结果未知', retryable: true });
  });

  /**
   * 审查追加（维护者定案）：localStorage 落盘——写入防抖 200ms + 退出 flush；启动 hydrate 把上次
   * 没发完的条目一律回到 failed（含本地视图期的），正文由调用方回填 composer。
   */
  it('persists with a trailing debounce: changes in the window write once, pagehide writes at once', () => {
    vi.useFakeTimers();
    const setItem = vi.spyOn(localStorage, 'setItem');
    pendingOutbox.add({ uuid: U, text: 'hi', queued: false, scope: S_A });
    pendingOutbox.markAccepted(U);
    pendingOutbox.markFailed(U, 'boom', false);
    expect(setItem).not.toHaveBeenCalled();
    vi.advanceTimersByTime(200);
    expect(setItem).toHaveBeenCalledTimes(1);
    expect(stored()).toMatchObject([{ uuid: U, text: 'hi', state: 'failed', error: 'boom', retryable: false }]);
    // A change right before exit: pagehide flushes it synchronously, not 200ms later.
    pendingOutbox.add({ uuid: U2, text: 'bye', queued: true, scope: S_B });
    expect(setItem).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new Event('pagehide'));
    expect(setItem).toHaveBeenCalledTimes(2);
    expect(stored()).toHaveLength(2);
    // Nothing pending: beforeunload writes nothing.
    window.dispatchEvent(new Event('beforeunload'));
    expect(setItem).toHaveBeenCalledTimes(2);
    // Going empty removes the key.
    pendingOutbox.discard(U);
    pendingOutbox.discard(U2);
    pendingOutbox.flush();
    expect(localStorage.getItem(KEY)).toBeNull();
    setItem.mockRestore();
    vi.useRealTimers();
  });

  it('a discarded entry leaves the outbox without being committed', () => {
    pendingOutbox.add({ uuid: U, text: 'hi', queued: false, scope: S_A });
    pendingOutbox.markFailed(U, 'boom', false);
    pendingOutbox.discard(U);
    expect(pendingOutbox.all()).toEqual([]);
    expect(pendingOutbox.isCommitted(U)).toBe(false);
    // Not there: no-op.
    pendingOutbox.discard(U);
  });

  it('after a restart the unfinished list comes back as failed with the restart error; accepted ones stay dropped; gone from disk', async () => {
    pendingOutbox.add({ uuid: U, text: 'hi', queued: false, scope: S_A });
    pendingOutbox.markAccepted(U); // durable on the server: a refill would make the user resend it
    pendingOutbox.add({ uuid: U2, text: 'lazy view', queued: true, scope: 'local:1' });
    pendingOutbox.add({ uuid: U3, text: 'outcome unknown', queued: false, scope: S_B }); // still `sending`
    pendingOutbox.flush();
    // A new process: a fresh module (empty memory), the same localStorage.
    vi.resetModules();
    const { pendingOutbox: fresh } = await import('../pending-outbox');
    expect(fresh.all()).toEqual([]);
    expect(fresh.hydrate()).toMatchObject([
      { uuid: U2, text: 'lazy view', queued: true, scope: 'local:1', state: 'failed', error: '应用重启，发送中断', retryable: true },
      { uuid: U3, text: 'outcome unknown', queued: false, scope: S_B, state: 'failed', error: '应用重启，发送中断', retryable: true },
    ]);
    // Read once, invalidated on disk: a second hydrate (StrictMode) restores nothing.
    expect(localStorage.getItem(KEY)).toBeNull();
    expect(fresh.hydrate()).toEqual([]);
  });

  it('hydrate drops malformed entries and tolerates a broken payload', () => {
    localStorage.setItem(KEY, JSON.stringify([{ uuid: U, text: 'ok', createdAt: 1, queued: false, scope: S_A }, { uuid: 1 }, 'junk']));
    expect(pendingOutbox.hydrate()).toMatchObject([{ uuid: U, text: 'ok' }]);
    expect(localStorage.getItem(KEY)).toBeNull();
    localStorage.setItem(KEY, '{not json');
    expect(pendingOutbox.hydrate()).toEqual([]);
    localStorage.setItem(KEY, JSON.stringify({ not: 'an array' }));
    expect(pendingOutbox.hydrate()).toEqual([]);
  });
});
