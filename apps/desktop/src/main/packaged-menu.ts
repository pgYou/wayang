/**
 * Release-package menu (#164, release-shortcut-blocking.md).
 *
 * Electron installs its default menu on `will-finish-launching`; the View
 * submenu carries reload / forceReload (Cmd+R / Shift+Cmd+R). For a packaged
 * app only, rebuild that menu from the installed one without those two roles.
 * Every other item is kept — role included, so label, accelerator and
 * behaviour are unchanged (the edit menu stays: macOS copy/paste depends on
 * it). A role with an explicit submenu keeps that submenu, which is what
 * lets the top-level `viewMenu` role survive without regenerating its
 * default children. Dev is untouched (the stock default menu).
 */

import { Menu, type MenuItem, type MenuItemConstructorOptions } from 'electron';

const BLOCKED_ROLES: ReadonlySet<string> = new Set(['reload', 'forcereload']);

/**
 * Applies only to Electron's default menu — if the app installs its own
 * application menu via `setApplicationMenu` before ready, this does not apply.
 */
function toTemplate(items: readonly MenuItem[]): MenuItemConstructorOptions[] {
  return items
    // MenuItem.role is lower-cased by Electron (e.g. "forcereload").
    .filter((item) => !item.role || !BLOCKED_ROLES.has(item.role.toLowerCase()))
    .map((item) => {
      const options: MenuItemConstructorOptions = item.role
        ? { role: item.role }
        : { label: item.label, type: item.type, accelerator: item.accelerator ?? undefined };
      if (item.submenu) options.submenu = toTemplate(item.submenu.items);
      return options;
    });
}

/** Call once after `ready` (the default menu is installed by then); packaged builds only. */
export function applyPackagedMenu(): void {
  const current = Menu.getApplicationMenu();
  if (current) Menu.setApplicationMenu(Menu.buildFromTemplate(toTemplate(current.items)));
}
