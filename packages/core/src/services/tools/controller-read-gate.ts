// The shared controller read gate (issue #122, §2.1).
//
// Three read tools share one policy door: search_files, read_file and
// search_content (both its search directory and each matched file). The check
// always runs INSIDE the tool — the controller has no permission middleware
// and no interactive approval channel, so the policy's `ask` is a refusal
// with an explicit error, never a prompt.
//
// Steps, in order:
//   1. `expandHome` (the PROCESS home — what a shell would open), then
//      `normalizePath(…, { base: cwd })` — symlinks are resolved here, so a
//      symlinked ancestor cannot smuggle a sensitive path past the gate.
//   2. `decideAccess({ access: 'read', userHome, cwd, path,
//      extraSensitiveDirs })` — the sensitive list first (built-ins plus the
//      config's `permission.sensitiveDirs`), then the home boundary.
//   3. The session-persisted directory `<dataDir>/sessions` — refused: the
//      controller has dedicated transcript tools and never reads these files
//      directly.
//   4. Everything else is allowed — the caller reads the CANONICAL path the
//      verdict carries, never its own lexical spelling.
//
// Refusals echo the path exactly as the caller supplied it, never the
// canonical target, so a refusal never discloses where a symlink actually
// points. Each of the three causes has its own wording so they stay
// distinguishable in logs.

import { decideAccess, isPathWithin, normalizePath } from '../../infra/permission/policy';
import { expandHome } from './permission-rules';

/** Refusal verb: searching a directory vs reading one file. */
export type ControllerReadAction = 'search' | 'read';

export interface ControllerReadGateDeps {
  /** Paths resolve against this (the controller's cwd). */
  cwd: string;
  /** The user's home directory — the read boundary the policy anchors on. */
  userHome: string;
  /**
   * Config `permission.sensitiveDirs` (deduped by the caller via
   * `resolveSensitiveDirs`) — appended to the built-in sensitive list, so the
   * controller honors what the user marked sensitive (issue #122 §2.1).
   */
  extraSensitiveDirs?: string[];
  /**
   * The session-persisted dir (`<dataDir>/sessions`). Reads under it are
   * refused — worker transcripts have their own dedicated tools.
   */
  sessionsDir?: string;
  /** Tool name used in refusal messages. */
  toolName: string;
}

export interface ControllerReadCheck {
  /** Refusal verb for this call (`search` for a directory, `read` for a file). */
  action: ControllerReadAction;
  /** The path exactly as the caller supplied it — echoed verbatim in refusals. */
  requested: string;
  /** The raw path to judge (`~` / `$HOME` expansion happens inside the gate). */
  path: string;
}

export type ControllerReadVerdict =
  | { allowed: true; /** Canonical path the caller may read. */ path: string }
  | { allowed: false; message: string };

export function createControllerReadGate(deps: ControllerReadGateDeps) {
  // Canonicalize the sessions dir once: containment needs the same resolved
  // form as the judged path (a symlinked dataDir must not slip past the rule).
  const sessionsDir = deps.sessionsDir !== undefined ? normalizePath(deps.sessionsDir) : undefined;

  return (check: ControllerReadCheck): ControllerReadVerdict => {
    // 1. Expand `~` / `$HOME` against the process home, then canonicalize so
    //    symlinked ancestors resolve BEFORE the decision.
    const expanded = expandHome(check.path).path;
    const canonical = normalizePath(expanded, { base: deps.cwd });

    // 2. The shared policy. The controller has no approval channel, so `ask`
    //    is treated as a refusal. A sensitive hit (`ask` for reads, `deny`
    //    under `sensitiveMode: 'deny'`) and a plain "outside home" `ask` use
    //    distinct wording so the two causes stay distinguishable in logs.
    const { decision, matchedEntry } = decideAccess({
      access: 'read',
      userHome: deps.userHome,
      cwd: deps.cwd,
      path: canonical,
      extraSensitiveDirs: deps.extraSensitiveDirs,
    });
    if (matchedEntry !== undefined || decision === 'deny') {
      return {
        allowed: false,
        message: `[ERROR] ${deps.toolName}: refusing to ${check.action} "${check.requested}" — the path is on the sensitive list (a protected location).`,
      };
    }
    if (decision === 'ask') {
      return {
        allowed: false,
        message: `[ERROR] ${deps.toolName}: refusing to ${check.action} "${check.requested}" — the path is outside the home boundary (${deps.userHome}). The controller can only read files under the home directory.`,
      };
    }

    // 3. Session files: the controller reads worker transcripts through their
    //    dedicated tools, not by opening the jsonl files directly.
    if (sessionsDir !== undefined && isPathWithin(sessionsDir, canonical)) {
      return {
        allowed: false,
        message: `[ERROR] ${deps.toolName}: refusing to ${check.action} "${check.requested}" — the path is inside the wayang sessions directory. Read worker transcripts through the transcript tools (read_worker_conversation, get_task_detail) instead of the session files.`,
      };
    }

    // 4. Allowed — read the canonical path, not the caller's spelling.
    return { allowed: true, path: canonical };
  };
}
