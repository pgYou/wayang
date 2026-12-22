import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * SecurityGuard 的导航锁。renderer 里点一个外链有两条路，都只放行 http(s)
 * 到系统浏览器、其余一律拦下：
 *   - 普通 `<a href>`（如设置页「关于」的仓库地址）→ will-navigate；
 *   - `target="_blank"`（对话页 markdown 链接，XMarkdown `openLinksInNewTab`
 *     的产物）→ setWindowOpenHandler，不开新窗口。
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

type WindowOpenHandler = (details: { url: string }) => unknown;

/** BrowserWindow 替身：记下往它 webContents 上装了哪些处理器。 */
function makeWindow(): { window: never; handlers: Map<string, Handler>; windowOpenHandler: (url: string) => unknown } {
  const handlers = new Map<string, Handler>();
  let windowOpenHandler: WindowOpenHandler | null = null;
  const contents = {
    id: 7,
    isDestroyed: () => false,
    getURL: () => 'http://localhost:5173/',
    on: (event: string, handler: Handler) => {
      handlers.set(event, handler);
    },
    setWindowOpenHandler: (handler: WindowOpenHandler) => {
      windowOpenHandler = handler;
    },
    session: {
      setPermissionRequestHandler: (handler: NonNullable<typeof electronState.permissionHandler>) => {
        electronState.permissionHandler = handler;
      },
    },
  };
  return { window: { webContents: contents } as never, handlers, windowOpenHandler: (url: string) => windowOpenHandler!({ url }) };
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

  it('a target="_blank" link (markdown output) opens in the system browser and never spawns a window', () => {
    const { windowOpenHandler } = installed();
    expect(windowOpenHandler('https://github.com/pgYou/wayang')).toEqual({ action: 'deny' });
    expect(electronState.openExternal).toHaveBeenCalledTimes(1);
    expect(electronState.openExternal).toHaveBeenCalledWith('https://github.com/pgYou/wayang');
  });

  it('target="_blank" with an upper-case scheme still opens: URL parsing normalises the protocol', () => {
    const { windowOpenHandler } = installed();
    expect(windowOpenHandler('HTTPS://EVIL.COM/x')).toEqual({ action: 'deny' });
    expect(electronState.openExternal).toHaveBeenCalledTimes(1);
    expect(electronState.openExternal).toHaveBeenCalledWith('https://evil.com/x');
  });

  it('target="_blank" hands the OS the normalised href, never the raw string (leading whitespace / newline)', () => {
    const { windowOpenHandler } = installed();
    expect(windowOpenHandler('  https://evil.com\n')).toEqual({ action: 'deny' });
    expect(electronState.openExternal).toHaveBeenCalledTimes(1);
    expect(electronState.openExternal).toHaveBeenCalledWith('https://evil.com/');
    expect(electronState.openExternal).toHaveBeenCalledWith(expect.not.stringContaining('\n'));
  });

  it('target="_blank" with a non-http(s) URL is dropped: no browser, no window, no throw', () => {
    const { windowOpenHandler } = installed();
    for (const url of [
      'javascript:alert(1)',
      'JAVASCRIPT:alert(1)',
      'file:///etc/passwd',
      'wayang://open',
      'about:blank',
      'data:text/html,<script>alert(1)</script>',
      'not a url',
      '',
    ]) {
      expect(windowOpenHandler(url)).toEqual({ action: 'deny' });
    }
    expect(electronState.openExternal).not.toHaveBeenCalled();
  });

  it('target="_blank" to the app\'s own origin is denied without opening a browser', () => {
    const { windowOpenHandler } = installed();
    expect(windowOpenHandler('http://localhost:5173/settings')).toEqual({ action: 'deny' });
    expect(electronState.openExternal).not.toHaveBeenCalled();
  });

  it('will-navigate applies the same protocol gate before reaching the browser (file:// is the app origin, allowed)', () => {
    const { handlers } = installed();
    for (const url of ['javascript:alert(1)', 'data:text/html,x', 'not a url']) {
      const event = { preventDefault: vi.fn() };
      expect(() => handlers.get('will-navigate')!(event, url)).not.toThrow();
      expect(event.preventDefault).toHaveBeenCalledTimes(1);
    }
    expect(electronState.openExternal).not.toHaveBeenCalled();
  });
});
