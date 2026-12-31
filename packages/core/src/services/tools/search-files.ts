import fg from 'fast-glob';
import { z } from 'zod';
import { defineTool } from './common';
import { controllerExecute, success, failure } from './controller-result';
import { normalizePath } from '../../infra/permission/policy';
import { expandHome } from './permission-rules';
import { createControllerReadGate } from './controller-read-gate';

/**
 * Result cap for the controller form (issue #122 §2.4): its default root on
 * the desktop is the whole home, so an unbounded listing would blow the
 * transport cap on its own. The worker form stays uncapped.
 */
const CONTROLLER_MAX_RESULT_ENTRIES = 200;

export function searchFilesTool(deps: {
  cwd: string;
  userHome?: string;
  /**
   * Config `permission.sensitiveDirs` — appended to the built-in sensitive
   * list at the shared read gate (issue #122 §2.1). Controller form only.
   */
  extraSensitiveDirs?: string[];
  /**
   * The session-persisted dir (`<dataDir>/sessions`) — reads under it are
   * refused at the gate (issue #122 §2.1). Controller form only.
   */
  sessionsDir?: string;
}) {
  const workspace = deps.cwd;
  // When set, reads are gated by the shared access policy: the controller may
  // only read inside the user's home (the sensitive list wins, the configured
  // sensitiveDirs are honored, and the sessions dir is off-limits — issue
  // #122 §2.1). Left undefined for the worker tool set, where the permission
  // middleware applies the same policy with the worker's own scope (task
  // workspace / task allowedDirs / config).
  const userHome = deps.userHome;
  const gate = userHome !== undefined
    ? createControllerReadGate({
        toolName: 'search_files',
        cwd: workspace,
        userHome,
        extraSensitiveDirs: deps.extraSensitiveDirs,
        sessionsDir: deps.sessionsDir,
      })
    : undefined;

  return defineTool({
    // The controller form caps results (issue #122 §2.4); the worker form
    // does not, so the description reflects the form actually built.
    description: gate
      ? 'Search for files matching a glob pattern. Returns matching file paths relative to workspace, at most 200 results. Reads are restricted to the home directory; sensitive locations (credentials, tool config) are blocked.'
      : 'Search for files matching a glob pattern. Returns matching file paths relative to workspace. Reads are restricted to the home directory; sensitive locations (credentials, tool config) are blocked.',
    parameters: z.object({
      pattern: z
        .string()
        .describe('Glob pattern (e.g. "**/*.ts", "src/**/*.test.ts")'),
      path: z
        .string()
        .optional()
        .describe('Base directory for search (default: workspace root)'),
    }),
    execute: controllerExecute('search_files', async ({ pattern, path }) => {
      // `~` / `$HOME` expand against the PROCESS home BEFORE normalization —
      // the same anchor the permission gate judges (`expandHome`) — so
      // `search_files(path: '~/x')` searches what a shell would call `~/x`,
      // not a literal `~` directory inside the workspace.
      let basePath: string;
      if (gate) {
        // The shared read gate expands, canonicalizes and decides; a refusal
        // echoes the caller-supplied path verbatim, never the canonical
        // target (so it never discloses where a symlink points).
        const requested = path ?? workspace;
        const verdict = gate({ action: 'search', requested, path: requested });
        if (!verdict.allowed) return failure(verdict.message);
        basePath = verdict.path;
      } else {
        const expandedPath = path !== undefined ? expandHome(path).path : undefined;
        // Canonicalize through the shared policy so symlinked ancestors are
        // resolved before any decision — a lexical prefix check would let a
        // symlink smuggle a sensitive path past the gate.
        basePath = expandedPath
          ? normalizePath(expandedPath, { base: workspace })
          : normalizePath(workspace);
      }

      const entries = await fg(pattern, {
        cwd: basePath,
        onlyFiles: true,
        ignore: ['node_modules', '.git'],
      });

      if (entries.length === 0) return success('No files matched the pattern');
      if (gate && entries.length > CONTROLLER_MAX_RESULT_ENTRIES) {
        const shown = entries.slice(0, CONTROLLER_MAX_RESULT_ENTRIES);
        return success(`${shown.join('\n')}\n\n[Truncated: showing ${CONTROLLER_MAX_RESULT_ENTRIES} of ${entries.length} matches. Narrow the pattern or set path to a subdirectory.]`);
      }
      return success(entries.join('\n'));
    }),
  });
}
