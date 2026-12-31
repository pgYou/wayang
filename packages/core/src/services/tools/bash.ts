import { z } from 'zod';
import { spawn, type ChildProcess } from 'node:child_process';
import { defineTool, safeExecute } from './common';
import { CappedBuffer, KILL_GRACE_MS } from './run-process';

/**
 * Foreground timeout. The 30s bash used to have was a ceiling its synchronous
 * implementation needed — the server could do nothing else for as long as the
 * command ran — not a product limit. Asynchronous, it lines up with
 * run_process.
 */
export const BASH_TIMEOUT_MS = 120_000;
/** Cap on stdout and on stderr, each. Past it the stream is cut and marked; the command itself runs on. */
const MAX_OUTPUT_CHARS = 1_000_000;

export interface BashToolDeps {
  cwd?: string;
  /** Foreground timeout; defaults to BASH_TIMEOUT_MS. */
  timeoutMs?: number;
  /** Per-stream output cap; defaults to MAX_OUTPUT_CHARS. */
  maxOutputChars?: number;
}

type Outcome =
  | { kind: 'exit'; code: number | null; signal: string | null; timedOut: boolean; aborted: boolean }
  | { kind: 'spawn-error'; message: string };

interface RunOptions {
  cwd?: string;
  timeoutMs: number;
  maxOutputChars: number;
  abortSignal?: AbortSignal;
}

const failure = (code: number | null, detail: string): string => `Exit code ${code}\n${detail}`;

/**
 * Run one shell command and wait for it — without holding the event loop.
 *
 * bash used to call execSync, which froze the whole server for as long as the
 * command took; with parallel workers the commands ran one after another, so
 * 8 workers each running a 3s command stalled the server for 18s (issue #121).
 * Here the command runs in a child process and this function just awaits it:
 * meanwhile the server answers RPCs, streams other agents' output and runs the
 * other workers' commands.
 *
 * The command leads its own process group, so a timeout or an abort kills the
 * whole tree — pipelines, backgrounded children — with one signal.
 */
async function runShell(command: string, options: RunOptions): Promise<string> {
  const stdout = new CappedBuffer(options.maxOutputChars);
  const stderr = new CappedBuffer(options.maxOutputChars);
  /** Whatever the command managed to print before it was stopped. */
  const partial = (): string => [stdout.result(), stderr.result()].filter(Boolean).join('\n');
  const withPartial = (status: string): string => {
    const seen = partial();
    return seen ? `${status}\n${seen}` : status;
  };

  if (options.abortSignal?.aborted) {
    return 'Exit code null\nCommand aborted: the task was cancelled';
  }

  let child: ChildProcess;
  try {
    child = spawn(command, { cwd: options.cwd, shell: true, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (err) {
    return failure(1, (err as Error).message);
  }
  child.stdout?.setEncoding('utf-8');
  child.stderr?.setEncoding('utf-8');
  child.stdout?.on('data', (chunk: string) => stdout.push(chunk));
  child.stderr?.on('data', (chunk: string) => stderr.push(chunk));

  const outcome = await new Promise<Outcome>((settle) => {
    let settled = false;
    let timedOut = false;
    let aborted = false;
    let sigkillTimer: NodeJS.Timeout | undefined;
    // A negative pid is the process group; fall back to the shell itself if it
    // is not a group leader (non-POSIX) or already gone.
    const signalTree = (signal: NodeJS.Signals): void => {
      if (child.pid === undefined) return;
      try {
        process.kill(-child.pid, signal);
      } catch {
        child.kill(signal);
      }
    };
    const stop = (why: 'timeout' | 'abort'): void => {
      if (timedOut || aborted) return;
      if (why === 'timeout') timedOut = true;
      else aborted = true;
      signalTree('SIGTERM');
      sigkillTimer = setTimeout(() => {
        signalTree('SIGKILL');
        // A descendant outside the process group can keep the pipes open
        // indefinitely. Stop draining at the grace deadline even without 'close'.
        child.stdout?.destroy();
        child.stderr?.destroy();
        finish({ kind: 'exit', code: null, signal: null, timedOut, aborted });
      }, KILL_GRACE_MS);
      sigkillTimer.unref();
    };
    const onAbort = (): void => stop('abort');
    const killTimer = setTimeout(() => stop('timeout'), options.timeoutMs);
    options.abortSignal?.addEventListener('abort', onAbort, { once: true });
    const finish = (result: Outcome): void => {
      if (settled) return;
      settled = true;
      clearTimeout(killTimer);
      if (sigkillTimer !== undefined) clearTimeout(sigkillTimer);
      options.abortSignal?.removeEventListener('abort', onAbort);
      settle(result);
    };

    child.on('error', (err) => finish({ kind: 'spawn-error', message: err.message }));
    // 'close', not 'exit': it fires once the pipes are drained, so all the output is in.
    child.on('close', (code, signal) => finish({ kind: 'exit', code, signal, timedOut, aborted }));
  });

  if (outcome.kind === 'spawn-error') return failure(1, outcome.message);
  if (outcome.aborted) return withPartial('Exit code null\nCommand aborted: the task was cancelled');
  if (outcome.timedOut) {
    return withPartial(
      `Exit code null\nCommand timed out after ${options.timeoutMs}ms (SIGTERM, SIGKILL after ${KILL_GRACE_MS}ms grace)`,
    );
  }
  if (outcome.code === 0) return stdout.result() || '(no output)';
  if (outcome.code !== null) return failure(outcome.code, stderr.result() || `Command failed: ${command}`);
  return failure(1, `Command failed: ${command} (killed by ${outcome.signal ?? 'a signal'})`);
}

export function bashTool(deps: BashToolDeps = {}) {
  const options = {
    cwd: deps.cwd,
    timeoutMs: deps.timeoutMs ?? BASH_TIMEOUT_MS,
    maxOutputChars: deps.maxOutputChars ?? MAX_OUTPUT_CHARS,
  };
  return defineTool({
    description: 'Execute a shell command and return its output',
    parameters: z.object({
      command: z.string().describe('Shell command to execute'),
    }),
    execute: safeExecute('bash', async ({ command }, callOptions) =>
      runShell(command, { ...options, abortSignal: callOptions?.abortSignal as AbortSignal | undefined }),
    ),
  });
}
