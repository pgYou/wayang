import { join } from 'node:path';
import type { StoragePaths, WayangConfig, WorkspacePolicy } from '@wayang-ai/protocol';
import type { Logger } from './logger';
import { createFileLogger, type FileLogger } from './logger';
import { LifecycleHooks } from '../services/lifecycle-hooks';
import { resolveModelRef, withReasoningEffort, withRequestParams, type ResolvedModel } from '../services/config/model-resolution';
import { FilePersistenceManager } from './persistence/file-persistence-manager';
import type { PersistenceManager } from './persistence/persistence-manager';

/**
 * The deployment facts SystemContext runs on (monorepo-design 4.2 改造二).
 * Both groups are INJECTED — resolved by the host (or by the Supervisor's
 * CLI-default assembly, which assigns the already-resolved session dir /
 * launch workspace) — never derived inside this class from the session
 * layout or the process state.
 */
export interface SystemContextPaths {
  /** Storage locations: data root, session log dir, session cache dir. */
  storage: StoragePaths;
  /** Workspace anchors: controller dispatch baseline, default worker workspace. */
  workspace: WorkspacePolicy;
}

export class SystemContext {
  readonly sessionId: string;
  readonly sessionDir: string;
  /**
   * The controller's workspace (dispatch baseline + controller tool cwd).
   * Compatibility alias of `workspacePolicy.controllerWorkspace` — the field
   * name predates the policy split and is read all over core.
   */
  readonly workspaceDir: string;
  /** Injected storage paths (monorepo-design 4.2). */
  readonly storagePaths: StoragePaths;
  /** Injected workspace anchors (monorepo-design 4.2). */
  readonly workspacePolicy: WorkspacePolicy;
  readonly startedAt: number;
  readonly logLevel: string;
  readonly logger: Logger;
  readonly abortController: AbortController;
  readonly config: WayangConfig;
  readonly hooks: LifecycleHooks;
  /**
   * 这个会话的持久化对象，一个会话一个（issue #124）。每份要落盘的数据是它上面的一个属性，
   * 按业务含义命名；它跟会话走，和文件一样长——worker 的 agent 结束了，`workers[id]` 还在。
   */
  readonly persistence: PersistenceManager;
  /** The log sink this context owns; `logger` above is a child of it. */
  private readonly logSink: FileLogger;
  private closeLoggerPromise?: Promise<void>;

  constructor(
    config: WayangConfig,
    sessionId: string,
    sessionDir: string,
    logLevel: string | undefined,
    paths: SystemContextPaths,
  ) {
    this.config = config;
    this.sessionId = sessionId;
    this.sessionDir = sessionDir;
    this.workspacePolicy = paths.workspace;
    this.workspaceDir = paths.workspace.controllerWorkspace;
    this.storagePaths = paths.storage;
    this.startedAt = Date.now();
    this.logLevel = logLevel ?? 'info';
    this.abortController = new AbortController();
    this.hooks = new LifecycleHooks();
    // 建对象只是记下文件路径，不碰磁盘：文件到第一次读写才打开。
    this.persistence = new FilePersistenceManager(sessionDir);

    // The sink writes <logDir>/wayang.log through pino-pretty on the main
    // thread, rotating by size (config `logging`, defaults 10MB × 3 backups —
    // issue #52). SystemContext owns that sink so callers get an awaitable
    // teardown — see closeLogger(). The logDir is the INJECTED one (CLI
    // default: the session directory — the 0.9.9 layout unchanged).
    this.logSink = createFileLogger(this.logLevel, this.logFilePath, {
      maxFileSizeBytes: config.logging?.maxFileSizeBytes,
      maxFiles: config.logging?.maxFiles,
    });
    this.logger = this.logSink.logger.child({
      session: sessionId,
    });
  }

  /** Absolute path of this context's log file (`<storagePaths.logDir>/wayang.log`). */
  get logFilePath(): string {
    return join(this.storagePaths.logDir, 'wayang.log');
  }

  /**
   * Flush and close the log sink, ending its transport worker thread.
   *
   * Once the returned promise resolves, this context's logger will never
   * touch the session directory again: the log file is fully flushed and
   * the worker thread has exited. Idempotent — repeated calls return the
   * same promise — and log calls made afterwards are safely ignored.
   */
  closeLogger(): Promise<void> {
    this.closeLoggerPromise ??= this.logSink.close();
    return this.closeLoggerPromise;
  }

  /**
   * Model the controller runs on (issue #88): `controller.model` — a `models`
   * key, a `"provider/name"` composite or an inline entry. No fallback: a
   * missing binding is a ConfigError (legacy spellings and the `WAYANG_*`
   * env fallback are resolved by the host at its config entry).
   */
  // Role-level reasoning effort (#153) and extra request fields are overlaid
  // here, after the ref resolves: the same entry bound by controller and
  // worker can carry different ones. Re-read every call, so a hot-update is
  // picked up at the next turn (controller) / next spawn (worker).
  get controllerModel(): ResolvedModel {
    const { model, reasoningEffort, requestParams } = this.config.controller;
    return withRequestParams(withReasoningEffort(resolveModelRef(this.config, model), reasoningEffort), requestParams);
  }
  /** Same resolution for the default puppet worker model (`worker.model`). */
  get workerModel(): ResolvedModel {
    const { model, reasoningEffort, requestParams } = this.config.worker;
    return withRequestParams(withReasoningEffort(resolveModelRef(this.config, model), reasoningEffort), requestParams);
  }
  get maxConcurrency() {
    return this.config.worker.maxConcurrency;
  }
}
