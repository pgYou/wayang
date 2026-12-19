/**
 * Signal inbox persistence.
 *
 * Ownership map (this is the part that must stay unambiguous):
 *
 *   signals.json      SNAPSHOT / source of truth.
 *                     Holds the hot window + the id high-water mark.
 *                     Recovery reads ONLY this file.
 *                     Atomic write; corruption is a hard error, not "empty".
 *
 *   signals.jsonl     APPEND-ONLY complete history.
 *                     One line per enqueue (with the full body) and one line per
 *                     status transition. Never rewritten, never trimmed.
 *                     This is the durable record for history queries; it is not
 *                     read during normal recovery. It is NOT a disposable audit
 *                     copy — it is the only complete record once signals fall
 *                     out of the window.
 *
 * The in-memory `signals` array is a WINDOW over `signals.jsonl`, never the
 * whole history. That is why appends to the log go through the history list
 * (`ctx.persistence.signalHistory`), and why window edits never rewrite the log.
 *
 * Both files are persistence objects owned by `ctx.persistence` (issue #124):
 * the snapshot is a MutableObject declared on the `signals` field, the history
 * an AppendOnlyList this state appends to.
 */

import { join } from 'node:path';
import type { ControllerSignal, SignalStatus } from '@wayang-ai/protocol';
import type { Logger } from '../../infra/logger';
import type { MutableObject } from '../../infra/persistence/mutable-object';
import type { AppendOnlyList } from '../../infra/persistence/append-only-list';
import { readJsonlLines } from '../../infra/persistence/jsonl-append-only-list';
import type { SignalHistoryEntry, SignalSnapshot } from '../../infra/persistence/persistence-manager';
import { BaseWayangState } from '../../infra/state/base-state';
import type { SystemContext } from '../../infra/system-context';

export type { SignalHistoryEntry, SignalSnapshot };

/** Default number of processed (read/discarded) signals kept in the hot window. */
export const DEFAULT_SIGNAL_WINDOW_SIZE = 2_000;

interface SignalStateData {
  signals: ControllerSignal[];
  idHighWaterMark: number;
}

export class SignalState extends BaseWayangState<SignalStateData> {
  /** signals.json：盘上写的是 { signals, idHighWaterMark } 整个快照。 */
  private readonly snapshot: MutableObject<SignalSnapshot>;
  /** signals.jsonl：只追加的历史。 */
  private readonly history: AppendOnlyList<SignalHistoryEntry>;
  private readonly logger: Logger;
  private readonly sessionDir: string;
  private historySeq = 0;

  constructor(ctx: SystemContext) {
    const { signals: snapshot, signalHistory: history } = ctx.persistence;

    super(
      { signals: [], idHighWaterMark: 0 },
      {
        // state 里只有 `signals`；落盘时带上不在 state 树上的 high-water mark。
        objects: {
          signals: {
            object: snapshot,
            project: (value, data) => ({ signals: value ?? [], idHighWaterMark: data.idHighWaterMark }),
          },
        },
      },
    );

    this.snapshot = snapshot;
    this.history = history;
    this.logger = ctx.logger;
    this.sessionDir = ctx.sessionDir;
  }

  // --- Snapshot access ---

  getIdHighWaterMark(): number {
    return this.data.idHighWaterMark;
  }

  /** Raise the high-water mark. Persisted on the next snapshot write. */
  setIdHighWaterMark(value: number): void {
    this.data.idHighWaterMark = value;
  }

  /**
   * Write the current window and high-water mark in ONE atomic snapshot write.
   * Batched status changes call this after mutating the window, so trimming and
   * status updates land together.
   */
  commit(): void {
    this.snapshot.write({
      signals: this.data.signals,
      idHighWaterMark: this.data.idHighWaterMark,
    });
  }

  // --- History (append-only, never read during recovery) ---

  /** Record that a signal was created, including its full body. */
  recordEnqueued(signal: ControllerSignal): void {
    this.history.append({
      seq: ++this.historySeq,
      signalId: signal.id,
      status: 'enqueued',
      timestamp: signal.timestamp,
      signal,
    });
  }

  /** Record a status transition (read / discarded). */
  recordTransition(signalId: string, from: SignalStatus, to: SignalStatus): void {
    this.history.append({
      seq: ++this.historySeq,
      signalId,
      status: to,
      from,
      timestamp: Date.now(),
    });
  }

  /** Full history, for history queries. Never used to rebuild live state. */
  readHistory(): SignalHistoryEntry[] {
    return this.history.readAll();
  }

  /** History entries for one signal, oldest first. */
  getHistoryForSignal(signalId: string): SignalHistoryEntry[] {
    return this.readHistory().filter(e => e.signalId === signalId);
  }

  /** Reconstruct a signal's body and final status from history alone. */
  getArchivedSignal(signalId: string): { signal: ControllerSignal; status: SignalStatus } | null {
    const entries = this.getHistoryForSignal(signalId);
    const created = entries.find(e => e.status === 'enqueued' && e.signal);
    if (!created?.signal) return null;

    let status: SignalStatus = created.signal.status;
    for (const entry of entries) {
      if (entry.status !== 'enqueued') status = entry.status;
    }
    return { signal: { ...created.signal, status }, status };
  }

  // --- Restore ---

  async restore(): Promise<void> {
    // Presence must be judged by the FILE, not by a successful parse: a corrupt
    // snapshot still means "this session already has a snapshot", so it must go
    // to the error path rather than the migration path.
    const hasSnapshot = this.snapshot.exists();

    if (!hasSnapshot && this.hasLegacyLog()) {
      this.migrateLegacy();
      return;
    }

    if (!hasSnapshot) {
      this.data.signals = [];
      this.data.idHighWaterMark = 0;
      this.historySeq = this.inferHistorySeq();
      this.logger.info({ signalCount: 0 }, 'SignalState restored (empty)');
      return;
    }

    let snapshot: SignalSnapshot | null;
    try {
      snapshot = this.snapshot.read();
    } catch (err) {
      // A corrupt snapshot must never be read as empty state: doing so would
      // let the next write discard every pending signal.
      throw new Error(
        `SignalState: cannot restore from corrupt snapshot "${this.snapshot.name}". `
        + `Inspect the quarantined copy, or delete the file to start from an empty window. `
        + `Cause: ${(err as Error).message}`,
      );
    }

    this.data.signals = Array.isArray(snapshot?.signals) ? snapshot!.signals : [];
    this.data.idHighWaterMark = typeof snapshot?.idHighWaterMark === 'number'
      ? snapshot!.idHighWaterMark
      : this.inferHighWaterMark(this.data.signals);
    this.historySeq = this.inferHistorySeq();

    this.logger.info({
      signalCount: this.data.signals.length,
      idHighWaterMark: this.data.idHighWaterMark,
    }, 'SignalState restored');
  }

  private hasLegacyLog(): boolean {
    return this.history.readAll().length > 0;
  }

  /** Derive the next history seq from existing history. */
  private inferHistorySeq(): number {
    let max = 0;
    for (const entry of this.history.readAll()) {
      if (typeof entry?.seq === 'number' && entry.seq > max) max = entry.seq;
    }
    return max;
  }

  private inferHighWaterMark(signals: ControllerSignal[]): number {
    return signals.reduce((max, s) => {
      const n = parseInt(String(s.id).replace('sig-', ''), 10);
      return Number.isNaN(n) ? max : Math.max(max, n);
    }, 0);
  }

  /**
   * One-time migration from the pre-snapshot layout.
   *
   * Legacy `signals.jsonl` held signal bodies but could not express status
   * changes; legacy `state-events.jsonl` held them as whole-array snapshots.
   * Both are required to recover read/discarded — reading only the log would
   * silently mark every processed signal unread again.
   *
   * After the snapshot is written, this path is never taken for this session.
   */
  private migrateLegacy(): void {
    const legacySignals = this.history.readAll() as unknown as ControllerSignal[];

    const byId = new Map<string, ControllerSignal>();
    for (const sig of legacySignals) {
      if (sig?.id) byId.set(sig.id, { ...sig });
    }

    this.replayLegacyStateEvents(byId);

    this.data.signals = Array.from(byId.values());
    this.data.idHighWaterMark = this.inferHighWaterMark(this.data.signals);
    this.historySeq = this.inferHistorySeq();

    // Snapshot written here is what makes migration run exactly once.
    this.commit();

    this.logger.info({
      signalCount: this.data.signals.length,
      idHighWaterMark: this.data.idHighWaterMark,
      history: this.history.name,
    }, 'SignalState migrated from legacy logs');
  }

  /**
   * Replay legacy `state-events.jsonl` to recover read/discarded status.
   * Legacy shape: { type, path, timestamp, prev, data }, where `data` is the
   * whole signals array after a `set`.
   */
  private replayLegacyStateEvents(byId: Map<string, ControllerSignal>): void {
    const eventsPath = join(this.sessionDir, 'state-events.jsonl');
    // A one-time read of a file nothing writes any more — no list is created for it.
    const events = readJsonlLines<{ type?: string; path?: string; data?: unknown }>(eventsPath);
    if (events.length === 0) return;

    for (const event of events) {
      if (event?.type !== 'set' || event?.path !== 'signals') continue;
      if (!Array.isArray(event.data)) continue;
      for (const sig of event.data as ControllerSignal[]) {
        if (!sig?.id) continue;
        const existing = byId.get(sig.id);
        if (existing) existing.status = sig.status;
      }
    }
  }
}
