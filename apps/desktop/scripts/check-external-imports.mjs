#!/usr/bin/env node
/**
 * Post-build self check: every bare import the packaged bundle references
 * must resolve somewhere inside the app (issue #132).
 *
 * electron-vite inlines the whole app (core included) into out/main, so the
 * only bare specifiers that may remain are:
 *   - Node builtins and `electron`,
 *   - packages staged into .runtime-node-modules (the ajv closure) and
 *     shipped as the app's node_modules tree.
 * claude-agent-sdk used to be force-externalized while nothing shipped it,
 * leaving a bare `import("@anthropic-ai/claude-agent-sdk")` that crashed the
 * claude-code worker at runtime (#132). This check fails the dist build if
 * that shape ever comes back.
 *
 * How it parses:
 *   - Static AND dynamic imports are extracted with es-module-lexer. A pure
 *     regex scan of imports is NOT acceptable: bundled library code carries
 *     doc comments with `require('micromatch')` / `from 'yaml'` examples —
 *     on the 1.0.1 output a regex version misreported ~10 package names.
 *   - `require()` / rollup's `__require()` (createRequire) literals are
 *     regex-matched AFTER comments are stripped. Comment ranges come from a
 *     full TypeScript parse (strings, templates, regex literals and nested
 *     comment-looking tokens inside them are therefore handled by a real
 *     lexer instead of a hand-written one). String and template contents are
 *     PRESERVED: ajv's generated-code templates embed real runtime
 *     `require("ajv/dist/runtime/...")` strings whose packages are staged.
 *
 * Known blind spot (R3): ajv compiles validators at RUNTIME and some of the
 * requires it emits then (`ajv/dist/runtime/*`) never appear as string
 * literals — the staged ajv closure keeps them resolvable, not this check.
 * Variable-form `require(x)` calls are also invisible (none exist in the
 * current bundle shape).
 *
 * Usage: node scripts/check-external-imports.mjs [outMainDir] [runtimeDepsDir]
 * (defaults: <app>/out/main and <app>/.runtime-node-modules; relative paths
 * resolve against the app dir, mirroring stage-runtime-deps.mjs.)
 * Exits non-zero with the offending specifiers and files when a bare import
 * has no `<pkg>/package.json` under the runtime deps dir.
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { builtinModules } from 'node:module';
import { initSync, parse } from 'es-module-lexer';
import ts from 'typescript';

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');

initSync();

/**
 * Comment ranges of a JS source, collected via a full TypeScript parse.
 *
 * A hand-written lexer used to live here and mis-decided regex-vs-division on
 * the rollup bundle; once it slipped, the rest of the file's comments were
 * never stripped and JSDoc `require('braces')` text surfaced as a false
 * positive in the dist check. The TypeScript scanner already knows every
 * token boundary, so comments are simply the leading/trailing ranges of each
 * token, wherever it sits (strings, templates and regex literals included).
 */
function collectCommentRanges(sourceFile) {
  const text = sourceFile.text;
  const ranges = [];
  const push = (list) => { if (list) for (const r of list) ranges.push([r.pos, r.end]); };

  push(ts.getLeadingCommentRanges(text, 0)); // file preamble
  const visit = (node) => {
    // Every node is inspected, not only leaves: TypeScript attaches a comment
    // that follows a statement to the statement node (getEnd()), while a
    // preceding comment is attached to the next token's getFullStart().
    // Duplicate ranges are merged below, so over-collecting is harmless.
    push(ts.getLeadingCommentRanges(text, node.getFullStart()));
    push(ts.getTrailingCommentRanges(text, node.getEnd()));
    node.forEachChild(visit);
  };
  visit(sourceFile);
  // Trailing comments after the last token are attached to the EOF token.
  push(ts.getLeadingCommentRanges(text, sourceFile.endOfFileToken.getFullStart()));
  push(ts.getTrailingCommentRanges(text, sourceFile.endOfFileToken.getEnd()));

  ranges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged = [];
  for (const r of ranges) {
    const last = merged[merged.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else merged.push([r[0], r[1]]);
  }
  return merged;
}

/**
 * Strip comments (line + block) while leaving every other byte — string and
 * template contents included — untouched. Comment characters are replaced by
 * spaces and newlines are preserved so line numbers still match the input
 * (the file is only fed to REQUIRE_RE, which ignores whitespace).
 */
function stripComments(code) {
  const sourceFile = ts.createSourceFile('bundle.js', code, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS);
  if (sourceFile.parseDiagnostics.length > 0) {
    // Should not happen on rollup output; a broken parse would silently skip
    // comments, so make it loud instead of producing a false "OK".
    const first = sourceFile.parseDiagnostics[0];
    const { line, character } = sourceFile.getLineAndCharacterOfPosition(first.start);
    throw new Error(`check-external-imports: TypeScript failed to parse bundle (${first.messageText} at ${line + 1}:${character + 1})`);
  }
  const ranges = collectCommentRanges(sourceFile);
  let out = code;
  for (let i = ranges.length - 1; i >= 0; i--) {
    const [start, end] = ranges[i];
    out = out.slice(0, start) + out.slice(start, end).replace(/[^\n]/g, ' ') + out.slice(end);
  }
  return out;
}

const REQUIRE_RE = /(?<![\w$.])(?:__)?require\s*\(\s*(['"])([^'"]+)\1\s*\)/g;

const nodeBuiltins = new Set(builtinModules);

/** Specifiers that resolve inside Electron itself, not via node_modules. */
const isElectron = (spec) => spec === 'electron' || spec.startsWith('electron/');

/** Relative / absolute / URL specifiers never resolve via node_modules. */
const isRelativeOrUrl = (spec) =>
  spec.startsWith('.') ||
  spec.startsWith('/') ||
  spec.startsWith('http://') ||
  spec.startsWith('https://') ||
  spec.startsWith('data:') ||
  spec.startsWith('file:');

/** The node_modules package name of a bare specifier (scoped: two segments). */
const packageName = (spec) => {
  const parts = spec.split('/');
  return spec.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
};

/** Recursively collect .js files under dir (chunks/ included). */
function collectJsFiles(dir) {
  const files = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) files.push(...collectJsFiles(full));
    else if (entry.endsWith('.js')) files.push(full);
  }
  return files;
}

function main() {
  const outMainArg = process.argv[2] ?? 'out/main';
  const runtimeDepsArg = process.argv[3] ?? '.runtime-node-modules';
  const outMainDir = isAbsolute(outMainArg) ? outMainArg : resolve(appDir, outMainArg);
  const runtimeDepsDir = isAbsolute(runtimeDepsArg) ? runtimeDepsArg : resolve(appDir, runtimeDepsArg);

  if (!existsSync(outMainDir)) {
    console.error(`check-external-imports: ${outMainArg} does not exist — run the build first`);
    process.exit(1);
  }
  if (!existsSync(runtimeDepsDir)) {
    console.error(`check-external-imports: ${runtimeDepsArg} does not exist — run stage-runtime-deps.mjs first`);
    process.exit(1);
  }

  const files = collectJsFiles(outMainDir);
  if (!existsSync(join(outMainDir, 'chunks'))) {
    console.warn('check-external-imports: no chunks/ directory under out/main — expected from electron-vite');
  }

  /** spec -> Set of files (relative to outMainDir) referencing it. */
  const offenders = new Map();
  const addOffender = (spec, file) => {
    if (!offenders.has(spec)) offenders.set(spec, new Set());
    offenders.get(spec).add(file);
  };

  for (const file of files) {
    const code = readFileSync(file, 'utf8');
    const relFile = file.slice(outMainDir.length + 1);

    // 1) Static + dynamic imports via the lexer (comment-proof).
    const [imports] = parse(code, file);
    for (const imp of imports) {
      const spec = imp.n;
      if (!spec) continue; // import.meta etc.
      if (isRelativeOrUrl(spec) || nodeBuiltins.has(spec) || spec.startsWith('node:') || isElectron(spec)) continue;
      if (existsSync(join(runtimeDepsDir, packageName(spec), 'package.json'))) continue;
      addOffender(`${spec}${imp.d >= 0 ? ' (dynamic import)' : ''}`, relFile);
    }

    // 2) require() / __require() string literals on comment-stripped code.
    const stripped = stripComments(code);
    for (const match of stripped.matchAll(REQUIRE_RE)) {
      const spec = match[2];
      if (isRelativeOrUrl(spec) || nodeBuiltins.has(spec) || spec.startsWith('node:') || isElectron(spec)) continue;
      if (existsSync(join(runtimeDepsDir, packageName(spec), 'package.json'))) continue;
      addOffender(`${spec} (require)`, relFile);
    }
  }

  if (offenders.size > 0) {
    console.error(`check-external-imports: ${offenders.size} bare import(s) cannot resolve inside the packaged app:`);
    for (const [spec, fileSet] of offenders) {
      console.error(`  ${spec}`);
      for (const f of fileSet) console.error(`    in ${join(basename(outMainDir), f)}`);
    }
    process.exit(1);
  }

  console.log(
    `check-external-imports: OK — ${files.length} file(s) under ${outMainArg}, ` +
      `every bare import resolves (staged deps: ${readdirSync(runtimeDepsDir).join(', ')})`,
  );
}

export { stripComments, REQUIRE_RE };

if (import.meta.url === pathToFileURL(process.argv[1]).href) main();
