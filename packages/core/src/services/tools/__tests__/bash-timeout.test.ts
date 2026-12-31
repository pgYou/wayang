import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { afterEach, expect, it, vi } from 'vitest';
import { bashTool } from '../bash';
import { KILL_GRACE_MS } from '../run-process';

const spawn = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', () => ({ spawn }));

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it.each(['timeout', 'abort'])('bounds the wait for inherited pipes on %s', async (reason) => {
  vi.useFakeTimers();
  const kill = vi.spyOn(process, 'kill').mockReturnValue(true);
  const child = Object.assign(new EventEmitter(), {
    pid: 123,
    stdout: new PassThrough(),
    stderr: new PassThrough(),
  });
  spawn.mockReturnValueOnce(child);
  const controller = new AbortController();
  const result = bashTool({ timeoutMs: 100 }).execute({ command: 'test' }, { abortSignal: controller.signal });
  child.stdout.write('started');
  child.stderr.write('warning');
  // The shell has exited, but a detached descendant keeps both pipes open.
  child.emit('exit', 0, null);
  if (reason === 'abort') controller.abort();
  else await vi.advanceTimersByTimeAsync(100);
  expect(kill).toHaveBeenCalledWith(-123, 'SIGTERM');
  await vi.advanceTimersByTimeAsync(KILL_GRACE_MS);
  expect(kill).toHaveBeenCalledWith(-123, 'SIGKILL');
  expect(child.stdout.destroyed).toBe(true);
  expect(child.stderr.destroyed).toBe(true);
  expect(await result).toContain(reason === 'abort' ? 'Command aborted' : 'Command timed out');
  expect(await result).toContain('started\nwarning');
});
