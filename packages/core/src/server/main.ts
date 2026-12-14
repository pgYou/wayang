/**
 * `wayang server` entry — headless logic process.
 *
 * All session/config decisions were already made by the client and are
 * passed as options; this process never prompts. The config arrives as a
 * `WayangConfig` OBJECT (monorepo-design 4.1 改造一) — the host (cli /
 * desktop) owns locating, reading, translating and validating the config; a
 * missing config is a structured boot error, never an interactive prompt,
 * and so is one that is not canonical (see validateCanonicalConfig).
 */

import type { Readable, Writable } from 'node:stream';
import { runWayangServer } from './wayang-server';
import {
  validateCanonicalConfig,
  validatePromptInjections,
  type PromptInjections,
  type StoragePaths,
  type WayangConfig,
  type WorkspacePolicy,
} from '@wayang-ai/protocol';
import { assertValidControllerReadLimit, type ControllerReadLimit } from '../services/agents/utils/turn-read-budget';

/** The `--session` argv value parsed into its structured form. */
export type SessionDecision = { mode: 'new' } | { mode: 'resume'; sessionId: string };

/**
 * Parse the `--session` argv value (`new` | `resume:<id>`). Pure argv-level
 * validation, no I/O: hosts run it BEFORE config resolution so a bad value
 * fails fast with the flag echoed (0.9.9 order) — otherwise the config-missing
 * fatal fires first in config-less environments (CI runners) and masks the
 * usage error. `serverMain` re-runs the same function, so there is no drift.
 */
export function parseSessionArg(value: string): SessionDecision {
  if (value === 'new') {
    return { mode: 'new' };
  }
  if (value.startsWith('resume:')) {
    const sessionId = value.slice('resume:'.length);
    if (!sessionId) throw new Error('Invalid --session: resume: requires a session id');
    return { mode: 'resume', sessionId };
  }
  throw new Error(`Invalid --session "${value}" (expected "new" or "resume:<id>")`);
}

/** Structured boot failure — machine-readable for hosts (desktop included). */
export class ServerBootError extends Error {
  constructor(
    /**
     * Boot failure kind: `CONFIG_MISSING` — no config object was injected;
     * `CONFIG_INVALID` — the config still carries a deprecated key or fails
     * validation, or the host-injected `prompts` option is malformed.
     */
    readonly code: 'CONFIG_MISSING' | 'CONFIG_INVALID',
    message: string,
  ) {
    super(message);
    this.name = 'ServerBootError';
  }
}

export interface ServerMainOptions {
  /** Fully resolved config object, produced by the host. Never a file path. */
  config: WayangConfig;
  /** Wayang home dir (the `~/.wayang` equivalent). */
  dataDir: string;
  workspaceDir: string;
  /**
   * Injected storage paths (monorepo-design 4.2 改造二): data root, session
   * log dir, session cache dir. Optional — omitted, the Supervisor applies
   * the CLI defaults (log/cache = session dir, the 0.9.9 layout). Hosts with
   * different locations (desktop) inject them here.
   */
  storagePaths?: StoragePaths;
  /**
   * Injected workspace anchors (monorepo-design 4.2 改造二): controller
   * dispatch baseline / controller tool cwd, and the default worker
   * workspace. Optional — omitted, the Supervisor applies the CLI defaults
   * (controllerWorkspace = `workspaceDir`, defaultWorkerWorkspace =
   * `<dataDir>/workspace`).
   */
  workspacePolicy?: WorkspacePolicy;
  /**
   * Controller per-turn read budget (issue #122 §2.5): how many calls the
   * three read tools (search_files / read_file / search_content) may share
   * per controller turn. Host-injected, never a user-config value — the
   * desktop pins 5, the CLI passes nothing and gets core's default (5).
   * `perTurn: null` disables the budget. A non-null non-positive-integer
   * value fails boot here at the entry.
   */
  controllerReadLimit?: ControllerReadLimit;
  /**
   * Host prompt injection (issue #120): what only THIS host needs said to an
   * agent, one `{ override, prepend, append }` per role (controller / puppet /
   * thirdParty). Host-injected, never user-config — e.g. the CLI's "output
   * plain text" rule. Applied outside the user's tuning
   * (`WayangConfig.prompts`), so it survives a user `override`. Omitted → no
   * host layer. A malformed value fails boot here at the entry.
   */
  prompts?: PromptInjections;
  /** `'new'` or `'resume:<sessionId>'`. */
  session: string;
  injectPreviousTasks: boolean;
  logLevel?: string;
}

/**
 * Optional io injection: hosts that are not a plain stdio process (Electron
 * UtilityProcess over a message port) pass their own stream pair; the default
 * (`process`) keeps the CLI behavior unchanged.
 */
export interface ServerIo {
  stdin: Readable;
  stdout: Writable;
}

export async function serverMain(options: ServerMainOptions, io?: ServerIo): Promise<void> {
  // Zero prompts, zero file reads: an absent config object is a structured
  // error the host can render however it wants (desktop takeover premise).
  if (typeof options.config !== 'object' || options.config === null || Array.isArray(options.config)) {
    throw new ServerBootError(
      'CONFIG_MISSING',
      'serverMain requires a resolved WayangConfig object (design 4.1: the host owns config loading; the server never reads files, env or prompts)',
    );
  }
  // Core accepts the canonical shape only. The host translates the legacy
  // spellings (and resolves the env fallback) at its config entry — protocol
  // `normalizeConfig`; a config that still carries a deprecated key, or fails
  // validation, is a structured boot error. There is no compat branch inside
  // core to fall back on.
  const configProblem = validateCanonicalConfig(options.config);
  if (configProblem) {
    throw new ServerBootError('CONFIG_INVALID', `serverMain received an unusable config: ${configProblem}`);
  }

  const session = parseSessionArg(options.session);

  // Read budget injection (issue #122 §2.5): fail fast at the entry on a
  // malformed value — later layers (Supervisor, agent assembly) consume the
  // contract as given.
  if (options.controllerReadLimit !== undefined) {
    assertValidControllerReadLimit(options.controllerReadLimit);
  }
  // Host prompt injection (issue #120): the same check validateConfig runs on
  // the config's `prompts` section, so a malformed option fails here rather
  // than surfacing as a half-applied prompt.
  if (options.prompts !== undefined) {
    const promptsProblem = validatePromptInjections(options.prompts);
    if (promptsProblem) {
      throw new ServerBootError('CONFIG_INVALID', `serverMain received an unusable prompts option: ${promptsProblem}`);
    }
  }

  await runWayangServer({
    config: options.config,
    dataDir: options.dataDir,
    workspaceDir: options.workspaceDir,
    storagePaths: options.storagePaths,
    workspacePolicy: options.workspacePolicy,
    controllerReadLimit: options.controllerReadLimit,
    prompts: options.prompts,
    session,
    injectPreviousTasks: options.injectPreviousTasks,
    logLevel: options.logLevel,
  }, io);

  // The RPC transport, supervisor loop and logger keep the event loop alive.
}
