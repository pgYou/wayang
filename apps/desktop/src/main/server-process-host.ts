/** Owns the local child and restart policy. Each boot uses a distinct ServerConnection. */
import type { UtilityProcess } from 'electron';
import { forkServer, gracefulStop } from './local-server';
import { join } from 'node:path';
import type { WayangConfig } from '@wayang-ai/protocol';
import { createStreamTransport } from '@wayang-ai/protocol/rpc/transport';
import { ServerConnection } from '@wayang-ai/protocol/rpc/server-connection';
import { type RpcClient, RemoteStateStore } from '@wayang-ai/protocol/rpc/rpc-client';
import { METHOD } from '@wayang-ai/protocol/rpc/protocol';
import { RemoteSupervisor } from '@wayang-ai/core/client/remote-supervisor';
import {
  STATE_SLICE_PATHS,
  sliceKey,
  workerConversationKey,
  workerConversationTarget,
  type StateUpdate,
  type SubscribedWorkerConversation,
} from '../shared/ipc-contract';
import type { ListPage } from '@wayang-ai/protocol';
import type { MainLogger } from './logger';

const READY_TIMEOUT_MS = 30_000;

/** Host lifecycle phases (§2.9); `stopped` is the clean-quit terminal. */
export type HostPhase = 'starting' | 'ready' | 'degraded' | 'restarting' | 'fatal' | 'stopped';

/**
 * Exponential backoff policy for self-healing (§2.9). Defaults are the
 * "reasonable default" the doc allows: 1s → 2s → 4s → … capped at 30s, five
 * consecutive failed attempts before `fatal`. Injectable so tests (and only
 * tests) run tight cycles.
 */
export interface BackoffPolicy {
  /** Delay before the first restart attempt. */
  initialDelayMs: number;
  /** Multiplier between consecutive attempts (2 = exponential). */
  multiplier: number;
  /** Upper bound for a single delay. */
  maxDelayMs: number;
  /** Consecutive failed attempts before `fatal`. */
  maxAttempts: number;
}

export const DEFAULT_BACKOFF: BackoffPolicy = {
  initialDelayMs: 1_000,
  multiplier: 2,
  maxDelayMs: 30_000,
  maxAttempts: 5,
};

/** Host options — the storage/workspace injection values plus boot args (§2.5). */
export interface HostSessionOptions {
  /** Envelope config file (`<userData>/config.json`) — the `--config` argv fallback surface. */
  configPath: string;
  /** storagePaths.dataDir (= userData): sessions live under `<dataDir>/sessions`. */
  dataDir: string;
  /** storagePaths.logDir: the session log lands in the app logs dir (§2.5). */
  logDir: string;
  /** storagePaths.cacheDir: MCP sockets and runtime temp (§2.5). */
  cacheDir: string;
  /** workspacePolicy.controllerWorkspace — also mirrors the legacy --workspace-dir. */
  workspaceDir: string;
  /** workspacePolicy.defaultWorkerWorkspace — the user-visible worker workspace. */
  defaultWorkerWorkspace: string;
  session: string;
  logLevel: string;
}

export interface ServerProcessHostDeps {
  options: HostSessionOptions;
  /** Validated wayang config (loaded by SessionService, 决策九 envelope store). */
  config: WayangConfig;
  /** Connection status machine events (legacy vocabulary, §2.9). */
  onStatus: (phase: 'connecting' | 'reconnecting' | 'ready' | 'crashed', detail?: string, sessionId?: string) => void;
  /** State event forwarding to the renderer (`wayang:state` payload). */
  sendState: (payload: StateUpdate) => void;
  log: MainLogger;
  /** Self-heal policy; defaults to DEFAULT_BACKOFF. */
  backoff?: BackoffPolicy;
}

export interface ServerWiring {
  child: UtilityProcess;
  rpc: RpcClient;
  /** Set when the boot reaches ready. */
  store: RemoteStateStore | undefined;
  exited: Promise<number | null>;
  connection: ServerConnection;
  revisions: Map<string, number>;
  /** Set when the boot reaches ready. */
  supervisor: RemoteSupervisor | undefined;
  /** Latest stderr tail (crash/timeout diagnostics). */
  stderrTail: () => string;
}

export class ServerProcessHost {
  private readonly options: HostSessionOptions;
  private readonly config: WayangConfig;
  private readonly onStatus: ServerProcessHostDeps['onStatus'];
  private readonly sendState: ServerProcessHostDeps['sendState'];
  private readonly backoff: BackoffPolicy;

  private hostLog: MainLogger;
  private serverLog: MainLogger;

  /** Clean-quit flag: exits caused by (or landing during) stop/switch are swallowed. */
  private stopping = false;
  /** User-initiated session switch in progress (not a crash, no backoff). */
  private switching = false;
  /** Consecutive failed self-heal attempts; reset by a successful ready. */
  private attempts = 0;
  private generation = 0;
  private readySessionId: string | undefined;
  private wiring: ServerWiring | null = null;
  /**
   * Live per-worker conversation subscriptions (issue #124): each is one
   * server subscription shared by every renderer subscriber of that worker.
   * Dropped with the wiring it belongs to.
   */
  private workerConversations = new Map<string, { unsubscribe: () => void; subscribers: number }>();
  private phase: HostPhase = 'starting';

  constructor(deps: ServerProcessHostDeps) {
    this.options = deps.options;
    this.config = deps.config;
    this.onStatus = deps.onStatus;
    this.sendState = deps.sendState;
    this.backoff = deps.backoff ?? DEFAULT_BACKOFF;
    this.hostLog = deps.log.child('host');
    this.serverLog = deps.log.child('server');
  }

  /** Current lifecycle phase (§2.9 state machine, main-side visibility). */
  get currentPhase(): HostPhase {
    return this.phase;
  }

  /** Session id of the live (or last) ready server, when known. */
  get currentSessionId(): string | undefined {
    return this.readySessionId;
  }

  /** Live client stack; undefined unless a boot reached ready. */
  get supervisor(): RemoteSupervisor | undefined {
    return this.phase === 'ready' && !this.switching ? (this.wiring?.supervisor) : undefined;
  }

  /** Live RPC client (respondPermission forward); undefined unless ready. */
  get rpc(): RpcClient | undefined {
    return this.phase === 'ready' && !this.switching ? (this.wiring?.rpc) : undefined;
  }

  /** True while a user-initiated session switch is in flight. */
  get isSwitching(): boolean {
    return this.switching;
  }

  /**
   * Initial boot. Emits no `connecting` status — the caller (SessionService)
   * owns that emission because config loading precedes the host. Resolves
   * once ready; rejects (after settling on `fatal` + `crashed`) when the
   * first boot dies before ready.
   */
  async start(): Promise<void> {
    this.setPhase('starting');
    this.hostLog.info('connecting', { ...this.options, session: this.options.session });
    try {
      await this.boot(this.options.session);
    } catch (err) {
      if (this.stopping || this.switching) return;
      // Pre-ready crash / timeout: fatal, no blind retries (§2.9).
      const message = err instanceof Error ? err.message : String(err);
      this.enterFatal(message);
      throw err;
    }
  }

  /**
   * Replace the active session over the existing connection.
   */
  async switchSession(sessionArg: string): Promise<void> {
    if (this.stopping) throw new Error('host is stopping');
    if (this.switching) throw new Error('a session switch is already in progress');
    if (this.phase === 'fatal' || this.phase === 'stopped') {
      throw new Error(`cannot switch sessions from phase ${this.phase}`);
    }
    this.switching = true;
    this.generation++;
    this.hostLog.info('switching session', { sessionArg });
    try {
      const wiring = this.wiring;
      if (!wiring) throw new Error('Server unavailable');
      try {
        await this.activate(wiring, sessionArg);
      } catch (error) {
        // Validation can leave the old session intact; recovery can fail after it was released.
        if (this.wiring === wiring && !this.stopping) {
          const progress = await wiring.rpc.request<{ stage: string }>(METHOD.HELLO);
          if (progress.stage === 'configLoaded') {
            wiring.store?.dispose();
            wiring.store = undefined;
            wiring.supervisor = undefined;
            this.readySessionId = undefined;
            this.onStatus('ready');
          }
        }
        throw error;
      }
    } finally {
      this.switching = false;
    }
  }

  async listSkills() {
    const wiring = this.wiring;
    if (!wiring || this.stopping) throw new Error('Skills 暂不可用');
    const skills = await wiring.connection.listSkills();
    if (wiring !== this.wiring) throw new Error('Skills 来源已切换');
    return skills;
  }

  /** Full snapshot sweep over the subscribed slices (§2.7 getInitialState). */
  async getSnapshotSlices(): Promise<Record<string, unknown>> {
    const wiring = this.wiring;
    if (this.phase !== 'ready' || !wiring) {
      throw new Error(`no live server for a snapshot (phase: ${this.phase})`);
    }
    if (!wiring.store) return {};
    const store = wiring.store;
    const revisions = new Map(wiring.revisions);
    const entries = await Promise.all(
      STATE_SLICE_PATHS.map(async ([target, path]) => {
        const res = await wiring.rpc.request<{ data: unknown }>(METHOD.GET_SNAPSHOT, { target, path });
        return [sliceKey(target, path), res.data] as const;
      }),
    );
    if (this.wiring !== wiring || wiring.store !== store) throw new Error('Server changed during snapshot');
    return Object.fromEntries(entries.filter(([key]) => revisions.get(key) === wiring.revisions.get(key)));
  }

  /**
   * Follow a worker's conversation (issue #124): one server subscription per
   * worker, shared by every subscriber. Later changes arrive on `wayang:state`
   * under `worker:<id>:conversation` — a delta while the worker lives, and
   * one closing tail page when the server drops the worker.
   *
   * The opening page is a plain `list_read`, so it reads the same whether the
   * worker is still live or already gone (then only the read has an answer
   * and nothing will ever be pushed). It is taken after subscribing, so no
   * change can slip between the two.
   */
  async subscribeWorkerConversation(workerId: string, limit = 200): Promise<SubscribedWorkerConversation> {
    const wiring = this.phase === 'ready' ? this.wiring : null;
    if (!wiring?.store) throw new Error(`no live server for a subscription (phase: ${this.phase})`);
    const store = wiring.store;
    let subscription = this.workerConversations.get(workerId);
    if (subscription) {
      subscription.subscribers += 1;
    } else {
      const unsubscribe = store.subscribe('worker', 'conversation', (event) => {
        if (this.wiring !== wiring || wiring.store !== store || this.switching) return;
        this.sendState({
          target: workerConversationTarget(workerId),
          path: 'conversation',
          data: (event as { data?: unknown }).data,
        });
      }, { workerId, limit });
      subscription = { unsubscribe, subscribers: 1 };
      this.workerConversations.set(workerId, subscription);
    }
    const page = await wiring.rpc.request<ListPage>(METHOD.LIST_READ, { list: { worker: workerId }, limit });
    if (this.wiring !== wiring || wiring.store !== store || this.switching) throw new Error('Session changed during subscription');
    return { key: workerConversationKey(workerId), page };
  }

  /** Stop following a worker's conversation; the last subscriber ends the server subscription. */
  async unsubscribeWorkerConversation(workerId: string): Promise<void> {
    const subscription = this.workerConversations.get(workerId);
    if (!subscription) return;
    subscription.subscribers -= 1;
    if (subscription.subscribers > 0) return;
    this.workerConversations.delete(workerId);
    subscription.unsubscribe();
  }

  /**
   * Full resend of the main-side cache (§2.7 refresh replay): every slice the
   * RemoteStateStore has a value for is pushed once more through the state
   * channel. Used on `did-finish-load` so a refreshed window has content
   * immediately.
   *
   * A no-op until a boot has reached ready: the window can finish loading
   * while the server is still booting (first launch, a relaunch mid-boot),
   * and there is no cache to replay yet — the normal boot path seeds the
   * window. Used to throw on the not-yet-built store (uncaught in main).
   */
  resendSnapshot(): void {
    const wiring = this.phase === 'ready' ? this.wiring : null;
    if (!wiring?.store) return;
    const { store } = wiring;
    for (const [target, path] of STATE_SLICE_PATHS) {
      const data = store.getSnapshot(target, path);
      if (data !== undefined) {
        this.sendState({ target, path, data });
      }
    }
  }

  /**
   * Clean shutdown: idempotent quit flag first (before-quit can re-enter and
   * an in-flight restart boot checks the same flag), then the graceful exit
   * protocol against the live child.
   */
  async stop(): Promise<void> {
    if (this.stopping) return;
    this.stopping = true;
    this.hostLog.info('stopping server');
    const victim = this.wiring;
    this.wiring = null;
    if (victim) await gracefulStop(victim);
    this.setPhase('stopped');
  }

  /* ------------------------- internals ------------------------- */

  private setPhase(phase: HostPhase): void {
    if (this.phase === phase) return;
    this.phase = phase;
    this.hostLog.debug(`phase → ${phase}`);
  }

  private enterFatal(detail: string): void {
    this.setPhase('fatal');
    this.hostLog.error('server host fatal', { detail: detail.slice(0, 2000) });
    this.onStatus('crashed', detail);
  }

  private async activate(wiring: ServerWiring, sessionArg: string): Promise<void> {
    const session = await wiring.rpc.request<{ sessionId: string }>(METHOD.ACTIVATE_SESSION,
      sessionArg === 'new' ? { mode: 'new' } : { mode: 'resume', sessionId: sessionArg.slice(7) });
    if (this.wiring !== wiring || this.stopping) throw new Error('Superseded server connection');
    wiring.store?.dispose();
    for (const sub of this.workerConversations.values()) sub.unsubscribe();
    this.workerConversations.clear();
    wiring.revisions.clear();
    const store = wiring.store = new RemoteStateStore(wiring.rpc);
    const pending: StateUpdate[] = [];
    let bound = false;
    for (const [target, path] of STATE_SLICE_PATHS) {
      store.subscribe(target, path, event => {
        if (this.wiring !== wiring || wiring.store !== store || this.stopping) return;
        const key = sliceKey(target, path);
        wiring.revisions.set(key, (wiring.revisions.get(key) ?? 0) + 1);
        const update = { target, path, data: event.data };
        if (bound) this.sendState(update);
        else pending.push(update);
      }, { emitEmpty: true });
    }
    await store.initialized();
    if (this.wiring !== wiring || this.stopping) throw new Error('Superseded server connection');
    wiring.supervisor = new RemoteSupervisor(wiring.rpc, store, this.options.workspaceDir, {
      stop: () => gracefulStop(wiring),
    });
    bound = true;
    this.readySessionId = session.sessionId;
    this.attempts = 0;
    this.onStatus('ready', undefined, session.sessionId);
    for (const update of pending) this.sendState(update);
  }

  private async boot(sessionArg: string): Promise<ServerWiring> {
    const { child, io, exited, stderrTail } = forkServer(this.options, this.config, sessionArg, this.serverLog);
    const revisions = new Map<string, number>();
    let dead = false;
    let reachedReady = false;
    const connection = new ServerConnection(createStreamTransport(io.stdin, io.stdout), {
      serverId: 'desktop-local', configOnly: true, timeoutMs: READY_TIMEOUT_MS,
      onClose: () => {
        if (reachedReady && !dead && this.wiring === wiring) child.kill();
      },
    });
    const { rpc } = connection;

    // Register before awaiting ready so a quit racing the boot can still
    // reach (and stop) the freshly forked child. store/supervisor follow once
    // the server is ready (see ServerWiring).
    const wiring: ServerWiring = {
      child,
      rpc,
      store: undefined,
      exited,
      connection, revisions,
      supervisor: undefined,
      stderrTail,
    };
    this.wiring = wiring;
    // Worker-conversation subscriptions belong to the server they were made
    // on; a (re)boot starts from none and the renderer asks again.
    for (const subscription of this.workerConversations.values()) subscription.unsubscribe();
    this.workerConversations.clear();

    void exited.then(code => {
      dead = true;
      connection.close(new Error(`server exited before becoming ready (code ${code}).`));
      if (this.wiring !== wiring || this.stopping || !reachedReady) return;
      this.wiring = null;
      this.onUnexpectedExit(wiring, code);
    });

    await connection.whenConfigured().catch(async error => {
      await new Promise(resolve => setImmediate(resolve));
      if (this.wiring === wiring) {
        this.wiring = null;
        if (!dead && error.cause?.phase === 'config') {
          // A reported boot failure is followed by server-side cleanup and exit.
          const timer = setTimeout(() => child.kill(), 5000);
          timer.unref();
          void exited.then(() => clearTimeout(timer));
        } else if (!dead) {
          child.kill();
        }
      }
      throw new Error(`${error.message}\n${stderrTail()}\nServer-side logs: ${join(this.options.logDir, 'wayang.log')}`);
    });
    // The fork is gone (exited) or no longer ours (a newer boot, a stop): nothing
    // more may be published on it — tear it down and fail the boot, never fall
    // back to a sessionless ready over a dead connection.
    const superseded = (): boolean => dead || this.wiring !== wiring || this.stopping;
    const abandon = async (error: unknown): Promise<never> => {
      if (this.wiring === wiring) {
        this.wiring = null;
        await gracefulStop(wiring);
      }
      throw error;
    };
    if (superseded()) await abandon(new Error('Superseded server connection'));
    if (sessionArg.startsWith('resume:')) {
      try {
        await this.activate(wiring, sessionArg);
      } catch (error) {
        await abandon(error);
      }
    } else {
      // `latest` resumes the most recently active session when there is one;
      // otherwise (fresh install, lookup or activation failure) it boots
      // sessionless exactly like `new` — the startup default must never be fatal.
      const resumeArg = sessionArg === 'latest' ? await this.latestResumeArg(wiring).catch((error) => {
        // Only a live connection may degrade to sessionless; a lookup that failed
        // because the fork went away takes the boot down with it.
        if (superseded()) return abandon(error);
        this.hostLog.warn('latest session lookup failed — booting without a session', { error: String(error) });
        return undefined;
      }) : undefined;
      if (superseded()) await abandon(new Error('Superseded server connection'));
      let activated = false;
      if (resumeArg) {
        try {
          await this.activate(wiring, resumeArg);
          activated = true;
        } catch (error) {
          if (superseded()) await abandon(error);
          this.hostLog.warn('latest session could not be resumed — booting without a session', { resumeArg, error: String(error) });
          wiring.store?.dispose();
          wiring.store = undefined;
        }
      }
      if (!activated) {
        this.readySessionId = undefined;
        this.onStatus('ready');
      }
    }
    reachedReady = true;
    this.setPhase('ready');
    return wiring;
  }

  /** `resume:<id>` of the most recently active session; undefined when there is none. Rejects when the lookup RPC fails. */
  private async latestResumeArg(wiring: ServerWiring): Promise<string | undefined> {
    // The server answers the bare session id (core lifecycle.test: 's1') or null.
    const latest = await wiring.rpc.request<string | null>(METHOD.GET_LATEST_SESSION);
    return latest ? `resume:${latest}` : undefined;
  }

  private onUnexpectedExit(wiring: ServerWiring, code: number | null): void {
    const tail = wiring.stderrTail();
    // Crash before any ready (or an id-less ready): no session to resume, no
    // blind retries — straight to fatal (§2.9).
    if (this.readySessionId === undefined) {
      this.enterFatal(`server exited without a usable session (code ${code})\n${tail}`);
      return;
    }
    void this.selfHeal(code, tail);
  }

  /**
   * The self-heal cycle: degrade → backoff → restart fork, repeated until a
   * ready resets the counter or `maxAttempts` consecutive failures land on
   * fatal. Each cycle emits exactly one `reconnecting` status.
   */
  private async selfHeal(code: number | null, tail: string): Promise<void> {
    const sessionId = this.readySessionId as string;
    const generation = this.generation;
    let lastFailure = '';
    for (;;) {
      if (this.stopping || this.switching || generation !== this.generation) return;
      if (this.attempts >= this.backoff.maxAttempts) {
        this.enterFatal(
          `server exited again after ${this.attempts} restart attempts (code ${code})` +
          (lastFailure ? `; last failure: ${lastFailure}` : '') + `\n${tail}`,
        );
        return;
      }
      this.attempts += 1;
      const attempt = this.attempts;
      this.setPhase('degraded');
      this.hostLog.warn('server exited unexpectedly — resuming session', { code, sessionId, attempt });
      this.onStatus(
        'reconnecting',
        `server exited (code ${code}) — resuming session ${sessionId} (attempt ${attempt}/${this.backoff.maxAttempts})`,
      );


      await this.delay(this.backoffDelayMs(attempt));
      if (this.stopping || this.switching || generation !== this.generation) return;
      this.setPhase('restarting');
      try {
        await this.boot(`resume:${sessionId}`);
        return; // ready: the counter was reset inside boot.
      } catch (err) {
        if (this.stopping || this.switching || generation !== this.generation) return;
        const message = err instanceof Error ? err.message : String(err);
        lastFailure = message;
        this.hostLog.warn('restart attempt failed', { attempt, error: message });
        // Loop: the next iteration checks the attempt budget.
      }
    }
  }

  /** Backoff delay for the n-th attempt: initial · multiplier^(n-1), capped. */
  private backoffDelayMs(attempt: number): number {
    const raw = this.backoff.initialDelayMs * Math.pow(this.backoff.multiplier, attempt - 1);
    return Math.min(raw, this.backoff.maxDelayMs);
  }

  private delay(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}
