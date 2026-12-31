import pino from 'pino';
import { randomUUID } from 'node:crypto';
import { setImmediate as yieldLoop } from 'node:timers/promises';
import core from '../../package.json';
import { RpcServer, type RpcHandler } from '@wayang-ai/protocol/rpc/rpc-server';
import { createStreamTransport, type RpcTransport } from '@wayang-ai/protocol/rpc/transport';
import {
  METHOD, NOTIFY, PROTOCOL_VERSION, RpcError, RPC_ERROR, type BootFailure, type Progress,
} from '@wayang-ai/protocol/rpc/protocol';
import { parseConfigUpdateRequest, type StoragePaths, type WayangConfig, type WorkspacePolicy } from '@wayang-ai/protocol';
import { SessionLockedError } from '../infra/session-lock';
import { listSessionOverviews } from '../infra/session-overviews';
import { getLatestSessionForWorkspace, getSession } from '../infra/session-helpers';
import { Supervisor } from '../services/supervisor';
import { SkillRegistry } from '../services/skills/registry';
import { resolveSkillDirs } from '../services/skills/skill-dir';
import { ConfigUpdateService, applyConfigUpdate } from '../services/config/config-update';
import type { ControllerReadLimit } from '../services/agents/utils/turn-read-budget';
import { sessionRoutes } from './session-routes';

export interface WayangServerOptions {
  /**
   * Fully resolved config object injected by the host (design 4.1 改造一).
   * The server never reads a config file, never consults env vars for its
   * config and never prompts — it consumes the declared configuration as
   * given.
   */
  serverId?: string;
  config: WayangConfig;
  /** Wayang home dir (the `~/.wayang` equivalent, parent of `sessions/`). */
  dataDir: string;
  workspaceDir: string;
  /**
   * Injected storage paths (monorepo-design 4.2 改造二). Optional — omitted,
   * the Supervisor applies the CLI defaults (log/cache = session dir).
   */
  storagePaths?: StoragePaths;
  /**
   * Injected workspace anchors (monorepo-design 4.2 改造二). Optional —
   * omitted, the Supervisor applies the CLI defaults.
   */
  workspacePolicy?: WorkspacePolicy;
  /**
   * Controller per-turn read budget (issue #122 §2.5), validated at the
   * `serverMain` entry and forwarded VERBATIM (unset stays unset — the
   * controller assembly point applies core's default).
   */
  controllerReadLimit?: ControllerReadLimit;
  /** Session decision made by the client: new, or resume a specific id. */
  session: { mode: 'new' } | { mode: 'resume'; sessionId: string };
  /** Sessionless inherit: surface unfinished tasks as a signal on resume. */
  injectPreviousTasks?: boolean;
  logLevel?: string;
}

type Peer = ReturnType<typeof sessionRoutes> & { rpc: RpcServer; detach: () => void };
class SessionMissing extends Error {}

/** Shared resources outlive individual transports. Only the owner stops the instance. */
export class WayangServer {
  private readonly instanceId = randomUUID();
  private progress: Progress = { stage: 'initiated' };
  private readonly peers = new Map<RpcTransport, Peer>();
  private skills!: SkillRegistry;
  private updates!: ConfigUpdateService;
  private supervisor?: Supervisor;
  private options?: WayangServerOptions;
  private activation?: Promise<Progress>;
  private stopping = false;
  private startup?: Promise<void>;
  private cleanup?: Promise<void>;

  constructor(
    private readonly serverId: string,
    private readonly prepare: () => WayangServerOptions,
    private readonly onStopped: () => void = () => {},
    private readonly schedule: () => Promise<void> = () => yieldLoop(),
  ) {}

  attach(transport: RpcTransport): () => void {
    if (this.stopping) throw new Error('Server stopped');
    const rpc = new RpcServer(transport);
    const capabilities: string[] = [];
    const register = (requiredStage: Progress['stage'], method: string, handler: RpcHandler) => {
      capabilities.push(method);
      rpc.register(method, params => {
        const currentStage = this.progress.stage;
        if (this.stopping || !this.peers.has(transport)) throw new Error('Server disconnected');
        if (requiredStage !== 'initiated' && currentStage !== 'sessionStarted' && currentStage !== requiredStage) {
          throw new RpcError(RPC_ERROR.STAGE_NOT_REACHED, 'STAGE_NOT_REACHED', {
            method, requiredStage, currentStage, ...(method === METHOD.SUBMIT_INPUT && { reason: 'rejected' }),
          });
        }
        return handler(params);
      });
    };
    register('initiated', METHOD.HELLO, () => ({
      ...this.progress, instanceId: this.instanceId, serverId: this.serverId,
      serverVersion: core.version, protocolVersion: PROTOCOL_VERSION, capabilities,
    }));
    register('initiated', METHOD.SHUTDOWN, () => {
      this.stopping = true;
      setImmediate(() => { void this.stop(); });
      return {};
    });
    register('configLoaded', METHOD.LIST_SESSIONS, () => {
      const options = this.options!;
      return listSessionOverviews(options.storagePaths?.dataDir ?? options.dataDir);
    });
    register('configLoaded', METHOD.GET_LATEST_SESSION, () => {
      const options = this.options!;
      return getLatestSessionForWorkspace(options.storagePaths?.dataDir ?? options.dataDir, options.workspaceDir)?.sessionId ?? null;
    });
    register('configLoaded', METHOD.ACTIVATE_SESSION, params => {
      if (this.activation) throw new Error('Session activation in progress');
      if (params.mode !== 'new' && !(params.mode === 'resume' && typeof params.sessionId === 'string')) {
        throw new RpcError(RPC_ERROR.INVALID_PARAMS, 'Invalid session target');
      }
      const target: WayangServerOptions['session'] = params.mode === 'new'
        ? { mode: 'new' } : { mode: 'resume', sessionId: String(params.sessionId) };
      this.activation = this.activate(target).finally(() => { this.activation = undefined; });
      return this.activation;
    });
    register('configLoaded', METHOD.LIST_SKILLS, () => this.skills.list()
      .map(({ name, description }) => ({ name, description }))
      .sort((a, b) => a.name.localeCompare(b.name)));
    for (const method of [
      METHOD.UPDATE_PROVIDER, METHOD.UPDATE_MODEL, METHOD.ADD_PROVIDER, METHOD.ADD_MODEL,
      METHOD.REMOVE_PROVIDER, METHOD.REMOVE_MODEL, METHOD.UPDATE_CONTROLLER_MODEL, METHOD.UPDATE_WORKER_SETTINGS,
    ]) {
      register('configLoaded', method, params => applyConfigUpdate(this.updates, parseConfigUpdateRequest(method, params)));
    }
    const routes = sessionRoutes((method, handler) => register('sessionStarted', method, handler), rpc);
    if (this.progress.stage === 'sessionStarted') routes.bind(this.supervisor!);
    const detach = () => {
      if (!this.peers.delete(transport)) return;
      off();
      routes.dispose();
      transport.close();
    };
    const off = transport.onError(detach);
    this.peers.set(transport, { ...routes, rpc, detach });
    return detach;
  }

  start(): Promise<void> {
    return this.startup ??= this.boot();
  }

  private publish(progress: Progress): void {
    this.progress = progress;
    for (const { rpc } of this.peers.values()) rpc.notify(NOTIFY.READY, { ...progress, instanceId: this.instanceId });
  }

  private async boot(): Promise<void> {
    try {
      await this.schedule();
      if (this.stopping) return;
      const options = this.options = this.prepare();
      const dataDir = options.storagePaths?.dataDir ?? options.dataDir;
      this.updates = new ConfigUpdateService(options.config);
      this.skills = new SkillRegistry(
        resolveSkillDirs(dataDir, options.workspaceDir, options.config.skillsDirs),
        pino({ level: options.logLevel ?? 'warn' }, process.stderr),
      );
      this.publish({ stage: 'configLoaded' });
    } catch (err) {
      if (this.stopping) return;
      this.stopping = true;
      const code = err instanceof Error && 'code' in err ? err.code : undefined;
      const failure: BootFailure = {
        instanceId: this.instanceId,
        phase: 'config',
        code: code === 'CONFIG_MISSING' || code === 'CONFIG_INVALID' ? code : 'INTERNAL',
        message: err instanceof Error ? err.message : String(err),
      };
      const frame = { method: NOTIFY.FAILED, params: failure };
      await Promise.race([
        Promise.allSettled([...this.peers.keys()].map(async t => t.sendAndFlush ? t.sendAndFlush(frame) : t.send(frame))),
        new Promise(resolve => setTimeout(resolve, 250).unref()),
      ]);
      await this.release();
      throw err;
    }
  }

  private async activate(target: WayangServerOptions['session']): Promise<Progress> {
    const options = this.options!;
    const dataDir = options.storagePaths?.dataDir ?? options.dataDir;
    const resume = target.mode === 'resume' ? getSession(dataDir, target.sessionId) : undefined;
    if (target.mode === 'resume' && !resume) throw new SessionMissing('SESSION_NOT_FOUND: ' + target.sessionId);
    if (resume && this.progress.stage === 'sessionStarted' && resume.sessionId === this.progress.sessionId) return this.progress;
    this.progress = { stage: 'configLoaded' };
    for (const peer of this.peers.values()) peer.dispose();
    await this.supervisor?.shutdown();
    this.supervisor = undefined;
    if (this.stopping) throw new Error('Server stopping');
    try {
      const supervisor = this.supervisor = new Supervisor({ ...options, skills: this.skills, resume: resume ?? undefined, dataDir });
      await supervisor.restore();
      if (this.stopping) throw new Error('Server stopping');
      await supervisor.start();
      if (this.stopping) throw new Error('Server stopping');
      for (const peer of this.peers.values()) peer.bind(supervisor);
      const { sessionId, sessionDir, workspaceDir } = supervisor.ctx;
      this.publish({ stage: 'sessionStarted', sessionId, sessionDir, workspaceDir });
      return this.progress;
    } catch (error) {
      await this.supervisor?.shutdown();
      this.supervisor = undefined;
      if (error instanceof SessionLockedError) {
        throw new RpcError(RPC_ERROR.INTERNAL, error.message, { reason: 'SESSION_LOCKED', holder: error.holder });
      }
      throw error;
    }
  }

  private async release(): Promise<void> {
    for (const peer of this.peers.values()) peer.detach();
    await this.supervisor?.shutdown().catch(() => {});
    this.supervisor = undefined;
  }

  stop(): Promise<void> {
    this.stopping = true;
    return this.cleanup ??= (async () => {
      try { await this.startup; } catch { return; } // boot already released resources and reported failure
      await this.activation?.catch(() => {});
      await this.release();
      this.onStopped();
    })();
  }
}

export async function runWayangServer(
  input: WayangServerOptions | (() => WayangServerOptions),
  io: { stdin: import('node:stream').Readable; stdout: import('node:stream').Writable } = process,
  serverId = typeof input === 'function' ? 'cli-local' : input.serverId ?? 'cli-local',
): Promise<void> {
  const removeSignals = () => {
    process.off('SIGTERM', stop);
    process.off('SIGINT', stop);
  };
  const server = new WayangServer(serverId, typeof input === 'function' ? input : () => input, () => {
    removeSignals();
    process.exit(0);
  });
  const stop = () => { void server.stop().catch(removeSignals); };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
  try {
    const transport = createStreamTransport(io.stdin, io.stdout);
    server.attach(transport);
    await server.start();
  } catch (err) {
    removeSignals();
    throw err;
  }
}
