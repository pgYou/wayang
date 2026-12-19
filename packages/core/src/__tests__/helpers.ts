import { vi } from 'vitest';
import type { TaskDetail } from '@wayang-ai/protocol';
import type { ResolvedModel } from '@/services/config/model-resolution';
import type { Logger } from '@/infra/logger';
import type { SystemContext } from '@/infra/system-context';
import { LifecycleHooks } from '@/services/lifecycle-hooks';
import { FilePersistenceManager } from '@/infra/persistence/file-persistence-manager';
import type { WorkerPersistence } from '@/infra/persistence/persistence-manager';
import {  } from '@/utils/id';

/** Shared ResolvedModel fixture for tests (issue #88). */
export const mockModel: ResolvedModel = {
  providerKey: 'default',
  modelName: 'test-model',
  baseURL: 'http://localhost:1234',
  apiKey: 'test-key',
  source: 'models',
};

/** Create a mock Logger with all methods as vi.fn(). */
export function createMockLogger(): Logger {
  const logger = {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    child: vi.fn(() => logger),
  };
  return logger as any;
}

/** Create a mock SystemContext. */
export function createMockCtx(overrides?: Partial<SystemContext>): SystemContext {
  const logger = createMockLogger();
  // Deployment contracts (design 4.2): mock storage/workspace anchors. The
  // workspacePolicy follows an overridden workspaceDir so the two never drift.
  const workspaceDir = overrides?.workspaceDir ?? '/tmp/workspace';
  const dataDir = overrides?.storagePaths?.dataDir ?? '/tmp/wayang-mock-data';
  // The same file-backed persistence a real SystemContext builds (paths only —
  // nothing touches the disk until a read/write), rooted at the mock session dir.
  const persistence = new FilePersistenceManager(overrides?.sessionDir ?? '/tmp/test-session');
  return {
    logger,
    sessionId: 'test-session',
    sessionDir: '/tmp/test-session',
    workspaceDir,
    storagePaths: {
      dataDir,
      logDir: overrides?.storagePaths?.logDir ?? '/tmp/test-session',
      cacheDir: overrides?.storagePaths?.cacheDir ?? '/tmp/test-session',
    },
    workspacePolicy: {
      controllerWorkspace: overrides?.workspacePolicy?.controllerWorkspace ?? workspaceDir,
      defaultWorkerWorkspace: overrides?.workspacePolicy?.defaultWorkerWorkspace ?? `${dataDir}/workspace`,
    },
    startedAt: Date.now(),
    logLevel: 'info',
    abortController: new AbortController(),
    hooks: new LifecycleHooks(),
    config: { providers: {}, controller: {}, worker: {} },
    controllerModel: mockModel,
    workerModel: mockModel,
    maxConcurrency: 1,
    persistence,
    ...overrides,
  } as any;
}

let workerPersistenceSeq = 0;

/**
 * 直接构造一个 worker 时用它：给这个实例建一组持久化对象（对话 + runtime-state）。
 * 正常运行时这是派任务的引擎做的事（`ctx.persistence.addWorker(workerId)`）。
 */
export function workerPersistence(ctx: SystemContext, id?: string): WorkerPersistence {
  workerPersistenceSeq += 1;
  return ctx.persistence.addWorker(id ?? `w-test-${workerPersistenceSeq}`);
}

/** Create a TaskDetail fixture. */
export function makeTask(id: string, overrides?: Partial<TaskDetail>): TaskDetail {
  return {
    id,
    title: `Task ${id}`,
    description: `Description for ${id}`,
    priority: 'normal',
    status: 'pending',
    createdAt: Date.now(),
    ...overrides,
  };
}
