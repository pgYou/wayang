import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { join } from 'node:path';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createMockCtx } from '@/__tests__/helpers';
import { SignalQueue, UserInputUuidError } from '@/services/signal/signal-queue';
import { readJsonlLines } from '@/infra/persistence/jsonl-append-only-list';
import type { ControllerSignal, InputSignalPayload } from '@wayang-ai/protocol';

const U1 = '3f2b8c1e-9d4a-4f6b-8a2c-1e3d5b7a9c0f';
const U2 = '3f2b8c1e-9d4a-4f6b-8a2c-1e3d5b7a9c10';
/** The uuid of an input signal's payload (the queue only ever files input signals here). */
const uuidOf = (sig: ControllerSignal): string | undefined => (sig.payload as InputSignalPayload).uuid;

function unread(queue: SignalQueue): ControllerSignal[] {
  return queue.getSnapshot<ControllerSignal[]>('signals').filter((s) => s.status === 'unread');
}

describe('SignalQueue message-UUID dedup and recovery (issue #158)', () => {
  let tempDir: string;
  let sq: SignalQueue;
  let ctx: ReturnType<typeof createMockCtx>;
  beforeEach(async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'wayang-uuid-'));
    ctx = createMockCtx({ sessionDir: tempDir } as never);
    sq = new SignalQueue(ctx);
    await sq.restore();
  });
  afterEach(() => rmSync(tempDir, { recursive: true, force: true }));

  it('first acceptance allocates one signal; same uuid+text reuses it; different text conflicts', () => {
    const first = sq.submitUserInput({ text: 'hello', uuid: U1 });
    expect(first).toEqual({ status: 'accepted', duplicate: false });
    const again = sq.submitUserInput({ text: 'hello', uuid: U1 });
    expect(again).toEqual({ status: 'accepted', duplicate: true });
    expect(unread(sq)).toHaveLength(1);
    expect(unread(sq)[0].payload).toEqual({ text: 'hello', uuid: U1 });

    expect(() => sq.submitUserInput({ text: 'changed', uuid: U1 })).toThrowError(UserInputUuidError);
    try {
      sq.submitUserInput({ text: 'changed', uuid: U1 });
    } catch (err) {
      expect((err as UserInputUuidError).kind).toBe('conflict');
    }
  });

  it('rejects malformed uuids without touching the queue', () => {
    for (const bad of ['', 'u_abc', '3f2b8c1e-9d4a-1f6b-8a2c-1e3d5b7a9c0f', 'not-a-uuid']) {
      try {
        sq.submitUserInput({ text: 'x', uuid: bad });
        throw new Error('expected rejection');
      } catch (err) {
        expect(err).toBeInstanceOf(UserInputUuidError);
        expect((err as UserInputUuidError).kind).toBe('rejected');
      }
    }
    expect(unread(sq)).toHaveLength(0);
  });

  it('a committed row answers `committed` and discards the residual unread with that uuid', () => {
    sq.submitUserInput({ text: 'hello', uuid: U1 });
    sq.markCommitted(U1, 'hello');
    expect(sq.submitUserInput({ text: 'hello', uuid: U1 })).toEqual({ status: 'committed', duplicate: true });
    expect(unread(sq)).toHaveLength(0);
    expect(sq.getSnapshot<ControllerSignal[]>('signals')[0].status).toBe('discarded');
    try {
      sq.submitUserInput({ text: 'other', uuid: U1 });
    } catch (err) {
      expect((err as UserInputUuidError).kind).toBe('conflict');
    }
  });

  it('a failed history append after the residual-suppression snapshot write still answers `committed`', () => {
    sq.submitUserInput({ text: 'hello', uuid: U1 }); // residual unread
    sq.markCommitted(U1, 'hello'); // the row landed, the unread is still there
    vi.spyOn(ctx.persistence.signalHistory, 'append').mockImplementation(() => {
      throw new Error('history down');
    });
    // The snapshot write succeeded: the suppression is durable, so the result is `committed`,
    // not `unknown` (which would make the caller re-check disk for no reason).
    expect(sq.submitUserInput({ text: 'hello', uuid: U1 })).toEqual({ status: 'committed', duplicate: true });
    expect(unread(sq)).toHaveLength(0);
    expect(sq.getSnapshot<ControllerSignal[]>('signals')[0].status).toBe('discarded');
  });

  it('read-but-uncommitted uuid inputs survive trimWindow even with window 0; released once the row lands', () => {
    const zeroCtx = createMockCtx({ sessionDir: tempDir, config: { signalWindowSize: 0 } } as never);
    sq = new SignalQueue(zeroCtx);
    sq.submitUserInput({ text: 'a', uuid: U1 });
    sq.submitUserInput({ text: 'b', uuid: U2 });
    const read = sq.dequeueUnread();
    expect(read.map(uuidOf)).toEqual([U1, U2]);
    const all = sq.getSnapshot<ControllerSignal[]>('signals');
    expect(sq.trimWindow(all)).toHaveLength(2);

    sq.markCommitted(U1, 'a');
    expect(sq.trimWindow(all).map((s) => s.id)).toEqual([all[1].id]);

    // Re-submitting the committed uuid answers `committed` (row 2, never row 3's
    // "pending" reuse) and leaves the released signal out of the window.
    expect(sq.submitUserInput({ text: 'a', uuid: U1 })).toEqual({ status: 'committed', duplicate: true });
    expect(sq.trimWindow(sq.getSnapshot<ControllerSignal[]>('signals')).map((s) => s.id)).toEqual([all[1].id]);
  });

  it('reconcile on restart: committed → discard residual unread; read without row → back to unread in place', async () => {
    sq.submitUserInput({ text: 'a', uuid: U1 });
    sq.submitUserInput({ text: 'b', uuid: U2 });
    sq.dequeueUnread(); // both read, neither appended — crash window
    const snapshotPath = join(tempDir, 'signals.json');
    const before = JSON.parse(readFileSync(snapshotPath, 'utf8')) as { idHighWaterMark: number };
    expect(before.idHighWaterMark).toBe(2);

    const restarted = new SignalQueue(ctx);
    await restarted.restore();
    restarted.reconcileUserUuids(new Map([[U1, 'a']]));
    const after = restarted.getSnapshot<ControllerSignal[]>('signals');
    expect(after.find((s) => uuidOf(s) === U1)?.status).toBe('discarded');
    expect(after.find((s) => uuidOf(s) === U2)?.status).toBe('unread');
    const onDisk = JSON.parse(readFileSync(snapshotPath, 'utf8')) as { signals: ControllerSignal[] };
    expect(onDisk.signals.find((s) => uuidOf(s) === U2)?.status).toBe('unread');
    // History carries the read→unread reversal for diagnosis.
    const history = readJsonlLines<{ signalId: string; status: string }>(join(tempDir, 'signals.jsonl'));
    expect(history.some((h) => h.signalId === 'sig-2' && h.status === 'unread')).toBe(true);
    // Re-submitting the recovered uuid reuses the restored signal (no second allocation).
    expect(restarted.submitUserInput({ text: 'b', uuid: U2 })).toEqual({ status: 'accepted', duplicate: true });
    expect(restarted.getSnapshot<ControllerSignal[]>('signals')).toHaveLength(2);
  });

  it('storage error during first acceptance reports `unknown` and leaves memory rolled back', () => {
    const snapshotPath = join(tempDir, 'signals.json');
    writeFileSync(snapshotPath, '{ not json', 'utf8');
    vi.spyOn(ctx.persistence.signals, 'write').mockImplementation(() => {
      throw new Error('disk full');
    });
    try {
      sq.submitUserInput({ text: 'hello', uuid: U1 });
      throw new Error('expected unknown');
    } catch (err) {
      expect(err).toBeInstanceOf(UserInputUuidError);
      expect((err as UserInputUuidError).kind).toBe('unknown');
    }
    expect(sq.getSnapshot<ControllerSignal[]>('signals')).toHaveLength(0);
    // The corrupt snapshot was never overwritten by a half-published write.
    expect(readFileSync(snapshotPath, 'utf8')).toBe('{ not json');
  });

  it('a UUID that hit a non-user record conflicts outright, live and after restart (§2 row 2)', async () => {
    sq.markCommitted(U1, null); // e.g. an assistant row under this UUID
    for (const text of ['hello', 'other']) {
      try {
        sq.submitUserInput({ text, uuid: U1 });
        throw new Error('expected conflict');
      } catch (err) {
        expect(err).toBeInstanceOf(UserInputUuidError);
        expect((err as UserInputUuidError).kind).toBe('conflict');
      }
    }
    expect(unread(sq)).toHaveLength(0);

    // Restart recovery indexes non-user rows the same way.
    const restarted = new SignalQueue(ctx);
    await restarted.restore();
    restarted.reconcileUserUuids(new Map([[U2, null]]));
    try {
      restarted.submitUserInput({ text: 'hello', uuid: U2 });
      throw new Error('expected conflict');
    } catch (err) {
      expect((err as UserInputUuidError).kind).toBe('conflict');
    }
    expect(unread(restarted)).toHaveLength(0);
  });

  it('a failed residual-suppression write rolls memory back intact and reports `unknown`', () => {
    sq.submitUserInput({ text: 'hello', uuid: U1 }); // residual unread
    sq.markCommitted(U1, 'hello'); // the row landed, the unread is still there
    const before = sq.getSnapshot<ControllerSignal[]>('signals');
    expect(before[0].status).toBe('unread');
    vi.spyOn(ctx.persistence.signals, 'write').mockImplementation(() => {
      throw new Error('disk full');
    });
    try {
      sq.submitUserInput({ text: 'hello', uuid: U1 });
      throw new Error('expected unknown');
    } catch (err) {
      expect(err).toBeInstanceOf(UserInputUuidError);
      expect((err as UserInputUuidError).kind).toBe('unknown');
    }
    // The state layer restored the old array reference — and the objects in it were
    // never mutated in place, so the rollback is real.
    const after = sq.getSnapshot<ControllerSignal[]>('signals');
    expect(after).toBe(before);
    expect(after[0].status).toBe('unread');
    expect(unread(sq)).toHaveLength(1);
  });

  it('a failed history append after the snapshot write still publishes and wakes the controller (§2)', async () => {
    vi.spyOn(ctx.persistence.signalHistory, 'append').mockImplementation(() => {
      throw new Error('history down');
    });
    const enqueued = vi.fn();
    ctx.hooks.on('signal:enqueued', enqueued);
    const waiting = sq.waitForSignal(); // parked: nothing unread yet
    expect(sq.submitUserInput({ text: 'hello', uuid: U1 })).toEqual({ status: 'accepted', duplicate: false });
    expect(unread(sq)).toHaveLength(1);
    await waiting; // resolves only if the enqueue woke the loop
    expect(enqueued).toHaveBeenCalledTimes(1);
  });
});
