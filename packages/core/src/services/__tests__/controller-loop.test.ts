import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ControllerLoop, type HeartbeatProvider } from '@/services/controller-loop';

function createMocks() {
  const signalQueue = {
    dequeueUnread: vi.fn().mockReturnValue([]),
    waitForSignal: vi.fn().mockResolvedValue(undefined),
    enqueue: vi.fn(),
  };
  const controllerAgent = {
    run: vi.fn().mockImplementation(() => (async function* () {
      yield 'ok';
      return { text: 'ok' };
    })()),
    needsCompaction: vi.fn().mockReturnValue(false),
    hasCompactionInFlight: vi.fn().mockReturnValue(false),
    hasCompactionQueued: vi.fn().mockReturnValue(false),
    settleQueuedCompaction: vi.fn(),
    failQueuedCompaction: vi.fn(),
    reportError: vi.fn(),
    consumeReportedCompactionFailure: vi.fn().mockReturnValue(false),
  };
  const heartbeat: HeartbeatProvider = {
    getRunningCount: vi.fn().mockReturnValue(0),
    getActiveWorkers: vi.fn().mockReturnValue([]),
    getPendingCount: vi.fn().mockReturnValue(0),
  };
  const ctx = {
    abortController: new AbortController(),
    hooks: {
      on: vi.fn().mockReturnValue(() => {}),
      emit: vi.fn(),
    },
    logger: {
      info: vi.fn(),
      debug: vi.fn(),
      error: vi.fn(),
    },
  };
  return { signalQueue, controllerAgent, heartbeat, ctx };
}

function createLoop(mocks: ReturnType<typeof createMocks>, opts?: { heartbeatIntervalMs?: number }) {
  return new ControllerLoop(
    mocks.ctx as any,
    mocks.signalQueue as any,
    mocks.controllerAgent as any,
    mocks.heartbeat,
    opts,
  );
}

describe('ControllerLoop', () => {
  let mocks: ReturnType<typeof createMocks>;

  beforeEach(() => {
    mocks = createMocks();
  });

  it('should dequeue signals and execute them', async () => {
    const signals = [{ id: '1', source: 'user', type: 'input', payload: { text: 'hello' } }];
    let callCount = 0;
    mocks.signalQueue.dequeueUnread.mockImplementation(() => {
      callCount++;
      if (callCount === 1) return signals;
      mocks.ctx.abortController.abort();
      return [];
    });

    await createLoop(mocks).start();
    expect(mocks.controllerAgent.run).toHaveBeenCalledWith(signals);
  });

  // --- issue #101: the cold-start compaction runs here, after NOTIFY.READY ---

  it('cold-start: compacts on the first iteration, before it dequeues any signal', async () => {
    let release!: () => void;
    const performCompaction = vi.fn().mockReturnValue(new Promise<void>((resolve) => { release = resolve; }));
    (mocks.controllerAgent as typeof mocks.controllerAgent & { performCompaction: typeof performCompaction }).performCompaction = performCompaction;
    mocks.controllerAgent.needsCompaction.mockReturnValueOnce(true);
    mocks.signalQueue.dequeueUnread.mockImplementation(() => {
      mocks.ctx.abortController.abort();
      return [];
    });

    const started = createLoop(mocks).start();

    // The compaction is running (it reached its first await inside start()),
    // and nothing has been dequeued yet — no signal is processed against the
    // overflowing context.
    expect(performCompaction).toHaveBeenCalledTimes(1);
    expect(mocks.signalQueue.dequeueUnread).not.toHaveBeenCalled();
    expect(mocks.ctx.logger.info).toHaveBeenCalledWith('Cold-start: inherited context exceeds budget, compacting');

    release();
    await started;

    expect(mocks.signalQueue.dequeueUnread).toHaveBeenCalledTimes(1);
  });

  it('a later compaction keeps its regular log line', async () => {
    const performCompaction = vi.fn().mockResolvedValue(undefined);
    (mocks.controllerAgent as typeof mocks.controllerAgent & { performCompaction: typeof performCompaction }).performCompaction = performCompaction;
    mocks.controllerAgent.needsCompaction.mockReturnValueOnce(false).mockReturnValueOnce(true);
    let calls = 0;
    mocks.signalQueue.dequeueUnread.mockImplementation(() => {
      calls += 1;
      if (calls >= 3) mocks.ctx.abortController.abort();
      return [];
    });
    mocks.signalQueue.waitForSignal.mockImplementation(() => {
      if (calls >= 3) mocks.ctx.abortController.abort();
      return Promise.resolve();
    });

    await createLoop(mocks).start();

    expect(performCompaction).toHaveBeenCalledTimes(1);
    expect(mocks.ctx.logger.info).toHaveBeenCalledWith('Context full, triggering compaction');
  });

  // --- a compaction started elsewhere (context ring, /compact) is awaited, threshold or not ---

  it('waits for a compaction in flight even when the context is under the threshold', async () => {
    let release!: () => void;
    const performCompaction = vi.fn().mockReturnValue(new Promise<void>((resolve) => { release = resolve; }));
    (mocks.controllerAgent as typeof mocks.controllerAgent & { performCompaction: typeof performCompaction }).performCompaction = performCompaction;
    mocks.controllerAgent.hasCompactionInFlight.mockReturnValue(true);
    // Under the threshold the whole time: only the in-flight run makes it wait.
    mocks.signalQueue.dequeueUnread.mockImplementation(() => {
      mocks.ctx.abortController.abort();
      return [];
    });

    const started = createLoop(mocks).start();
    await Promise.resolve();

    expect(performCompaction).toHaveBeenCalledTimes(1);
    expect(mocks.signalQueue.dequeueUnread).not.toHaveBeenCalled();
    expect(mocks.controllerAgent.run).not.toHaveBeenCalled();
    expect(mocks.ctx.logger.info).toHaveBeenCalledWith('Compaction in flight, waiting for it before processing signals');
    expect(mocks.ctx.logger.info).not.toHaveBeenCalledWith('Context full, triggering compaction');

    release();
    await started;

    expect(mocks.signalQueue.dequeueUnread).toHaveBeenCalledTimes(1);
  });

  it('an in-flight compaction on top of a full context keeps the regular log line', async () => {
    const performCompaction = vi.fn().mockResolvedValue(undefined);
    (mocks.controllerAgent as typeof mocks.controllerAgent & { performCompaction: typeof performCompaction }).performCompaction = performCompaction;
    mocks.controllerAgent.hasCompactionInFlight.mockReturnValue(true);
    mocks.controllerAgent.needsCompaction.mockReturnValue(true);
    let calls = 0;
    mocks.signalQueue.dequeueUnread.mockImplementation(() => {
      calls += 1;
      if (calls >= 3) mocks.ctx.abortController.abort();
      return [];
    });
    mocks.signalQueue.waitForSignal.mockImplementation(() => {
      if (calls >= 3) mocks.ctx.abortController.abort();
      return Promise.resolve();
    });

    await createLoop(mocks).start();

    expect(mocks.ctx.logger.info).toHaveBeenCalledWith('Context full, triggering compaction');
    expect(mocks.ctx.logger.info).not.toHaveBeenCalledWith('Compaction in flight, waiting for it before processing signals');
  });

  it('does not wait when nothing is in flight and the context is under the threshold', async () => {
    const performCompaction = vi.fn().mockResolvedValue(undefined);
    (mocks.controllerAgent as typeof mocks.controllerAgent & { performCompaction: typeof performCompaction }).performCompaction = performCompaction;
    mocks.signalQueue.dequeueUnread.mockImplementation(() => {
      mocks.ctx.abortController.abort();
      return [];
    });

    await createLoop(mocks).start();

    expect(performCompaction).not.toHaveBeenCalled();
    expect(mocks.ctx.logger.info).not.toHaveBeenCalledWith('Compaction in flight, waiting for it before processing signals');
  });

  // --- compaction-queue-mid-turn: a request queued during a turn runs at the gate, before any signal ---

  it('a request queued during a turn compacts before anything is dequeued, and its waiters get that run\'s outcome', async () => {
    const outcome = { outcome: 'summarized' };
    const order: string[] = [];
    const performCompaction = vi.fn().mockImplementation(async () => { order.push('compact'); return outcome; });
    (mocks.controllerAgent as typeof mocks.controllerAgent & { performCompaction: typeof performCompaction }).performCompaction = performCompaction;
    mocks.controllerAgent.hasCompactionQueued.mockReturnValue(true);
    mocks.signalQueue.dequeueUnread.mockImplementation(() => {
      order.push('dequeue');
      mocks.ctx.abortController.abort();
      return [];
    });

    await createLoop(mocks).start();

    // Compaction first, dequeue after — a message sent during the turn is processed on the compacted context.
    expect(order).toEqual(['compact', 'dequeue']);
    expect(mocks.controllerAgent.settleQueuedCompaction).toHaveBeenCalledWith(outcome);
    expect(mocks.controllerAgent.failQueuedCompaction).not.toHaveBeenCalled();
    expect(mocks.ctx.logger.info).toHaveBeenCalledWith('Compaction queued during the last turn, running it now');
    expect(mocks.ctx.logger.info).not.toHaveBeenCalledWith('Context full, triggering compaction');
  });

  it('one compaction satisfies the automatic and the queued manual case alike', async () => {
    const outcome = { outcome: 'summarized' };
    const performCompaction = vi.fn().mockResolvedValue(outcome);
    (mocks.controllerAgent as typeof mocks.controllerAgent & { performCompaction: typeof performCompaction }).performCompaction = performCompaction;
    mocks.controllerAgent.hasCompactionQueued.mockReturnValue(true);
    mocks.controllerAgent.needsCompaction.mockReturnValue(true);
    mocks.signalQueue.dequeueUnread.mockImplementation(() => {
      mocks.ctx.abortController.abort();
      return [];
    });

    await createLoop(mocks).start();

    expect(performCompaction).toHaveBeenCalledTimes(1);
    expect(mocks.controllerAgent.settleQueuedCompaction).toHaveBeenCalledTimes(1);
    // The automatic case keeps its regular log line (the first iteration is the cold start).
    expect(mocks.ctx.logger.info).toHaveBeenCalledWith('Cold-start: inherited context exceeds budget, compacting');
    expect(mocks.ctx.logger.info).not.toHaveBeenCalledWith('Compaction queued during the last turn, running it now');
  });

  it('does not go back to sleep while a request is queued after a turn: the next gate runs it right away', async () => {
    const performCompaction = vi.fn().mockResolvedValue({ outcome: 'summarized' });
    (mocks.controllerAgent as typeof mocks.controllerAgent & { performCompaction: typeof performCompaction }).performCompaction = performCompaction;
    const signals = [{ id: '1', source: 'user', type: 'input', payload: { text: 'hello' } }];
    let dequeues = 0;
    mocks.signalQueue.dequeueUnread.mockImplementation(() => {
      dequeues += 1;
      return dequeues === 1 ? signals : [];
    });
    // Not queued at the first gate; queued during the turn (true after run() and at the next
    // gate); cleared once the gate's compaction settled it.
    mocks.controllerAgent.hasCompactionQueued
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(true)
      .mockReturnValueOnce(true)
      .mockReturnValueOnce(false);
    mocks.signalQueue.waitForSignal.mockImplementation(() => {
      mocks.ctx.abortController.abort();
      return Promise.resolve();
    });

    await createLoop(mocks).start();

    expect(mocks.controllerAgent.run).toHaveBeenCalledWith(signals);
    // No wait between the turn and the compaction: the one wait comes after it.
    expect(performCompaction).toHaveBeenCalledTimes(1);
    expect(mocks.signalQueue.waitForSignal).toHaveBeenCalledTimes(1);
  });

  it('when the gate compaction throws, the queued waiters are failed and the error still reaches the loop catch', async () => {
    const err = new Error('summarizer down');
    const performCompaction = vi.fn().mockRejectedValue(err);
    (mocks.controllerAgent as typeof mocks.controllerAgent & { performCompaction: typeof performCompaction }).performCompaction = performCompaction;
    mocks.controllerAgent.hasCompactionQueued.mockReturnValue(true);
    // Nothing is dequeued on this path (the gate throws first): stop the loop
    // from the loop's own catch, the way a shutdown would.
    mocks.controllerAgent.reportError.mockImplementation(() => mocks.ctx.abortController.abort());

    await createLoop(mocks).start();

    expect(mocks.controllerAgent.failQueuedCompaction).toHaveBeenCalledWith(err);
    expect(mocks.controllerAgent.settleQueuedCompaction).not.toHaveBeenCalled();
    expect(mocks.controllerAgent.reportError).toHaveBeenCalledTimes(1);
    expect(mocks.signalQueue.dequeueUnread).not.toHaveBeenCalled();
  });

  it('a turn that throws does not drop the request queued during it: the next gate compacts and settles the waiters', async () => {
    const outcome = { outcome: 'summarized' };
    const order: string[] = [];
    const performCompaction = vi.fn().mockImplementation(async () => { order.push('compact'); return outcome; });
    (mocks.controllerAgent as typeof mocks.controllerAgent & { performCompaction: typeof performCompaction }).performCompaction = performCompaction;
    const signals = [{ id: '1', source: 'user', type: 'input', payload: { text: 'hello' } }];
    let dequeues = 0;
    mocks.signalQueue.dequeueUnread.mockImplementation(() => {
      dequeues += 1;
      return dequeues === 1 ? signals : [];
    });
    // Queued while the turn ran (the user hit /compact), and still queued when
    // the loop comes back from the catch; cleared once the gate settled it.
    let queued = false;
    mocks.controllerAgent.hasCompactionQueued.mockImplementation(() => queued);
    mocks.controllerAgent.run.mockImplementation(async () => {
      queued = true;
      order.push('turn failed');
      throw new Error('model down');
    });
    mocks.controllerAgent.reportError.mockImplementation(() => { order.push('reportError'); });
    mocks.controllerAgent.settleQueuedCompaction.mockImplementation(() => { queued = false; });
    mocks.signalQueue.waitForSignal.mockImplementation(() => {
      mocks.ctx.abortController.abort();
      return Promise.resolve();
    });

    await createLoop(mocks).start();

    expect(order).toEqual(['turn failed', 'reportError', 'compact']);
    // The failed turn is reported once, not retried; its queued request still ran.
    expect(mocks.controllerAgent.run).toHaveBeenCalledTimes(1);
    expect(mocks.controllerAgent.reportError).toHaveBeenCalledTimes(1);
    expect(mocks.controllerAgent.reportError).toHaveBeenCalledWith('model down');
    expect(performCompaction).toHaveBeenCalledTimes(1);
    expect(mocks.controllerAgent.settleQueuedCompaction).toHaveBeenCalledWith(outcome);
    expect(mocks.controllerAgent.failQueuedCompaction).not.toHaveBeenCalled();
    // Compacted before anything else was dequeued; then to sleep.
    expect(dequeues).toBe(2);
    expect(mocks.signalQueue.waitForSignal).toHaveBeenCalledTimes(1);
  });

  it('a compaction the user requested while idle writes one error line: the gate joining it does not report again', async () => {
    const err = new Error('summarizer down');
    const performCompaction = vi.fn().mockRejectedValue(err);
    (mocks.controllerAgent as typeof mocks.controllerAgent & { performCompaction: typeof performCompaction }).performCompaction = performCompaction;
    mocks.controllerAgent.hasCompactionInFlight.mockReturnValue(true);
    // requestCompaction() already wrote the line for this failure.
    mocks.controllerAgent.consumeReportedCompactionFailure.mockReturnValue(true);
    // Stop the loop from its own catch, the way a shutdown would.
    mocks.ctx.logger.error.mockImplementation(() => mocks.ctx.abortController.abort());

    await createLoop(mocks).start();

    expect(mocks.controllerAgent.consumeReportedCompactionFailure).toHaveBeenCalledWith(err);
    expect(mocks.controllerAgent.reportError).not.toHaveBeenCalled();
    expect(mocks.ctx.logger.error).toHaveBeenCalledTimes(1);
  });

  it('should emit controller:loop-start and controller:loop-end hooks', async () => {
    const emitted: Array<{ hook: string; payload: any }> = [];
    mocks.ctx.hooks.on.mockImplementation((_hook: string) => () => {});
    mocks.ctx.hooks.emit.mockImplementation((hook: string, payload: any) => {
      emitted.push({ hook, payload });
    });

    const signals = [{ id: '1', source: 'user', type: 'input', payload: { text: 'hello' } }];
    let callCount = 0;
    mocks.signalQueue.dequeueUnread.mockImplementation(() => {
      callCount++;
      if (callCount === 1) return signals;
      mocks.ctx.abortController.abort();
      return [];
    });

    await createLoop(mocks).start();
    expect(emitted.some(e => e.hook === 'controller:loop-start')).toBe(true);
    expect(emitted.some(e => e.hook === 'controller:loop-end')).toBe(true);
  });

  it('should subscribe to hooks on start', async () => {
    mocks.signalQueue.waitForSignal.mockImplementation(async () => {
      mocks.ctx.abortController.abort();
    });

    await createLoop(mocks).start();
    expect(mocks.ctx.hooks.on).toHaveBeenCalledWith('controller:loop-end', expect.any(Function));
    expect(mocks.ctx.hooks.on).toHaveBeenCalledWith('signal:enqueued', expect.any(Function));
  });

  it('should wait for signals when queue is empty', async () => {
    let waitCount = 0;
    mocks.signalQueue.waitForSignal.mockImplementation(async () => {
      waitCount++;
      if (waitCount >= 2) mocks.ctx.abortController.abort();
    });

    await createLoop(mocks).start();
    expect(mocks.signalQueue.waitForSignal).toHaveBeenCalled();
  });

  it('should stop when aborted during waitForSignal', async () => {
    mocks.signalQueue.waitForSignal.mockImplementation(async () => {
      mocks.ctx.abortController.abort();
    });

    await createLoop(mocks).start();
    expect(mocks.ctx.abortController.signal.aborted).toBe(true);
  });

  it('should handle errors and continue loop', async () => {
    let dequeueCount = 0;
    mocks.signalQueue.dequeueUnread.mockImplementation(() => {
      dequeueCount++;
      if (dequeueCount === 1) throw new Error('test error');
      mocks.ctx.abortController.abort();
      return [];
    });

    await createLoop(mocks).start();
    expect(mocks.ctx.logger.error).toHaveBeenCalled();
  });

  it('should break on error if aborted', async () => {
    mocks.signalQueue.dequeueUnread.mockImplementation(() => {
      mocks.ctx.abortController.abort();
      throw new Error('test error');
    });

    await createLoop(mocks).start();
    expect(mocks.ctx.logger.error).not.toHaveBeenCalled();
  });
});

describe('ControllerLoop heartbeat', () => {
  let mocks: ReturnType<typeof createMocks>;
  let idleHandler: ((payload: { lastWakeAt: number }) => void) | null;
  let signalEnqueuedHandler: (() => void) | null;

  beforeEach(() => {
    vi.useFakeTimers();
    mocks = createMocks();
    idleHandler = null;
    signalEnqueuedHandler = null;

    mocks.ctx.hooks.on.mockImplementation((hook: string, fn: any) => {
      if (hook === 'controller:loop-end') idleHandler = fn;
      if (hook === 'signal:enqueued') signalEnqueuedHandler = fn;
      return () => {};
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  async function startLoop(opts?: { heartbeatIntervalMs?: number }) {
    mocks.signalQueue.waitForSignal.mockImplementation(async () => {
      mocks.ctx.abortController.abort();
    });
    const loop = createLoop(mocks, opts);
    await loop.start();
    return loop;
  }

  it('should inject heartbeat after idle interval when workers are running', async () => {
    vi.mocked(mocks.heartbeat.getRunningCount).mockReturnValue(1);
    vi.mocked(mocks.heartbeat.getActiveWorkers).mockReturnValue([
      { workerId: 'w1', taskId: 't1', taskTitle: 'Test', workerType: 'puppet', startedAt: Date.now() - 5000, emoji: '🧸', status: 'running' },
    ]);

    await startLoop({ heartbeatIntervalMs: 10_000 });
    idleHandler!({ lastWakeAt: Date.now() });

    expect(mocks.signalQueue.enqueue).not.toHaveBeenCalled();
    vi.advanceTimersByTime(10_000);
    expect(mocks.signalQueue.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({ source: 'system', type: 'heartbeat' }),
    );
  });

  it('should NOT inject heartbeat when no workers are running', async () => {
    vi.mocked(mocks.heartbeat.getRunningCount).mockReturnValue(0);

    await startLoop({ heartbeatIntervalMs: 10_000 });
    idleHandler!({ lastWakeAt: Date.now() });
    vi.advanceTimersByTime(30_000);

    expect(mocks.signalQueue.enqueue).not.toHaveBeenCalled();
  });

  it('should reset timer when signal:enqueued fires', async () => {
    vi.mocked(mocks.heartbeat.getRunningCount).mockReturnValue(1);
    vi.mocked(mocks.heartbeat.getActiveWorkers).mockReturnValue([
      { workerId: 'w1', taskId: 't1', taskTitle: 'Test', workerType: 'puppet', startedAt: Date.now(), emoji: '🧸', status: 'running' },
    ]);

    await startLoop({ heartbeatIntervalMs: 30_000 });
    idleHandler!({ lastWakeAt: Date.now() });

    vi.advanceTimersByTime(20_000);
    signalEnqueuedHandler!();

    vi.advanceTimersByTime(10_000);
    expect(mocks.signalQueue.enqueue).not.toHaveBeenCalled();
  });

  it('should clean up timer on shutdown', async () => {
    vi.mocked(mocks.heartbeat.getRunningCount).mockReturnValue(1);
    vi.mocked(mocks.heartbeat.getActiveWorkers).mockReturnValue([
      { workerId: 'w1', taskId: 't1', taskTitle: 'Test', workerType: 'puppet', startedAt: Date.now(), emoji: '🧸', status: 'running' },
    ]);

    const loop = await startLoop({ heartbeatIntervalMs: 10_000 });
    idleHandler!({ lastWakeAt: Date.now() });
    loop.shutdown();

    vi.advanceTimersByTime(30_000);
    expect(mocks.signalQueue.enqueue).not.toHaveBeenCalled();
  });

  it('should include worker details in heartbeat payload', async () => {
    const startedAt = Date.now() - 15_000;
    vi.mocked(mocks.heartbeat.getRunningCount).mockReturnValue(1);
    vi.mocked(mocks.heartbeat.getPendingCount).mockReturnValue(2);
    vi.mocked(mocks.heartbeat.getActiveWorkers).mockReturnValue([
      { workerId: 'w1', taskId: 't1', taskTitle: 'Write code', workerType: 'puppet', startedAt, emoji: '🧸', status: 'running' },
    ]);

    await startLoop({ heartbeatIntervalMs: 10_000 });
    idleHandler!({ lastWakeAt: Date.now() });
    vi.advanceTimersByTime(10_000);

    const call = mocks.signalQueue.enqueue.mock.calls[0][0];
    expect(call.payload.workers).toHaveLength(1);
    expect(call.payload.workers[0].taskTitle).toBe('Write code');
    expect(call.payload.workers[0].workerType).toBe('puppet');
    expect(call.payload.pendingTaskCount).toBe(2);
    expect(call.payload.idleSinceMs).toBeGreaterThanOrEqual(10_000);
  });

  it('should carry lastActivityAt and currentTool so a stall is visible without a tool call', async () => {
    const startedAt = Date.now() - 15_000;
    const lastActivityAt = Date.now() - 60_000;
    vi.mocked(mocks.heartbeat.getRunningCount).mockReturnValue(1);
    vi.mocked(mocks.heartbeat.getActiveWorkers).mockReturnValue([
      { workerId: 'w1', taskId: 't1', taskTitle: 'Write code', workerType: 'claude-code', startedAt, emoji: '🤖', status: 'running' },
    ]);
    mocks.heartbeat.getWorkerActivity = vi.fn().mockReturnValue({ lastActivityAt, currentTool: 'bash' });

    await startLoop({ heartbeatIntervalMs: 10_000 });
    idleHandler!({ lastWakeAt: Date.now() });
    vi.advanceTimersByTime(10_000);

    const worker = mocks.signalQueue.enqueue.mock.calls[0][0].payload.workers[0];
    expect(worker.currentTool).toBe('bash');
    expect(worker.lastActivityAt).toBe(lastActivityAt);
    expect(worker.lastActivityAgoMs).toBeGreaterThanOrEqual(60_000);
  });

  it('should omit activity fields when no activity provider is wired', async () => {
    vi.mocked(mocks.heartbeat.getRunningCount).mockReturnValue(1);
    vi.mocked(mocks.heartbeat.getActiveWorkers).mockReturnValue([
      { workerId: 'w1', taskId: 't1', taskTitle: 'Write code', workerType: 'puppet', startedAt: Date.now(), emoji: '🧸', status: 'running' },
    ]);

    await startLoop({ heartbeatIntervalMs: 10_000 });
    idleHandler!({ lastWakeAt: Date.now() });
    vi.advanceTimersByTime(10_000);

    const worker = mocks.signalQueue.enqueue.mock.calls[0][0].payload.workers[0];
    expect(worker.lastActivityAt).toBeUndefined();
    expect(worker.currentTool).toBeUndefined();
  });
});
