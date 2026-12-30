import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { WayangConfig } from '@wayang-ai/protocol';

/**
 * SessionService wiring tests (§2.2/§2.9, 4.2 域二工作项①②⑤): the typed IPC
 * surface, the renderer forwarding, the initial-status sequence, the
 * getInitialState snapshot, the session index channel and the switch
 * validation — all against the REAL ServerProcessHost + loopback server
 * (integration, not mocks).
 */

const electronState = vi.hoisted(() => ({
  forkImpl: null as null | ((modulePath: string, argv: string[], options: unknown) => unknown),
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => Promise<unknown>>(),
}));

vi.mock('electron', () => ({
  utilityProcess: {
    fork: (modulePath: string, argv: string[], options: unknown) => electronState.forkImpl!(modulePath, argv, options),
  },
  ipcMain: {
    handle: (channel: string, handler: (event: unknown, ...args: unknown[]) => Promise<unknown>) => {
      // Same contract as Electron: a second handler for a channel throws.
      if (electronState.handlers.has(channel)) {
        throw new Error(`Attempted to register a second handler for '${channel}'`);
      }
      electronState.handlers.set(channel, handler);
    },
    removeHandler: (channel: string) => {
      electronState.handlers.delete(channel);
    },
  },
}));

import { SessionService, type DesktopSessionOptions } from '../session-service';
import { IPC, IPC_INVOKE_CHANNELS, IPC_SUBSCRIBE, SLICE } from '../../shared/ipc-contract';
import { LoopbackServer } from './helpers/loopback-server';
import { makeEnvelope } from '../../shared/config-envelope';
import type { MainLogger } from '../logger';
import type { UnifiedLogger } from '../unified-logger';

// The canonical shape (models + model references) — the only form the desktop stores.
const validConfig: WayangConfig = {
  providers: {
    default: { baseURL: 'http://localhost:1234/v1', apiKey: 'test-key' },
  },
  models: {
    default: { provider: 'default', name: 'test-model' },
  },
  controller: { model: 'default' },
  worker: { model: 'default', maxConcurrency: 2 },
};

/** The same config in the pre-#88 CLI spelling — what `importCliConfig` translates. */
const legacyCliConfig = {
  providers: {
    default: { endpoint: 'http://localhost:1234/v1', apiKey: 'test-key', modelName: 'test-model' },
  },
  controller: { provider: 'default' },
  worker: { provider: 'default', maxConcurrency: 2 },
} as unknown as WayangConfig;

interface SentPayload {
  channel: string;
  payload: unknown;
}

describe('SessionService (§2.2 typed surface + §2.9 wiring)', () => {
  let dir: string;
  let servers: LoopbackServer[];
  let sent: SentPayload[];
  let options: DesktopSessionOptions;
  const log: MainLogger = {
    debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(),
    child: () => log, close: vi.fn(),
  };
  const rendererSink = vi.fn();
  const unifiedLog = {
    debug: log.debug, info: log.info, warn: log.warn, error: log.error,
    child: () => unifiedLog, close: log.close,
    renderer: rendererSink,
    crash: vi.fn(),
  } as unknown as UnifiedLogger;

  const fakeEvent = (trusted: boolean): { sender: { id: number } } => ({
    sender: { id: trusted ? 7 : 999 },
  });

  // Custom-header window controls dep (§2.1): routed through the windowControl
  // channel; the WindowManager face itself is covered by its own tests.
  const windowControls = { minimize: vi.fn(), toggleZoom: vi.fn(), close: vi.fn() };

  const makeService = (): SessionService =>
    new SessionService({
      getWindow: () =>
        ({
          webContents: {
            send: (channel: string, payload: unknown) => sent.push({ channel, payload }),
          },
        }) as never,
      options,
      log: unifiedLog,
      isTrustedSender: (sender) => (sender as { id: number }).id === 7,
      windowControls,
      // The app facts behind `wayang:getAppInfo` (§2.4 设置页「关于」); the
      // real value is app.getVersion() in Application. workspace anchors ride
      // along (issue #130 §3.1); defaultWorkerWorkspace is the normalized value.
      appInfo: {
        version: '1.0.0',
        workspace: {
          controllerWorkspace: '/home/me',
          defaultWorkerWorkspace: '/home/me/.agents/wayang-workspace',
          home: '/home/me',
        },
      },
    });

  /** Invoke a registered channel handler the way ipcMain would. */
  const invoke = async (channel: string, args: unknown[], trusted = true): Promise<unknown> => {
    const handler = electronState.handlers.get(channel);
    if (!handler) throw new Error(`no handler registered on ${channel}`);
    return handler(fakeEvent(trusted), ...args);
  };

  const statusEvents = (): Array<{ phase: string; detail?: string; sessionId?: string }> =>
    sent.filter((s) => s.channel === IPC_SUBSCRIBE.status).map((s) => s.payload as { phase: string; detail?: string; sessionId?: string });

  const stateEvents = (): Array<{ target: string; path: string; data: unknown }> =>
    sent.filter((s) => s.channel === IPC_SUBSCRIBE.state).map((s) => s.payload as { target: string; path: string; data: unknown });

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'wayang-session-'));
    servers = [];
    sent = [];
    electronState.handlers.clear();
    for (const fn of [windowControls.minimize, windowControls.toggleZoom, windowControls.close]) fn.mockClear();
    electronState.forkImpl = (_modulePath, argv) => {
      const server = new LoopbackServer(`session-${servers.length + 1}`);
      (server as unknown as { argv: string[] }).argv = argv;
      servers.push(server);
      setImmediate(() => server.notifyReady());
      return server.child;
    };
    options = {
      configPath: join(dir, 'config.json'),
      legacyConfigPath: join(dir, '.wayang.config.json'),
      dataDir: join(dir, 'data'),
      logDir: join(dir, 'logs'),
      cacheDir: join(dir, 'caches'),
      workspaceDir: join(dir, 'workspace'),
      defaultWorkerWorkspace: join(dir, 'agents-workspace'),
      session: 'new',
      logLevel: 'info',
    };
    writeFileSync(options.configPath, JSON.stringify(makeEnvelope(validConfig)));
    // A resumable target session on disk (core's session index layout).
    mkdirSync(join(options.dataDir, 'sessions', 'target-1'), { recursive: true });
    writeFileSync(join(options.dataDir, 'sessions', 'target-1', 'meta.json'), JSON.stringify({
      sessionId: 'target-1',
      workspace: options.workspaceDir,
      firstInput: 'help me ship the desktop app',
      createdAt: 1730000000000,
      lastActiveAt: 1730000100000,
    }));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('start() emits connecting → ready to the window, registers every contract channel, forwards state', async () => {
    const service = makeService();
    await service.start(validConfig);
    await vi.waitFor(() => {
      expect(statusEvents().map((s) => s.phase)).toEqual(['connecting', 'ready']);
    });
    expect(statusEvents()[1]).toMatchObject({ sessionId: 'session-1' });
    // The typed surface: every contract invoke channel is registered.
    expect(new Set(electronState.handlers.keys())).toEqual(new Set(IPC_INVOKE_CHANNELS));
    // State events reach the renderer on the contract's state channel.
    await vi.waitFor(() => expect(stateEvents().length).toBeGreaterThanOrEqual(Object.values(SLICE).length));
    expect(stateEvents()[0]).toMatchObject({ target: 'controllerAgent', path: 'conversation' });
    await service.stop();
    // The IPC surface is dropped on stop (late invokes fail fast).
    expect(electronState.handlers.size).toBe(0);
  });

  it('the IPC surface can go up before start(), and start() does not register it twice', async () => {
    // Application registers it before the first window exists: the renderer's
    // first call (getOnboardState) must not race the server boot.
    const service = makeService();
    service.registerIpc();
    expect(new Set(electronState.handlers.keys())).toEqual(new Set(IPC_INVOKE_CHANNELS));
    // Answerable with no server behind it yet — onboard state comes from disk.
    const state = await invoke(IPC.getOnboardState, []);
    expect(state).toMatchObject({ ok: true });
    // A duplicate registration would throw (ipcMain mock mirrors Electron).
    await service.start(null);
    expect(new Set(electronState.handlers.keys())).toEqual(new Set(IPC_INVOKE_CHANNELS));
    await service.stop();
    expect(electronState.handlers.size).toBe(0);
  });

  it('getAppInfo answers the injected app facts with no server behind it; stray arguments get the validator message', async () => {
    // The settings page's「关于」group shows the version even before the server
    // is up (onboard mode) — the answer is the Application's, not the server's.
    const service = makeService();
    service.registerIpc();
    expect(await invoke(IPC.getAppInfo, [])).toEqual({
      ok: true,
      data: {
        version: '1.0.0',
        workspace: { controllerWorkspace: '/home/me', defaultWorkerWorkspace: '/home/me/.agents/wayang-workspace', home: '/home/me' },
      },
    });
    expect(await invoke(IPC.getAppInfo, ['x'])).toMatchObject({ ok: false, error: expect.stringContaining('no arguments') });
    await service.start(null);
    await service.stop();
  });

  it('listSkills reads the skill directories the way the server would — with no server behind it', async () => {
    // 懒新会话在首条消息之前还没有 server，composer 的候选面板却要先列出 skill：
    // 主进程用 core 的同一套目录规则现算。项目目录覆盖全局目录的同名 skill，按名字排序，
    // 缺 description 的跳过。
    const skill = (root: string, name: string, description: string): void => {
      mkdirSync(join(root, name), { recursive: true });
      writeFileSync(join(root, name, 'SKILL.md'), `---\nname: ${name}\ndescription: ${description}\n---\n\nbody\n`);
    };
    const global = join(options.dataDir, 'skills');
    const project = join(options.workspaceDir, '.wayang', 'skills');
    skill(global, 'deploy', 'Deploy the release');
    skill(global, 'release-check', 'the global version');
    skill(project, 'release-check', '项目里的版本');
    mkdirSync(join(global, 'no-desc'), { recursive: true });
    writeFileSync(join(global, 'no-desc', 'SKILL.md'), '---\nname: no-desc\n---\nbody\n');

    const service = makeService();
    service.registerIpc();
    expect(await invoke(IPC.listSkills, [])).toEqual({
      ok: true,
      data: {
        skills: [
          { name: 'deploy', description: 'Deploy the release' },
          { name: 'release-check', description: '项目里的版本' },
        ],
      },
    });
    expect(await invoke(IPC.listSkills, ['x'])).toMatchObject({ ok: false, error: expect.stringContaining('no arguments') });
    await service.start(null);
    await service.stop();
  });

  it('performCompaction forwards to the server as perform_compaction; stray arguments never reach it', async () => {
    const service = makeService();
    service.registerIpc();
    await service.start(validConfig);
    expect(await invoke(IPC.performCompaction, [])).toMatchObject({ ok: true });
    expect(servers[0].compactionRequests).toBe(1);
    expect(await invoke(IPC.performCompaction, ['x'])).toMatchObject({ ok: false, error: expect.stringContaining('no arguments') });
    expect(servers[0].compactionRequests).toBe(1);
    await service.stop();
  });

  it('performCompaction is fire-and-forget: it returns before the server has run the compaction, with no outcome', async () => {
    // compaction-queue-mid-turn: a request queued behind a turn waits without
    // bound; the renderer must not be held on it (the 200 s guard misreported
    // a timeout). The outcome is surfaced by the server's state / list instead.
    let release!: () => void;
    const service = makeService();
    service.registerIpc();
    await service.start(validConfig);
    servers[0].compactionGate = new Promise<void>((resolve) => { release = resolve; });

    const result = await invoke(IPC.performCompaction, []);
    expect(result).toEqual({ ok: true, data: undefined });
    expect(servers[0].compactionRequests).toBe(1);

    release();
    await service.stop();
  });

  it('getInitialState returns the full snapshot (10 slices + current status) in an ok envelope', async () => {
    const service = makeService();
    await service.start(validConfig);
    const result = await invoke(IPC.getInitialState, []);
    expect(result).toMatchObject({ ok: true });
    const snapshot = (result as { data: { status: { phase: string; sessionId?: string }; slices: Record<string, unknown> } }).data;
    expect(snapshot.status).toMatchObject({ phase: 'ready', sessionId: 'session-1' });
    expect(Object.keys(snapshot.slices).sort()).toEqual([...Object.values(SLICE)].sort());
    expect(snapshot.slices[SLICE.busy]).toMatchObject({ target: 'controllerAgent', path: 'dynamicState.busy' });
    await service.stop();
  });

  it('typed router: untrusted sender, invalid args and not-ready failures are error envelopes', async () => {
    const service = makeService();
    await service.start(validConfig);

    // Untrusted sender — rejected before the arguments are even read.
    const untrusted = await invoke(IPC.sendInput, ['hello'], false);
    expect(untrusted).toMatchObject({ ok: false, error: expect.stringContaining('untrusted sender') });
    // Invalid arguments — the contract validator's message.
    const invalid = await invoke(IPC.sendInput, [42]);
    expect(invalid).toMatchObject({ ok: false, error: expect.stringContaining('text') });
    // Handler failure (host not ready) — structured, never a bare throw.
    // Capture the handler before stop drops the registration, then invoke
    // it against the stopped host: the guard rejects with a clean envelope.
    const cancelHandler = electronState.handlers.get(IPC.cancelTask);
    expect(cancelHandler).toBeTypeOf('function');
    await service.stop();
    const stopped = await cancelHandler!(fakeEvent(true), 't-1');
    expect(stopped).toMatchObject({ ok: false, error: expect.stringContaining('server not ready') });
  });

  it('readList / locateList forward the request to the server and return the page / cursor', async () => {
    const service = makeService();
    await service.start(validConfig);
    const request = { list: { worker: 'w-1', taskId: 'task-1' }, before: 'cursor-9', limit: 50 };
    const result = await invoke(IPC.readList, [request]);
    expect(result).toMatchObject({ ok: true, data: { entries: [], found: true } });
    expect(servers[0].listReads).toEqual([{ list: { worker: 'w-1', taskId: 'task-1' }, before: 'cursor-9', limit: 50 }]);
    const located = await invoke(IPC.locateList, [{ list: 'controller', turnId: 'turn-1' }]);
    expect(located).toMatchObject({ ok: true, data: { cursor: null, found: true } });
    expect(servers[0].listLocates).toEqual([{ list: 'controller', turnId: 'turn-1' }]);
    // Invalid arguments never reach the server.
    const invalid = await invoke(IPC.readList, [{ offset: 0 }]);
    expect(invalid).toMatchObject({ ok: false });
    expect(servers[0].listReads).toHaveLength(1);
    await service.stop();
  });

  it('listSessions returns the core session index (time + summary)', async () => {
    const service = makeService();
    await service.start(validConfig);
    const result = await invoke(IPC.listSessions, []);
    expect(result).toMatchObject({ ok: true });
    const entries = (result as { data: Array<{ sessionId: string; title: string | null; createdAt: number; lastActiveAt: number }> }).data;
    expect(entries).toHaveLength(1);
    expect(entries[0]).toEqual({
      sessionId: 'target-1',
      title: 'help me ship the desktop app',
      createdAt: 1730000000000,
      lastActiveAt: 1730000100000,
    });
    await service.stop();
  });

  it('switchSession validates the target, then boots resume:<id> via the host', async () => {
    const service = makeService();
    await service.start(validConfig);
    const result = await invoke(IPC.switchSession, ['target-1']);
    expect(result).toMatchObject({ ok: true, data: { sessionId: 'session-2' } });
    // The old server was gracefully stopped; the new fork boots the target.
    expect(servers[0].shutdownRequests).toBe(1);
    const sessionIdx = servers[1].argv.indexOf('--session');
    expect(servers[1].argv[sessionIdx + 1]).toBe('resume:target-1');
    // The window saw the switch as connecting → ready (no reconnecting).
    const phases = statusEvents().map((s) => s.phase);
    expect(phases).toEqual(['connecting', 'ready', 'connecting', 'ready']);
    await service.stop();
  });

  it('switchSession rejects an unknown target with a precise error envelope', async () => {
    const service = makeService();
    await service.start(validConfig);
    const result = await invoke(IPC.switchSession, ['missing-session']);
    expect(result).toMatchObject({ ok: false, error: expect.stringContaining('unknown session missing-session') });
    // No switch happened: no extra fork, no graceful stop.
    expect(servers).toHaveLength(1);
    expect(servers[0].shutdownRequests).toBe(0);
    await service.stop();
  });

  it('start(null) is onboard mode: no server, IPC stays registered for the welcome page', async () => {
    rmSync(options.configPath, { force: true });
    const service = makeService();
    await service.start(null);
    // No fork, no crash UX (§2.11): the renderer routes to the welcome page.
    expect(servers).toHaveLength(0);
    expect(statusEvents().map((s) => s.phase)).toEqual(['connecting']);
    // The whole invoke surface (incl. the config/onboard channels) is live.
    expect(new Set(electronState.handlers.keys())).toEqual(new Set(IPC_INVOKE_CHANNELS));
    const state = await invoke(IPC.getOnboardState, []);
    expect(state).toMatchObject({ ok: true, data: { onboarded: false, problem: expect.stringContaining('不存在') } });
    // 临时目录里没有 CLI 配置：欢迎页不摆「导入 CLI 配置」入口。
    expect(state).toMatchObject({ ok: true, data: { hasCliConfig: false } });
    await service.stop();
  });

  it('getOnboardState reports whether a CLI config is there to import (a directory does not count)', async () => {
    const service = makeService();
    await service.start(null);
    const onboard = (): Promise<unknown> => invoke(IPC.getOnboardState, []);
    expect(await onboard()).toMatchObject({ ok: true, data: { hasCliConfig: false } });
    writeFileSync(options.legacyConfigPath, JSON.stringify(legacyCliConfig));
    expect(await onboard()).toMatchObject({ ok: true, data: { hasCliConfig: true } });
    // 判定每次都看磁盘：文件被删掉后入口就该消失；目录不算可导入的文件。
    rmSync(options.legacyConfigPath);
    expect(await onboard()).toMatchObject({ ok: true, data: { hasCliConfig: false } });
    mkdirSync(options.legacyConfigPath);
    expect(await onboard()).toMatchObject({ ok: true, data: { hasCliConfig: false } });
    await service.stop();
  });

  it('getOnboardState reflects a core-incomplete (but valid) envelope: not onboarded', async () => {
    const incomplete = makeEnvelope({
      providers: { default: { baseURL: 'http://localhost:1234/v1', apiKey: 'k' } },
      controller: {},
      worker: {},
    } as unknown as WayangConfig);
    writeFileSync(options.configPath, JSON.stringify(incomplete));
    const service = makeService();
    await service.start(null);
    const state = await invoke(IPC.getOnboardState, []);
    expect(state).toMatchObject({ ok: true, data: { onboarded: false, problem: expect.stringContaining('controller') } });
    await service.stop();
  });

  it('a core-incomplete envelope hands its config to the welcome page; re-onboarding keeps the stored desktop prefs', async () => {
    const incomplete = {
      providers: { default: { baseURL: 'http://localhost:1234/v1', apiKey: 'k' } },
      models: { default: { provider: 'default', name: 'test-model' } },
      controller: {},
      worker: { maxConcurrency: 2 },
    } as unknown as WayangConfig;
    const keptPrefs = { defaultWorkerWorkspace: join(dir, 'kept-ws') };
    writeFileSync(options.configPath, JSON.stringify(makeEnvelope(incomplete, keptPrefs)));
    const service = makeService();
    await service.start(null);

    // 欢迎页据此提供「修改现有配置」：配置原样带过去，不必从零重填。
    const state = await invoke(IPC.getOnboardState, []);
    expect(state).toMatchObject({ ok: true, data: { onboarded: false, config: incomplete } });

    // 向导改完后不带桌面偏好地保存：信封里已有的偏好不能被抹掉。
    expect(await invoke(IPC.saveConfig, [validConfig])).toMatchObject({ ok: true, data: { booted: true } });
    const saved = JSON.parse(readFileSync(options.configPath, 'utf-8')) as { desktop: Record<string, unknown> };
    expect(saved.desktop).toEqual(keptPrefs);
    await vi.waitFor(() => expect(statusEvents().map((s) => s.phase)).toContain('ready'));
    await service.stop();
  });

  it('windowControl routes the custom-header actions; invalid actions get the validator message', async () => {
    const service = makeService();
    await service.start(validConfig);

    expect(await invoke(IPC.windowControl, ['minimize'])).toMatchObject({ ok: true });
    expect(await invoke(IPC.windowControl, ['toggleZoom'])).toMatchObject({ ok: true });
    expect(await invoke(IPC.windowControl, ['close'])).toMatchObject({ ok: true });
    expect(windowControls.minimize).toHaveBeenCalledTimes(1);
    expect(windowControls.toggleZoom).toHaveBeenCalledTimes(1);
    expect(windowControls.close).toHaveBeenCalledTimes(1);

    const invalid = await invoke(IPC.windowControl, ['explode']);
    expect(invalid).toMatchObject({ ok: false, error: expect.stringContaining('minimize') });
    // Rejected before the routing — nothing fired twice.
    expect(windowControls.minimize).toHaveBeenCalledTimes(1);
    await service.stop();
  });

  it('importCliConfig translates the legacy CLI spelling to the canonical shape, read-only; an invalid one errors', async () => {
    rmSync(options.configPath, { force: true });
    // The pre-#88 CLI file (provider-key bindings, no models map) comes back
    // canonical — the desktop never stores the legacy spelling.
    writeFileSync(options.legacyConfigPath, JSON.stringify(legacyCliConfig));
    const service = makeService();
    await service.start(null);
    const ok = await invoke(IPC.importCliConfig, []);
    expect(ok).toMatchObject({ ok: true, data: { config: validConfig, disabledWorkers: [] } });
    // Read-only in both directions: no envelope seeded by the import itself,
    // and the CLI file is untouched.
    expect(existsSync(options.configPath)).toBe(false);
    expect(JSON.parse(readFileSync(options.legacyConfigPath, 'utf-8'))).toEqual(legacyCliConfig);

    writeFileSync(options.legacyConfigPath, JSON.stringify({ providers: {} }));
    const bad = await invoke(IPC.importCliConfig, []);
    expect(bad).toMatchObject({ ok: false, error: expect.stringContaining('invalid CLI config') });
    await service.stop();
  });

  it('saveConfig from onboard mode validates, writes the envelope and boots the server', async () => {
    rmSync(options.configPath, { force: true });
    const service = makeService();
    await service.start(null);
    const result = await invoke(IPC.saveConfig, [validConfig, { defaultWorkerWorkspace: join(dir, 'picked-ws') }]);
    expect(result).toMatchObject({ ok: true, data: { applied: [], restartRequired: [], booted: true } });
    // The envelope landed with the desktop prefs preserved.
    const saved = JSON.parse(readFileSync(options.configPath, 'utf-8')) as { wayangConfig: WayangConfig; desktop: Record<string, unknown> };
    expect(saved.wayangConfig).toEqual(validConfig);
    expect(saved.desktop).toEqual({ defaultWorkerWorkspace: join(dir, 'picked-ws') });
    // The server booted and reached ready.
    await vi.waitFor(() => expect(statusEvents().map((s) => s.phase)).toContain('ready'));
    expect(servers).toHaveLength(1);

    // An invalid config is rejected BEFORE any write or fork.
    const before = readFileSync(options.configPath, 'utf-8');
    const invalid = await invoke(IPC.saveConfig, [{ providers: {}, controller: { provider: 'x' }, worker: {} }]);
    expect(invalid).toMatchObject({ ok: false, error: expect.stringContaining('invalid') });
    expect(readFileSync(options.configPath, 'utf-8')).toBe(before);
    await service.stop();
  });

  it('saveConfig on a running server hot-updates via the eight methods and reports restart-only fields', async () => {
    const service = makeService();
    await service.start(validConfig);
    const next: WayangConfig = {
      ...validConfig,
      providers: { default: { ...validConfig.providers.default, apiKey: 'rotated-key' } },
      worker: { ...validConfig.worker, maxConcurrency: 5 },
      workers: { codex: { type: 'claude-code', description: 'third-party row', enable: true } },
    };
    const result = await invoke(IPC.saveConfig, [next]);
    expect(result).toMatchObject({
      ok: true,
      data: {
        applied: ['update_provider', 'update_worker_settings'],
        restartRequired: [expect.stringContaining('workers')],
        booted: false,
      },
    });
    // The ops crossed the RPC boundary in plan order with whitelist shapes.
    const server = servers[0];
    expect(server.updateRequests.map((r) => r.method)).toEqual(['update_provider', 'update_worker_settings']);
    expect(server.updateRequests[0].params).toEqual({ name: 'default', patch: { apiKey: 'rotated-key' } });
    expect(server.updateRequests[1].params).toEqual({ patch: { maxConcurrency: 5 } });
    // The envelope kept the hot-updated config too.
    const saved = JSON.parse(readFileSync(options.configPath, 'utf-8')) as { wayangConfig: WayangConfig };
    expect(saved.wayangConfig.providers.default.apiKey).toBe('rotated-key');
    await service.stop();
  });

  it('hot updates the model and efforts across consecutive saves and persists them on restart', async () => {
    const service = makeService();
    await service.start(validConfig);
    const renamed = {
      ...validConfig,
      models: { default: { provider: 'default', name: 'glm-5.4' } },
    };
    await service.saveConfig(renamed);
    const tuned: WayangConfig = {
      ...renamed,
      controller: { model: 'default', reasoningEffort: 'max' },
      worker: { model: 'default', maxConcurrency: 4, reasoningEffort: 'low' },
    };
    const result = await service.saveConfig(tuned);
    expect(result.restartRequired).toEqual([]);
    expect(servers[0].updateRequests).toEqual([
      { method: 'update_model', params: { name: 'default', patch: { name: 'glm-5.4' } } },
      { method: 'update_controller_model', params: { reasoningEffort: 'max' } },
      { method: 'update_worker_settings', params: { patch: { maxConcurrency: 4, reasoningEffort: 'low' } } },
    ]);
    expect(service.loadedConfig).toEqual(tuned);
    expect((await service.readConfig()).config).toEqual(tuned);
    await service.restartServer();
    expect(service.loadedConfig).toEqual(tuned);

    // Only the effort resets should cross the wire now. Neither the disk nor
    // the effective config should retain null or the previous effort.
    const cleared = { ...renamed, worker: { ...validConfig.worker, maxConcurrency: 4 } };
    expect((await service.saveConfig(cleared)).restartRequired).toEqual([]);
    expect(servers[1].updateRequests).toEqual([
      { method: 'update_controller_model', params: { reasoningEffort: null } },
      { method: 'update_worker_settings', params: { patch: { reasoningEffort: null } } },
    ]);
    expect(service.loadedConfig).toStrictEqual(cleared);
    expect((await service.readConfig()).config).toStrictEqual(cleared);
    expect((await service.saveConfig(cleared)).applied).toEqual([]);
    await service.stop();
  });

  it('keeps a deferred rename and the new effort together across saves', async () => {
    const service = makeService();
    await service.start(validConfig);
    const next: WayangConfig = {
      ...validConfig,
      models: { renamed: { provider: 'default', name: 'glm-5.4' } },
      controller: { model: 'renamed' },
      worker: { ...validConfig.worker, model: 'renamed' },
    };
    await service.saveConfig(next);
    const result = await service.saveConfig({
      ...next,
      controller: { ...next.controller, reasoningEffort: 'high' },
      worker: { ...next.worker, reasoningEffort: 'low' },
    });
    expect(result.restartRequired.join(' ')).toContain('worker.reasoningEffort');
    expect(result.restartRequired.join(' ')).toContain('controller.reasoningEffort');
    expect(servers[0].updateRequests).toEqual([]);
    expect(service.loadedConfig).toEqual(validConfig);
    await service.stop();
  });

  it('restartServer gracefully stops and re-boots the current session with the envelope config', async () => {
    const service = makeService();
    await service.start(validConfig);
    const next: WayangConfig = {
      ...validConfig,
      workers: { codex: { type: 'claude-code', description: 'row', enable: true } },
    };
    await invoke(IPC.saveConfig, [next]);
    const result = await invoke(IPC.restartServer, []);
    expect(result).toMatchObject({ ok: true, data: { sessionId: 'session-2' } });
    // Old server shut down gracefully; the new fork resumes the live session.
    expect(servers[0].shutdownRequests).toBe(1);
    const idx = servers[1].argv.indexOf('--session');
    expect(servers[1].argv[idx + 1]).toBe('resume:session-1');
    await vi.waitFor(() => expect(statusEvents().map((s) => s.phase)).toEqual(['connecting', 'ready', 'connecting', 'ready']));
    await service.stop();
  });

  it('rendererLog entries flow into the unified logger sink', async () => {
    const service = makeService();
    await service.start(validConfig);
    const result = await invoke(IPC.rendererLog, [{ level: 'warn', message: 'renderer bridge works' }]);
    expect(result).toMatchObject({ ok: true });
    // The unified sink received the entry (§2.9 renderer log bridge).
    expect(rendererSink).toHaveBeenCalledWith({ level: 'warn', message: 'renderer bridge works' });
    await service.stop();
  });
});
