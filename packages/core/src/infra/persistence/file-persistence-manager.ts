/**
 * FilePersistenceManager — PersistenceManager 的文件实现。
 *
 * 把每个属性对应到会话目录下的一个文件。全 core 只有这里出现这些文件名、
 * 也只有这里 new JsonlAppendOnlyList / JsonMutableObject。
 *
 * 建对象只是记下路径，不碰磁盘：文件到第一次读写才打开。
 */

import { join } from 'node:path';
import type { ConversationEntry } from '@wayang-ai/protocol';
import type {
  ControllerRuntimeState,
  PersistenceManager,
  SignalHistoryEntry,
  SignalSnapshot,
  TasksSnapshot,
  WorkerPersistence,
} from './persistence-manager';
import type { SessionMeta } from '../session-helpers';
import { JsonlAppendOnlyList } from './jsonl-append-only-list';
import { JsonMutableObject } from './json-mutable-object';

/** Worker ids are generated (`w-…`, and `agent-…` / `cw-…` in older sessions); anything else is untrusted input. */
const WORKER_ID_PATTERN = /^[A-Za-z0-9_-]+$/;

/** Whether an id is safe to use as a directory name under `workers/`. */
export function isValidWorkerId(workerId: string): boolean {
  return WORKER_ID_PATTERN.test(workerId) && workerId !== '.' && workerId !== '..';
}

/** File name of a conversation (the controller's and every worker's). The only place that knows it. */
export const CONVERSATION_FILE = 'conversation.jsonl';

/** Directory holding one worker's persisted state. */
export function workerDir(sessionDir: string, workerId: string): string {
  return join(sessionDir, 'workers', workerId);
}

/** Path of a conversation file under `dir` (the session dir, or a worker's). */
export function conversationFileOf(dir: string): string {
  return join(dir, CONVERSATION_FILE);
}

export class FilePersistenceManager implements PersistenceManager {
  readonly controllerRuntime: JsonMutableObject<ControllerRuntimeState>;
  readonly controllerConversation: JsonlAppendOnlyList<ConversationEntry>;
  readonly sessionMeta: JsonMutableObject<SessionMeta>;
  readonly tasks: JsonMutableObject<TasksSnapshot>;
  readonly signals: JsonMutableObject<SignalSnapshot>;
  readonly signalHistory: JsonlAppendOnlyList<SignalHistoryEntry>;
  /** Null prototype: an id like `__proto__` must read as absent, not as a group. */
  readonly workers: Record<string, WorkerPersistence> = Object.create(null);

  constructor(private readonly sessionDir: string) {
    this.controllerRuntime = new JsonMutableObject('controllerRuntime', join(sessionDir, 'runtime-state.json'));
    this.controllerConversation = new JsonlAppendOnlyList('controllerConversation', conversationFileOf(sessionDir));
    this.sessionMeta = new JsonMutableObject('sessionMeta', join(sessionDir, 'meta.json'));
    this.tasks = new JsonMutableObject('tasks', join(sessionDir, 'tasks.json'));
    this.signals = new JsonMutableObject('signals', join(sessionDir, 'signals.json'));
    this.signalHistory = new JsonlAppendOnlyList('signalHistory', join(sessionDir, 'signals.jsonl'), { idOf: (entry) => String(entry.seq) });
  }

  addWorker(sessionId: string): WorkerPersistence {
    if (!isValidWorkerId(sessionId)) {
      throw new Error(`Invalid worker id "${sessionId}" — worker ids are alphanumeric with dashes/underscores only.`);
    }
    let group: WorkerPersistence | undefined = this.workers[sessionId];
    if (group === undefined) {
      const dir = workerDir(this.sessionDir, sessionId);
      group = {
        id: sessionId,
        runtime: new JsonMutableObject(`workers[${sessionId}].runtime`, join(dir, 'runtime-state.json')),
        conversation: new JsonlAppendOnlyList(`workers[${sessionId}].conversation`, conversationFileOf(dir)),
      };
      this.workers[sessionId] = group;
    }
    return group;
  }
}
