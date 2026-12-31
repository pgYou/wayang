/**
 * PersistenceManager — `ctx.persistence` 的接口。
 *
 * 一个会话一个，跟着 ctx 走。每份要落盘的数据是它上面的一个属性，按业务含义命名；
 * 除了 worker 都是固定的，worker 是唯一动态的部分，多一层 `workers[sessionId]`。
 *
 * 属性只负责给出实例，不读写内容。全 core 只有这里创建 AppendOnlyList /
 * MutableObject 的实现——换存储（比如 SQLite）就是再写一个实现挂到 ctx 上，其余不动。
 */

import type { ControllerSignal, ConversationEntry, PendingInquiry, TaskDetail } from '@wayang-ai/protocol';
import type { SessionMeta } from '../session-helpers';
import type { WorkspaceRef } from '../workspace-registry';
import type { AppendOnlyList } from './append-only-list';
import type { MutableObject } from './mutable-object';

/** controller 的 runtime-state.json。 */
export interface ControllerRuntimeState {
  session: { id: string; startedAt: number };
  /** Controller's private scratchpad — persists across context compaction. */
  notebook: string;
  /** Pending ask_user_question call (all its questions + the one on screen) — null when none. */
  pendingInquiry: PendingInquiry | null;
}

/** 一个 worker 的 runtime-state.json。第三类 worker 另外往上并自己的字段（usage、acp）。 */
export interface WorkerRuntimeState {
  session: { id: string; startedAt: number };
  task: { id: string; description: string };
  /** Workspace this worker runs in. Optional: runtime-state.json files written
   * before workspaces existed have no entry, and are read as-is. */
  workspace?: WorkspaceRef;
  [key: string]: unknown;
}

/** tasks.json：三个桶。 */
export interface TasksSnapshot {
  workerIndex?: { version: 1; records: Record<string, import("@wayang-ai/protocol").WorkerRecord> };
  pending: TaskDetail[];
  running: TaskDetail[];
  history: TaskDetail[];
}

/** signals.json 的样子。 */
export interface SignalSnapshot {
  /** Hot window: all unread signals plus the most recent processed ones. */
  signals: ControllerSignal[];
  /**
   * Highest signal id ever issued, independent of window contents.
   * Guarantees ids are never reused after trimming.
   */
  idHighWaterMark: number;
}

/** signals.jsonl 里的一行。 */
export interface SignalHistoryEntry {
  /** Monotonic entry id, for ordering. */
  seq: number;
  signalId: string;
  /** 'enqueued' when the signal first appears, else the transition target. */
  status: ControllerSignal['status'] | 'enqueued';
  /** Previous status, when this entry records a transition. */
  from?: ControllerSignal['status'];
  timestamp: number;
  /** Full signal body, present only on the 'enqueued' entry. */
  signal?: ControllerSignal;
}

/** 一个 worker 实例的那一组：`workers/<id>/` 下的两个文件。 */
export interface WorkerPersistence {
  /** worker 实例的 id，也就是它在 `workers/` 下的目录名。 */
  readonly id: string;
  runtime: MutableObject<WorkerRuntimeState>;
  conversation: AppendOnlyList<ConversationEntry>;
}

export interface PersistenceManager {
  controllerRuntime: MutableObject<ControllerRuntimeState>;
  controllerConversation: AppendOnlyList<ConversationEntry>;
  sessionMeta: MutableObject<SessionMeta>;
  tasks: MutableObject<TasksSnapshot>;
  signals: MutableObject<SignalSnapshot>;
  signalHistory: AppendOnlyList<SignalHistoryEntry>;
  /**
   * 建过的 worker 各一组，按实例 id 取。worker 走了这一组还留着；
   * 读一个没建过的 id 得到 undefined。
   */
  readonly workers: Readonly<Record<string, WorkerPersistence>>;
  /**
   * 给一个 worker 实例建它那一组（只记下文件路径，不碰磁盘）。
   * 来过一次就记住，同一个 id 再调返回同一组。
   */
  addWorker(sessionId: string): WorkerPersistence;
}
