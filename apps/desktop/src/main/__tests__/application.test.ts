import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Application wiring tests (§2.9 + §2.10 second-instance): the assembly root
 * registers the `second-instance` handler that focuses the single window
 * (no-op before the window exists), and the before-quit Disposable queue
 * stops the server, closes the log, then quits.
 */

const electronState = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => void>(),
}));

vi.mock('electron', async () => {
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const root = mkdtempSync(join(tmpdir(), 'wayang-app-'));
  return {
    app: {
      whenReady: () => Promise.resolve(),
      on: (name: string, handler: (event: unknown, ...args: unknown[]) => void) => {
        electronState.handlers.set(name, handler);
      },
      quit: vi.fn(),
      getVersion: () => '1.0.0-alpha.1',
      getPath: (name: string) => join(root, name),
      getName: () => 'wayang-desktop-test',
    },
  };
});

vi.mock('../logger', () => ({
  initMainLogger: vi.fn(() => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() })),
}));

vi.mock('../unified-logger', () => ({
  UnifiedLogger: class {
    info = vi.fn();
    warn = vi.fn();
    error = vi.fn();
    debug = vi.fn();
    crash = vi.fn();
    close = vi.fn(() => Promise.resolve());
  },
}));

/** Boot steps in the order the Application takes them (create window / register IPC / start session). */
const bootOrder = vi.hoisted(() => [] as string[]);

const windowsState = vi.hoisted(() => ({ instances: [] as unknown[] }));
vi.mock('../window-manager', () => ({
  WindowManager: class {
    create = vi.fn(() => {
      bootOrder.push('create');
    });
    focus = vi.fn();
    onDidFinishLoad = vi.fn(() => () => undefined);
    onFullScreenChange = vi.fn(() => () => undefined);
    window = null;
    constructor() {
      windowsState.instances.push(this);
    }
  },
}));

vi.mock('../security-guard', () => ({
  SecurityGuard: class {
    hardenedWebPreferences = vi.fn(() => ({}));
    install = vi.fn();
    clearTrust = vi.fn();
    isTrustedSender = vi.fn(() => true);
  },
}));

const sessionState = vi.hoisted(() => ({
  instances: [] as unknown[],
  pathsAtStart: [] as Array<string | undefined>,
  options: [] as Array<{ session?: string }>,
}));
vi.mock('../session-service', () => ({
  SessionService: class {
    registerIpc = vi.fn(() => {
      bootOrder.push('ipc');
    });
    start = vi.fn(async () => {
      bootOrder.push('start');
      sessionState.pathsAtStart.push(process.env.PATH);
    });
    stop = vi.fn(async () => undefined);
    resendSnapshot = vi.fn();
    constructor(deps: { options: { session?: string } }) {
      sessionState.instances.push(this);
      sessionState.options.push(deps.options);
    }
  },
}));

vi.mock('../config-store', () => ({
  ConfigStore: class {
    load = vi.fn(async () => null);
  },
}));

// The shell probe would spawn a real login shell; stub it with a known outcome.
const shellEnvState = vi.hoisted(() => ({ resolveShellPath: vi.fn() }));
vi.mock('../shell-env', () => ({
  resolveShellPath: shellEnvState.resolveShellPath,
}));

const dockIconState = vi.hoisted(() => ({ installDevDockIcon: vi.fn() }));
vi.mock('../app-icon', () => ({
  installDevDockIcon: dockIconState.installDevDockIcon,
}));

import { Application } from '../application';

/** Let the whenReady → start() promise chain settle. */
async function flush(): Promise<void> {
  for (let i = 0; i < 5; i++) await Promise.resolve();
}

describe('Application (§2.9 assembly + §2.10 second-instance)', () => {
  beforeEach(() => {
    vi.resetModules();
    electronState.handlers.clear();
    bootOrder.length = 0;
    windowsState.instances.length = 0;
    sessionState.instances.length = 0;
    sessionState.pathsAtStart.length = 0;
    sessionState.options.length = 0;
    dockIconState.installDevDockIcon.mockClear();
    shellEnvState.resolveShellPath.mockReset();
    shellEnvState.resolveShellPath.mockResolvedValue({
      path: '/shell/bin:/usr/bin',
      source: 'shell',
      durationMs: 12,
      dirCount: 2,
    });
  });

  it('registers the second-instance handler at run()', () => {
    new Application().run();
    expect(electronState.handlers.has('second-instance')).toBe(true);
  });

  it("asks for the Wayang mark in the Dock at boot (dev runs Electron.app, whose icon is Electron's)", async () => {
    new Application().run();
    await flush();
    expect(dockIconState.installDevDockIcon).toHaveBeenCalledTimes(1);
    // A failed set is reported through the callback, never thrown.
    expect(dockIconState.installDevDockIcon).toHaveBeenCalledWith(expect.any(Function));
  });

  it('a second-instance event focuses the single window after boot', async () => {
    new Application().run();
    await flush();
    expect(windowsState.instances).toHaveLength(1);
    const windows = windowsState.instances[0] as { focus: ReturnType<typeof vi.fn> };

    electronState.handlers.get('second-instance')!({});
    expect(windows.focus).toHaveBeenCalledTimes(1);
  });

  it('a second-instance event before the window exists is a no-op', async () => {
    new Application().run();
    // No flush: the handler fires before start() created the window.
    expect(() => electronState.handlers.get('second-instance')!({})).not.toThrow();
    await flush();
    const windows = windowsState.instances[0] as { focus: ReturnType<typeof vi.fn> };
    expect(windows.focus).not.toHaveBeenCalled();
  });

  it('boot assembles the components and starts the session (onboard mode)', async () => {
    new Application().run();
    await flush();
    expect(windowsState.instances).toHaveLength(1);
    expect(sessionState.instances).toHaveLength(1);
    const session = sessionState.instances[0] as { start: ReturnType<typeof vi.fn> };
    // Envelope load returns null → onboard mode → server not started yet.
    expect(session.start).toHaveBeenCalledWith(null);
  });

  it('installs the resolved shell PATH before the session starts', async () => {
    const previousPath = process.env.PATH;
    try {
      new Application().run();
      await flush();
      expect(shellEnvState.resolveShellPath).toHaveBeenCalledTimes(1);
      // The static list stays the fallback (first call's options win).
      expect(shellEnvState.resolveShellPath).toHaveBeenCalledWith({
        fallbackDirs: expect.arrayContaining(['/opt/homebrew/bin', '/usr/local/bin']),
      });
      // The server process inherits env from process.env at spawn time: the
      // PATH must already be in place when SessionService.start runs.
      expect(sessionState.pathsAtStart).toEqual(['/shell/bin:/usr/bin']);
      expect(process.env.PATH).toBe('/shell/bin:/usr/bin');
    } finally {
      if (previousPath === undefined) delete process.env.PATH;
      else process.env.PATH = previousPath;
    }
  });

  it('registers the IPC surface before the window exists — only the server boot waits for PATH', async () => {
    // The login-shell probe takes seconds; the renderer loads meanwhile and
    // its very first call (getOnboardState) must find its handler registered,
    // or the welcome page is never shown.
    let releasePath!: (value: { path: string; source: 'shell'; durationMs: number; dirCount: number }) => void;
    shellEnvState.resolveShellPath.mockReturnValue(
      new Promise((resolve) => {
        releasePath = resolve;
      }),
    );
    new Application().run();
    await flush();
    expect(bootOrder).toEqual(['ipc', 'create']);

    releasePath({ path: '/shell/bin:/usr/bin', source: 'shell', durationMs: 1, dirCount: 2 });
    await flush();
    expect(bootOrder).toEqual(['ipc', 'create', 'start']);
  });

  it('before-quit runs the Disposable queue: stop server → close log → quit', async () => {
    new Application().run();
    await flush();
    const session = sessionState.instances[0] as { stop: ReturnType<typeof vi.fn> };
    const preventDefault = vi.fn();

    electronState.handlers.get('before-quit')!({ preventDefault });
    expect(preventDefault).toHaveBeenCalledTimes(1);
    await flush();
    expect(session.stop).toHaveBeenCalledTimes(1);
  });

  it('boots into the latest session by default (startup-latest-session regression)', async () => {
    const previous = process.env.WAYANG_DESKTOP_SESSION;
    delete process.env.WAYANG_DESKTOP_SESSION;
    try {
      new Application().run();
      await flush();
      expect(sessionState.options).toHaveLength(1);
      expect(sessionState.options[0]?.session).toBe('latest');
    } finally {
      if (previous === undefined) delete process.env.WAYANG_DESKTOP_SESSION;
      else process.env.WAYANG_DESKTOP_SESSION = previous;
    }
  });

  it.each(['resume:abc', 'new'])('WAYANG_DESKTOP_SESSION=%s overrides the default unchanged', async (value) => {
    const previous = process.env.WAYANG_DESKTOP_SESSION;
    process.env.WAYANG_DESKTOP_SESSION = value;
    try {
      new Application().run();
      await flush();
      expect(sessionState.options[0]?.session).toBe(value);
    } finally {
      if (previous === undefined) delete process.env.WAYANG_DESKTOP_SESSION;
      else process.env.WAYANG_DESKTOP_SESSION = previous;
    }
  });
});
