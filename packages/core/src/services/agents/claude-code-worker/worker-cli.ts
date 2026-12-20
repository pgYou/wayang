// Claude Code CLI resolution + SDK loading for the claude-code worker.
//
// Product decision: wayang ships no built-in CLI. Claude Code is installed
// by the user (native installer → ~/.local/bin/claude, Homebrew →
// /opt/homebrew/bin/claude, ...), so the configured `cliPath` is turned into
// an absolute path the SDK spawns directly — never the SDK's own bundled
// cli.js lookup, which is absent in the desktop build. A missing CLI must
// surface as our own message, not the SDK's ENOENT / "Native CLI binary not
// found" text.

import { execFile } from 'node:child_process';
import { accessSync, constants, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import type { Logger } from '../../../infra/logger';

export const CLI_NOT_FOUND_MESSAGE =
  'Claude Code CLI not found. Install Claude Code (https://claude.com/claude-code) or set workers.claude-code.cliPath to the absolute path.';

/** Upper bound for the `--version` probe; the child is killed after this. */
export const VERSION_PROBE_TIMEOUT_MS = 5_000;

/** Bare command name when `cliPath` is unset. */
const DEFAULT_COMMAND = 'claude';

export interface ResolveCliOptions {
  /** Search space for bare command names; defaults to the current process env. */
  env?: NodeJS.ProcessEnv;
  /** Directories probed after PATH; defaults to the common installer locations. */
  extraDirs?: string[];
}

function commonCliDirs(): string[] {
  return [join(homedir(), '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin'];
}

function isExecutableFile(file: string): boolean {
  try {
    // X_OK alone also passes for directories — require a regular file.
    if (!statSync(file).isFile()) return false;
    accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function realPath(file: string): string {
  try {
    return realpathSync(file);
  } catch {
    return file;
  }
}

/**
 * Resolve a bare command name to an absolute, executable path: every PATH
 * directory first, then the common installer directories. Throws
 * CLI_NOT_FOUND_MESSAGE when none holds an executable of that name.
 */
export function findCliCommand(command: string, options: ResolveCliOptions = {}): string {
  const env = options.env ?? process.env;
  const searchDirs = [...(env.PATH ?? '').split(delimiter), ...(options.extraDirs ?? commonCliDirs())];
  for (const dir of searchDirs) {
    if (!dir) continue;
    const candidate = join(dir, command);
    if (isExecutableFile(candidate)) return realPath(candidate);
  }
  throw new Error(CLI_NOT_FOUND_MESSAGE);
}

/**
 * `workers.<id>.cliPath` → the value handed to the SDK's
 * `pathToClaudeCodeExecutable`:
 * - unset / blank → the bare command `claude`;
 * - no `/` → a bare command name, resolved against PATH + common dirs;
 * - contains `/` → passed through unchanged (absolute-path semantics are the
 *   user's responsibility).
 */
export function resolveClaudeCli(cliPath: string | undefined, options: ResolveCliOptions = {}): string {
  const configured = cliPath?.trim();
  if (!configured || !configured.includes('/')) {
    return findCliCommand(configured || DEFAULT_COMMAND, options);
  }
  return configured;
}

/**
 * Run `<cli> --version` once and log the CLI actually used. Diagnostics only:
 * never throws, never takes longer than VERSION_PROBE_TIMEOUT_MS.
 */
export async function probeCliVersion(cli: string, logger: Logger): Promise<void> {
  try {
    const version = await new Promise<string | null>((resolve) => {
      execFile(cli, ['--version'], { timeout: VERSION_PROBE_TIMEOUT_MS, encoding: 'utf8' }, (err, stdout) => {
        resolve(err ? null : stdout.trim());
      });
    });
    if (version) {
      logger.info({ cli, version }, '[claude-cli] using CLI');
    } else {
      logger.warn({ cli }, '[claude-cli] --version probe failed; starting the worker anyway');
    }
  } catch (err) {
    logger.warn({ cli, err: String(err) }, '[claude-cli] --version probe failed; starting the worker anyway');
  }
}

export type ClaudeAgentSdk = typeof import('@anthropic-ai/claude-agent-sdk');
export type SdkImporter = () => Promise<ClaudeAgentSdk>;

const SDK_NOT_AVAILABLE_MESSAGE = 'claude-agent-sdk is not available in this build; claude worker cannot start';

/**
 * Runtime import of the SDK. It ships WITH the app now — inlined into the
 * desktop bundle (out/main/chunks/) and declared as a dependency of the CLI
 * npm package — so a failure here signals a broken build/install rather than
 * an expected packaging shape; either way it is reported as our own message
 * instead of a module-load crash.
 * `importer` is injectable so the failure path is testable without module-cache games.
 */
export async function loadClaudeAgentSdk(importer: SdkImporter = () => import('@anthropic-ai/claude-agent-sdk')): Promise<ClaudeAgentSdk> {
  try {
    return await importer();
  } catch (err) {
    throw new Error(SDK_NOT_AVAILABLE_MESSAGE, { cause: err });
  }
}
