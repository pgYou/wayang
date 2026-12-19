/**
 * In-memory persistence doubles for tests that must not touch the disk.
 *
 * They implement the same interfaces as the file implementations; behaviour
 * specific to files (torn lines, atomic writes, byte caps) is covered by the
 * file implementations' own tests.
 */

import type { ConversationEntry } from '@wayang-ai/protocol';
import type { AppendOnlyList } from '@/infra/persistence/append-only-list';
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

  constructor(readonly name: string) {}

  count(): number {
    return this.entries.length;
  }

  exists(): boolean {
    return this.entries.length > 0;
  }

  sizeBytes(): number {
    return this.entries.reduce((sum, entry) => sum + JSON.stringify(entry).length + 1, 0);
  }

  append(entry: T): void {
    this.entries.push(entry);
  }

  appendAll(entries: readonly T[]): void {
    this.entries.push(...entries);
  }

  readAll(): T[] {
    return [...this.entries];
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
  readonly controllerConversation = new MemoryAppendOnlyList<ConversationEntry>('controllerConversation');
  readonly sessionMeta = new MemoryMutableObject<SessionMeta>('sessionMeta');
  readonly tasks = new MemoryMutableObject<TasksSnapshot>('tasks');
  readonly signals = new MemoryMutableObject<SignalSnapshot>('signals');
  readonly signalHistory = new MemoryAppendOnlyList<SignalHistoryEntry>('signalHistory');
  readonly workers: Record<string, WorkerPersistence> = Object.create(null);

  addWorker(sessionId: string): WorkerPersistence {
    let group: WorkerPersistence | undefined = this.workers[sessionId];
    if (group === undefined) {
      group = {
        id: sessionId,
        runtime: new MemoryMutableObject<WorkerRuntimeState>(`workers[${sessionId}].runtime`),
        conversation: new MemoryAppendOnlyList<ConversationEntry>(`workers[${sessionId}].conversation`),
      };
      this.workers[sessionId] = group;
    }
    return group;
  }
}
