import type { WorkspaceRef } from '../../infra/workspace-registry';
import type { Logger } from '../../infra/logger';
import type { MutableObject } from '../../infra/persistence/mutable-object';
import type { TasksSnapshot } from '../../infra/persistence/persistence-manager';
import { BaseWayangState } from '../../infra/state/base-state';
import type { SystemContext } from '../../infra/system-context';

import type { TaskDetail, WorkerRecord, WorkerQuery, WorkerDetail } from '@wayang-ai/protocol';
import { ended, groupTasks, historyPage, restoreIndex } from './worker-index';

interface TaskPoolData {
  workerHistoryRevision: number;
  tasks: TasksSnapshot;
}

export class TaskPoolState extends BaseWayangState<TaskPoolData> {
  protected declare data: TaskPoolData;
  private readonly logger: Logger;
  private readonly tasks: MutableObject<TasksSnapshot>;

  constructor(ctx: SystemContext) {
    super(
      {
        workerHistoryRevision: 0,
        tasks: {
          pending: [],
          running: [],
          history: [],
        },
      },
      { objects: { tasks: ctx.persistence.tasks } },
    );

    this.tasks = ctx.persistence.tasks;
    this.logger = ctx.logger;
  }

  private groups = new Map<string, TaskDetail[]>();

  record(id: string) {
    const records = this.data.tasks.workerIndex?.records;
    return records && Object.hasOwn(records, id) ? records[id] : undefined;
  }

  detail(id: string): WorkerDetail | null {
    const record = this.record(id);
    return record ? {...record, taskIds: this.groups.get(id)?.map(t => t.id) ?? []} : null;
  }

  history(session: string, query: WorkerQuery) {
    return historyPage(this.data.tasks, this.data.workerHistoryRevision, session, query);
  }

  // Publish only the buckets changed by the same successful atomic replacement.
  commit(change: Partial<TasksSnapshot>, record?: WorkerRecord) {
    const prev = this.data.tasks;
    const next = {...prev, ...change};
    if (record) next.workerIndex = {version: 1, records: {...prev.workerIndex?.records, [record.workerId]: record}};
    this.tasks.write(next);
    this.data.tasks = next;
    if (record?.phase === 'running' && change.running) {
      const task = change.running.find(t => t.id === record.latestTaskId);
      const group = this.groups.get(record.workerId) ?? [];
      if (task && group.at(-1)?.id !== task.id) this.groups.set(record.workerId, [...group, task]);
    }
    if (record?.phase === 'ended' || change.workerIndex) {
      const revision = this.data.workerHistoryRevision++;
      this.notify('workerHistoryRevision', 'set', revision);
    }
    for (const key of ['pending','running','history'] as const) {
      if (prev[key] === next[key]) continue;
      const append = next[key].length > prev[key].length;
      this.notify('tasks.' + key, append ? 'append' : 'set', append ? undefined : prev[key]);
    }
  }

  start(task: TaskDetail, emoji: string, pending = this.data.tasks.pending) {
    const workerId = task.workerSessionId!;
    const previous = this.record(workerId);
    this.commit({pending, running: [...this.data.tasks.running, task]}, {
      workerId, workerType: previous?.workerType ?? task.workerType ?? 'puppet', emoji,
      createdAt: previous?.createdAt ?? task.startedAt, latestTaskId: task.id,
      phase: 'running', transcriptId: task.workerTranscriptId ?? previous?.transcriptId,
    });
  }

  finish(task: TaskDetail, remaining: Partial<TasksSnapshot>) {
    const record = task.workerSessionId && this.record(task.workerSessionId);
    let next: WorkerRecord | undefined;
    if (record && record.phase === 'running' && record.latestTaskId === task.id) {
      if (task.status === 'cancelled') next = {...record, stopRequested: record.stopRequested ?? 'cancelled'};
      else if (task.status === 'completed' && task.multiStage && !record.stopRequested) {
        next = {...record, phase: 'idle', idleSince: Date.now()};
      } else next = ended(record, task.status === 'completed' ? 'completed' : 'failed');
    }
    this.commit({...remaining, history: [...this.data.tasks.history, task]}, next);
  }

  release(id: string, taskId: string, reason: 'disposed' | 'idle_timeout' | 'cancelled') {
    const record = this.record(id);
    if (!record || record.phase === 'ended' || record.latestTaskId !== taskId) return;
    if (record.phase === 'running' && reason === 'disposed') {
      this.commit({}, {...record, stopRequested: record.stopRequested ?? reason});
    } else this.commit({}, ended(record, reason));
  }

  shutdown(running: TaskDetail[]) {
    const index: TasksSnapshot['workerIndex'] = this.data.tasks.workerIndex;
    if (!index || !Object.values(index.records).some(r => r.phase !== 'ended')) return;
    const records = Object.fromEntries(Object.entries(index.records).map(([id,r]) => [id, ended(r,'shutdown')]));
    const cancelled = running.map(t => ({...t, status: 'cancelled' as const, completedAt: Date.now()}));
    this.commit({
      workerIndex: {version: 1, records},
      ...(running.length ? {running: [], history: [...this.data.tasks.history, ...cancelled]} : {}),
    });
  }

  async restore(): Promise<void> {
    const data = this.tasks.read();
    if (data) {
      const { records, recovered } = restoreIndex(data);
      const next = { ...data, workerIndex: {version: 1 as const, records} };
      if (recovered && !data.running.length) this.tasks.write(next);
      this.data.tasks = next;
      this.groups = groupTasks(data);
    }
    this.logger.info('TaskPoolState restored');
  }

  /**
   * Stamp `workspace` onto restored tasks that predate task workspace
   * attribution, using the session's own workspace as the fallback.
   *
   * Memory only — no persist call, so restoring a legacy session never rewrites
   * its tasks.json (the value reaches disk with the next normal task write,
   * exactly like `SessionState.fillWorkspacesInMemory`).
   *
   * Idempotent and non-destructive: a task that already carries a workspace is
   * left untouched, so repeated restores (and tasks stamped at add time) are
   * unaffected.
   */
  fillWorkspaceInMemory(fallback: WorkspaceRef): void {
    const buckets = this.data.tasks as TasksSnapshot | undefined;
    if (!buckets) return;
    for (const bucket of [buckets.pending, buckets.running, buckets.history]) {
      if (!Array.isArray(bucket)) continue;
      for (const task of bucket) {
        if (!task || task.workspace) continue;
        task.workspace = { path: fallback.path, slug: fallback.slug };
      }
    }
  }
}
