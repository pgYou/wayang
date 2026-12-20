/**
 * In-memory persistence doubles for tests that must not touch the disk.
 *
 * They implement the same interfaces as the file implementations; behaviour
 * specific to files (torn lines, atomic writes, byte caps) is covered by the
 * file implementations' own tests.
 */

import type { ConversationEntry } from '@wayang-ai/protocol';
import {
  encodeCursor,
  decodeCursor,
  ListCursorError,
  type AppendOnlyList,
  type ListCursor,
  type ListPage,
  type ListPageOptions,
  type PendingEntry,
} from '@/infra/persistence/append-only-list';
import type { MutableObject } from '@/infra/persistence/mutable-object';
import type {
  ControllerRuntimeState,
  PersistenceManager,
  SignalHistoryEntry,
  SignalSnapshot,
  TasksSnapshot,
  WorkerPersistence,
  WorkerRuntimeState,
} from '@/infra/persistence/persistence-manager';
import type { SessionMeta } from '@/infra/session-helpers';

export class MemoryAppendOnlyList<T = unknown> implements AppendOnlyList<T> {
  private readonly entries: T[] = [];
  private pendingEntry: T | null = null;

  constructor(
    readonly name: string,
    private readonly idOf: (entry: T) => string | undefined = () => undefined,
  ) {}

  count(): number {
    return this.entries.length;
  }

  exists(): boolean {
    return this.entries.length > 0;
  }

  sizeBytes(): number {
    return this.entries.reduce((sum, entry) => sum + JSON.stringify(entry).length + 1, 0);
  }

  first(): T | null {
    return this.entries[0] ?? null;
  }

  last(): T | null {
    return this.entries.at(-1) ?? null;
  }

  append(entry: T): T {
    return this.appendAll([entry])[0];
  }

  appendAll(entries: readonly T[]): T[] {
    const stored = entries.map((entry) => JSON.parse(JSON.stringify(entry)) as T);
    this.entries.push(...stored);
    return stored;
  }

  readPage(options: ListPageOptions = {}): ListPage<T> {
    const count = this.entries.length;
    if (options.before != null && options.from != null) {
      throw new ListCursorError('Pass either "before" or "from", not both');
    }
    const limit = options.limit ?? count;
    let start: number;
    let end: number;
    if (options.before != null) {
      end = this.positionOf(options.before) - 1;
      start = Math.max(1, end - limit + 1);
    } else if (options.from != null) {
      start = this.positionOf(options.from);
      end = Math.min(count, start + limit - 1);
    } else {
      end = count;
      start = Math.max(1, end - limit + 1);
    }
    if (count === 0 || start > end) return { entries: [], before: null, after: null };
    return {
      entries: this.entries.slice(start - 1, end),
      before: start === 1 ? null : this.cursorOf(start),
      after: end >= count ? null : this.cursorOf(end + 1),
    };
  }

  readFrom(position: number): T[] {
    return this.entries.slice(Math.max(0, position - 1));
  }

  readRange(start: number, end: number): T[] {
    return this.entries.slice(Math.max(0, start - 1), Math.max(0, end));
  }

  readAll(): T[] {
    return [...this.entries];
  }

  cursorAt(position: number): ListCursor | null {
    return this.entries[position - 1] === undefined ? null : this.cursorOf(position);
  }

  locate(id: string): ListCursor | null {
    const index = this.entries.findIndex((entry) => this.idOf(entry) === id);
    return index === -1 ? null : this.cursorOf(index + 1);
  }

  beginPending(entry: T): PendingEntry<T> {
    if (this.pendingEntry !== null) {
      throw new Error(`${this.name}: a pending entry already exists — commit or drop it before beginning another`);
    }
    this.pendingEntry = structuredClone(entry);
    let live = true;
    const id = this.idOf(entry);
    return {
      id,
      patch: (mutate) => {
        if (!live) return null;
        mutate(this.pendingEntry as T);
        return this.pending();
      },
      commit: (final) => {
        if (!live) return null;
        const entryToCommit = final ?? (this.pendingEntry as T);
        if (this.idOf(entryToCommit) !== id) {
          throw new Error(`${this.name}: commit must keep the pending entry's id`);
        }
        this.pendingEntry = null;
        live = false;
        return this.append(entryToCommit);
      },
      drop: () => {
        if (!live) return false;
        this.pendingEntry = null;
        live = false;
        return true;
      },
    };
  }

  pending(): T | null {
    return this.pendingEntry === null ? null : structuredClone(this.pendingEntry);
  }

  private cursorOf(position: number): ListCursor {
    return encodeCursor(position, this.idOf(this.entries[position - 1]) ?? '');
  }

  private positionOf(cursor: ListCursor): number {
    const { position, id } = decodeCursor(cursor);
    if (position > this.entries.length || (this.idOf(this.entries[position - 1]) ?? '') !== id) {
      throw new ListCursorError(`Cursor does not match "${this.name}" at position ${position}`);
    }
    return position;
  }
}

export class MemoryMutableObject<T = unknown> implements MutableObject<T> {
  private value: T | null = null;
  private written = false;

  constructor(readonly name: string) {}

  read(): T | null {
    return this.value;
  }

  write(value: T | null): void {
    this.written = true;
    this.value = value;
  }

  exists(): boolean {
    return this.written;
  }

  sizeBytes(): number {
    return this.value === null ? 0 : JSON.stringify(this.value).length;
  }
}

export class MemoryPersistenceManager implements PersistenceManager {
  readonly controllerRuntime = new MemoryMutableObject<ControllerRuntimeState>('controllerRuntime');
  readonly controllerConversation = new MemoryAppendOnlyList<ConversationEntry>('controllerConversation', (e) => e.uuid);
  readonly sessionMeta = new MemoryMutableObject<SessionMeta>('sessionMeta');
  readonly tasks = new MemoryMutableObject<TasksSnapshot>('tasks');
  readonly signals = new MemoryMutableObject<SignalSnapshot>('signals');
  readonly signalHistory = new MemoryAppendOnlyList<SignalHistoryEntry>('signalHistory', (e) => String(e.seq));
  readonly workers: Record<string, WorkerPersistence> = Object.create(null);

  addWorker(sessionId: string): WorkerPersistence {
    let group: WorkerPersistence | undefined = this.workers[sessionId];
    if (group === undefined) {
      group = {
        id: sessionId,
        runtime: new MemoryMutableObject<WorkerRuntimeState>(`workers[${sessionId}].runtime`),
        conversation: new MemoryAppendOnlyList<ConversationEntry>(`workers[${sessionId}].conversation`, (e) => e.uuid),
      };
      this.workers[sessionId] = group;
    }
    return group;
  }
}
