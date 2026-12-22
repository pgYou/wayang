/**
 * SecurityGuard (desktop-app-design §2.9, 4.2 域二工作项②).
 *
 * Centralized renderer hardening:
 *   - `hardenedWebPreferences` is the ONE place webPreferences are defined
 *     (contextIsolation on, nodeIntegration off, sandbox on) — window code
 *     never hand-rolls them;
 *   - navigation is locked down (will-navigate blocks everything except the
 *     app's own origin; external http(s) links go to the system browser);
 *   - window.open / target="_blank" never creates a window: http(s) URLs go
 *     to the system browser, everything else is dropped (markdown links are
 *     rendered with target="_blank", so this is the path they take);
 *   - every permission request is denied by default (权限清零);
 *   - `isTrustedSender` feeds the typed IPC router's sender validation
 *     (senderFrame.url check against the trusted window's contents).
 */

import { shell, type BrowserWindow, type WebContents, type WebPreferences } from 'electron';

/** Dev server origin pattern (electron-vite default) vs packaged file:// origin. */
function isInternalUrl(url: string): boolean {
  return url.startsWith('file://') || /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//.test(url);
}

/**
 * The URL to hand to the system browser, or null when it must not leave the
 * app. Only http(s) survives — parsed, not regex-matched, so `javascript:`,
 * `file:`, custom schemes and malformed URLs all fall through before they
 * reach `shell.openExternal` (which would happily run them). Returns the parsed
 * `href`, not the input, so the string handed to the OS is exactly the one that
 * was validated (no leading whitespace / embedded newlines pass through).
 */
function externalBrowserUrl(url: string): string | null {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.href : null;
  } catch {
    return null;
  }
}

/** Hand a non-internal URL to the system browser; never let it navigate the app. */
function openOutsideApp(url: string): void {
  if (isInternalUrl(url)) return;
  const external = externalBrowserUrl(url);
  if (external) void shell.openExternal(external);
}

export class SecurityGuard {
  private trusted: WebContents | null = null;

  /** The hardened preload webPreferences — the app's single definition (§2.9). */
  hardenedWebPreferences(preloadPath: string): WebPreferences {
    return {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    };
  }

  /** Install the guards on a window and mark its contents as trusted. */
  install(window: BrowserWindow): void {
    const contents = window.webContents;
    this.trusted = contents;

    // Navigation lock: only the app's own origin may navigate; external
    // http(s) links are handed to the system browser.
    contents.on('will-navigate', (event, url) => {
      if (!isInternalUrl(url)) {
        event.preventDefault();
        openOutsideApp(url);
      }
    });

    // target="_blank" links (markdown output via XMarkdown `openLinksInNewTab`)
    // never fire will-navigate — they arrive here. Still no popups: the URL
    // goes to the system browser when it is http(s), otherwise it is dropped.
    contents.setWindowOpenHandler(({ url }) => {
      openOutsideApp(url);
      return { action: 'deny' };
    });

    // Default-deny every permission request (权限清零) — with one carve-out:
    // `clipboard-sanitized-write` is Electron's sanctioned write-only clipboard
    // grant (fires only inside a user gesture); denying it breaks every
    // copy button with "Write permission denied".
    contents.session.setPermissionRequestHandler((_contents, permission, callback) => {
      callback(permission === 'clipboard-sanitized-write');
    });
  }

  /** Drop the trust mark (window closed). */
  clearTrust(): void {
    this.trusted = null;
  }

  /** Sender validation for the typed IPC router (§2.2 Sender 校验). */
  isTrustedSender(sender: WebContents): boolean {
    const trusted = this.trusted;
    if (!trusted || trusted.isDestroyed()) return false;
    if (sender.id !== trusted.id) return false;
    // senderFrame.url check: the invoking frame must be the app's own page.
    return isInternalUrl(sender.getURL());
  }
}
