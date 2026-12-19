import type { ConversationEntry, ContextUsage } from '@wayang-ai/protocol';
import { isCompactMarker } from '@wayang-ai/protocol';
import type { Logger } from '../../infra/logger';
import type { WorkspaceRef } from '../../infra/workspace-registry';
import type { MutableObject } from '../../infra/persistence/mutable-object';
import type { AppendOnlyList } from '../../infra/persistence/append-only-list';
import { FilePersistenceManager, workerDir } from '../../infra/persistence/file-persistence-manager';
import type { WorkerRuntimeState } from '../../infra/persistence/persistence-manager';
import { BaseWayangState } from '../../infra/state/base-state';
import { applyAppendEnvelope } from '../../infra/state/conversation-envelope';
import { DEFAULT_CONTEXT_WINDOW_TOKENS, recentTokenBudget } from './context-manager';
import { estimateEntryTokens } from './utils/estimate-tokens';

export interface InboxMessage {
  id: string;
  content: string;
  timestamp: number;
}

export { workerDir };

interface WorkerStateData {
  runtimeState: WorkerRuntimeState;
  conversation: ConversationEntry[];
  inbox: InboxMessage[];
  /** Transient UI state — not persisted. */
  dynamicState: WorkerDynamicState;
}

interface WorkerDynamicState {
  /**
   * Context window usage snapshot (same shape as the controller's, so the
   * status bar / tooling can read either). Refreshed after every LLM step and
   * after a compaction; null until the first snapshot of the run.
   */
  contextUsage: ContextUsage | null;
}

export class WorkerState extends BaseWayangState<WorkerStateData> {
  private readonly runtime: MutableObject<WorkerRuntimeState>;
  private readonly conversation: AppendOnlyList<ConversationEntry>;
  /** Identity stamped on construction, re-applied if a restored file lacks it. */
  private readonly workspace: WorkspaceRef | undefined;

  /**
   * @param workspace  Workspace identity for this worker, resolved by the
   *   caller (see `resolveWorkspaceRef`). Stamped into runtime-state on the
   *   first write, so a worker records where it ran for later inspection.
   */
  constructor(
    sessionDir: string,
    workerId: string,
    private logger: Logger,
    workspace?: WorkspaceRef,
  ) {
    const { runtime, conversation } = new FilePersistenceManager(sessionDir).addWorker(workerId);

    const initialData: WorkerStateData = {
      runtimeState: {
        session: { id: workerId, startedAt: Date.now() },
        task: { id: '', description: '' },
        ...(workspace ? { workspace } : {}),
      },
      conversation: [],
      inbox: [],
      dynamicState: { contextUsage: null },
    };

    super(initialData, {
      objects: { runtimeState: runtime },
      lists: {
        conversation: { list: conversation, beforeAppend: applyAppendEnvelope },
      },
    });

    this.runtime = runtime;
    this.conversation = conversation;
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
    const allEntries = this.conversation.readAll();

    // Same windowing as ControllerAgentState.restore: structural marker check
    // (only system entries carrying compactMeta count), then walk backwards
    // from the marker within the window-scaled budget using
    // estimateEntryTokens.
    const compactIdx = allEntries.findLastIndex(isCompactMarker);

    if (compactIdx === -1) {
      if (allEntries.length > 0) {
        this.data.conversation = allEntries;
      }
    } else {
      let budget = recentTokenBudget(windowTokens ?? DEFAULT_CONTEXT_WINDOW_TOKENS);
      let cutIdx = 0;
      for (let i = compactIdx - 1; i >= 0; i--) {
        budget -= estimateEntryTokens(allEntries[i]);
        if (budget <= 0) {
          cutIdx = i + 1;
          break;
        }
      }
      this.data.conversation = allEntries.slice(cutIdx);
    }
    this.logger.info('WorkerState restored');
  }
}
