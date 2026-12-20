import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TaskDetail, WorkerConfig } from '@wayang-ai/protocol';
import { SkillRegistry } from '@/services/skills/registry';
import { createMockCtx, createMockLogger, workerPersistence } from '@/__tests__/helpers';

/**
 * Claude Code CLI resolution (worker-cli) and its wiring in worker-run:
 * `cliPath` as absolute path / bare command name / unset, the not-found
 * error text, the --version probe, and the runtime (lazy) SDK import.
 */

const WORKER_CLI = '@/services/agents/claude-code-worker/worker-cli';
type WorkerCli = typeof import('@/services/agents/claude-code-worker/worker-cli');

// Hoisted so the vi.mock factories below can reference them.
const sdkState = vi.hoisted(() => ({ query: vi.fn(), mcp: vi.fn(() => ({ type: 'instance' })) }));
vi.mock('@anthropic-ai/claude-agent-sdk', () => ({
  query: sdkState.query,
  createSdkMcpServer: sdkState.mcp,
}));

// The real resolver, as a spy (so one test can make it throw); the probe is
// stubbed — it is exercised against a mocked execFile below. (vi.mock is
// hoisted, so the path must be a literal here.)
vi.mock('@/services/agents/claude-code-worker/worker-cli', async (importOriginal) => {
  const actual = await importOriginal<WorkerCli>();
  return {
    ...actual,
    resolveClaudeCli: vi.fn(actual.resolveClaudeCli),
    probeCliVersion: vi.fn(async () => undefined),
  };
});

vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  execFile: vi.fn(),
}));

import { ClaudeCodeWorker } from '@/services/agents/claude-code-worker';
import { CLI_NOT_FOUND_MESSAGE, VERSION_PROBE_TIMEOUT_MS, probeCliVersion, resolveClaudeCli } from '@/services/agents/claude-code-worker/worker-cli';
import { execFile } from 'node:child_process';

const mockResolveCli = vi.mocked(resolveClaudeCli);
import type { ResolvedModel } from '@/services/config/model-resolution';
const mockProbe = vi.mocked(probeCliVersion);
import type { SystemContext } from '@/infra/system-context';
const mockExecFile = vi.mocked(execFile);

/** A directory holding an executable named `name` (mode 755). */
function dirWithExecutable(name: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'wayang-cli-'));
  writeFileSync(join(dir, name), '#!/bin/sh\necho 1.0.0\n', { mode: 0o755 });
  chmodSync(join(dir, name), 0o755);
  return dir;
}

/** Build a claude-code worker the way the engine does: its persistence group comes from its own ctx. */
function makeClaudeWorker(
  config: WorkerConfig,
  sessionDir: string,
  workspaceDir: string,
  ctx: SystemContext,
  registry: SkillRegistry,
  model?: ResolvedModel,
): ClaudeCodeWorker {
  return new ClaudeCodeWorker(config, sessionDir, workspaceDir, ctx, registry, workerPersistence(ctx), model);
}

describe('resolveClaudeCli (workers.<id>.cliPath)', () => {
  let dirs: string[] = [];

  afterEach(() => {
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
    dirs = [];
  });

  /** Create a temp dir with a `claude` entry; kind picks its shape. */
  function cliDir(kind: 'exe' | 'noexec' | 'dir' | 'none' = 'exe'): string {
    const dir = mkdtempSync(join(tmpdir(), 'wayang-cli-'));
    dirs.push(dir);
    if (kind === 'exe') {
      writeFileSync(join(dir, 'claude'), '#!/bin/sh\necho 1.0.0\n', { mode: 0o755 });
      chmodSync(join(dir, 'claude'), 0o755);
    } else if (kind === 'noexec') {
      writeFileSync(join(dir, 'claude'), 'not executable\n', { mode: 0o644 });
    } else if (kind === 'dir') {
      mkdirSync(join(dir, 'claude'));
    }
    return dir;
  }

  it('unset or blank cliPath resolves the bare command "claude" from PATH (realpath, first hit wins)', () => {
    const first = cliDir('exe');
    const second = cliDir('exe');
    const env = { PATH: [first, second].join(':') };
    const expected = join(realpathSync(first), 'claude');

    expect(resolveClaudeCli(undefined, { env, extraDirs: [] })).toBe(expected);
    expect(resolveClaudeCli('', { env, extraDirs: [] })).toBe(expected);
    expect(resolveClaudeCli('   ', { env, extraDirs: [] })).toBe(expected);
  });

  it('skips PATH entries that are not executable regular files (directories, non-exec, empty segments)', () => {
    const noexec = cliDir('noexec');
    const dir = cliDir('dir');
    const exe = cliDir('exe');
    const env = { PATH: `:${noexec}::${dir}:${exe}` };

    expect(resolveClaudeCli(undefined, { env, extraDirs: [] })).toBe(join(realpathSync(exe), 'claude'));
  });

  it('a cliPath without "/" is treated as a command name', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wayang-cli-'));
    dirs.push(dir);
    writeFileSync(join(dir, 'my-claude'), '#!/bin/sh\n', { mode: 0o755 });
    chmodSync(join(dir, 'my-claude'), 0o755);

    expect(resolveClaudeCli('my-claude', { env: { PATH: dir }, extraDirs: [] })).toBe(join(realpathSync(dir), 'my-claude'));
  });

  it('falls back to the common install dirs when PATH has no hit', () => {
    const empty = cliDir('none');
    const common = cliDir('exe');

    expect(resolveClaudeCli(undefined, { env: { PATH: empty }, extraDirs: [common] })).toBe(join(realpathSync(common), 'claude'));
  });

  it('throws the explicit install hint when nothing is found (never an SDK ENOENT)', () => {
    const empty = cliDir('none');

    expect(() => resolveClaudeCli(undefined, { env: { PATH: empty }, extraDirs: [] })).toThrow(CLI_NOT_FOUND_MESSAGE);
    expect(() => resolveClaudeCli('claude', { env: {}, extraDirs: [] })).toThrow(/claude\.com\/claude-code/);
  });

  it('a cliPath containing "/" is passed through unchanged', () => {
    const env = { PATH: cliDir('exe') };
    expect(resolveClaudeCli('/usr/local/bin/claude', { env, extraDirs: [] })).toBe('/usr/local/bin/claude');
    expect(resolveClaudeCli(' ./vendor/cli.js ', { env, extraDirs: [] })).toBe('./vendor/cli.js');
    // Even when the path does not exist: absolute-path semantics are the user's.
    expect(() => resolveClaudeCli('/nope/claude', { env: { PATH: '' }, extraDirs: [] })).not.toThrow();
  });
});

describe('probeCliVersion (<cli> --version diagnostics)', () => {
  const actualWorkerCli = async (): Promise<WorkerCli> => vi.importActual(WORKER_CLI);

  /** Make every execFile call answer through its callback with `err` / `stdout`. */
  function execFileAnswers(err: NodeJS.ErrnoException | null, stdout = ''): void {
    mockExecFile.mockImplementation(((_cli: unknown, _args: unknown, _opts: unknown, cb: (e: NodeJS.ErrnoException | null, out: string, stderr: string) => void) => {
      cb(err, stdout, '');
      return undefined as never;
    }) as unknown as typeof execFile);
  }

  beforeEach(() => {
    mockExecFile.mockReset();
  });

  it('logs the CLI path with its version on success', async () => {
    execFileAnswers(null, '2.1.3 (Claude Code)\n');
    const logger = createMockLogger();
    const { probeCliVersion: actual } = await actualWorkerCli();

    await actual('/resolved/claude', logger);

    expect(mockExecFile).toHaveBeenCalledWith('/resolved/claude', ['--version'], expect.objectContaining({ timeout: VERSION_PROBE_TIMEOUT_MS }), expect.any(Function));
    expect(logger.info).toHaveBeenCalledWith({ cli: '/resolved/claude', version: '2.1.3 (Claude Code)' }, expect.stringContaining('using CLI'));
  });

  it('a failing or hanging probe only logs a warning and never throws', async () => {
    execFileAnswers(Object.assign(new Error('Command was killed with SIGTERM'), { killed: true, signal: 'SIGTERM' }));
    const logger = createMockLogger();
    const { probeCliVersion: actual } = await actualWorkerCli();

    await expect(actual('/resolved/claude', logger)).resolves.toBeUndefined();

    expect(logger.info).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith({ cli: '/resolved/claude' }, expect.stringContaining('probe failed'));
  });

  it('a synchronous spawn failure is caught too', async () => {
    mockExecFile.mockImplementation((() => {
      throw new Error('spawn EINVAL');
    }) as unknown as typeof execFile);
    const logger = createMockLogger();
    const { probeCliVersion: actual } = await actualWorkerCli();

    await expect(actual('/resolved/claude', logger)).resolves.toBeUndefined();
    expect(logger.warn).toHaveBeenCalledWith({ cli: '/resolved/claude', err: 'Error: spawn EINVAL' }, expect.any(String));
  });
});

describe('worker-run wiring: resolved CLI reaches the SDK', () => {
  let tempDir: string;
  let previousPath: string | undefined;
  const skills = new SkillRegistry([]);
  const baseConfig: WorkerConfig = { type: 'claude-code', description: 'Test worker' };

  const makeTask = (): TaskDetail & { workerId: string } => ({
    id: 't-cli',
    title: 'Test',
    description: 'Write a hello world function',
    priority: 'normal',
    status: 'pending',
    createdAt: Date.now(),
    workerId: 'cw-cli-test',
  });

  function createWorker(cfg: WorkerConfig) {
    return makeClaudeWorker(cfg, tempDir, tempDir, createMockCtx({ sessionDir: tempDir, workspaceDir: tempDir } as any), skills);
  }

  function success() {
    return (async function* () {
      yield { type: 'result', subtype: 'success', result: 'done', usage: {}, total_cost_usd: 0, num_turns: 1, duration_ms: 1, errors: [] };
    })() as never;
  }

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'wayang-ccw-cli-'));
    previousPath = process.env.PATH;
    sdkState.query.mockReset();
    mockResolveCli.mockClear();
    mockProbe.mockClear();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    process.env.PATH = previousPath;
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('absolute cliPath is handed to the SDK as pathToClaudeCodeExecutable, probed once', async () => {
    sdkState.query.mockReturnValue(success());
    const result = await createWorker({ ...baseConfig, cliPath: '/opt/homebrew/bin/claude' }).run(makeTask(), {});

    expect(result.status).toBe('completed');
    expect(sdkState.query.mock.calls[0][0].options.pathToClaudeCodeExecutable).toBe('/opt/homebrew/bin/claude');
    expect(mockProbe).toHaveBeenCalledWith('/opt/homebrew/bin/claude', expect.anything());
  });

  it('unset cliPath resolves "claude" from the worker process PATH', async () => {
    const bin = dirWithExecutable('claude');
    try {
      process.env.PATH = `/usr/bin:${bin}`;
      sdkState.query.mockReturnValue(success());
      await createWorker(baseConfig).run(makeTask(), {});

      expect(sdkState.query.mock.calls[0][0].options.pathToClaudeCodeExecutable).toBe(join(realpathSync(bin), 'claude'));
    } finally {
      rmSync(bin, { recursive: true, force: true });
    }
  });

  it('CLI not found fails the run with the explicit message and never calls query', async () => {
    mockResolveCli.mockImplementationOnce(() => {
      throw new Error(CLI_NOT_FOUND_MESSAGE);
    });
    const result = await createWorker(baseConfig).run(makeTask(), {});

    expect(result.status).toBe('failed');
    expect(result.error).toBe(CLI_NOT_FOUND_MESSAGE);
    expect(sdkState.query).not.toHaveBeenCalled();
    expect(mockProbe).not.toHaveBeenCalled();
  });
});

describe('loadClaudeAgentSdk (runtime import)', () => {
  it('resolves the SDK module when it is installed (default importer)', async () => {
    const { loadClaudeAgentSdk } = await vi.importActual<WorkerCli>(WORKER_CLI);
    const sdk = await loadClaudeAgentSdk();

    expect(sdk.query).toBe(sdkState.query);
  });

  it('a failing import becomes our own message (packaged app without the SDK)', async () => {
    const { loadClaudeAgentSdk } = await vi.importActual<WorkerCli>(WORKER_CLI);
    const missing = async (): Promise<never> => {
      throw new Error("Cannot find module '@anthropic-ai/claude-agent-sdk'");
    };

    await expect(loadClaudeAgentSdk(missing)).rejects.toThrow('claude-agent-sdk is not available in this build; claude worker cannot start');
  });
});
