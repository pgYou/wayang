import { execFile } from 'node:child_process';
import type { ExecFileException } from 'node:child_process';
import { promisify } from 'node:util';
import { resolve } from 'node:path';
import { z } from 'zod';
import { defineTool } from './common';
import { controllerExecute, success, failure } from './controller-result';
import { expandHome } from './permission-rules';
import { createControllerReadGate } from './controller-read-gate';

const execFileAsync = promisify(execFile);

/**
 * Node attaches fields at RUNTIME that the declared ExecFileException type
 * does not carry: the exit code arrives as a NUMBER on `code`, `status`
 * appears on the execSync-style errors, and stderr stays a Buffer. Exported
 * for tests.
 */
export type GrepExecError = Omit<ExecFileException, 'code'> & {
  code?: number | string | null;
  status?: number | null;
};

/** Search timeout and output buffer cap — shared by both forms (§2.3). */
const GREP_TIMEOUT_MS = 15_000;
const GREP_MAX_BUFFER = 1024 * 1024;

/**
 * The child's exit code. At runtime execFile reports it as a NUMBER on
 * `code` (verified: { code: 2, killed, signal, stdout, stderr }); the older
 * callback/execSync spelling used `status`. Accept both.
 */
function grepExitCode(err: GrepExecError): number | undefined {
  if (typeof err.code === 'number') return err.code;
  if (typeof err.status === 'number') return err.status;
  return undefined;
}

/** Map an execFile failure to its user-facing message (§2.3). Exported for tests. */
export function grepErrorMessage(err: GrepExecError): string {
  // Output exceeded maxBuffer — the child was killed with the buffer error.
  // Node >= 20 carries ERR_CHILD_PROCESS_STDIO_MAXBUFFER; older releases used
  // ENOBUFS. Both mean the same thing here.
  if (err.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' || err.code === 'ENOBUFS') {
    return '[ERROR] search_content: the search output exceeded the 1 MB buffer limit. Narrow the search (set path to a subdirectory, or use include).';
  }
  // Timeout — the child was killed on the timer (killed + SIGTERM, no buffer
  // error). Verified against Node 20: { code: null, killed: true, signal:
  // 'SIGTERM' }.
  if (err.killed && err.signal === 'SIGTERM') {
    return '[ERROR] search_content: the search timed out after 15 seconds. Narrow the search (set path to a subdirectory, or use include).';
  }
  const stderr = err.stderr?.toString().trim() ?? '';
  const code = grepExitCode(err);
  return `[ERROR] search_content: grep exited with code ${code ?? 'unknown'}${stderr ? `: ${stderr}` : ''}.`;
}

export function searchContentTool(deps: {
  cwd: string;
  /**
   * The user's home — switches on the shared controller read gate (issue
   * #122 §2.1/§2.3), applied twice: once to the search directory, once to
   * every file the hits live in (refused files drop out of the results —
   * a directory allow does not bless the sensitive files inside it).
   * Undefined for the worker form (permission middleware owns the gate).
   */
  userHome?: string;
  /** Config `permission.sensitiveDirs` — appended to the built-in list. */
  extraSensitiveDirs?: string[];
  /** The session-persisted dir (`<dataDir>/sessions`) — refused. */
  sessionsDir?: string;
  /**
   * Make `path` REQUIRED (controller form, §2.3): the desktop controller's
   * cwd is the whole home, so a default root would grep the entire home.
   */
  requirePath?: boolean;
  /** `--exclude-dir` entries (controller form defaults to node_modules + .git). */
  excludeDirs?: string[];
  /** Result cap: max lines (controller: 200). */
  maxResultLines?: number;
  /** Result cap: max chars (controller: 6000). Whichever cap hits first wins. */
  maxResultChars?: number;
}) {
  const workspace = deps.cwd;
  const gate = deps.userHome !== undefined
    ? createControllerReadGate({
        toolName: 'search_content',
        cwd: workspace,
        userHome: deps.userHome,
        extraSensitiveDirs: deps.extraSensitiveDirs,
        sessionsDir: deps.sessionsDir,
      })
    : undefined;
  const requirePath = deps.requirePath ?? false;
  // Controller form defaults to the same ignores search_files uses (§2.3);
  // the worker form passes nothing and searches everything grep sees.
  const excludeDirs = deps.excludeDirs ?? (gate !== undefined ? ['node_modules', '.git'] : []);
  const maxResultLines = deps.maxResultLines;
  const maxResultChars = deps.maxResultChars;

  return defineTool({
    description:
      'Search file contents for a text pattern. Returns matching lines in file:line:content format. The query is interpreted by grep\'s default (basic) regex dialect — escape regex special characters to match them literally.',
    parameters: z.object({
      query: z.string().describe('Search text or regex pattern (grep basic regex dialect)'),
      path: requirePath
        ? z.string().describe('Directory to search in (required)')
        : z
            .string()
            .optional()
            .describe('Directory to search in (default: workspace root)'),
      include: z
        .string()
        .optional()
        .describe('File pattern to include (e.g. "*.ts", "*.py")'),
    }),
    execute: controllerExecute('search_content', async ({ query, path, include }) => {
      // `~` / `$HOME` expand against the PROCESS home — the same anchor the
      // permission gate judges (`expandHome`), so the search runs on the path
      // that was approved.
      let searchDir: string;
      if (gate) {
        // Layer 1: the search directory goes through the shared read gate.
        const requested = path as string; // required in the controller form
        const verdict = gate({ action: 'search', requested, path: requested });
        if (!verdict.allowed) return failure(verdict.message);
        searchDir = verdict.path;
      } else {
        searchDir = path ? resolve(workspace, expandHome(path).path) : workspace;
      }

      // Argument array — never a shell string (§2.3): the query and paths
      // cannot be re-interpreted by a shell.
      const args: string[] = ['-rn'];
      for (const dir of excludeDirs) args.push('--exclude-dir', dir);
      if (include) args.push('--include', include);
      args.push('--', query, searchDir);

      let output: string;
      try {
        const result = await execFileAsync('grep', args, {
          timeout: GREP_TIMEOUT_MS,
          maxBuffer: GREP_MAX_BUFFER,
          encoding: 'utf-8',
        });
        output = result.stdout;
      } catch (err) {
        const e = err as GrepExecError;
        // grep exits with code 1 when no matches found — not a real error.
        if (grepExitCode(e) === 1) return success('No matches found');
        return failure(grepErrorMessage(e));
      }

      // Layer 2 (controller form): every hit FILE passes the gate again — a
      // permitted directory does not bless the sensitive files inside it, and
      // content search would carry their contents out.
      let lines = output.length > 0 ? output.split('\n').filter((l) => l.length > 0) : [];
      if (gate) {
        lines = lines.filter((line) => {
          const colon = line.indexOf(':');
          if (colon <= 0) return true;
          const file = line.slice(0, colon);
          const verdict = gate({ action: 'read', requested: file, path: file });
          return verdict.allowed;
        });
      }

      if (lines.length === 0) return success('No matches found');

      // Result caps (§2.3): 200 lines or 6000 chars, whichever hits first.
      const notes: string[] = [];
      let shown = lines;
      if (maxResultLines !== undefined && lines.length > maxResultLines) {
        shown = lines.slice(0, maxResultLines);
        notes.push(`[Truncated: showing ${maxResultLines} of ${lines.length} matching lines. Narrow the search (path / include / query).]`);
      }
      let body = shown.join('\n');
      if (maxResultChars !== undefined && body.length > maxResultChars) {
        body = body.slice(0, maxResultChars);
        notes.push(`[Truncated: showing ${maxResultChars} of ${shown.join('\n').length} chars. Narrow the search (path / include / query).]`);
      }
      return success(notes.length > 0 ? `${body}\n\n${notes.join('\n')}` : body);
    }),
  });
}
