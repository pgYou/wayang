/**
 * Wayang desktop — main process bootstrap (desktop-app-design §2.9).
 *
 * Pure bootstrap: every responsibility lives in a component — Application
 * assembles WindowManager / SecurityGuard / SessionService (which owns the
 * ServerProcessHost) / UnifiedLogger and runs the unified quit queue.
 *
 * The single-instance gate is the FIRST Electron call of the process
 * (§2.10/§5): a second instance quits before any window or server boots,
 * while the lock holder focuses its existing window (`second-instance`
 * handler, registered by the Application which owns the window).
 *
 * One thing comes even before it — the dev / debug path overrides
 * (`WAYANG_DESKTOP_*` env): the lock lives in userData, so redirecting that
 * directory after taking the lock would split the two.
 */

import { app } from 'electron';
import { applyElectronPathOverrides } from '../shared/platform-config';
import { Application } from './application';

applyElectronPathOverrides();

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  new Application().run();
}
