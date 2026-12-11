/**
 * Pure argv → core-contract mapping for the utility entry (§2.5 storage
 * switch). Kept side-effect-free and Electron-free so the injection values
 * are unit-testable; server-host.ts applies them to serverMain.
 */

import { join } from 'node:path';
import type { StoragePaths, WorkspacePolicy } from '@wayang-ai/protocol';
import type { ControllerReadLimit } from '@wayang-ai/core/services/agents/utils/turn-read-budget';
import type { HostFlags } from './flags';

/**
 * Controller per-turn read budget (issue #122 §2.5): the desktop pins 5 —
 * the three read tools (search_files / read_file / search_content) share at
 * most 5 calls per controller turn, past which the call is refused with an
 * error pointing at add_task. The value is a host decision, not user config.
 */
export const CONTROLLER_READ_LIMIT: ControllerReadLimit = { perTurn: 5 };

/**
 * Explicit storage injection (§2.5, values produced by the platform config
 * module in the main process). The desktop host always passes both; a
 * standalone manual run may omit them and get the CLI-default layout
 * (log/cache = session dir) resolved inside the Supervisor.
 */
export function buildStoragePaths(flags: HostFlags): StoragePaths | undefined {
  if (flags.logDir === undefined || flags.cacheDir === undefined) return undefined;
  return { dataDir: flags.dataDir, logDir: flags.logDir, cacheDir: flags.cacheDir };
}

/**
 * Explicit workspace injection (§2.5): controllerWorkspace mirrors the legacy
 * `--workspace-dir` value (single semantic source), defaultWorkerWorkspace
 * falls back to the CLI default `<dataDir>/workspace` for standalone runs.
 */
export function buildWorkspacePolicy(flags: HostFlags): WorkspacePolicy {
  return {
    controllerWorkspace: flags.workspaceDir,
    defaultWorkerWorkspace: flags.defaultWorkerWorkspace ?? join(flags.dataDir, 'workspace'),
    // add_task 无声明时的硬缺省：与 defaultWorkerWorkspace 同源
    // （main 侧 platform-config 注入 `~/.agents/wayang-workspace` 或信封 pref）。
    undeclaredTaskWorkspace: flags.defaultWorkerWorkspace ?? join(flags.dataDir, 'workspace'),
  };
}
