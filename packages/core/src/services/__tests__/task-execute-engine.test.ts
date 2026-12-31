import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { join } from 'node:path';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';

// --- Mock the worker implementations ---
// createWorker() internally `new`s WorkerAgent / ClaudeCodeWorker. A vi.fn with
// a plain function impl is NOT a constructor, so we install a real class that
// records every constructed instance in `constructedWorkers` for test access.

/** Constructed fake worker instances, newest last. Reset per-test in beforeEach. */
const constructedWorkers: any[] = [];

vi.mock('@/services/agents/worker-agent', () => ({
  WorkerAgent: class FakeWorker {
    readonly id = `fake-${constructedWorkers.length}`;
    /** Mirror the real ctor: (model, ctx, skills, own, toolChoice, workspaceDir). */
    readonly workspaceDir: string;
    conversation: any[] = [];
    private deferred: { resolve: (r: any) => void } | null = null;
    run = vi.fn(() => new Promise<any>((resolve) => { this.deferred = { resolve }; }));
    abort = vi.fn();
    getConversationList = () => {
      const list = new MemoryAppendOnlyList<any>('conversation', (e: any) => e.uuid);
      list.appendAll(this.conversation);
      return list;
    };
    getState = () => null;
    acceptMessage = vi.fn(() => true);
    subscribe = () => () => {};
    getSnapshot = () => undefined;
    /** Resolve the most recently started run() promise. */
    resolveRun = (r: any) => {
      if (!this.deferred) throw new Error('no pending run to resolve');
      this.deferred.resolve(r);
      this.deferred = null;
    };
    constructor(...args: any[]) {
      this.workspaceDir = args[5];
      constructedWorkers.push(this);
    }
  },
}));
vi.mock('@/services/agents/claude-code-worker', () => ({
  ClaudeCodeWorker: class {},
}));

import { TaskExecuteEngine } from '@/services/task-execute-engine';
import { SignalQueue } from '@/services/signal/signal-queue';
import { createMockCtx, makeTask } from '@/__tests__/helpers';
import { MemoryAppendOnlyList } from '@/__tests__/helpers/memory-persistence';
import { SkillRegistry } from '@/services/skills/registry';
import type { ControllerSignal } from '@wayang-ai/protocol';

// --- Setup ---

let tempDir: string;

function makeEngine(maxConcurrency = 3, idleTimeoutMs?: number) {
  const ctx = createMockCtx({
    sessionDir: tempDir,
    workspaceDir: tempDir,
    maxConcurrency,
    config: {
      providers: {},
      controller: {},
      worker: {},
      idleTimeoutMs,
    } as any,
  });
  const signalQueue = new SignalQueue(ctx);
  const skills = new SkillRegistry([]);
  const engine = new TaskExecuteEngine(ctx, signalQueue, skills);
  return { engine, signalQueue, ctx };
}

/** The most recently constructed fake worker. */
function lastWorker(): any {
  const w = constructedWorkers[constructedWorkers.length - 1];
  if (!w) throw new Error('no worker constructed yet');
  return w;
}

/**
 * Resolve a worker's run() promise and flush the engine's async done/fail
 * handler chain to completion.
 *
 * handleDone() is reached via the `.then()` on the spawn promise, which is a
 * microtask continuation. We run this under REAL timers (the default) because
 * fake timers interfere with microtask flushing. The TTL/reaper scenarios
 * switch to fake timers only after the worker has settled into idle.
 */
async function resolveAndSettle(worker: any, result: { status: 'completed' | 'failed'; summary?: string; error?: string; completionSource?: 'done' | 'natural'; finishReason?: string }): Promise<void> {
  worker.resolveRun(result);
  // Yield a few macrotask ticks so the full async chain (.then(handleDone) →
  // scheduleNext → any deferred setTimeout(0) cleanup) runs to completion.
  for (let i = 0; i < 5; i++) {
    await new Promise((r) => setTimeout(r, 0));
  }
}

describe('TaskExecuteEngine — multi-stage worker lifecycle', () => {
  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'wayang-engine-test-'));
    constructedWorkers.length = 0;
    // Real timers by default — needed to flush the async done/fail chain.
    vi.useRealTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('default (non-multiStage) task: completes and disposes worker', async () => {
    const { engine } = makeEngine();
    await engine.restore();

    engine.add(makeTask('t1'));
    const worker = lastWorker();
    expect(worker.run).toHaveBeenCalledTimes(1);

    await resolveAndSettle(worker, { status: 'completed', summary: 'done' });

    expect(engine.getActiveWorkers()).toHaveLength(0);
    expect(engine.list('completed')).toHaveLength(1);
  });

  // issue #131: a completion classified from a natural finish (no done call)
  // flows through handleDone exactly like an explicit done — task.result gets
  // the summary, and the worker_completed signal carries the annotation so
  // the controller/UI can tell the two apart.
  it('T9 (issue #131): a natural-finish completion lands in task.result and the worker_completed signal carries the annotation', async () => {
    const { engine, signalQueue } = makeEngine();
    await engine.restore();

    engine.add(makeTask('t-nf'));
    const worker = lastWorker();
    await resolveAndSettle(worker, {
      status: 'completed',
      summary: 'finished without calling done',
      completionSource: 'natural',
      finishReason: 'stop',
    });

    const done = engine.list('completed').find((t) => t.id === 't-nf');
    expect(done?.status).toBe('completed');
    expect(done?.result).toBe('finished without calling done');

    const completedSignals = signalQueue
      .getUnreadSignals()
      .filter((s): s is Extract<ControllerSignal, { type: 'completed' }> => s.type === 'completed');
    expect(completedSignals).toHaveLength(1);
    expect(completedSignals[0].payload.completionSource).toBe('natural');
    expect(completedSignals[0].payload.finishReason).toBe('stop');
    expect(completedSignals[0].payload.summary).toBe('finished without calling done');
  });

  it('T9 (issue #131): an explicit done completion emits worker_completed WITHOUT the annotation', async () => {
    const { engine, signalQueue } = makeEngine();
    await engine.restore();

    engine.add(makeTask('t-nf-done'));
    const worker = lastWorker();
    await resolveAndSettle(worker, { status: 'completed', summary: 'explicit done summary' });

    const completedSignals = signalQueue
      .getUnreadSignals()
      .filter((s): s is Extract<ControllerSignal, { type: 'completed' }> => s.type === 'completed');
    expect(completedSignals).toHaveLength(1);
    expect(completedSignals[0].payload.completionSource).toBeUndefined();
    expect(completedSignals[0].payload.finishReason).toBeUndefined();
  });

  it('multiStage task: completes and parks worker in idle (not disposed)', async () => {
    const { engine } = makeEngine();
    await engine.restore();

    engine.add(makeTask('t1', { multiStage: true }));
    const worker = lastWorker();
    await resolveAndSettle(worker, { status: 'completed', summary: 'stage 1 done' });

    const active = engine.getActiveWorkers();
    expect(active).toHaveLength(1);
    expect(active[0].status).toBe('idle');
    expect(active[0].lastStageSummary).toBe('stage 1 done');
    expect(active[0].idleSinceMs).toBeTruthy();
    // Stage task is recorded as completed in history
    expect(engine.list('completed')).toHaveLength(1);
  });

  it('parked idle entry keeps taskId + taskTitle for the TUI label fallback', async () => {
    // The status bar falls back to ActiveWorkerInfo.taskTitle once the task
    // moved to history — the idle entry must carry it (and the task id the
    // row keying depends on) through the moveToIdle transition.
    const { engine } = makeEngine();
    await engine.restore();

    engine.add(makeTask('t9', { multiStage: true, title: 'Research stage' }));
    const worker = lastWorker();
    await resolveAndSettle(worker, { status: 'completed', summary: 's1' });

    const active = engine.getActiveWorkers();
    expect(active).toHaveLength(1);
    expect(active[0].status).toBe('idle');
    expect(active[0].taskId).toBe('t9');
    expect(active[0].taskTitle).toBe('Research stage');
  });

  it('failed multiStage task: does NOT park in idle (failure always disposes)', async () => {
    const { engine } = makeEngine();
    await engine.restore();

    engine.add(makeTask('t1', { multiStage: true }));
    const worker = lastWorker();
    await resolveAndSettle(worker, { status: 'failed', error: 'boom' });

    expect(engine.getActiveWorkers()).toHaveLength(0);
    expect(engine.list('failed')).toHaveLength(1);
  });

  it('assignToExistingWorker reuses an idle worker and resumes running', async () => {
    const { engine } = makeEngine();
    await engine.restore();

    // Stage 1: complete into idle
    engine.add(makeTask('t1', { multiStage: true }));
    const worker = lastWorker();
    await resolveAndSettle(worker, { status: 'completed', summary: 's1' });
    const idleId = engine.getActiveWorkers()[0].workerId;
    expect(engine.getActiveWorkers()[0].status).toBe('idle');

    // Stage 2: assign a follow-up task to the idle worker (same instance)
    const ok = engine.assignToExistingWorker(idleId, makeTask('t2'));
    expect(ok).toBe(true);
    expect(worker.run).toHaveBeenCalledTimes(2); // reused, not reconstructed

    const active = engine.getActiveWorkers();
    expect(active[0].status).toBe('running');
    expect(active[0].taskId).toBe('t2');

    // Regression (v0.5): the assigned task must be state-tracked — visible in
    // running, then history with its origin — not just executed invisibly.
    const running = engine.list('running').find((t) => t.id === 't2');
    expect(running).toBeTruthy();
    expect(running?.status).toBe('running');

    await resolveAndSettle(worker, { status: 'completed', summary: 's2' });
    const done = engine.list('completed').find((t) => t.id === 't2');
    expect(done?.status).toBe('completed');
    expect(done?.result).toBe('s2');
    expect(done?.assignedFromWorkerId).toBe(idleId);
    expect(engine.getWorkerRecord(idleId)).toMatchObject({
      phase: 'ended', reason: 'completed', taskIds: ['t1','t2'], latestTaskId: 't2',
    });
    expect(engine.listEndedWorkers({}).rows).toHaveLength(1);
  });

  it('assignToExistingWorker rejects a non-existent or running worker', () => {
    const { engine } = makeEngine();
    engine.restore();

    expect(engine.assignToExistingWorker('nope', makeTask('tx'))).toBe(false);

    // A running worker is not assignable
    engine.add(makeTask('t1', { multiStage: true }));
    const workerId = engine.getActiveWorkers()[0].workerId;
    expect(engine.validateIdleWorker(workerId)).not.toBeNull();
    expect(engine.assignToExistingWorker(workerId, makeTask('ty'))).toBe(false);
  });

  it('idle worker occupies a maxConcurrency slot', async () => {
    const { engine } = makeEngine(1); // concurrency = 1

    await engine.restore();
    engine.add(makeTask('t1', { multiStage: true }));
    const worker = lastWorker();
    await resolveAndSettle(worker, { status: 'completed', summary: 's1' });

    // Worker is idle → occupies the only slot. A new pending task must NOT spawn.
    expect(engine.getOccupiedSlots()).toBe(1);
    const before = constructedWorkers.length;
    engine.add(makeTask('t2'));
    expect(constructedWorkers.length).toBe(before); // no new worker constructed
    expect(worker.run).toHaveBeenCalledTimes(1);
  });

  it('idle worker is reaped after idleTimeoutMs and frees its slot', async () => {
    const { engine, signalQueue } = makeEngine(3, 5_000); // 5s idle TTL

    // Use fake timers for the whole test so the reaper timer is fake too.
    vi.useFakeTimers();
    await engine.restore();
    engine.add(makeTask('t1', { multiStage: true }));
    const worker = lastWorker();

    // Resolve the worker run; advanceTimersByTimeAsync flushes the microtask
    // continuation (handleDone → moveToIdle) plus any resulting timers.
    worker.resolveRun({ status: 'completed', summary: 's1' });
    await vi.advanceTimersByTimeAsync(0);
    expect(engine.getActiveWorkers()).toHaveLength(1);
    expect(engine.getActiveWorkers()[0].status).toBe('idle');

    // Advance past the idle TTL → reaper disposes the worker.
    const before = signalQueue.getUnreadSignals().length;
    await vi.advanceTimersByTimeAsync(6_000);

    expect(engine.getActiveWorkers()).toHaveLength(0);
    expect(engine.getOccupiedSlots()).toBe(0);
    // A 'cancelled' signal should have been emitted on dispose
    expect(signalQueue.getUnreadSignals().length).toBeGreaterThan(before);
  });

  it('reuse cancels the idle reaper timer', async () => {
    const { engine } = makeEngine(3, 5_000);

    vi.useFakeTimers();
    await engine.restore();
    engine.add(makeTask('t1', { multiStage: true }));
    const worker = lastWorker();
    worker.resolveRun({ status: 'completed', summary: 's1' });
    await vi.advanceTimersByTimeAsync(0);

    // Assign a follow-up before TTL expires
    const idleId = engine.getActiveWorkers()[0].workerId;
    expect(engine.assignToExistingWorker(idleId, makeTask('t2'))).toBe(true);

    // Advance well past the original TTL — worker should still be running, not disposed
    await vi.advanceTimersByTimeAsync(10_000);

    const active = engine.getActiveWorkers();
    expect(active).toHaveLength(1);
    expect(active[0].status).toBe('running');
  });

  it('abortByWorkerId disposes an idle worker manually', async () => {
    const { engine } = makeEngine();

    await engine.restore();
    engine.add(makeTask('t1', { multiStage: true }));
    const worker = lastWorker();
    await resolveAndSettle(worker, { status: 'completed', summary: 's1' });

    const idleId = engine.getActiveWorkers()[0].workerId;
    expect(engine.abortByWorkerId(idleId)).toBe(true);
    // Allow the deferred tracking cleanup (setTimeout 0) to run
    await new Promise((r) => setTimeout(r, 0));
    expect(engine.getActiveWorkers()).toHaveLength(0);
  });

  it('abortAll disposes idle workers and clears the active list', async () => {
    const { engine } = makeEngine();

    await engine.restore();
    engine.add(makeTask('t1', { multiStage: true }));
    const worker = lastWorker();
    await resolveAndSettle(worker, { status: 'completed', summary: 's1' });
    expect(engine.getActiveWorkers()).toHaveLength(1);

    engine.abortAll();
    expect(engine.getActiveWorkers()).toHaveLength(0);
    expect(engine.listEndedWorkers({}).rows[0].reason).toBe('shutdown');
  });
});

describe('TaskExecuteEngine — cancel semantics', () => {
  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'wayang-engine-test-'));
    constructedWorkers.length = 0;
    vi.useRealTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('cancelling a running task emits task_cancelled (not failed) and survives the aborted worker resolution', async () => {
    const { engine, signalQueue } = makeEngine();
    await engine.restore();

    engine.add(makeTask('t1'));
    const worker = lastWorker();
    expect(engine.cancel('t1')).toBe(true);

    // Task terminated as cancelled…
    expect(engine.list('cancelled')).toHaveLength(1);
    // …announced with the dedicated subtype, not a failure.
    const cancelledSignals = signalQueue.getUnreadSignals().filter(s => s.type === 'task_cancelled');
    expect(cancelledSignals).toHaveLength(1);
    expect(cancelledSignals[0].payload).toMatchObject({ taskId: 't1' });
    expect(signalQueue.getUnreadSignals().some(s => s.type === 'failed')).toBe(false);

    // The aborted worker resolves 'failed' afterwards — no failed signal, no
    // state override (task stays cancelled).
    await resolveAndSettle(worker, { status: 'failed', error: 'Aborted' });
    expect(engine.list('cancelled')).toHaveLength(1);
    expect(engine.list('failed')).toHaveLength(0);
    expect(signalQueue.getUnreadSignals().some(s => s.type === 'failed')).toBe(false);
    expect(engine.getActiveWorkers()).toHaveLength(0);
  });

  it('cancelling a running task suppresses even a race-completed worker resolution', async () => {
    const { engine, signalQueue } = makeEngine();
    await engine.restore();

    engine.add(makeTask('t1'));
    const worker = lastWorker();
    engine.cancel('t1');

    await resolveAndSettle(worker, { status: 'completed', summary: 'done too late' });
    expect(engine.list('cancelled')).toHaveLength(1);
    expect(engine.list('completed')).toHaveLength(0);
    expect(signalQueue.getUnreadSignals().some(s => s.type === 'completed')).toBe(false);
  });

  it('cancelling a pending task emits task_cancelled without spawning a worker', async () => {
    const { engine, signalQueue } = makeEngine(0); // maxConcurrency 0 → stays pending
    await engine.restore();

    engine.add(makeTask('t1'));
    expect(constructedWorkers).toHaveLength(0);
    expect(engine.cancel('t1')).toBe(true);

    expect(engine.list('pending')).toHaveLength(0);
    expect(engine.list('cancelled')).toHaveLength(1);
    const cancelledSignals = signalQueue.getUnreadSignals().filter(s => s.type === 'task_cancelled');
    expect(cancelledSignals).toHaveLength(1);
    expect(cancelledSignals[0].payload).toMatchObject({ taskId: 't1' });
  });

  it('a genuinely failed task still emits failed (cancel path does not shadow real failures)', async () => {
    const { engine, signalQueue } = makeEngine();
    await engine.restore();

    engine.add(makeTask('t1'));
    const worker = lastWorker();
    await resolveAndSettle(worker, { status: 'failed', error: 'boom' });

    expect(engine.list('failed')).toHaveLength(1);
    const failedSignals = signalQueue.getUnreadSignals().filter(s => s.type === 'failed');
    expect(failedSignals).toHaveLength(1);
    expect(signalQueue.getUnreadSignals().some(s => s.type === 'task_cancelled')).toBe(false);
  });
});

describe('TaskExecuteEngine — worker transcript id', () => {
  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'wayang-engine-test-'));
    constructedWorkers.length = 0;
    vi.useRealTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('stamps workerTranscriptId on the running task and keeps it in history after completion', async () => {
    const { engine } = makeEngine();
    await engine.restore();

    engine.add(makeTask('t1'));
    const worker = lastWorker();
    const engineId = engine.getActiveWorkers()[0].workerId;
    expect(engineId).toMatch(/^w-/);

    // The task remembers both ids: the engine worker id and the instance's own
    // id (the persistence group's name). The engine exposes the mapping while
    // it tracks the worker.
    expect(worker.id).toMatch(/^fake-/);
    expect(engine.get('t1')?.workerSessionId).toBe(engineId);
    expect(engine.get('t1')?.workerTranscriptId).toBe(worker.id);

    // The conversation is reachable by engine worker id, live or not.
    worker.conversation = [{ type: 'user', uuid: 'u-1' } as any];
    expect(engine.resolveWorkerConversation(engineId)?.readAll()).toEqual([{ type: 'user', uuid: 'u-1' }]);

    await resolveAndSettle(worker, { status: 'completed', summary: 'done' });

    // After disposal the live instance is gone, but the persisted task field
    // still locates the conversation.
    expect(engine.getWorkerAgentState(engineId)).toBeNull();
    const done = engine.list('completed').find(t => t.id === 't1');
    expect(done?.workerSessionId).toBe(engineId);
    expect(done?.workerTranscriptId).toBe(worker.id);
  });

  it('assignToExistingWorker stamps the reused worker\'s transcript id on the new task', async () => {
    const { engine } = makeEngine();
    await engine.restore();

    engine.add(makeTask('t1', { multiStage: true }));
    const worker = lastWorker();
    await resolveAndSettle(worker, { status: 'completed', summary: 'stage 1' });

    const engineId = engine.getActiveWorkers()[0].workerId;
    expect(engine.assignToExistingWorker(engineId, makeTask('t2'))).toBe(true);

    const t2 = engine.get('t2');
    expect(t2?.status).toBe('running');
    expect(t2?.workerSessionId).toBe(engineId);
    expect(t2?.workerTranscriptId).toBe(worker.id);
    // Same instance keeps the same conversation across stages.
    expect(engine.resolveWorkerConversation(engineId)).toBeDefined();
  });
});

describe('TaskExecuteEngine — dispatch lifecycle signals (issue #30)', () => {
  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'wayang-engine-test-'));
    constructedWorkers.length = 0;
    vi.useRealTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    rmSync(tempDir, { recursive: true, force: true });
  });

  /** All enqueued signals so far, oldest first. */
  function allSignals(signalQueue: SignalQueue) {
    return signalQueue.getSnapshot<ControllerSignal[]>('signals');
  }

  it('immediate schedule: worker_started (reused=false) emitted, no task_queued, add() returns the worker id', async () => {
    const { engine, signalQueue } = makeEngine();
    await engine.restore();

    const workerId = engine.add(makeTask('t1', { title: 'Solo task' }));

    // The returned id is the engine worker id now stamped on the task.
    expect(workerId).toMatch(/^w-/);
    expect(engine.get('t1')?.workerSessionId).toBe(workerId);

    const sigs = allSignals(signalQueue);
    const started = sigs.filter(s => s.type === 'worker_started');
    expect(started).toHaveLength(1);
    expect(started[0]!.source).toBe('worker');
    expect(started[0]!.payload).toMatchObject({
      taskId: 't1',
      workerId,
      taskTitle: 'Solo task',
      workerType: 'puppet',
      reused: false,
    });
    // Scheduled right away — no queued signal.
    expect(sigs.filter(s => s.type === 'task_queued')).toHaveLength(0);
  });

  it('concurrency full: task_queued emitted exactly once with task-only payload, add() returns undefined', async () => {
    const { engine, signalQueue } = makeEngine(1);
    await engine.restore();

    engine.add(makeTask('t1'));
    expect(allSignals(signalQueue).filter(s => s.type === 'worker_started')).toHaveLength(1);

    const second = engine.add(makeTask('t2', { title: 'Queued task' }));
    expect(second).toBeUndefined();

    const queued = allSignals(signalQueue).filter(s => s.type === 'task_queued');
    expect(queued).toHaveLength(1);
    expect(queued[0]!.source).toBe('system');
    expect(queued[0]!.payload).toMatchObject({
      taskId: 't2',
      taskTitle: 'Queued task',
      workerType: 'puppet',
    });
    // No worker exists yet — the payload must not claim one.
    expect(queued[0]!.payload).not.toHaveProperty('workerId');

    // The queued task stays pending and no worker was constructed for it.
    expect(engine.list('pending').map(t => t.id)).toEqual(['t2']);
    expect(constructedWorkers).toHaveLength(1);
  });

  it('queued task emits worker_started (not another task_queued) once a slot frees', async () => {
    const { engine, signalQueue } = makeEngine(1);
    await engine.restore();

    engine.add(makeTask('t1'));
    const firstWorker = lastWorker();
    expect(engine.add(makeTask('t2'))).toBeUndefined();

    // Finish t1 → slot frees → t2 starts automatically.
    await resolveAndSettle(firstWorker, { status: 'completed', summary: 'done' });

    const sigs = allSignals(signalQueue);
    const started = sigs.filter(s => s.type === 'worker_started');
    expect(started).toHaveLength(2);
    expect(started[1]!.payload).toMatchObject({ taskId: 't2', reused: false });
    expect(started[1]!.payload).toHaveProperty('workerId');
    // Still exactly one queued signal — scheduling does not re-announce it.
    expect(sigs.filter(s => s.type === 'task_queued')).toHaveLength(1);
    expect(engine.get('t2')?.status).toBe('running');
  });

  it('idle worker reuse: worker_started carries reused=true and the reused worker id', async () => {
    const { engine, signalQueue } = makeEngine();
    await engine.restore();

    engine.add(makeTask('t1', { multiStage: true }));
    const worker = lastWorker();
    await resolveAndSettle(worker, { status: 'completed', summary: 'stage 1' });

    const engineId = engine.getActiveWorkers()[0]!.workerId;
    expect(engine.assignToExistingWorker(engineId, makeTask('t2'))).toBe(true);

    const started = allSignals(signalQueue).filter(s => s.type === 'worker_started');
    expect(started).toHaveLength(2);
    expect(started[1]!.payload).toMatchObject({
      taskId: 't2',
      workerId: engineId,
      reused: true,
    });
  });

  it('spawn failure: existing failed signal only — no worker_started, no task_queued', async () => {
    const { engine, signalQueue } = makeEngine();
    await engine.restore();

    // Unknown worker type slips past validation → createWorker throws inside
    // spawnWorker, before the started signal would be emitted.
    engine.add(makeTask('t1', { workerType: 'no-such-worker' }));
    for (let i = 0; i < 5; i++) {
      await new Promise((r) => setTimeout(r, 0));
    }

    const types = allSignals(signalQueue).map(s => s.type);
    expect(types).toContain('failed');
    expect(types).not.toContain('worker_started');
    expect(types).not.toContain('task_queued');
    expect(engine.list('failed')).toHaveLength(1);
  });
});

describe('TaskExecuteEngine — restore workspace backfill', () => {
  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'wayang-engine-restore-'));
    constructedWorkers.length = 0;
    vi.useRealTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    rmSync(tempDir, { recursive: true, force: true });
  });

  /** Write a tasks.json fixture into the session dir (tempDir == sessionDir). */
  function writeTasksFile(tasks: { pending?: any[]; running?: any[]; history?: any[] }): void {
    writeFileSync(
      join(tempDir, 'tasks.json'),
      JSON.stringify({ pending: [], running: [], history: [], ...tasks }),
    );
  }

  const fallback = { path: '/canonical/ws-a', slug: 'ws-a' };

  it('backfills a workspace onto legacy tasks that have none', async () => {
    writeTasksFile({
      pending: [makeTask('legacy-pending')],
      history: [makeTask('legacy-history', { status: 'completed' })],
    });

    const { engine } = makeEngine();
    await engine.restore(fallback);

    expect(engine.list('pending')[0]!.workspace).toEqual(fallback);
    expect(engine.list('completed').find(t => t.id === 'legacy-history')!.workspace).toEqual(fallback);
  });

  it('does not overwrite a task that already has a workspace', async () => {
    const own = { path: '/canonical/ws-b', slug: 'ws-b' };
    writeTasksFile({
      pending: [makeTask('stamped', { workspace: own }), makeTask('legacy')],
    });

    const { engine } = makeEngine();
    await engine.restore(fallback);

    const byId = new Map(engine.list('pending').map(t => [t.id, t]));
    expect(byId.get('stamped')!.workspace).toEqual(own);
    expect(byId.get('legacy')!.workspace).toEqual(fallback);
  });

  it('is idempotent across repeated restores and never writes the backfill to disk', async () => {
    writeTasksFile({ pending: [makeTask('legacy')] });

    const { engine } = makeEngine();
    await engine.restore(fallback);
    const firstRead = engine.list('pending')[0]!.workspace;
    await engine.restore(fallback);

    expect(engine.list('pending')[0]!.workspace).toEqual(firstRead);
    expect(firstRead).toEqual(fallback);

    // The in-memory backfill must not have been persisted.
    const onDisk = JSON.parse(readFileSync(join(tempDir, 'tasks.json'), 'utf-8'));
    expect(onDisk.pending[0].workspace).toBeUndefined();
  });

  it('leaves tasks without a workspace untouched when no fallback is supplied', async () => {
    writeTasksFile({ pending: [makeTask('legacy')] });

    const { engine } = makeEngine();
    await engine.restore();

    expect(engine.list('pending')[0]!.workspace).toBeUndefined();
  });
});
