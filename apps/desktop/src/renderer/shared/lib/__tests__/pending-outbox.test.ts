import { describe, it, expect, beforeEach } from 'vitest';
import { pendingOutbox, describeSendFailure } from '../pending-outbox';

const U = '3f2b8c1e-9d4a-4f6b-8a2c-1e3d5b7a9c0f';

describe('pendingOutbox (issue #158)', () => {
  beforeEach(() => pendingOutbox.clear());

  it('adds synchronously in sending state and notifies once per change', () => {
    let n = 0;
    const unsub = pendingOutbox.subscribe(() => { n += 1; });
    pendingOutbox.add({ uuid: U, text: 'hi', queued: false });
    expect(pendingOutbox.getSnapshot()).toMatchObject([{ uuid: U, text: 'hi', state: 'sending', queued: false }]);
    pendingOutbox.markAccepted(U);
    expect(pendingOutbox.getSnapshot()[0].state).toBe('accepted');
    // No-op updates do not notify.
    const before = n;
    pendingOutbox.markAccepted(U);
    pendingOutbox.markFailed('other', 'x', true);
    expect(n).toBe(before);
    unsub();
  });

  it('removing a landed UUID remembers it as committed so an old snapshot cannot revive it', () => {
    pendingOutbox.add({ uuid: U, text: 'hi', queued: true });
    pendingOutbox.remove(U);
    expect(pendingOutbox.getSnapshot()).toHaveLength(0);
    expect(pendingOutbox.isCommitted(U)).toBe(true);
    // A fresh deliberate send under the same UUID is a new attempt.
    pendingOutbox.add({ uuid: U, text: 'again', queued: false });
    expect(pendingOutbox.isCommitted(U)).toBe(false);
  });

  it('maps refusals to user-facing hints; only unknown is retryable', () => {
    expect(describeSendFailure({ ok: false, reason: 'rejected', message: 'x' })).toEqual({ error: '发送被拒绝', retryable: false });
    expect(describeSendFailure({ ok: false, reason: 'conflict', message: 'x' }).retryable).toBe(false);
    expect(describeSendFailure({ ok: false, reason: 'unknown', message: 'timeout' })).toEqual({ error: '发送结果未知', retryable: true });
  });
});
