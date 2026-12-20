import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { join } from 'node:path';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { Supervisor } from '@/services/supervisor';
import { normalizeWorkspacePath, workspaceSlugFromPath } from '@/infra/workspace-registry';
import { SessionLockedError } from '@/infra/session-lock';
import type { TaskDetail } from '@wayang-ai/protocol';
import type { WayangConfig } from '@wayang-ai/protocol';

// --- Helpers ---

const providerConfig = {
  baseURL: 'http://localhost:1234/v1',
  apiKey: 'test-key',
};

const defaultConfig: WayangConfig = {
  providers: { default: providerConfig },
  models: { default: { provider: 'default', name: 'test-model' } },
  controller: { model: 'default' },
  worker: { model: 'default', maxConcurrency: 3 },
};

function makeConfig(overrides?: Partial<WayangConfig>): WayangConfig {
  return { ...defaultConfig, ...overrides };
}

// Supervisors created by the current test; afterEach shuts them down so
// their log sinks (pino transport worker threads writing
// <sessionDir>/wayang.log) stop before the temp directory is removed.
const createdSupervisors: Supervisor[] = [];

function createSupervisor(tempDir: string, configOverrides?: Partial<WayangConfig>, resume?: { sessionId: string; sessionDir: string }) {
  const sup = new Supervisor({
    config: makeConfig(configOverrides),
    workspaceDir: tempDir,
    dataDir: tempDir,
    logLevel: 'silent',
    resume,
  });
  createdSupervisors.push(sup);
  return sup;
}

/** Canonical workspace ref for a directory, as stored in meta.json. */
function workspaceRef(dir: string) {
  const canonical = normalizeWorkspacePath(dir);
  return { path: canonical, slug: workspaceSlugFromPath(canonical) };
}

/** A persisted task from before workspace attribution (no `workspace` field). */
function makeStoredTask(id: string, overrides?: Partial<TaskDetail>): TaskDetail {
  return {
    id,
    title: `task ${id}`,
    description: `description ${id}`,
    priority: 'normal',
    status: 'pending',
    createdAt: 1000,
    ...overrides,
  };
}

/**
 * Write a resumable session on disk: meta.json (workspace identity) plus
 * tasks.json. Restoring a supervisor over it is what exercises the legacy-task
 * workspace backfill.
 */
function writeSession(
  dataDir: string,
  sessionId: string,
  meta: Record<string, unknown>,
  tasks: TaskDetail[],
): { sessionId: string; sessionDir: string } {
  const sessionDir = join(dataDir, 'sessions', sessionId);
  mkdirSync(sessionDir, { recursive: true });
  writeFileSync(
    join(sessionDir, 'meta.json'),
    JSON.stringify({ sessionId, firstInput: null, createdAt: 1000, lastActiveAt: 2000, ...meta }),
  );
  writeFileSync(
    join(sessionDir, 'tasks.json'),
    JSON.stringify({ pending: tasks, running: [], history: [] }),
  );
  return { sessionId, sessionDir };
}

// --- Tests ---

describe('Supervisor', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'wayang-supervisor-test-'));
  });

  afterEach(async () => {
    // Defensive teardown, not masking. The real guarantee is product-side:
    // Supervisor.shutdown() awaits SystemContext.closeLogger(), so once a
    // supervisor is shut down its log sink's worker thread has exited and
    // the session directory is quiescent (proved by the regression test
    // "stops creating files in the session dir after shutdown" below).
    // Tests here construct supervisors without always shutting them down
    // themselves, so do it before deleting the directory.
    await Promise.allSettled(createdSupervisors.map((sup) => sup.shutdown()));
    createdSupervisors.length = 0;

    // Defensive cleanup for any other late writer. rmSync's own maxRetries
    // is NOT enough here: Node's internal retry loop re-attempts the bare
    // rmdir without re-enumerating the directory, so a file created after
    // its children pass survives every internal retry. A fresh full rmSync
    // invocation re-walks the tree and removes such a file — this recovers
    // whenever no one keeps writing, which the shutdown above guarantees
    // for the logger. Genuine failures still surface: bounded attempts,
    // rethrown after the last one.
    for (let attempt = 1; ; attempt++) {
      try {
        rmSync(tempDir, { recursive: true, force: true });
        return;
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if ((code === 'ENOTEMPTY' || code === 'EBUSY') && attempt < 5) {
          await new Promise((resolve) => setTimeout(resolve, 50 * attempt));
          continue;
        }
        throw err;
      }
    }
  });

  describe('constructor', () => {
    it('should create new session when no resume', () => {
      const sup = createSupervisor(tempDir);
      expect(sup.ctx.sessionId).toBeTruthy();
      expect(sup.ctx.sessionDir).toContain(tempDir);
    });

    it('should throw when dataDir missing for new session', () => {
      expect(() => new Supervisor({
        config: defaultConfig,
        workspaceDir: tempDir,
      })).toThrow('dataDir is required');
    });

    it('should create session from resume options', () => {
      const sessionId = '20260101-000000';
      const sessionDir = join(tempDir, 'sessions', sessionId);
      require('node:fs').mkdirSync(sessionDir, { recursive: true });

      const sup = createSupervisor(tempDir, undefined, { sessionId, sessionDir });
      expect(sup.ctx.sessionId).toBe(sessionId);
    });

    it('should initialize all core components', () => {
      const sup = createSupervisor(tempDir);
      expect(sup.engine).toBeDefined();
      expect(sup.signalQueue).toBeDefined();
      expect(sup.controllerAgent).toBeDefined();
      expect(sup.ctx.hooks).toBeDefined();
      expect(sup.sessionManager).toBeDefined();
    });
  });

  describe('start', () => {
    it('should set session info in controller state', async () => {
      const sup = createSupervisor(tempDir);
      await sup.restore();
      await sup.start();

      const session = sup.controllerAgent.getSnapshot<{ id: string; startedAt: string }>('runtimeState.session');
      expect(session.id).toBe(sup.ctx.sessionId);
      expect(session.startedAt).toBeTruthy();
    });
  });

  describe('restore', () => {
    it('should restore all states', async () => {
      const sup = createSupervisor(tempDir);
      await sup.restore();
      // No crash = success
    });

    it('should mark running tasks as failed on restore (crash recovery)', async () => {      const sup = createSupervisor(tempDir);
      await sup.restore();

      // Add a running task, then simulate crash recovery
      sup.engine.add({
        id: 't1', title: 'test', description: 'test', priority: 'normal',
        status: 'pending', createdAt: Date.now(),
      });

      // Manually move to running to simulate a task in progress
      // (scheduleNext would try to spawn a real worker, so we inject via internal state)
      const engineState = (sup.engine as any).taskState;
      const pending: TaskDetail[] = engineState.get('tasks.pending');
      if (pending.length > 0) {
        const [task] = pending.splice(0, 1);
        engineState.set('tasks.pending', pending);
        engineState.append('tasks.running', { ...task, status: 'running', startedAt: Date.now(), workerSessionId: 'w-old' });
      }

      // Re-create supervisor with resume to trigger recovery. The running task
      // is already persisted to tasks.json (the state write above), exactly as
      // a crash leaves it; the dead process's session lock must be given up
      // first, because a session has exactly one live owner (SessionLock).
      const sessionDir = sup.ctx.sessionDir;
      const sessionId = sup.ctx.sessionId;
      sup.sessionLock.release();
      const sup2 = createSupervisor(tempDir, undefined, { sessionId, sessionDir });
      await sup2.restore();

      const history = sup2.engine.list('failed');
      expect(history.some((t: any) => t.id === 't1' && t.status === 'failed')).toBe(true);
    });
  });

  // Regression coverage for the backfill target: the session's STARTUP
  // workspace (meta.workspace), not merely workspaces[0].
  describe('restore — legacy task workspace backfill', () => {
    let dirA: string;
    let dirB: string;

    beforeEach(() => {
      dirA = join(tempDir, 'ws-a');
      dirB = join(tempDir, 'ws-b');
      mkdirSync(dirA, { recursive: true });
      mkdirSync(dirB, { recursive: true });
    });

    it('backfills legacy tasks with the startup workspace, not workspaces[0]', async () => {
      // Started in B, but A landed in the array first.
      const { sessionId, sessionDir } = writeSession(
        tempDir,
        'sess-startup-b',
        { workspace: dirB, workspaces: [workspaceRef(dirA), workspaceRef(dirB)] },
        [makeStoredTask('legacy-b')],
      );

      const sup = createSupervisor(tempDir, undefined, { sessionId, sessionDir });
      await sup.restore();

      const [task] = sup.engine.list('pending');
      expect(sup.sessionManager.workspaces[0].path).toBe(normalizeWorkspacePath(dirA));
      expect(task.workspace).toEqual(workspaceRef(dirB));
    });

    it('falls back to workspaces[0] when meta.workspace matches no entry', async () => {
      // The startup directory was renamed/removed: no array entry matches.
      const { sessionId, sessionDir } = writeSession(
        tempDir,
        'sess-startup-gone',
        { workspace: join(tempDir, 'renamed-away'), workspaces: [workspaceRef(dirA), workspaceRef(dirB)] },
        [makeStoredTask('legacy-gone')],
      );

      const sup = createSupervisor(tempDir, undefined, { sessionId, sessionDir });
      await sup.restore();

      const [task] = sup.engine.list('pending');
      expect(task.workspace).toEqual(workspaceRef(dirA));
    });

    it('keeps the existing behavior for a legacy single-workspace meta', async () => {
      // No `workspaces` array at all: synthesized from meta.workspace as before.
      const { sessionId, sessionDir } = writeSession(
        tempDir,
        'sess-legacy-meta',
        { workspace: dirA },
        [makeStoredTask('legacy-single')],
      );

      const sup = createSupervisor(tempDir, undefined, { sessionId, sessionDir });
      await sup.restore();

      const [task] = sup.engine.list('pending');
      expect(task.workspace).toEqual(workspaceRef(dirA));
    });

    it('leaves tasks unattributed when the session has no workspace identity', async () => {
      const { sessionId, sessionDir } = writeSession(
        tempDir,
        'sess-no-workspace',
        { workspace: '' },
        [makeStoredTask('no-workspace-task')],
      );

      const sup = createSupervisor(tempDir, undefined, { sessionId, sessionDir });
      await sup.restore();

      const [task] = sup.engine.list('pending');
      expect(sup.sessionManager.startupWorkspace).toBeUndefined();
      expect(task.workspace).toBeUndefined();
    });

    it('does not overwrite a task that already carries a workspace', async () => {
      const dirC = join(tempDir, 'ws-c');
      mkdirSync(dirC, { recursive: true });
      const { sessionId, sessionDir } = writeSession(
        tempDir,
        'sess-existing-ws',
        { workspace: dirB, workspaces: [workspaceRef(dirA), workspaceRef(dirB)] },
        [makeStoredTask('attributed', { workspace: workspaceRef(dirC) })],
      );

      const sup = createSupervisor(tempDir, undefined, { sessionId, sessionDir });
      await sup.restore();

      const [task] = sup.engine.list('pending');
      expect(task.workspace).toEqual(workspaceRef(dirC));
    });
  });

  describe('session ownership lock', () => {
    it('refuses a second supervisor on the same resumed session without touching its transcript', async () => {
      const { sessionId, sessionDir } = writeSession(tempDir, 'sess-locked', { workspace: tempDir }, []);
      const conversationFile = join(sessionDir, 'conversation.jsonl');

      const first = createSupervisor(tempDir, undefined, { sessionId, sessionDir });
      await first.restore();

      // Let the first supervisor's log sink finish creating wayang.log (its
      // pino transport opens the file from a worker thread a few ms after
      // construction), so the snapshot below only misses files the rejected
      // second supervisor could have created.
      await new Promise((resolve) => setTimeout(resolve, 300));

      const filesBefore = readdirSync(sessionDir).sort();
      const holderBefore = JSON.parse(readFileSync(join(sessionDir, '.owner.json'), 'utf-8')) as { pid: number; token: string };

      let thrown: unknown;
      try {
        createSupervisor(tempDir, undefined, { sessionId, sessionDir });
      } catch (err) {
        thrown = err;
      }

      expect(thrown).toBeInstanceOf(SessionLockedError);
      expect((thrown as Error).message).toContain(`pid ${holderBefore.pid}`);
      expect((thrown as Error).message).toContain(sessionDir);

      // The rejected supervisor never got as far as its log sink or transcript.
      expect(existsSync(conversationFile)).toBe(false);
      const newFiles = readdirSync(sessionDir).filter((f) => !filesBefore.includes(f));
      expect(newFiles).toEqual([]);

      // The holder's lock document is untouched by the rejected attempt.
      const holderAfter = JSON.parse(readFileSync(join(sessionDir, '.owner.json'), 'utf-8')) as { token: string };
      expect(holderAfter.token).toBe(holderBefore.token);
    });

    it('lets the same session be resumed after the first supervisor shuts down', async () => {
      const { sessionId, sessionDir } = writeSession(tempDir, 'sess-handover', { workspace: tempDir }, []);

      const first = createSupervisor(tempDir, undefined, { sessionId, sessionDir });
      await first.restore();
      expect(() => createSupervisor(tempDir, undefined, { sessionId, sessionDir })).toThrow(SessionLockedError);

      await first.shutdown();
      expect(existsSync(join(sessionDir, '.owner.json'))).toBe(false);

      const second = createSupervisor(tempDir, undefined, { sessionId, sessionDir });
      await second.restore();
      expect(second.ctx.sessionId).toBe(sessionId);
      expect(second.sessionLock.held).toBe(true);
    });
  });

  describe('shutdown', () => {
    it('should abort system context', async () => {
      const sup = createSupervisor(tempDir);
      await sup.shutdown();
      expect(sup.ctx.abortController.signal.aborted).toBe(true);
    });

    it('stops creating files in the session dir after shutdown', async () => {
      const sup = createSupervisor(tempDir);
      await sup.shutdown();

      const sessionDir = sup.ctx.sessionDir;
      const filesBefore = new Set(readdirSync(sessionDir));

      // Pre-fix, the log sink's transport worker thread opened
      // <sessionDir>/wayang.log ~60ms after construction — well after
      // shutdown() had returned. Poll past that window.
      await new Promise((resolve) => setTimeout(resolve, 300));

      const lateFiles = readdirSync(sessionDir).filter((f) => !filesBefore.has(f));
      expect(lateFiles).toEqual([]);
    });
  });

  // --- issue #101: the cold-start compaction must not hold the startup ---
  //
  // NOTIFY.READY is sent only after start() resolves. When start() awaited the
  // compaction, READY waited for the summarizer and the clients' 30s ready
  // timeout killed the server mid-summary — every time.

  it('start() returns while the cold-start compaction is still running — the loop runs it', async () => {
    const sup = createSupervisor(tempDir);
    await sup.restore();
    // A summarizer that has not answered yet: the compaction never settles.
    const performCompaction = vi.spyOn(sup.controllerAgent, 'performCompaction').mockReturnValue(new Promise<{ outcome: 'summarized' }>(() => {}));
    vi.spyOn(sup.controllerAgent, 'needsCompaction').mockReturnValue(true);

    await sup.start();

    // The loop's first iteration started the compaction; start() did not wait.
    expect(performCompaction).toHaveBeenCalledTimes(1);
  });

  it('start() does not compact when the inherited context is within budget', async () => {
    const sup = createSupervisor(tempDir);
    await sup.restore();
    const performCompaction = vi.spyOn(sup.controllerAgent, 'performCompaction').mockResolvedValue({ outcome: 'summarized' });
    const needsCompaction = vi.spyOn(sup.controllerAgent, 'needsCompaction').mockReturnValue(false);

    await sup.start();

    expect(needsCompaction).toHaveBeenCalledTimes(1);
    expect(performCompaction).not.toHaveBeenCalled();
  });
});
