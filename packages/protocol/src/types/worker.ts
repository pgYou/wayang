// --- Worker ---

export interface WorkerResult {
  status: 'completed' | 'failed';
  summary?: string;
  error?: string;
  /**
   * How the completion was produced (issue #131): 'done' = the model called
   * the done tool; 'natural' = the run ended without done/fail but the final
   * step passed the natural-finish classification (worker-agent.ts C1-C5).
   * Absent on failures and on explicit done results — pure metadata, never
   * part of the delivered text.
   */
  completionSource?: 'done' | 'natural';
  /** finishReason of the run's last step, when completionSource is set. */
  finishReason?: string;
  /** Length (JS .length) of the final-step text, natural finishes only. */
  finalTextChars?: number;
  /** Steps completed in the run, natural finishes only. */
  steps?: number;
}

/** Runtime info for an active worker, stored in ControllerState. */
export interface ActiveWorkerInfo {
  executionReport?: import('./task').ExecutionReport;
  workerId: string;
  taskId: string;
  startedAt: number;
  /** Worker type label (e.g. 'puppet', 'claude-code'). */
  workerType: string;
  /** Task title for display. */
  taskTitle: string;
  /** Display emoji for the worker type. */
  emoji: string;
  /** Lifecycle phase. `idle` = a multi-stage worker parked between stages. */
  status: 'running' | 'idle';
  /** For idle workers: summary of the last completed stage. */
  lastStageSummary?: string;
  /** For idle workers: timestamp (ms) when it entered idle. */
  idleSinceMs?: number;
}

/**
 * Live execution flags a worker can report about its current run (issue #16).
 * These answer "is it still working, or has it already finished and is just
 * not released?" — the question the controller could not answer when a
 * claude-code worker held a completed result for 571s.
 *
 * `null` means the worker type does not track that fact (e.g. a puppet worker
 * has no SDK result/stream concept) — it is not an assertion of "false".
 */
export interface WorkerLiveStatus {
  /** The underlying SDK/agent produced a final result for this run. */
  resultReceived: boolean | null;
  /** The message stream of this run has closed (run loop exited). */
  streamEnded: boolean | null;
}
