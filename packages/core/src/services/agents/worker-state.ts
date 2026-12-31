import type { MutableObject } from '../../infra/persistence/mutable-object';
import type { WorkerPersistence, WorkerRuntimeState } from '../../infra/persistence/persistence-manager';
import type { WorkspaceRef } from '../../infra/workspace-registry';
import type { Logger } from '../../infra/logger';
import type { SystemContext } from '../../infra/system-context';
import { AgentState, type AgentDynamicState } from './agent-state';

export interface InboxMessage {
  id: string;
  content: string;
  timestamp: number;
}

interface WorkerStateData {
  runtimeState: WorkerRuntimeState;
  inbox: InboxMessage[];
  /** Transient UI state — not persisted. */
  dynamicState: AgentDynamicState;
}

export class WorkerState extends AgentState<WorkerStateData> {
  reportTool?: (record: import('@wayang-ai/protocol').ToolCallRecord | import('@wayang-ai/protocol').ToolResultRecord) => void;
  private readonly runtime: MutableObject<WorkerRuntimeState>;
  private readonly logger: Logger;
  /** Identity stamped on construction, re-applied if a restored file lacks it. */
  private readonly workspace: WorkspaceRef | undefined;

  /**
   * @param own       这个 worker 实例的那一组持久化对象，由派任务的引擎建好、注入进来
   *   （`ctx.persistence.addWorker(id)`）。
   * @param workspace Workspace identity for this worker, resolved by the
   *   caller (see `resolveWorkspaceRef`). Stamped into runtime-state on the
   *   first write, so a worker records where it ran for later inspection.
   */
  constructor(ctx: SystemContext, own: WorkerPersistence, workspace?: WorkspaceRef) {
    super(
      {
        runtimeState: {
          session: { id: own.id, startedAt: Date.now() },
          task: { id: '', description: '' },
          ...(workspace ? { workspace } : {}),
        },
        inbox: [],
        dynamicState: { currentTurn: null, contextUsage: null },
      },
      { conversation: own.conversation, runtime: own.runtime },
    );
    this.runtime = own.runtime;
    this.logger = ctx.logger;
    this.workspace = workspace;
  }

  /**
   * Restore runtime state + conversation from disk. `windowTokens` scales the
   * recent-entry budget kept before the last compact marker (see
   * recentTokenBudget); omitted, the default 256k window keeps the historical
   * 20k budget. Same windowing as ControllerAgentState.restore.
   */
  async restore(windowTokens?: number): Promise<void> {
    const runtimeState = this.runtime.read();
    if (runtimeState) {
      // A pre-workspace runtime-state.json has no `workspace`; keep the one
      // resolved for this run instead of dropping the identity on restore.
      this.data.runtimeState =
        runtimeState.workspace || !this.workspace
          ? runtimeState
          : { ...runtimeState, workspace: this.workspace };
    }
    this.resolveContext(windowTokens);
    this.logger.info('WorkerState restored');
  }
}
