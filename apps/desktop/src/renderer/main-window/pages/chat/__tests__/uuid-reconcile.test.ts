import { describe, it, expect } from 'vitest';
import type { ControllerSignal, UserEntry } from '@wayang-ai/protocol';
import { reconcileByUuid } from '../uuid-reconcile';
import type { PendingInput } from '@/renderer/shared/lib/pending-outbox';

const U1 = '3f2b8c1e-9d4a-4f6b-8a2c-1e3d5b7a9c0f';
const U2 = '3f2b8c1e-9d4a-4f6b-8a2c-1e3d5b7a9c10';
const sig = (id: string, uuid?: string, text = 'hello'): ControllerSignal =>
  ({ id, status: 'unread', source: 'user', type: 'input', timestamp: 1, payload: uuid ? { text, uuid } : { text } }) as ControllerSignal;
const user = (uuid: string): UserEntry =>
  ({ type: 'user', uuid, parentUuid: null, sessionId: 's', timestamp: 't', message: { role: 'user', content: 'hello' } } as UserEntry);
const base = { entries: [], unreadSignals: [], pending: [] as PendingInput[], committed: new Set<string>() };
const local = (o: Omit<PendingInput, 'createdAt' | 'retryable'> & Partial<Pick<PendingInput, 'createdAt' | 'retryable'>>): PendingInput =>
  ({ createdAt: 5, retryable: true, ...o } as PendingInput);

describe('reconcileByUuid (issue #158)', () => {
  it('idle click: local row at the tail; no pending row', () => {
    const r = reconcileByUuid({ ...base, pending: [local({ uuid: U1, text: 'hi', queued: false, state: 'sending' })] });
    expect(r.pendingItems).toHaveLength(0);
    expect(r.tailItems).toMatchObject([{ id: U1, role: 'user', content: 'hi', state: 'sending' }]);
  });

  it('busy click: local row goes to the pending partition; a real signal with the same uuid takes over that one row', () => {
    const pending = [local({ uuid: U1, text: 'hi', queued: true, state: 'accepted' })];
    expect(reconcileByUuid({ ...base, pending }).pendingItems).toMatchObject([{ id: U1, content: 'hi' }]);
    const r = reconcileByUuid({ ...base, pending, unreadSignals: [sig('sig-1', U1, 'hi')] });
    expect(r.pendingItems).toMatchObject([{ id: U1, content: 'hi' }]);
    expect(r.tailItems).toHaveLength(0);
  });

  it('idle click whose signal stays unread moves the row into the pending partition under the same key', () => {
    const r = reconcileByUuid({
      ...base,
      pending: [local({ uuid: U1, text: 'hi', queued: false, state: 'accepted' })],
      unreadSignals: [sig('sig-7', U1)],
    });
    expect(r.tailItems).toHaveLength(0);
    expect(r.pendingItems).toMatchObject([{ id: U1 }]);
  });

  it('formal row (also from an earlier page) wins: local and signal rows are suppressed', () => {
    const pending = [local({ uuid: U1, text: 'hi', queued: true, state: 'accepted' })];
    const r = reconcileByUuid({ ...base, pending, unreadSignals: [sig('sig-1', U1)], entries: [user(U1)] });
    expect(r.pendingItems).toHaveLength(0);
    expect(r.tailItems).toHaveLength(0);
    const outside = reconcileByUuid({ ...base, pending: [local({ ...pending[0], uuid: U2 })], committed: new Set([U2]) });
    expect(outside.pendingItems.concat(outside.tailItems)).toHaveLength(0);
  });

  it('legacy signals without uuid keep the old path; two sends of the same text are two rows', () => {
    const r = reconcileByUuid({
      ...base,
      unreadSignals: [sig('sig-1')],
      pending: [
        local({ uuid: U1, text: 'same', createdAt: 1, queued: false, state: 'sending' }),
        local({ uuid: U2, text: 'same', createdAt: 2, queued: false, state: 'failed', error: 'boom', retryable: false }),
      ],
    });
    expect(r.pendingItems.map((i) => i.id)).toEqual(['sig-1']);
    expect(r.tailItems.map((i) => [i.id, i.state])).toEqual([[U1, 'sending'], [U2, 'failed']]);
  });
});
