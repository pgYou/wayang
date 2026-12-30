import type { ControllerSignal, InputSignalPayload, NewSignalInput, SignalStatus, SignalSource, SignalType } from '@wayang-ai/protocol';
import { isMessageUuid } from '@wayang-ai/protocol';
import type { Logger } from '../../infra/logger';
import { SignalState, DEFAULT_SIGNAL_WINDOW_SIZE } from './signal-state';
import type { SystemContext } from '../../infra/system-context';
import type { Subscribable } from '@wayang-ai/protocol/types/subscribable';
import type { StateEvent } from '../../infra/state/base-state';

/** Outcome of a UUID-bearing `submit_input` after dedup (issue #158 §2). */
export interface UserInputAcceptance {
  /** `accepted` = unread signal is durably queued; `committed` = a formal user row already exists. */
  status: 'accepted' | 'committed';
  /** True when this call reused an existing signal / record instead of allocating one. */
  duplicate: boolean;
}

/** Why a UUID-bearing submit was refused. `unknown` = storage error, result not determined. */
export type UserInputRefusal = 'rejected' | 'conflict' | 'unknown';

export class UserInputUuidError extends Error {
  constructor(readonly kind: UserInputRefusal, message: string) {
    super(message);
    this.name = 'UserInputUuidError';
  }
}

/** Query filter for signals */
export interface SignalQueryFilter {
  /** Filter by signal status */
  status?: SignalStatus;
  /** Filter by signal source */
  source?: SignalSource;
  /** Filter by signal type */
  type?: SignalType;
}

export class SignalQueue implements Subscribable {
  private resolveWait: (() => void) | null = null;

  private counter: number;
  private readonly state: SignalState;
  private readonly logger: Logger;
  private readonly ctx: SystemContext;
  /** Max processed (read + discarded) signals retained in the hot window. */
  private readonly windowSize: number;
  /**
   * Issue #158 §4.1: user-input signals carrying a message UUID whose formal
   * row is not confirmed on disk yet. `trimWindow` never drops them, whatever
   * the window size, so a crash between "write read" and "append user row"
   * still leaves the original input on disk.
   */
  private readonly protectedIds = new Set<string>();
  /**
   * uuid → text of formal records known to be on disk (index built at restore, extended on
   * append). `null` marks a non-user record: a UUID that hit another entry type conflicts
   * outright (issue #158 §2 row 2) — only user rows get the text comparison.
   */
  private readonly committedUuids = new Map<string, string | null>();

  constructor(ctx: SystemContext) {
    this.ctx = ctx;
    this.state = new SignalState(ctx);
    this.logger = ctx.logger;
    this.windowSize = ctx.config?.signalWindowSize ?? DEFAULT_SIGNAL_WINDOW_SIZE;

    // Continue id allocation from the snapshot's high-water mark. Falling back
    // to the window maximum would let ids be reused after trimming.
    const mark = this.state.getIdHighWaterMark();
    this.counter = Math.max(mark, this.maxIdInWindow());
  }

  // --- Issue #158: message-UUID dedup and recovery ---

  /**
   * Submit a user input that carries a message UUID. Synchronous, so the check
   * and the placeholder complete in one call stack (the single-session write
   * lock of §2). Order of checks follows the five-row table of §2.
   */
  submitUserInput(input: { text: string; uuid: string }, beforeAccept?: () => void): UserInputAcceptance {
    const { text, uuid } = input;
    if (!isMessageUuid(uuid)) {
      throw new UserInputUuidError('rejected', `submit_input: malformed message UUID`);
    }

    // Row 2: a formal record already exists for this UUID in this session.
    const committedText = this.committedUuids.get(uuid);
    if (committedText !== undefined) {
      // Another entry type under this UUID, or a user row with different text.
      if (committedText === null || committedText !== text) {
        throw new UserInputUuidError('conflict', `submit_input: UUID ${uuid} already committed with different text`);
      }
      try {
        this.suppressResidualUnread(uuid);
      } catch (err) {
        // Same as row 5: the residual-unread snapshot write failed and memory was
        // rolled back — the caller must check before relying on this UUID again.
        // (A history-log failure after a successful write is only warned about,
        // inside suppressResidualUnread.)
        throw new UserInputUuidError('unknown', `submit_input: storage error while discarding residual signals for UUID ${uuid}: ${(err as Error).message}`);
      }
      return { status: 'committed', duplicate: true };
    }

    // Row 3: a pending (unread or read-but-uncommitted) input with this UUID.
    const pending = this.uuidInputSignals(uuid);
    if (pending.length > 0) {
      const first = pending[0].payload as InputSignalPayload;
      if (first.text !== text) {
        throw new UserInputUuidError('conflict', `submit_input: UUID ${uuid} already queued with different text`);
      }
      return { status: 'accepted', duplicate: true };
    }

    beforeAccept?.();
    // Row 4: first acceptance — allocate a signal id, persist unread + high-water
    // mark atomically (the snapshot write covers both), then publish.
    try {
      this.enqueue({ source: 'user', type: 'input', payload: { text, uuid } });
    } catch (err) {
      // Row 5: storage error. Memory was rolled back by the state layer; the
      // caller must check disk before re-enqueuing under this UUID.
      throw new UserInputUuidError('unknown', `submit_input: storage error while persisting UUID ${uuid}: ${(err as Error).message}`);
    }
    return { status: 'accepted', duplicate: false };
  }

  /**
   * Record a formal row on disk: releases the UUID's signals from protection. `null` = a non-user
   * record. Called by the controller turn loop straight after the append (not via a hook: core flow).
   */
  markCommitted(uuid: string, text: string | null): void {
    this.committedUuids.set(uuid, text);
    // Protection release covers discarded signals too: reconcile protects every
    // signal of an uncommitted UUID, whatever its status.
    for (const sig of this.signalsOfUuid(uuid)) this.protectedIds.delete(sig.id);
  }

  /**
   * Restart recovery (issue #158 §4 table), run under the session lock after
   * both the signal snapshot and the conversation are loaded. `committed` is
   * the uuid → text index of formal records (`null` for non-user rows). Per UUID:
   *   - committed → the record wins: any residual unread with that UUID is
   *     discarded (never consumed twice);
   *   - not committed, signal `read` → interrupted between "write read" and
   *     "append row": restore it in place as unread, same id/uuid/text/order;
   *   - either way the signal stays protected until the row lands.
   * Writes one corrected snapshot if anything changed.
   */
  reconcileUserUuids(committed: ReadonlyMap<string, string | null>): void {
    let changed = false;
    for (const [uuid, text] of committed) this.committedUuids.set(uuid, text);
    for (const sig of this.state.get<ControllerSignal[]>('signals') ?? []) {
      const uuid = uuidOfInput(sig);
      if (uuid === undefined) continue;
      const text = committed.get(uuid);
      if (text !== undefined) {
        if (sig.status !== 'discarded') {
          const from = sig.status;
          sig.status = 'discarded';
          this.state.recordTransition(sig.id, from, 'discarded');
          changed = true;
        }
        this.protectedIds.delete(sig.id);
        continue;
      }
      this.protectedIds.add(sig.id);
      if (sig.status === 'read') {
        sig.status = 'unread';
        this.state.recordTransition(sig.id, 'read', 'unread');
        changed = true;
      }
    }
    if (changed) this.state.commit();
  }

  /** Unread and read-but-uncommitted user input signals carrying `uuid`; a `discarded` one has been superseded by the row. */
  private uuidInputSignals(uuid: string): ControllerSignal[] {
    return this.signalsOfUuid(uuid).filter(sig => sig.status !== 'discarded');
  }

  /** Every user input signal carrying `uuid`, whatever its status. */
  private signalsOfUuid(uuid: string): ControllerSignal[] {
    return (this.state.get<ControllerSignal[]>('signals') ?? [])
      .filter(sig => sig.source === 'user' && sig.type === 'input' && uuidOfInput(sig) === uuid);
  }

  /**
   * A committed row takes over: residual unread for `uuid` goes to `discarded` in one
   * snapshot write. New array with new objects — the state layer's rollback restores the
   * *old array reference*, so mutating status in place would defeat it on a failed write.
   * Only the snapshot write can throw: once it landed the suppression is durable, and a
   * history-log failure after it is diagnostic only — warned, like `enqueue` does, never
   * reported back as `unknown`.
   */
  private suppressResidualUnread(uuid: string): void {
    const residual = new Set(this.uuidInputSignals(uuid).filter(sig => sig.status === 'unread').map(sig => sig.id));
    if (residual.size === 0) return;
    const all = this.state.get<ControllerSignal[]>('signals') ?? [];
    this.state.set('signals', all.map(sig => (residual.has(sig.id) ? { ...sig, status: 'discarded' as const } : sig)));
    try {
      for (const id of residual) this.state.recordTransition(id, 'unread', 'discarded');
    } catch (err) {
      this.logger.warn({ uuid, error: (err as Error).message }, 'Signal history append failed after residual-suppression snapshot write');
    }
  }

  // --- Subscribable ---

  subscribe(path: string, callback: (event: StateEvent) => void): () => void {
    return this.state.on(path, callback);
  }

  getSnapshot<T>(path: string): T {
    return this.state.get(path);
  }

  enqueue(sig: NewSignalInput): void {
    const prevCounter = this.counter;
    const id = `sig-${++this.counter}`;
    this.state.setIdHighWaterMark(this.counter);

    let full: ControllerSignal;
    try {
      full = this.persistEnqueue(sig, id);
    } catch (err) {
      // Nothing reached disk: hand back the id so a retry under the same
      // uuid starts from the pre-write state (issue #158 §2).
      this.counter = prevCounter;
      this.state.setIdHighWaterMark(prevCounter);
      throw err;
    }
    if (full.source === 'user' && full.type === 'input' && uuidOfInput(full) !== undefined) {
      this.protectedIds.add(full.id);
    }
    // From here the input is accepted. The history log is diagnostic: a
    // failure there must not turn a durable signal into "unknown" — wake
    // the controller regardless (issue #158 §2).
    try {
      this.state.recordEnqueued(full);
    } catch (err) {
      this.logger.warn({ sigId: full.id, error: (err as Error).message }, 'Signal history append failed after snapshot write');
    }
    this.logger.debug({ sigId: full.id, type: full.type }, 'Signal enqueued');

    // Wake up waiting controller loop
    if (this.resolveWait) {
      this.resolveWait();
      this.resolveWait = null;
    }

    // Notify lifecycle hooks
    this.ctx.hooks.emit('signal:enqueued', { signal: full });
  }

  /** Snapshot-side of enqueue: progress merge + append. Throws before anything is published. */
  private persistEnqueue(sig: NewSignalInput, id: string): ControllerSignal {
    const full = {
      ...sig,
      id,
      status: 'unread' as const,
      timestamp: Date.now(),
    } as ControllerSignal;

    // Progress merge: same worker's old progress → discarded
    if (sig.source === 'worker' && sig.type === 'progress') {
      const { workerId } = sig.payload;
      if (workerId) {
        const allSigs = this.state.get<ControllerSignal[]>('signals');
        const discarded: ControllerSignal[] = [];
        for (const old of allSigs) {
          if (
            old.status === 'unread'
            && old.source === 'worker'
            && old.type === 'progress'
            && old.payload.workerId === workerId
          ) {
            old.status = 'discarded';
            discarded.push(old);
          }
        }
        if (discarded.length > 0) {
          this.state.set('signals', [...allSigs]);
          for (const old of discarded) {
            this.state.recordTransition(old.id, 'unread', 'discarded');
          }
        }
      }
    }

    this.state.append('signals', full);
    return full;
  }

  dequeueUnread(): ControllerSignal[] {
    const all = this.state.get<ControllerSignal[]>('signals');
    const unread = all.filter(s => s.status === 'unread');
    this.logger.debug({ total: all.length, unreadCount: unread.length, unreadIds: unread.map(s => s.id), allStatuses: all.map(s => `${s.id}=${s.status}`) }, 'dequeueUnread');

    if (unread.length === 0) return unread;

    for (const sig of unread) {
      sig.status = 'read';
    }

    // Trim and status change land in ONE snapshot write.
    this.state.set('signals', this.trimWindow(all));
    for (const sig of unread) {
      this.state.recordTransition(sig.id, 'unread', 'read');
    }

    return unread;
  }

  waitForSignal(): Promise<void> {
    const unread = this.state.get<ControllerSignal[]>('signals').filter(s => s.status === 'unread');
    if (unread.length > 0) return Promise.resolve();
    return new Promise<void>((resolve) => {
      this.resolveWait = () => {
        this.logger.debug('waitForSignal resolved');
        resolve();
      };
    });
  }

  async restore(): Promise<void> {
    await this.state.restore();
    // Re-initialize counter from the restored high-water mark
    const mark = this.state.getIdHighWaterMark();
    this.counter = Math.max(mark, this.maxIdInWindow());
  }

  /** Get all unread signals without modifying state. Used by UI to display pending signals. */
  getUnreadSignals(): ControllerSignal[] {
    return this.state.get<ControllerSignal[]>('signals').filter(s => s.status === 'unread');
  }

  /**
   * Query signals by filter criteria.
   * Returns a filtered list without modifying state.
   */
  query(filter: SignalQueryFilter): ControllerSignal[] {
    const all = this.state.get<ControllerSignal[]>('signals');

    return all.filter((sig) => {
      if (filter.status !== undefined && sig.status !== filter.status) {
        return false;
      }
      if (filter.source !== undefined && sig.source !== filter.source) {
        return false;
      }
      if (filter.type !== undefined && sig.type !== filter.type) {
        return false;
      }
      return true;
    });
  }

  /**
   * Keep every unread signal, plus only the most recent `windowSize` processed
   * ones. Unread signals are never dropped, so total size may exceed the window
   * when a backlog accumulates.
   */
  trimWindow(all: ControllerSignal[]): ControllerSignal[] {
    // Protected UUID inputs (issue #158) are never candidates, so they do not
    // count against the window either.
    const droppable = (s: ControllerSignal): boolean => s.status !== 'unread' && !this.protectedIds.has(s.id);
    const processedCount = all.reduce((n, s) => (droppable(s) ? n + 1 : n), 0);
    if (processedCount <= this.windowSize) return all;

    // How many of the oldest processed signals to drop.
    let toDrop = processedCount - this.windowSize;
    const result: ControllerSignal[] = [];
    for (const sig of all) {
      if (droppable(sig) && toDrop > 0) {
        toDrop -= 1;
        continue;
      }
      result.push(sig);
    }
    return result;
  }

  private maxIdInWindow(): number {
    const sigs = this.state.get<ControllerSignal[]>('signals') ?? [];
    return sigs.reduce((max, s) => {
      const n = parseInt(String(s.id).replace('sig-', ''), 10);
      return Number.isNaN(n) ? max : Math.max(max, n);
    }, 0);
  }
}

/** The message UUID of a user input signal, when it carries a well-formed one. */
function uuidOfInput(sig: ControllerSignal): string | undefined {
  if (sig.source !== 'user' || sig.type !== 'input') return undefined;
  const uuid = (sig.payload as InputSignalPayload).uuid;
  return isMessageUuid(uuid) ? uuid : undefined;
}

