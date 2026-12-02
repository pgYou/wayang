import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * SecurityGuard 的导航锁。renderer 里点一个外链（如设置页「关于」的仓库地址）
 * 走的就是这条路：will-navigate 拦下、交给系统浏览器；window.open 则一律被拒——
 * 所以应用里的链接不能用 target="_blank"。
 */

const electronState = vi.hoisted(() => ({
  openExternal: vi.fn<(url: string) => Promise<void>>(),
  permissionHandler: null as null | ((_contents: unknown, permission: string, callback: (allow: boolean) => void) => void),
}));

vi.mock('electron', () => ({
  shell: { openExternal: electronState.openExternal },
}));

import { SecurityGuard } from '../security-guard';

type Handler = (event: unknown, ...args: unknown[]) => void;

/** BrowserWindow 替身：记下往它 webContents 上装了哪些处理器。 */
function makeWindow(): { window: never; handlers: Map<string, Handler>; windowOpenHandler: () => unknown } {
  const handlers = new Map<string, Handler>();
  let windowOpenHandler: (() => unknown) | null = null;
  const contents = {
    id: 7,
    isDestroyed: () => false,
    getURL: () => 'http://localhost:5173/',
    on: (event: string, handler: Handler) => {
      handlers.set(event, handler);
    },
    setWindowOpenHandler: (handler: () => unknown) => {
      windowOpenHandler = handler;
    },
    session: {
      setPermissionRequestHandler: (handler: NonNullable<typeof electronState.permissionHandler>) => {
        electronState.permissionHandler = handler;
      },
    },
  };
  return { window: { webContents: contents } as never, handlers, windowOpenHandler: () => windowOpenHandler!() };
}

const installed = (): ReturnType<typeof makeWindow> => {
  const made = makeWindow();
  new SecurityGuard().install(made.window);
  return made;
};

describe('SecurityGuard — navigation lock', () => {
  beforeEach(() => {
    electronState.openExternal.mockClear();
  });

  it('an external http(s) link is handed to the system browser instead of navigating the app', () => {
    const { handlers } = installed();
    const event = { preventDefault: vi.fn() };
    handlers.get('will-navigate')!(event, 'https://github.com/pgYou/wayang');
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    expect(electronState.openExternal).toHaveBeenCalledWith('https://github.com/pgYou/wayang');
  });

  it("the app's own origin navigates freely; other schemes are only blocked", () => {
    const { handlers } = installed();
    for (const url of ['http://localhost:5173/settings', 'http://127.0.0.1:5173/index.html', 'file:///app/index.html']) {
      const event = { preventDefault: vi.fn() };
      handlers.get('will-navigate')!(event, url);
      expect(event.preventDefault).not.toHaveBeenCalled();
    }
    const event = { preventDefault: vi.fn() };
    handlers.get('will-navigate')!(event, 'wayang://open');
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    expect(electronState.openExternal).not.toHaveBeenCalled();
  });

  it('window.open is always denied — which is why links in the renderer must not use target="_blank"', () => {
    expect(installed().windowOpenHandler()).toEqual({ action: 'deny' });
  });
});
