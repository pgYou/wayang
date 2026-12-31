import { z } from 'zod';
import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineTool, MAX_RESULT_CHARS } from './common';
import { controllerExecute, success, failure } from './controller-result';
import { expandHome } from './permission-rules';
import { isSensitiveKey } from './sensitive-keys';
import { createControllerReadGate } from './controller-read-gate';

const DEFAULT_MAX_LINES = 500;

/**
 * "key": "value" / 'key': 'value' — quoted key and quoted value (JSON, JS
 * object literals). Character classes exclude newlines, so a pair never
 * spans lines; the separator is kept tight for the same reason.
 */
const QUOTED_PAIR_RE = /("[^"\n]*"|'[^'\n]*')([ \t]*:[ \t]*)("[^"\n]*"|'[^'\n]*')/g;

/**
 * key: value — unquoted key, value runs to end of line (YAML / ini / config
 * dumps). Line-anchored, so it cannot fire mid-line.
 */
const COLON_PAIR_RE = /^([ \t]*)([A-Za-z0-9_.-]+)([ \t]*:[ \t]*)([^\n]*)$/gm;

/**
 * Mask the values of credential-like keys as `***`. Two shapes: JSON-style
 * quoted pairs and YAML/ini-style `key: value` lines. Quoted pairs run first,
 * so a `"key": "***"` line is already settled when the colon rule scans it.
 */
function redactSecrets(text: string): string {
  const quoted = text.replace(
    QUOTED_PAIR_RE,
    (match, key: string, sep: string, value: string) =>
      isSensitiveKey(key.slice(1, -1)) ? `${key}${sep}${value[0]}***${value[value.length - 1]}` : match,
  );
  return quoted.replace(
    COLON_PAIR_RE,
    (match, indent: string, key: string, sep: string) =>
      isSensitiveKey(key) ? `${indent}${key}${sep}***` : match,
  );
}

export function readFileTool(deps: {
  cwd: string;
  /**
   * The user's home — switches on the shared controller read gate (issue
   * #122 §2.1/§2.2): sensitive list (built-in + configured), home boundary,
   * sessions dir. Undefined for the worker form (permission middleware owns
   * the gate there).
   */
  userHome?: string;
  /** Config `permission.sensitiveDirs` — appended to the built-in list. */
  extraSensitiveDirs?: string[];
  /** The session-persisted dir (`<dataDir>/sessions`) — refused. */
  sessionsDir?: string;
  /** Effective default for `limit` (worker: 500; controller: 200). */
  defaultMaxLines?: number;
  /**
   * Effective default for `maxChars` (worker: none — the transport layer
   * truncates; controller: 6000, so the truncation note survives transport).
   */
  defaultMaxChars?: number;
  /** Effective default for `maxLineChars` (worker: none; controller: 1000). */
  defaultMaxLineChars?: number;
  /** Effective default for `redact` (worker: false; controller: true). */
  defaultRedact?: boolean;
  /**
   * Volume cap in bytes (worker: none — whole file is read then sliced;
   * controller: 16 MB — the read is refused up front, §2.2).
   */
  maxFileBytes?: number;
}) {
  const workspace = deps.cwd;
  const gate = deps.userHome !== undefined
    ? createControllerReadGate({
        toolName: 'read_file',
        cwd: workspace,
        userHome: deps.userHome,
        extraSensitiveDirs: deps.extraSensitiveDirs,
        sessionsDir: deps.sessionsDir,
      })
    : undefined;
  // Effective defaults — each parameter keeps its worker behavior unless the
  // controller registration overrides it (§2.2: stricter defaults).
  const defaultMaxLines = deps.defaultMaxLines ?? DEFAULT_MAX_LINES;
  const defaultMaxChars = deps.defaultMaxChars;
  const defaultMaxLineChars = deps.defaultMaxLineChars;
  const defaultRedact = deps.defaultRedact ?? false;
  const maxFileBytes = deps.maxFileBytes;

  // Description reflects the defaults the built form actually applies (§2.2).
  const redactClause = defaultRedact
    ? 'Values of credential-like keys (apiKey/token/secret/password/authorization/cookie/privateKey/accessKey/passwd/credentials) are masked by default; set redact=false to disable'
    : 'Set redact=true to mask values of credential-like keys (apiKey/token/secret/password/authorization/cookie/privateKey/accessKey/passwd/credentials) as *** before any truncation; default false';
  const volumeClause = maxFileBytes !== undefined
    ? ` Reads are refused for files larger than ${maxFileBytes} bytes.`
    : '';

  return defineTool({
    description: `Read file content (with line numbers). Returns at most ${defaultMaxLines} lines by default. Use offset (1-based start line number) and limit to read specific sections of large files. Use maxLineChars to cap over-long single lines (e.g. JSONL records) and maxChars to cap total output; both cuts carry an explicit truncation marker. ${redactClause}.${volumeClause} Limitation: the redaction is text-level — it only masks scalar values on the SAME line as a sensitive key (JSON/JS quoted pairs, YAML/ini key: value lines); values under a sensitive key in nested multi-line structures are not guaranteed to be covered. inspect_json applies structural masking and is the safer pick for JSON.`,
    parameters: z.object({
      path: z.string().describe('File path (relative to workspace or absolute)'),
      offset: z.number().int().min(1).optional().describe('Start line number (1-based)'),
      limit: z.number().int().min(1).optional().describe('Number of lines to read'),
      maxChars: z.number().int().min(1).max(MAX_RESULT_CHARS).optional().describe(`Total output character cap (truncation markers excluded); ${MAX_RESULT_CHARS} is the transport layer's real cap — larger values are a parameter error; excess is cut with a [Truncated] marker`),
      maxLineChars: z.number().int().min(1).optional().describe('Per-line character cap; an over-long line is cut with a [line truncated] marker'),
      redact: z.boolean().optional().describe('Mask values of credential-like keys (apiKey/token/secret/password/authorization/cookie/privateKey/accessKey/passwd/credentials) as *** before any truncation'),
    }),
    execute: controllerExecute('read_file', async ({ path, offset, limit, maxChars, maxLineChars, redact }) => {
      // A leading `~` / `$HOME` expands against the PROCESS home — the same
      // anchor the permission gate uses (`expandHome`) and the same file a
      // shell opens for `cat ~/x`. Never the policy boundary: a scope may
      // anchor anywhere, and expansion must not follow it. `~user` stays
      // unexpanded (it cannot be resolved safely; the gate asks about it).
      const expanded = expandHome(path).path;
      let resolved: string;
      if (gate) {
        // Controller form: the shared read gate expands, canonicalizes
        // (symlinked ancestors resolve BEFORE the decision) and refuses
        // sensitive / outside-home / session paths — echoing the caller's
        // path, never the canonical target.
        const verdict = gate({ action: 'read', requested: path, path });
        if (!verdict.allowed) return failure(verdict.message);
        resolved = verdict.path;
      } else {
        resolved = resolve(workspace, expanded);
      }
      // Volume guard BEFORE the read (controller form, §2.2): a huge file
      // would otherwise be read wholesale just to slice 200 lines out of it.
      if (maxFileBytes !== undefined) {
        const size = statSync(resolved).size;
        if (size > maxFileBytes) {
          return failure(`[ERROR] read_file: refusing to read "${path}" — the file is ${size} bytes, above the ${maxFileBytes}-byte read limit.`);
        }
      }
      let content = readFileSync(resolved, 'utf-8');
      // Redact BEFORE any truncation: a cut slice must never carry a plaintext
      // secret that happened to survive the cut. Controller form defaults ON
      // (§2.2): home holds third-party credential files the sensitive list
      // does not know about.
      const effectiveRedact = redact ?? defaultRedact;
      if (effectiveRedact) content = redactSecrets(content);
      const lines = content.split('\n');
      const totalLines = lines.length;
      const start = offset ? offset - 1 : 0;
      const effectiveLimit = limit ?? defaultMaxLines;
      const effectiveMaxChars = maxChars ?? defaultMaxChars;
      const effectiveMaxLineChars = maxLineChars ?? defaultMaxLineChars;
      let slice = lines.slice(start, start + effectiveLimit);
      if (effectiveMaxLineChars !== undefined) {
        slice = slice.map((line) =>
          line.length > effectiveMaxLineChars
            ? `${line.slice(0, effectiveMaxLineChars)}[line truncated: ${effectiveMaxLineChars}/${line.length} chars]`
            : line);
      }
      const numbered = slice.map((line, i) => `${start + i + 1}\t${line}`).join('\n');

      const notes: string[] = [];
      let body = numbered;
      if (effectiveMaxChars !== undefined && numbered.length > effectiveMaxChars) {
        body = numbered.slice(0, effectiveMaxChars);
        notes.push(`[Truncated: maxChars=${effectiveMaxChars}; showing ${effectiveMaxChars} of ${numbered.length} chars. Use offset/limit or maxLineChars to narrow the read.]`);
      }
      const end = start + slice.length;
      if (end < totalLines) {
        notes.push(`[Truncated: showing lines ${start + 1}-${end} of ${totalLines}. Use offset and limit to read more.]`);
      }
      return success(notes.length > 0 ? `${body}\n\n${notes.join('\n')}` : body);
    }),
  });
}
