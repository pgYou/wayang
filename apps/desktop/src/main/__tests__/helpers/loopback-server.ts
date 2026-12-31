import { PassThrough } from 'node:stream';
import { RpcServer } from '@wayang-ai/protocol/rpc/rpc-server';
import { createStreamTransport } from '@wayang-ai/protocol/rpc/transport';
import { messagePortToStreams, type MessagePortLike } from '@wayang-ai/protocol/rpc/message-port';
import { METHOD, NOTIFY } from '@wayang-ai/protocol/rpc/protocol';

/**
 * Shared test harness: a fake UtilityProcess child wired to a real RpcServer
 * over the message-port adapter — the same framing path as production
 * (asMessagePort on the main side, structural port on the server side).
 * Exiting closes the port: a postMessage on a dead child throws, which fails
 * the main-side transport and rejects pending requests exactly like a real
 * UtilityProcess death.
 *
 * Not a test file itself (vitest only collects *.test.ts); imported by the
 * server-process-host and session-service suites.
 */

export interface FakeChild {
  postMessage(data: unknown): void;
  addListener(event: 'message', listener: (message: unknown) => void): void;
  removeListener(event: 'message', listener: (message: unknown) => void): void;
  once(event: 'exit', listener: (code: number | null) => void): void;
  kill(): void;
  stderr: PassThrough;
  stdout: PassThrough;
}

export class LoopbackServer {
  readonly child: FakeChild;
  /** The fork's argv exactly as the host passed it to utilityProcess.fork. */
  readonly argv: string[];
  /** The `--session` value this server was forked with (`new` | `resume:<id>`). */
  readonly sessionArg: string;
  readonly subscribeRequests: Array<{ target: string; path: string; workerId?: string; limit?: number }> = [];
  readonly unsubscribeRequests: string[] = [];
  readonly snapshotRequests: Array<{ target: string; path: string }> = [];
  /** Conversation page reads and locates (issue 124) as received. */
  readonly listReads: Array<{ list: unknown; before?: string; from?: string; limit?: number }> = [];
  readonly listLocates: Array<{ list: unknown; id?: string; turnId?: string }> = [];
  /** Config hot-update RPCs (§2.4 eight fine-grained methods) as received. */
  readonly updateRequests: Array<{ method: string; params: Record<string, unknown> }> = [];
  shutdownRequests = 0;
  snapshotGate?: Promise<void>;
  /** Manual compaction requests (issue 128), as received. */
  compactionRequests = 0;
  /** When set, perform_compaction answers only once this resolves (a compaction that is still running / queued). */
  compactionGate: Promise<void> | null = null;
  /** What GET_LATEST_SESSION answers: the bare session id, or null (fresh install). */
  latestSession: string | null = null;
  /** When set, GET_LATEST_SESSION rejects with it (a failing lookup RPC). */
  latestSessionError: Error | null = null;
  /** When set, GET_LATEST_SESSION answers only once this resolves (a lookup still in flight). */
  latestSessionGate: Promise<void> | null = null;
  /** GET_LATEST_SESSION requests as received. */
  latestSessionRequests = 0;
  private readonly serverListeners = new Set<(event: { data: unknown }) => void>();
  private readonly childListeners = new Set<(message: unknown) => void>();
  private readonly exitListeners: Array<(code: number | null) => void> = [];
  private readonly rpc: RpcServer;
  private exited = false;
  /** Set when the fork's `--session` is invalid: the server dies before READY, like the real one. */
  private fatal = false;

  /**
   * Boot from the fork's argv the way the real utility entry does. `--session`
   * is validated like core's parseSessionArg (`new` | `resume:<id>`): any other
   * value is a fatal exit (code 1) before READY is ever sent, so a host that
   * leaks a host-only decision (e.g. `latest`) into argv fails the boot here
   * as it does in production — the fixture no longer accepts whatever it gets.
   *
   * @param newSessionId the session id a `new` boot reports
   */
  static boot(argv: string[], newSessionId: string): LoopbackServer {
    const sessionArg = argv[argv.indexOf('--session') + 1] ?? '';
    const resumeId = sessionArg.startsWith('resume:') ? sessionArg.slice('resume:'.length) : undefined;
    const server = new LoopbackServer(resumeId || newSessionId, argv, sessionArg);
    if (sessionArg !== 'new' && !resumeId) {
      server.fatal = true;
      // Async so the host has registered its exit listener (forkServer) and
      // stderr reader; the fatal line lands in its stderrTail diagnostics.
      setImmediate(() => {
        server.writeStderr(`[loopback-server] fatal: Invalid --session "${sessionArg}" (expected "new" or "resume:<id>")\n`);
        server.emitExit(1);
      });
    }
    return server;
  }

  private constructor(readonly sessionId: string, argv: string[], sessionArg: string) {
    this.argv = argv;
    this.sessionArg = sessionArg;
    const serverPort: MessagePortLike = {
      // child→parent frames arrive as raw payloads on the parent side.
      postMessage: (data) => {
        for (const fn of this.childListeners) fn(data);
      },
      addListener: (_event, fn) => {
        this.serverListeners.add(fn);
      },
      removeListener: (_event, fn) => {
        this.serverListeners.delete(fn);
      },
    };
    this.child = {
      // parent→child frames arrive MessageEvent-shaped on the child side.
      postMessage: (data) => {
        if (this.exited) throw new Error('port closed: child exited');
        for (const fn of this.serverListeners) fn({ data });
      },
      addListener: (_event, fn) => {
        this.childListeners.add(fn);
      },
      removeListener: (_event, fn) => {
        this.childListeners.delete(fn);
      },
      once: (event, listener) => {
        if (event !== 'exit') throw new Error(`unexpected once(${event})`);
        this.exitListeners.push(listener);
      },
      kill: () => this.emitExit(9),
      stderr: new PassThrough(),
      stdout: new PassThrough(),
    };

    const io = messagePortToStreams(serverPort);
    this.rpc = new RpcServer(createStreamTransport(io.stdin, io.stdout));
    this.rpc.register(METHOD.HELLO, () => ({
      protocolVersion: 1, serverVersion: '1', serverId: 'desktop-local', instanceId: this.sessionId,
      stage: 'initiated', capabilities: Object.values(METHOD),
    }));
    this.rpc.register(METHOD.ACTIVATE_SESSION, p => {
      if (String(p.sessionId).startsWith('missing')) throw new Error('unknown session ' + p.sessionId);
      return { sessionId: p.sessionId ?? this.sessionId };
    });
    this.rpc.register(METHOD.LIST_SESSIONS, () => [{
      sessionId: 'target-1', title: 'help me ship the desktop app', createdAt: 1730000000000, lastActiveAt: 1730000100000,
    }]);
    this.rpc.register(METHOD.GET_LATEST_SESSION, async () => {
      this.latestSessionRequests++;
      await this.latestSessionGate;
      if (this.latestSessionError) throw this.latestSessionError;
      return this.latestSession;
    });
    this.rpc.register(METHOD.LIST_SKILLS, () => [{ name: 'deploy', description: 'Deploy the release' }]);
    this.rpc.register(METHOD.SUBSCRIBE, (params) => {
      this.subscribeRequests.push({
        target: String(params.target),
        path: String(params.path),
        ...(params.workerId !== undefined && { workerId: String(params.workerId) }),
        ...(params.limit !== undefined && { limit: Number(params.limit) }),
      });
      // A conversation opens with a tail page; every other path answers a plain value.
      const data = params.path === 'conversation'
        ? { entries: [], pending: null, before: null, after: null, found: true }
        : { fixture: true, target: params.target, path: params.path };
      return { subscriptionId: `sub-${this.subscribeRequests.length}`, data };
    });
    this.rpc.register(METHOD.UNSUBSCRIBE, (params) => {
      this.unsubscribeRequests.push(String(params.subscriptionId));
      return {};
    });
    this.rpc.register(METHOD.GET_SNAPSHOT, async (params) => {
      await this.snapshotGate;
      this.snapshotRequests.push({ target: String(params.target), path: String(params.path) });
      return { data: { fixture: true, target: params.target, path: params.path } };
    });
    this.rpc.register(METHOD.LIST_READ, (params) => {
      this.listReads.push({
        list: params.list,
        ...(params.before !== undefined && params.before !== null && { before: String(params.before) }),
        ...(params.from !== undefined && params.from !== null && { from: String(params.from) }),
        ...(params.limit !== undefined && { limit: Number(params.limit) }),
      });
      return { entries: [], pending: null, before: null, after: null, found: true };
    });
    this.rpc.register(METHOD.LIST_LOCATE, (params) => {
      this.listLocates.push({ list: params.list, ...(params.id !== undefined && { id: String(params.id) }), ...(params.turnId !== undefined && { turnId: String(params.turnId) }) });
      return { cursor: null, found: true };
    });
    this.rpc.register(METHOD.PERFORM_COMPACTION, async () => {
      this.compactionRequests += 1;
      if (this.compactionGate) await this.compactionGate;
      return { outcome: 'summarized' };
    });
    this.rpc.register(METHOD.SHUTDOWN, () => {
      this.shutdownRequests += 1;
      // Mirror the real server: a graceful shutdown ends the process.
      setImmediate(() => this.emitExit(0));
      return {};
    });
    // The eight config hot-update methods (§2.4): record and succeed.
    for (const method of [
      METHOD.UPDATE_PROVIDER,
      METHOD.UPDATE_MODEL,
      METHOD.ADD_PROVIDER,
      METHOD.ADD_MODEL,
      METHOD.REMOVE_PROVIDER,
      METHOD.REMOVE_MODEL,
      METHOD.UPDATE_CONTROLLER_MODEL,
      METHOD.UPDATE_WORKER_SETTINGS,
    ]) {
      this.rpc.register(method, (params) => {
        this.updateRequests.push({ method, params: params as Record<string, unknown> });
        return { affected: [] };
      });
    }
  }

  /**
   * Push a `state.event` on one of this server's subscriptions (the subscriptionId
   * SUBSCRIBE handed out: `sub-<n>`), the way the real server pushes deltas.
   */
  pushStateEvent(subscriptionId: string, data: unknown, target: string, path: string, workerId?: string): void {
    this.rpc.notify(NOTIFY.STATE_EVENT, { subscriptionId, target, path, data, ...(workerId !== undefined && { workerId }) });
  }

  notifyConfigured(): void {
    // A server that died on its argv never reaches READY, however it is driven.
    if (this.fatal) return;
    this.rpc.notify(NOTIFY.READY, { stage: 'configLoaded', instanceId: this.sessionId });
  }

  notifyReady(sessionId: string | null = this.sessionId): void {
    if (this.fatal) return;
    this.notifyConfigured();
    const params: Record<string, unknown> = { stage: 'sessionStarted', instanceId: this.sessionId, workspaceDir: '/ws', sessionDir: `/sessions/${this.sessionId}` };
    if (sessionId !== null) params.sessionId = sessionId;
    this.rpc.notify(NOTIFY.READY, params);
  }

  emitExit(code: number | null): void {
    if (this.exited) return;
    this.exited = true;
    for (const fn of [...this.exitListeners]) fn(code);
  }

  writeStderr(text: string): void {
    this.child.stderr.write(text);
  }
}
