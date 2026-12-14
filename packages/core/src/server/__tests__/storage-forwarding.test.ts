/**
 * serverMain / runWayangServer forward the host-injected deployment
 * contracts (monorepo-design 4.2 改造二) into the Supervisor verbatim.
 *
 * The Supervisor is mocked: this suite pins the PASS-THROUGH only (the
 * Supervisor-level behavior has its own suite — storage-paths-injection).
 */

import { describe, it, expect, vi } from 'vitest';
import { join } from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import type { PromptInjections, StoragePaths, WayangConfig, WorkspacePolicy } from '@wayang-ai/protocol';

const supervisorOptions: unknown[] = [];

vi.mock('@/services/supervisor', () => ({
  Supervisor: class MockSupervisor {
    ctx = { sessionId: 's-fwd', sessionDir: '/tmp/s-fwd', workspaceDir: '/tmp/ws' };
    constructor(options: unknown) {
      supervisorOptions.push(options);
    }
    restore = vi.fn(async () => {});
    start = vi.fn(async () => {});
    shutdown = vi.fn(async () => {});
    getConversationIndex = vi.fn(() => ({ turns: [] }));
    getTurn = vi.fn();
    signalQueue = { subscribe: () => () => {}, getSnapshot: () => [] };
    engine = { subscribe: () => () => {}, getSnapshot: () => [] };
    controllerAgent = { subscribe: () => () => {}, getSnapshot: () => undefined };
  },
}));

import { serverMain } from '../main';

const config: WayangConfig = {
  providers: { default: { baseURL: 'http://localhost:1', apiKey: 'k' } },
  models: { default: { provider: 'default', name: 'm' } },
  controller: { model: 'default' },
  worker: { model: 'default', maxConcurrency: 1 },
};

describe('serverMain storage/workspace forwarding (design 4.2)', () => {
  it('passes the injected storagePaths and workspacePolicy through to the Supervisor', async () => {
    const root = mkdtempSync(join(tmpdir(), 'wayang-fwd-'));
    const storagePaths: StoragePaths = { dataDir: root, logDir: join(root, 'logs'), cacheDir: join(root, 'cache') };
    const workspacePolicy: WorkspacePolicy = {
      controllerWorkspace: join(root, 'controller-ws'),
      defaultWorkerWorkspace: join(root, 'tasks'),
    };

    // A rejected SHUTDOWN is enough: runWayangServer boots the (mocked)
    // supervisor and then serves — we stop the process after the boot.
    await serverMain({
      config,
      dataDir: root,
      workspaceDir: join(root, 'launch-ws'),
      storagePaths,
      workspacePolicy,
      session: 'new',
      injectPreviousTasks: false,
      logLevel: 'silent',
    }).then(async (runPromise) => {
      // The server keeps the event loop alive; give the microtask queue a
      // turn so construction lands, then let the suite proceed without
      // awaiting the never-settling serve promise.
      await new Promise((resolve) => setImmediate(resolve));
      void runPromise;
    }).catch(() => undefined);

    expect(supervisorOptions).toHaveLength(1);
    const forwarded = supervisorOptions[0] as { storagePaths?: StoragePaths; workspacePolicy?: WorkspacePolicy; dataDir?: string };
    expect(forwarded.storagePaths).toBe(storagePaths);
    expect(forwarded.workspacePolicy).toBe(workspacePolicy);
    expect(forwarded.dataDir).toBe(root);
    rmSync(root, { recursive: true, force: true });
  });

  it('passes controllerReadLimit through verbatim; omitted stays undefined for the Supervisor', async () => {
    const root = mkdtempSync(join(tmpdir(), 'wayang-fwd-rl-'));
    const controllerReadLimit = { perTurn: 7 };
    await serverMain({
      config,
      dataDir: root,
      workspaceDir: join(root, 'launch-ws'),
      session: 'new',
      injectPreviousTasks: false,
      logLevel: 'silent',
      controllerReadLimit,
    }).then(async (runPromise) => {
      await new Promise((resolve) => setImmediate(resolve));
      void runPromise;
    }).catch(() => undefined);

    // The last construction is the read-limit one; the first was the suite's
    // original call (no controllerReadLimit).
    expect(supervisorOptions).toHaveLength(2);
    const withLimit = supervisorOptions[1] as { controllerReadLimit?: { perTurn: number | null } };
    expect(withLimit.controllerReadLimit).toBe(controllerReadLimit);
    const withoutLimit = supervisorOptions[0] as { controllerReadLimit?: { perTurn: number | null } };
    expect(withoutLimit.controllerReadLimit).toBeUndefined();
    rmSync(root, { recursive: true, force: true });
  });

  it('rejects a malformed controllerReadLimit at the serverMain entry', async () => {
    await expect(serverMain({
      config,
      dataDir: '/tmp/wayang-fwd-bad',
      workspaceDir: '/tmp/wayang-fwd-bad',
      session: 'new',
      injectPreviousTasks: false,
      controllerReadLimit: { perTurn: 0 },
    })).rejects.toThrow(/positive integer or null/);
  });

  // --- Host prompt injection (issue #120) -----------------------------------

  it('passes prompts through verbatim; omitted stays undefined for the Supervisor', async () => {
    const root = mkdtempSync(join(tmpdir(), 'wayang-fwd-prompts-'));
    const prompts: PromptInjections = { controller: { append: 'plain text only' }, thirdParty: { append: 'same' } };
    const before = supervisorOptions.length;
    await serverMain({
      config,
      dataDir: root,
      workspaceDir: join(root, 'launch-ws'),
      session: 'new',
      injectPreviousTasks: false,
      logLevel: 'silent',
      prompts,
    }).then(async (runPromise) => {
      await new Promise((resolve) => setImmediate(resolve));
      void runPromise;
    }).catch(() => undefined);

    expect(supervisorOptions).toHaveLength(before + 1);
    const forwarded = supervisorOptions.slice(0, before + 1) as { prompts?: PromptInjections }[];
    // The constructions before this one carried no prompts option at all.
    for (const earlier of forwarded.slice(0, -1)) expect(earlier.prompts).toBeUndefined();
    expect(forwarded.at(-1)?.prompts).toBe(prompts);
    rmSync(root, { recursive: true, force: true });
  });

  it('rejects a malformed prompts option at the serverMain entry — before anything boots', async () => {
    const before = supervisorOptions.length;
    await expect(serverMain({
      config,
      dataDir: '/tmp/wayang-fwd-bad',
      workspaceDir: '/tmp/wayang-fwd-bad',
      session: 'new',
      injectPreviousTasks: false,
      prompts: { worker: { append: 'x' } } as unknown as PromptInjections,
    })).rejects.toMatchObject({
      name: 'ServerBootError',
      code: 'CONFIG_INVALID',
      message: expect.stringContaining('prompts.worker is not a known role'),
    });
    expect(supervisorOptions).toHaveLength(before);
  });
});
