import type { TaskDetail } from '@wayang-ai/protocol';
import type { WorkspaceRef } from '../../infra/workspace-registry';
import type { Logger } from '../../infra/logger';
import type { MutableObject } from '../../infra/persistence/mutable-object';
import type { TasksSnapshot } from '../../infra/persistence/persistence-manager';
import { BaseWayangState } from '../../infra/state/base-state';
import type { SystemContext } from '../../infra/system-context';

interface TaskPoolData {
  tasks: TasksSnapshot;
}

export class TaskPoolState extends BaseWayangState<TaskPoolData> {
  private readonly logger: Logger;
  private readonly tasks: MutableObject<TasksSnapshot>;

  constructor(ctx: SystemContext) {
    super(
      {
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

  async restore(): Promise<void> {
    const data = this.tasks.read();
    if (data) {
      this.data.tasks = data;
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
