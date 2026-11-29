import { afterAll, beforeEach, describe, it, expect, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Single-instance gate tests (§2.10/§5, 4.4 域四): the bootstrap's first
 * Electron call is `requestSingleInstanceLock` — the second instance quits
 * before any Application (window, server) boots; the lock holder runs the
 * full bootstrap. The dev / debug userData override is the one thing ahead
 * of it: the lock lives in userData.
 */

const gate = vi.hoisted(() => ({
  lock: true,
  /** Electron calls in the order the process made them. */
  calls: [] as string[],
  quit: vi.fn(),
  setPath: vi.fn(),
  constructed: 0,
  runCalls: 0,
}));

vi.mock('electron', () => ({
  app: {
    requestSingleInstanceLock: () => {
      gate.calls.push('requestSingleInstanceLock');
      return gate.lock;
    },
    quit: (...args: unknown[]) => {
      gate.calls.push('quit');
      gate.quit(...args);
    },
    setPath: (...args: unknown[]) => {
      gate.calls.push('setPath');
      gate.setPath(...args);
    },
  },
}));

vi.mock('../application', () => ({
  Application: class {
    constructor() {
      gate.constructed += 1;
    }
    run(): void {
      gate.runCalls += 1;
    }
  },
}));

const savedUserData = process.env.WAYANG_DESKTOP_USER_DATA;

describe('single-instance gate (index.ts bootstrap, §2.10)', () => {
  beforeEach(() => {
    vi.resetModules();
    delete process.env.WAYANG_DESKTOP_USER_DATA;
    gate.lock = true;
    gate.calls.length = 0;
    gate.quit.mockClear();
    gate.setPath.mockClear();
    gate.constructed = 0;
    gate.runCalls = 0;
  });

  afterAll(() => {
    // Put the caller's env back.
    if (savedUserData === undefined) delete process.env.WAYANG_DESKTOP_USER_DATA;
    else process.env.WAYANG_DESKTOP_USER_DATA = savedUserData;
  });

  it('requests the lock as the first Electron call of the process', async () => {
    await import('../index');
    expect(gate.calls).toEqual(['requestSingleInstanceLock']);
  });

  it('quits a second instance before any Application boots', async () => {
    gate.lock = false;
    await import('../index');
    expect(gate.calls).toEqual(['requestSingleInstanceLock', 'quit']);
    expect(gate.constructed).toBe(0);
    expect(gate.runCalls).toBe(0);
  });

  it('runs the Application when the lock is held', async () => {
    await import('../index');
    expect(gate.quit).not.toHaveBeenCalled();
    expect(gate.constructed).toBe(1);
    expect(gate.runCalls).toBe(1);
  });

  it('redirects userData before taking the lock — the lock lives in userData', async () => {
    const base = mkdtempSync(join(tmpdir(), 'wayang-single-instance-'));
    try {
      process.env.WAYANG_DESKTOP_USER_DATA = join(base, 'user-data');
      await import('../index');
      expect(gate.setPath).toHaveBeenCalledWith('userData', join(base, 'user-data'));
      expect(gate.calls.slice(0, 2)).toEqual(['setPath', 'requestSingleInstanceLock']);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});
