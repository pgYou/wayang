/**
 * Application (desktop-app-design §2.9, 4.2 域二工作项②).
 *
 * The assembly root: composes the WindowManager, SecurityGuard,
 * SessionService (which owns the ServerProcessHost) and UnifiedLogger, and
 * runs the Disposable-style quit queue that unifies
 * `before-quit` / `window-all-closed` (macOS 关窗不退进程) / `activate`
 * (dock reopen) plus the process-level crash records.
 */

import { app, type BrowserWindow } from 'electron';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { initMainLogger } from './logger';
import { installDevDockIcon } from './app-icon';
import { applyPackagedMenu } from './packaged-menu';
import { UnifiedLogger } from './unified-logger';
import { WindowManager } from './window-manager';
import { SecurityGuard } from './security-guard';
import { SessionService, type DesktopSessionOptions } from './session-service';
import { ConfigStore, type ConfigEnvelope } from './config-store';
import { resolveOnboardState } from '../shared/onboard';
import { IPC_SUBSCRIBE } from '../shared/ipc-contract';
import { getLatestSessionForWorkspace } from '@wayang-ai/core/infra/session-helpers';
import { normalizeWorkspacePath } from '@wayang-ai/core/infra/workspace-registry';
import { getPaths, getPlatformConfig, getStoragePaths, getWorkspacePolicy, type PathSource } from '../shared/platform-config';
import { resolveShellPath } from './shell-env';

function resolveSessionOptions(envelope: ConfigEnvelope | null): DesktopSessionOptions {
  // All paths via the platform config module (决策十) — no hand-joined
  // homedir paths, no direct Electron path calls outside the module. The
  // envelope's desktop prefs ride the SAME override mechanism (§2.6): the
  // workspace pref (§4.3 工作项② settings page) enters as a PathSource
  // override, future prefs plug in the same way.
  const paths = getPaths(electronPathSourceWithPrefs(envelope));
  // Storage/workspace injection values (§2.5 storage switch): produced by
  // the platform config module (single source) and injected into core via
  // the StoragePaths / WorkspacePolicy contract — the serverMain legacy
  // dataDir/workspaceDir pair only mirrors these members.
  const storage = getStoragePaths(paths);
  const workspace = getWorkspacePolicy(paths);
  // defaultWorkerWorkspace is user-visible and must exist before any worker
  // lands in it (§2.5: 启动自动 mkdir).
  mkdirSync(workspace.defaultWorkerWorkspace, { recursive: true });
  return {
    configPath: paths.configPath,
    legacyConfigPath: paths.cliConfigPath,
    dataDir: storage.dataDir,
    logDir: storage.logDir,
    cacheDir: storage.cacheDir,
    workspaceDir: workspace.controllerWorkspace,
    defaultWorkerWorkspace: workspace.defaultWorkerWorkspace,
    session: process.env.WAYANG_DESKTOP_SESSION ?? 'latest',
    logLevel: process.env.WAYANG_DESKTOP_LOG_LEVEL ?? 'info',
  };
}

/**
 * The `latest` session sentinel resolves to the most recently active session
 * for the controller workspace（与 CLI 无参 resume 同一语义，issue #40）——
 * 打开软件默认回到用户上次工作的会话；没有任何会话时回落 `new`。
 */
function resolveDefaultSession(options: DesktopSessionOptions): void {
  if (options.session !== 'latest') return;
  const latest = getLatestSessionForWorkspace(options.dataDir, options.workspaceDir);
  options.session = latest ? `resume:${latest.sessionId}` : 'new';
}

/**
 * The Electron path source plus the envelope's desktop prefs (决策十/§2.6):
 * the settings page's workspace selection persists in the envelope and
 * enters the path resolution through the same override slot.
 */
function electronPathSourceWithPrefs(envelope: ConfigEnvelope | null): PathSource {
  const prefs = envelope?.desktop ?? {};
  const workspace = typeof prefs.defaultWorkerWorkspace === 'string' ? prefs.defaultWorkerWorkspace : undefined;
  return {
    userData: app.getPath('userData'),
    logs: app.getPath('logs'),
    home: app.getPath('home'),
    appName: app.getName(),
    defaultWorkerWorkspace: workspace,
  };
}

export class Application {
  private logger: UnifiedLogger | null = null;
  private windows: WindowManager | null = null;
  private session: SessionService | null = null;
  /** Idempotent quit flag — before-quit can re-enter once stop() is in flight. */
  private quitting = false;

  /** Wire every process-level concern and start the app lifecycle. */
  run(): void {
    this.logger = new UnifiedLogger(initMainLogger(process.env.WAYANG_DESKTOP_LOG_LEVEL ?? 'info'));

    // A GUI shell must not die silently: surface anything that escapes a
    // handler into the log instead of an invisible default crash.
    process.on('uncaughtException', (err) => {
      this.logger?.error('uncaughtException', { error: err.stack ?? String(err) });
    });
    process.on('unhandledRejection', (reason) => {
      this.logger?.error('unhandledRejection', { error: String(reason) });
    });

    // Crash records (§2.9 UnifiedLogger): renderer and child deaths.
    app.on('render-process-gone', (_event, _contents, details) => {
      this.logger?.crash('render-process-gone', { reason: details.reason, exitCode: details.exitCode });
    });
    app.on('child-process-gone', (_event, details) => {
      this.logger?.crash('child-process-gone', {
        type: details.type,
        reason: details.reason,
        exitCode: details.exitCode,
        name: 'name' in details ? String(details.name) : undefined,
      });
    });

    app.whenReady().then(() => void this.start());

    // Second instance launched (§2.10 single-instance lock): the loser
    // process has already quit in index.ts; bring our single window back
    // to the front (no-op while the window does not exist yet).
    app.on('second-instance', () => this.windows?.focus());

    // macOS keeps the process alive with no windows (§2.9); dock icon
    // re-opens the single window.
    app.on('window-all-closed', () => {
      if (process.platform !== 'darwin') app.quit();
    });
    app.on('activate', () => {
      if (process.platform === 'darwin') this.windows?.create();
    });

    app.on('before-quit', (event) => {
      if (this.quitting) return;
      this.quitting = true;
      event.preventDefault();
      void this.shutdown();
    });
  }

  /** Assemble the components once Electron is ready. */
  private async start(): Promise<void> {
    const log = this.logger as UnifiedLogger;

    // Dev runs node_modules' Electron.app, whose bundle icon is Electron's:
    // hand the mark to the Dock (a no-op once packaged — §2.10).
    installDevDockIcon((error) => log.warn('dock icon not set', { error: String(error) }));

    // Release packages drop View ▸ Reload / Force Reload (#164); dev keeps the stock menu.
    if (app.isPackaged) applyPackagedMenu();

    // GUI PATH fix: launchd hands a Finder-launched app
    // /usr/bin:/bin:/usr/sbin:/sbin, so agents spawned by the server cannot
    // find brew/node/claude. Ask the user's login shell for the real PATH
    // (≤2.5s; the static brew/local list is the fallback); kicked off now so
    // it overlaps window creation and awaited before the server spawns below.
    const shellPath = resolveShellPath({ fallbackDirs: getPlatformConfig().guiPathPrefixes });

    // Cold-boot decision (§2.11 决策九): load the envelope FIRST. Missing /
    // invalid / core-incomplete → onboard mode (welcome page); the server
    // boots only after the renderer's confirm page saves a valid config.
    const store = new ConfigStore(join(getPaths().configPath));
    let envelope: ConfigEnvelope | null = null;
    let loadError: string | null = null;
    try {
      envelope = await store.load();
    } catch (err) {
      loadError = err instanceof Error ? err.message : String(err);
    }
    const onboard = resolveOnboardState(envelope, loadError);
    const options = resolveSessionOptions(envelope);
    resolveDefaultSession(options);
    log.info('app ready', {
      version: app.getVersion(),
      electron: process.versions.electron,
      node: process.versions.node,
      platform: `${process.platform}/${process.arch}`,
      onboarded: onboard.onboarded,
      problem: onboard.problem,
      ...options,
    });

    const security = new SecurityGuard();
    const windows = new WindowManager({
      security,
      statePath: join(options.dataDir, 'window-state.json'),
      log,
    });
    this.windows = windows;

    // Workspace anchors for the renderer (see appInfo below): resolved from
    // the same envelope-driven path source as resolveSessionOptions above.
    const anchorPaths = getPaths(electronPathSourceWithPrefs(envelope));
    const session = new SessionService({
      getWindow: (): BrowserWindow | null => windows.window,
      options,
      log,
      isTrustedSender: (sender) => security.isTrustedSender(sender),
      // Custom-header controls (§2.1): the single window is the only target.
      windowControls: {
        minimize: () => windows.minimize(),
        toggleZoom: () => windows.toggleZoom(),
        close: () => windows.close(),
      },
      // What the settings page's「关于」group shows; the same version the
      // "app ready" log line reports. The workspace anchors ride along (issue
      // #130 §3.1): the renderer has no file system, so the roots its scope
      // fields resolve against come from here. defaultWorkerWorkspace goes
      // through core's normalizeWorkspacePath — the same canonicalization
      // add-task applies when stamping tasks (issue #129 compares against it).
      appInfo: {
        version: app.getVersion(),
        workspace: {
          controllerWorkspace: anchorPaths.controllerWorkspace,
          defaultWorkerWorkspace: normalizeWorkspacePath(anchorPaths.defaultWorkerWorkspace),
          home: anchorPaths.home,
        },
      },
    });
    this.session = session;

    // Refresh replay (§2.7): a full renderer load re-sends the cached state.
    windows.onDidFinishLoad(() => session.resendSnapshot());

    // Window state pushes (§2.1 custom header): native fullscreen changes
    // collapse the traffic-light spacer. The did-finish-load replay keeps a
    // refresh (Cmd+R) converging while fullscreen — no transition fires then.
    const sendWindowState = (): void => {
      const win = windows.window;
      if (win) win.webContents.send(IPC_SUBSCRIBE.window, { fullscreen: win.isFullScreen() });
    };
    windows.onFullScreenChange(() => sendWindowState());
    windows.onDidFinishLoad(() => sendWindowState());

    // IPC before the first window. The renderer's first call is
    // `getOnboardState` (it decides between the welcome page and the main UI)
    // and it fires as soon as the page loads — during the PATH wait below,
    // which can take seconds. A missing handler there reads as "state channel
    // failed" and the welcome page is never shown. Only the server boot waits
    // for the PATH (session.start below); the surface itself must be up first.
    session.registerIpc();

    windows.create();

    // Install the resolved PATH before the server (and anything it spawns)
    // inherits process.env. Logged with its outcome so a missing tool is
    // traceable to the probe (source / duration / dir count).
    const pathOutcome = await shellPath;
    process.env.PATH = pathOutcome.path;
    log.info('process PATH resolved', pathOutcome);

    await session.start(onboard.onboarded && envelope ? envelope.wayangConfig : null);
  }

  /** The Disposable exit queue: stop the server, flush the log, then quit. */
  private async shutdown(): Promise<void> {
    const log = this.logger as UnifiedLogger;
    log.info('quitting: stopping server');
    try {
      await this.session?.stop();
      log.info('server stopped');
    } catch (err) {
      log.error('server stop failed', { error: String(err) });
    }
    // Sink appends are synchronous, but close() guarantees the file is
    // quiescent before the process goes away.
    await log.close().catch(() => undefined);
    app.quit();
  }
}
