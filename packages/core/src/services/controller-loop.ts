/**
 * ControllerLoop — domain object managing the controller's wake/process cycle.
 *
 * Responsibilities:
 *   1. Signal-driven loop: wait → dequeue → process → idle
 *   2. Lifecycle hooks: emit `controller:loop-start` / `controller:loop-end` for external observers
 *   3. Heartbeat wake: when workers are running but idle too long, inject a
 *      heartbeat signal to let the controller review status
 *
 * The heartbeat mechanism subscribes to lifecycle hooks internally:
 *   • `controller:loop-end` → start countdown if workers are running
 *   • `signal:enqueued` → reset countdown (real event arrived)
 */

import type { SystemContext } from '../infra/system-context';
import type { SignalQueue } from './signal/signal-queue';
import type { ControllerAgent } from './agents/controller-agent';
import type { ActiveWorkerInfo } from '@wayang-ai/protocol';
import { formatLlmError } from '../utils/llm-error';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface ControllerLoopOptions {
  /** Idle interval (ms) before injecting a heartbeat signal. Default 60s. */
  heartbeatIntervalMs?: number;
}

/** Callback to gather heartbeat data. Keeps ControllerLoop decoupled from engine. */
export interface HeartbeatProvider {
  getRunningCount(): number;
  getActiveWorkers(): ActiveWorkerInfo[];
  getPendingCount(): number;
  /**
   * Optional per-worker activity (issue #16): last entry timestamp + last tool
   * name. Lets the heartbeat carry "nothing happened for 12 minutes" without
   * the controller having to call get_worker_status.
   */
  getWorkerActivity?: (workerId: string) =>
    { lastActivityAt: number | null; currentTool: string | null } | undefined;
}

// ---------------------------------------------------------------------------
// ControllerLoop
// ---------------------------------------------------------------------------

export class ControllerLoop {
  /** Timestamp of the last time the loop began processing signals. */
  lastWakeAt: number = Date.now();

  private readonly heartbeatIntervalMs: number;
  private heartbeatTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly unsubscribers: Array<() => void> = [];

  constructor(
    private readonly ctx: SystemContext,
    private readonly signalQueue: SignalQueue,
    private readonly controllerAgent: ControllerAgent,
    private readonly heartbeatProvider: HeartbeatProvider,
    options?: ControllerLoopOptions,
  ) {
    this.heartbeatIntervalMs = options?.heartbeatIntervalMs ?? 60_000;
  }

  // --- Lifecycle ---

  async start(): Promise<void> {
    const { signalQueue, controllerAgent, ctx } = this;
    const { hooks } = ctx;

    // Subscribe to hooks for heartbeat wake logic
    this.unsubscribers.push(
      hooks.on('controller:loop-end', (payload) => this.onLoopEnd(payload)),
      hooks.on('signal:enqueued', () => this.clearHeartbeatTimer()),
    );

    ctx.logger.info('ControllerLoop started');

    let firstIteration = true;
    while (!ctx.abortController.signal.aborted) {
      try {
        // Check if context needs compaction. On the first iteration this is
        // the cold-start compaction (issue #101): it runs here, after
        // NOTIFY.READY, instead of holding the server's startup.
        // A compaction already in flight (the context ring's button, the
        // CLI's /compact) is awaited unconditionally — the threshold is not
        // the point: a turn started against the pre-compaction context would
        // write that stale prompt size over the fresh estimate when it ends.
        // So is a request queued during the last turn: the user asked for a
        // compaction while the controller was busy, and it runs here, before
        // any signal is dequeued — one run satisfies the automatic and the
        // manual case alike.
        const coldStart = firstIteration;
        firstIteration = false;
        const inFlight = controllerAgent.hasCompactionInFlight();
        const needsCompaction = controllerAgent.needsCompaction();
        const queued = controllerAgent.hasCompactionQueued();
        if (inFlight || needsCompaction || queued) {
          if (queued && !needsCompaction) {
            ctx.logger.info('Compaction queued during the last turn, running it now');
          } else if (inFlight && !needsCompaction) {
            ctx.logger.info('Compaction in flight, waiting for it before processing signals');
          } else {
            ctx.logger.info(
              coldStart
                ? 'Cold-start: inherited context exceeds budget, compacting'
                : 'Context full, triggering compaction',
            );
          }
          // Re-entrant: joins the run in flight instead of starting another.
          try {
            const result = await controllerAgent.performCompaction();
            // Only now, with the compaction done, is the queued request
            // satisfied — its waiters get this run's outcome.
            controllerAgent.settleQueuedCompaction(result);
          } catch (err) {
            controllerAgent.failQueuedCompaction(err instanceof Error ? err : new Error(String(err)));
            throw err;
          }
        }

        const signals = signalQueue.dequeueUnread();
        ctx.logger.debug('loop start with signals:' + JSON.stringify(signals));

        if (signals.length > 0) {
          this.lastWakeAt = Date.now();
          ctx.logger.info(
            { count: signals.length, sigIds: signals.map(s => s.id), sigTypes: signals.map(s => `${s.source}/${s.type}`) },
            'Processing signals',
          );

          hooks.emit('controller:loop-start', { signals });

          // Streaming entries and conversation persistence are managed inside run()
          await controllerAgent.run(signals);
          ctx.logger.debug('loop end');
        }

        hooks.emit('controller:loop-end', { lastWakeAt: this.lastWakeAt });

        // A compaction queued during the turn just ended does not wait for
        // the next signal: loop straight back to the gate and run it. No race
        // with a request landing after this check — a request is only queued
        // while a turn is in flight, and the turn ended above.
        if (controllerAgent.hasCompactionQueued()) continue;

        await signalQueue.waitForSignal();
      } catch (err) {
        if (ctx.abortController.signal.aborted) break;
        const friendly = formatLlmError(err);
        // AI SDK error wrappers (AI_APICallError / AI_RetryError) carry the
        // status code on optional fields not part of the Error base type.
        const { statusCode, lastError } = err as { statusCode?: number; lastError?: { statusCode?: number } };
        ctx.logger.error(
          { error: friendly, statusCode: statusCode ?? lastError?.statusCode },
          'Controller loop error',
        );

        // Surface the error in the UI as a system entry in conversation —
        // unless a compaction the user requested while idle already did (the
        // gate joined that run): one error line per failed compaction.
        if (!controllerAgent.consumeReportedCompactionFailure(err)) controllerAgent.reportError(friendly);

        await new Promise((r) => setTimeout(r, 1000));
      }
    }

    ctx.logger.info('ControllerLoop stopped');
  }

  shutdown(): void {
    this.clearHeartbeatTimer();
    for (const unsub of this.unsubscribers) unsub();
    this.unsubscribers.length = 0;
  }

  // --- Heartbeat wake ---

  private onLoopEnd({ lastWakeAt }: { lastWakeAt: number }): void {
    this.clearHeartbeatTimer();

    // Only set timer if there are running workers
    if (this.heartbeatProvider.getRunningCount() === 0) return;

    this.heartbeatTimer = setTimeout(() => {
      this.heartbeatTimer = null;
      this.sendHeartbeatSignal(lastWakeAt);
    }, this.heartbeatIntervalMs);
  }

  private sendHeartbeatSignal(lastWakeAt: number): void {
    const now = Date.now();
    const activeWorkers = this.heartbeatProvider.getActiveWorkers();

    this.signalQueue.enqueue({
      source: 'system',
      type: 'heartbeat',
      payload: {
        reason: 'Workers are running but no signals for a while. Review status and decide if action is needed.',
        idleSinceMs: now - lastWakeAt,
        workers: activeWorkers.map((w) => {
          const activity = this.heartbeatProvider.getWorkerActivity?.(w.workerId);
          return {
            workerId: w.workerId,
            taskId: w.taskId,
            taskTitle: w.taskTitle,
            workerType: w.workerType,
            runningForMs: now - w.startedAt,
            ...(activity
              ? {
                  lastActivityAt: activity.lastActivityAt,
                  lastActivityAgoMs: activity.lastActivityAt === null ? null : Math.max(0, now - activity.lastActivityAt),
                  currentTool: activity.currentTool,
                }
              : {}),
          };
        }),
        pendingTaskCount: this.heartbeatProvider.getPendingCount(),
      },
    });
  }

  private clearHeartbeatTimer(): void {
    if (this.heartbeatTimer) {
      clearTimeout(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }
}
