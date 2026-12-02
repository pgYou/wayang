/**
 * App icon (desktop-app-design §2.10).
 *
 * macOS takes the Dock icon from the app bundle: a packaged build shows its
 * own `Contents/Resources/icon.icns` with no code involved. The dev process
 * is different — `electron-vite dev` runs node_modules' `Electron.app` as-is,
 * whose bundle icon is Electron's (the same reason the menu bar says
 * "Electron" in dev), and `BrowserWindow`'s `icon` option is ignored on
 * macOS. The one way in is a runtime `app.dock.setIcon()`, done here for dev
 * only; the packaged app must keep taking its icon from the bundle.
 */

import { app, nativeImage } from 'electron';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The dev variant of the mark asset (`scripts/gen-app-icon.mjs`): the same
 * art as the packaged icon plus a DEV ribbon across the top-left corner, so
 * the dev process and the packaged app can be told apart when both sit in
 * the Dock. Resolved from the build output only (from `<package>/out/main`,
 * four segments up reach the repo root where `assets/logo` lives) — the same
 * convention as the window icon source in window-manager.
 */
function resolveDockIconPath(): string | undefined {
  const candidate = join(__dirname, '../../../../assets/logo/wayang-app-icon-dev-1024.png');
  return existsSync(candidate) ? candidate : undefined;
}

/**
 * Show the Wayang mark (with its DEV ribbon) in the Dock while running from
 * source. No-op in the packaged app, off macOS, or without the asset. A
 * failed set goes to `onError` (the Dock call is async) — never fatal: an
 * icon is not worth a crash.
 */
export function installDevDockIcon(onError: (error: unknown) => void): void {
  const dock = app.dock;
  const iconPath = resolveDockIconPath();
  if (app.isPackaged || process.platform !== 'darwin' || !dock || !iconPath) return;
  void Promise.resolve(dock.setIcon(nativeImage.createFromPath(iconPath))).catch(onError);
}
