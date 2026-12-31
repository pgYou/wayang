import { METHOD, NOTIFY, PROTOCOL_VERSION, type HelloResult, type Progress, type SessionIdentity } from './protocol';
import { RpcClient, RemoteStateStore } from './rpc-client';
import type { RpcTransport } from './transport';

interface ConnectionOptions {
  serverId: string;
  resume?: string;
  timeoutMs: number;
  configOnly?: boolean;
  onClose?: (error: Error) => void;
  bind?: (store: RemoteStateStore, session: SessionIdentity) => void;
}

/** One transport generation. No child process ownership or automatic write retries. */
export class ServerConnection {
  readonly rpc: RpcClient;
  readonly store: RemoteStateStore;
  readonly ready: Promise<SessionIdentity>;
  private readonly configured: Promise<void>;
  private allowConfig!: () => void;
  private resolveReady!: (session: SessionIdentity) => void;
  private rejectReady!: (error: Error) => void;
  private readonly timer: ReturnType<typeof setTimeout>;
  private instance?: string;
  private session?: SessionIdentity;
  private stage: Progress['stage'] = 'initiated';
  private binding = false;
  private closed = false;
  private closeError?: Error;
  private handshake?: HelloResult;

  get hello(): HelloResult | undefined { return this.handshake; }

  constructor(transport: RpcTransport, private readonly options: ConnectionOptions) {
    this.ready = new Promise((resolve, reject) => {
      this.resolveReady = resolve;
      this.rejectReady = reject;
    });
    this.configured = new Promise(resolve => { this.allowConfig = resolve; });
    this.timer = setTimeout(() => this.close(new Error(
      `server did not become ready within ${options.timeoutMs}ms (stage=${this.stage}, session=${options.resume ?? 'new'})`,
    )), options.timeoutMs);
    this.rpc = new RpcClient(transport, {
      onTransportError: event => this.close(event.error ?? new Error('RPC transport closed')),
    });
    this.store = new RemoteStateStore(this.rpc);
    this.rpc.on(NOTIFY.FAILED, p => {
      if (!valid(p.instanceId) || (this.instance && p.instanceId !== this.instance)) {
        return this.close(new Error('Incompatible server instance'));
      }
      this.close(new Error(`${p.phase}/${p.code}: ${p.message}`, { cause: p }));
    });
    this.rpc.on(NOTIFY.READY, p => this.advance(p));
    void this.rpc.request<HelloResult>(METHOD.HELLO, {}).then(hello => {
      if (this.closed) return;
      if (hello?.protocolVersion !== PROTOCOL_VERSION || hello.serverId !== options.serverId ||
          !valid(hello.serverVersion) || !Array.isArray(hello.capabilities) ||
          !Object.values(METHOD).every(m => hello.capabilities.includes(m))) {
        this.close(new Error('Incompatible server protocol or server identity'));
        return;
      }
      this.handshake = hello;
      this.advance(hello, true);
    }).catch(err => this.close(new Error(`Server handshake failed: ${err.message}`)));
  }

  private advance(p: Record<string, unknown>, handshake = false): void {
    if (this.closed) return;
    if (!valid(p.instanceId) || (this.instance && p.instanceId !== this.instance)) {
      return this.close(new Error('Incompatible server instance'));
    }
    this.instance = p.instanceId;
    if (p.stage === 'sessionStarted') {
      const { sessionId, sessionDir, workspaceDir } = p;
      const old = this.session;
      if (!valid(sessionId) || !valid(sessionDir) || !valid(workspaceDir) ||
          (this.options.resume && sessionId !== this.options.resume) ||
          (old && (old.sessionId !== sessionId || old.sessionDir !== sessionDir || old.workspaceDir !== workspaceDir))) {
        return this.close(new Error('Invalid or conflicting session identity'));
      }
      this.session = { sessionId, sessionDir, workspaceDir };
      this.stage = p.stage;
    } else if (p.stage === 'configLoaded') {
      if (!this.session) this.stage = p.stage;
    } else if (!handshake || p.stage !== 'initiated') {
      return this.close(new Error('Incompatible server progress'));
    }
    if (!this.hello || this.stage === 'initiated') return;
    this.allowConfig();
    if (this.options.configOnly) {
      clearTimeout(this.timer);
      this.session = undefined;
      return;
    }
    if (!this.session || this.binding) return;
    this.binding = true;
    void this.initialize(this.session).catch(error => this.close(error));
  }

  private async initialize(session: SessionIdentity): Promise<void> {
    this.options.bind?.(this.store, session);
    await this.store.initialized();
    if (this.closed) return;
    clearTimeout(this.timer);
    this.resolveReady(session);
  }

  async whenConfigured(): Promise<void> {
    await Promise.race([this.configured, this.ready]);
    if (this.closed) throw this.closeError;
  }

  async listSkills(): Promise<Array<{ name: string; description: string }>> {
    await this.configured;
    if (this.closed) throw this.closeError;
    return this.rpc.request(METHOD.LIST_SKILLS, {});
  }

  close(error = new Error('Server connection closed')): void {
    if (this.closed) return;
    this.closed = true;
    this.closeError = error;
    clearTimeout(this.timer);
    this.allowConfig();
    this.rejectReady(error);
    this.rpc.close();
    this.options.onClose?.(error);
  }
}

function valid(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}
