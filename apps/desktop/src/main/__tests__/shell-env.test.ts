import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';

/**
 * Shell PATH resolution (launchd GUI PATH fix): the PATH is taken from
 * between the markers only, every failure path (timeout, non-zero exit,
 * missing marker, spawn error) falls back to the static list, and the probe
 * runs once per process.
 */

const spawnState = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock('node:child_process', () => ({ spawn: spawnState.spawn }));

type ShellEnv = typeof import('../shell-env');

/** Fresh module instance so the process-level cache does not leak between tests. */
async function load(): Promise<ShellEnv> {
  vi.resetModules();
  return import('../shell-env');
}

interface FakeChild extends EventEmitter {
  stdout: PassThrough;
  stderr: PassThrough;
  kill: ReturnType<typeof vi.fn>;
}

function fakeChild(): FakeChild {
  const child = new EventEmitter() as FakeChild;
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.kill = vi.fn(() => true);
  return child;
}

function useChild(child: FakeChild, expectedArgs?: string[]): void {
  spawnState.spawn.mockReset();
  spawnState.spawn.mockImplementation((cmd: string, args: string[]) => {
    if (expectedArgs) expect([cmd, ...args]).toEqual(expectedArgs);
    return child;
  });
}

const FALLBACK = ['/fallback/homebrew/bin', '/fallback/.local/bin'];
const PREVIOUS = '/usr/bin:/bin';

describe('shell-env (login-shell PATH probe)', () => {
  let previousPath: string | undefined;
  let previousPlatform: string;

  beforeEach(() => {
    previousPath = process.env.PATH;
    previousPlatform = process.platform;
    process.env.PATH = PREVIOUS;
    // The probe only runs on darwin; every other platform keeps the env as is
    // (the last test covers that). Say we are on macOS whatever the host is, so
    // the probe paths are exercised everywhere — CI runs this suite on Linux,
    // where the real `process.platform` would short-circuit all of them.
    Object.defineProperty(process, 'platform', { value: 'darwin' });
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    if (previousPath === undefined) delete process.env.PATH;
    else process.env.PATH = previousPath;
    Object.defineProperty(process, 'platform', { value: previousPlatform });
  });

  it('extracts PATH between the markers and ignores rc-file noise', async () => {
    const { extractShellPath } = await load();
    const output = [
      'neofetch banner from .zshrc',
      '__WAYANG_PATH_START__/opt/homebrew/bin:/usr/bin:/bin__WAYANG_PATH_END__',
      'bye',
    ].join('\n');
    expect(extractShellPath(output)).toBe('/opt/homebrew/bin:/usr/bin:/bin');
    expect(extractShellPath('no markers here')).toBeNull();
    expect(extractShellPath('__WAYANG_PATH_START____WAYANG_PATH_END__')).toBeNull();
  });

  it('runs the login shell with -ilc and installs the shell PATH ahead of the current one', async () => {
    const child = fakeChild();
    useChild(child, ['/fake/shell', '-ilc', 'printf "__WAYANG_PATH_START__%s__WAYANG_PATH_END__" "$PATH"']);
    const { resolveShellPath } = await load();

    const pending = resolveShellPath({ shell: '/fake/shell', fallbackDirs: FALLBACK });
    child.stdout.write('banner\n__WAYANG_PATH_START__/opt/homebrew/bin:/usr/bin:/bin:/custom__WAYANG_PATH_END__\n');
    child.emit('close', 0);
    const outcome = await pending;

    expect(outcome).toMatchObject({ source: 'shell', dirCount: 4 });
    expect(outcome.path).toBe('/opt/homebrew/bin:/usr/bin:/bin:/custom');
    expect(spawnState.spawn.mock.calls[0][2]).toMatchObject({ stdio: ['ignore', 'pipe', 'pipe'] });
  });

  it('falls back to the static list when the marker is missing', async () => {
    const child = fakeChild();
    useChild(child);
    const { resolveShellPath } = await load();

    const pending = resolveShellPath({ shell: '/fake/shell', fallbackDirs: FALLBACK });
    child.stdout.write('PATH=/something/else\n');
    child.emit('close', 0);
    const outcome = await pending;

    expect(outcome).toMatchObject({ source: 'fallback', path: `${FALLBACK.join(':')}:${PREVIOUS}` });
  });

  it('falls back on a non-zero shell exit', async () => {
    const child = fakeChild();
    useChild(child);
    const { resolveShellPath } = await load();

    const pending = resolveShellPath({ shell: '/fake/shell', fallbackDirs: FALLBACK });
    child.stdout.write('__WAYANG_PATH_START__/from/shell__WAYANG_PATH_END__');
    child.emit('close', 1);
    const outcome = await pending;

    expect(outcome.source).toBe('fallback');
    expect(outcome.path).toBe(`${FALLBACK.join(':')}:${PREVIOUS}`);
  });

  it('falls back on a spawn error', async () => {
    useChild(fakeChild());
    const { resolveShellPath } = await load();

    const pending = resolveShellPath({ shell: '/fake/shell', fallbackDirs: FALLBACK });
    (spawnState.spawn.mock.results[0].value as FakeChild).emit('error', new Error('ENOENT'));
    const outcome = await pending;

    expect(outcome).toMatchObject({ source: 'fallback', durationMs: 0 });
  });

  it('falls back when spawn() throws synchronously', async () => {
    spawnState.spawn.mockReset();
    spawnState.spawn.mockImplementation(() => {
      throw new TypeError('spawn EINVAL');
    });
    const { resolveShellPath } = await load();

    const outcome = await resolveShellPath({ shell: '/fake/shell', fallbackDirs: FALLBACK });

    expect(outcome).toMatchObject({ source: 'fallback', path: `${FALLBACK.join(':')}:${PREVIOUS}` });
  });

  it('kills the shell at the timeout and falls back without waiting for it', async () => {
    const child = fakeChild();
    useChild(child);
    const { resolveShellPath, SHELL_PATH_TIMEOUT_MS } = await load();

    const pending = resolveShellPath({ shell: '/fake/shell', fallbackDirs: FALLBACK });
    await vi.advanceTimersByTimeAsync(SHELL_PATH_TIMEOUT_MS - 1);
    // Not settled yet: the fake timers-driven microtasks ran, the probe is still pending.
    let settled = false;
    void pending.then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);
    expect(child.kill).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    const outcome = await pending;
    expect(child.kill).toHaveBeenCalledWith('SIGTERM');
    expect(outcome).toMatchObject({ source: 'fallback', durationMs: SHELL_PATH_TIMEOUT_MS });
    expect(outcome.path).toBe(`${FALLBACK.join(':')}:${PREVIOUS}`);

    // A late close from the killed shell must not change the settled outcome.
    child.stdout.write('__WAYANG_PATH_START__/late__WAYANG_PATH_END__');
    child.emit('close', 0);
    expect((await pending).path).toBe(outcome.path);
  });

  it('resolves once per process and shares the result', async () => {
    const child = fakeChild();
    useChild(child);
    const { resolveShellPath } = await load();

    const first = resolveShellPath({ shell: '/fake/shell', fallbackDirs: FALLBACK });
    const second = resolveShellPath({ shell: '/other/shell', fallbackDirs: ['/other'] });
    expect(second).toBe(first);
    child.stdout.write('__WAYANG_PATH_START__/once/bin__WAYANG_PATH_END__');
    child.emit('close', 0);

    const outcome = await first;
    expect(spawnState.spawn).toHaveBeenCalledTimes(1);
    expect(outcome.path).toBe(`/once/bin:${PREVIOUS}`);
  });

  it('keeps the current env untouched off macOS', async () => {
    Object.defineProperty(process, 'platform', { value: 'linux' });
    useChild(fakeChild());
    const { resolveShellPath } = await load();

    const outcome = await resolveShellPath({ shell: '/fake/shell', fallbackDirs: FALLBACK });

    expect(spawnState.spawn).not.toHaveBeenCalled();
    expect(outcome).toEqual({ path: PREVIOUS, source: 'fallback', durationMs: 0, dirCount: 2 });
  });
});
