/**
 * Shell PATH resolution (launchd GUI PATH fix).
 *
 * A Finder-launched macOS app inherits launchd's minimal PATH
 * (`/usr/bin:/bin:/usr/sbin:/sbin`). Instead of guessing directories, ask the
 * user's login shell once for its PATH — the same value a terminal gets — and
 * install that. Every failure path (timeout, non-zero exit, missing marker,
 * spawn error, non-darwin) falls back to the static brew/local list.
 */

import { spawn, type ChildProcessByStdio } from 'node:child_process';
import type { Readable } from 'node:stream';
import { delimiter } from 'node:path';

/** Total budget for the shell probe; on expiry the child is killed and the fallback is used. */
export const SHELL_PATH_TIMEOUT_MS = 2500;

const PATH_START = '__WAYANG_PATH_START__';
const PATH_END = '__WAYANG_PATH_END__';
/** Printed with printf so rc-file noise on stdout can be told apart from PATH. */
const PRINT_PATH_COMMAND = `printf "${PATH_START}%s${PATH_END}" "$PATH"`;
const MARKER_RE = new RegExp(`${PATH_START}(.*?)${PATH_END}`, 's');

export type ShellPathSource = 'shell' | 'fallback';

/** Outcome of the probe — a type alias so it can be passed to the logger as a plain record. */
export type ShellPathOutcome = {
  /** The PATH to install: resolved dirs first, then whatever the process already had. */
  path: string;
  /** `shell`: PATH came from the login shell; `fallback`: the static list (or, off-macOS, the current env untouched). */
  source: ShellPathSource;
  durationMs: number;
  /** Number of directories in `path`. */
  dirCount: number;
};

export interface ResolveShellPathOptions {
  /** Static directories prepended when the shell probe fails (platform-config's `guiPathPrefixes`). */
  fallbackDirs: string[];
  /** Shell to probe; defaults to the user's login shell. */
  shell?: string;
}

/** Pull the PATH between the markers; anything else the rc files printed is ignored. */
export function extractShellPath(output: string): string | null {
  const value = MARKER_RE.exec(output)?.[1]?.trim();
  return value ? value : null;
}

/** spawn() itself can throw (bad shell path); treat that like any other probe failure. */
function spawnShellProbe(shell: string): ChildProcessByStdio<null, Readable, Readable> | null {
  try {
    // `-i -l`: rc files (.zprofile/.zshrc, .bash_profile/...) run the way they
    // do in a real terminal. stdin is /dev/null so an rc that reads input sees
    // EOF instead of hanging; stderr is drained so a chatty rc cannot block on
    // a full pipe.
    return spawn(shell, ['-ilc', PRINT_PATH_COMMAND], { stdio: ['ignore', 'pipe', 'pipe'] });
  } catch {
    return null;
  }
}

/**
 * Run the login shell interactively and return its PATH, or null on any
 * failure: spawn error, non-zero exit, no marker, or timeout (child killed).
 */
function readPathFromShell(shell: string): Promise<string | null> {
  return new Promise((resolve) => {
    const child = spawnShellProbe(shell);
    if (!child) {
      resolve(null);
      return;
    }
    let stdout = '';
    let settled = false;
    // Only ever called asynchronously (events / timer), so `timer` is initialized by then.
    const finish = (value: string | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => {
      // Settle now: the fallback must not wait for a shell that ignores SIGTERM.
      child.kill('SIGTERM');
      finish(null);
    }, SHELL_PATH_TIMEOUT_MS);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.resume();
    child.on('error', () => finish(null));
    // `close` (not `exit`): stdio has been flushed, so stdout is complete.
    child.on('close', (code) => finish(code === 0 ? extractShellPath(stdout) : null));
  });
}

function mergePath(prefixDirs: string[], current: string | undefined): { path: string; dirCount: number } {
  const dirs = [...new Set([...prefixDirs, ...(current?.split(delimiter) ?? [])].filter(Boolean))];
  return { path: dirs.join(delimiter), dirCount: dirs.length };
}

async function computeShellPath(options: ResolveShellPathOptions): Promise<ShellPathOutcome> {
  const current = process.env.PATH;
  if (process.platform !== 'darwin') {
    // desktop only ships a mac build today; other platforms keep their env as is.
    return { path: current ?? '', source: 'fallback', durationMs: 0, dirCount: mergePath([], current).dirCount };
  }
  const { fallbackDirs } = options;
  const shell = options.shell ?? process.env.SHELL ?? '/bin/zsh';

  const started = Date.now();
  const fromShell = await readPathFromShell(shell);
  const merged = mergePath(fromShell === null ? fallbackDirs : fromShell.split(delimiter), current);
  return { ...merged, source: fromShell === null ? 'fallback' : 'shell', durationMs: Date.now() - started };
}

let cached: Promise<ShellPathOutcome> | null = null;

/** Resolve the PATH once per process (later calls share the first result, first call's options win). Never rejects. */
export function resolveShellPath(options: ResolveShellPathOptions): Promise<ShellPathOutcome> {
  cached ??= computeShellPath(options);
  return cached;
}
