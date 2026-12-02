import { describe, it, expect, vi, beforeEach } from 'vitest';
import { existsSync } from 'node:fs';

/**
 * Dev Dock icon (§2.10): running from source means running node_modules'
 * Electron.app, so the mark has to be handed to the Dock at runtime — dev
 * only, macOS only, and a failed set must stay non-fatal.
 */

const electronState = vi.hoisted(() => ({
  isPackaged: false,
  dock: undefined as { setIcon: ReturnType<typeof vi.fn> } | undefined,
  createFromPath: vi.fn((path: string) => ({ path })),
}));

vi.mock('electron', () => ({
  app: {
    get isPackaged() {
      return electronState.isPackaged;
    },
    get dock() {
      return electronState.dock;
    },
  },
  nativeImage: { createFromPath: electronState.createFromPath },
}));

import { installDevDockIcon } from '../app-icon';

const realPlatform = process.platform;

/** `process.platform` is a plain data property on the process object. */
function stubPlatform(platform: string): () => void {
  Object.defineProperty(process, 'platform', { value: platform, configurable: true });
  return () => Object.defineProperty(process, 'platform', { value: realPlatform, configurable: true });
}

/** Let the Dock call's promise chain settle. */
async function flush(): Promise<void> {
  for (let i = 0; i < 5; i++) await Promise.resolve();
}

describe('installDevDockIcon (§2.10 dev Dock icon)', () => {
  beforeEach(() => {
    electronState.isPackaged = false;
    electronState.dock = { setIcon: vi.fn().mockResolvedValue(undefined) };
    electronState.createFromPath.mockClear();
  });

  it('hands the committed mark png to the Dock when running from source on macOS', () => {
    const restore = stubPlatform('darwin');
    try {
      installDevDockIcon(vi.fn());
    } finally {
      restore();
    }

    const dock = electronState.dock as { setIcon: ReturnType<typeof vi.fn> };
    expect(dock.setIcon).toHaveBeenCalledTimes(1);
    expect(electronState.createFromPath).toHaveBeenCalledTimes(1);
    const iconPath = electronState.createFromPath.mock.calls[0][0] as string;
    // The dev variant (mark + DEV ribbon) from the repo's assets/logo — the art the packaged icns is generated from, plus the ribbon.
    expect(iconPath).toMatch(/assets\/logo\/wayang-app-icon-dev-1024\.png$/);
    expect(existsSync(iconPath)).toBe(true);
    expect(dock.setIcon).toHaveBeenCalledWith({ path: iconPath });
  });

  it('leaves the packaged app alone — its icon comes from the bundle', () => {
    electronState.isPackaged = true;
    const restore = stubPlatform('darwin');
    try {
      installDevDockIcon(vi.fn());
    } finally {
      restore();
    }
    expect(electronState.dock?.setIcon).not.toHaveBeenCalled();
    expect(electronState.createFromPath).not.toHaveBeenCalled();
  });

  it('is a no-op off macOS', () => {
    const restore = stubPlatform('win32');
    try {
      installDevDockIcon(vi.fn());
    } finally {
      restore();
    }
    expect(electronState.dock?.setIcon).not.toHaveBeenCalled();
  });

  it('is a no-op without a Dock object (the non-mac shape of app)', () => {
    electronState.dock = undefined;
    const restore = stubPlatform('darwin');
    try {
      expect(() => installDevDockIcon(vi.fn())).not.toThrow();
    } finally {
      restore();
    }
    expect(electronState.createFromPath).not.toHaveBeenCalled();
  });

  it('reports a failed set through onError instead of throwing or leaving a rejection', async () => {
    const restore = stubPlatform('darwin');
    const onError = vi.fn();
    try {
      (electronState.dock as { setIcon: ReturnType<typeof vi.fn> }).setIcon.mockRejectedValue(new Error('dock refused'));
      installDevDockIcon(onError);
    } finally {
      restore();
    }
    await flush();
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0][0]).toEqual(expect.objectContaining({ message: 'dock refused' }));
  });
});
