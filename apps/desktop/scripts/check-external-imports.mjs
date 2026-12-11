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
 *     regex-matched AFTER comments are stripped by a string-aware scanner
 *     (string and template contents are preserved: ajv's generated-code
 *     templates embed real runtime `require("ajv/dist/runtime/...")` strings
 *     whose packages are staged).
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
import { fileURLToPath } from 'node:url';
import { builtinModules } from 'node:module';
import { initSync, parse } from 'es-module-lexer';

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');

initSync();

/** Keywords after which a `/` starts a regex, not division. */
const REGEX_KEYWORDS = new Set([
  'return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void',
  'throw', 'case', 'do', 'else', 'yield', 'await',
]);

/**
 * Strip comments (line + block) while respecting string, template and regex
 * literals. String and template contents are PRESERVED (see header); regex
 * literals are blanked so quotes inside them cannot corrupt the scan.
 *
 * The regex-vs-division ambiguity is resolved with the previous significant
 * token. A `/` followed by `*` is always taken as a block comment: a regex
 * literal cannot start with an unescaped `*` (it would be written `/\*`),
 * while rollup output is full of `@__PURE__` annotation comments in exactly
 * that position (right after `=`).
 */
function stripComments(code) {
  let out = '';
  let i = 0;
  let mode = 'code'; // code | sq | dq | tpl | block | line
  /** Last significant token emitted in code mode: single char, keyword, or 'ident'. */
  let last = '';
  /** Stack of active template literals (each frame: `${...}` depth seen). */
  const tplStack = [];
  const n = code.length;

  const regexAllowed = (prev) => {
    if (prev === '') return true; // start of file
    if (REGEX_KEYWORDS.has(prev)) return true;
    if (prev === 'ident' || prev.length > 1) return false;
    return '([={!&|?:;+-*%<>~^'.includes(prev);
  };

  while (i < n) {
    const c = code[i];
    const c2 = code[i + 1];
    if (mode === 'code') {
      if (c === '/' && c2 === '/') { mode = 'line'; i += 2; continue; }
      if (c === '/' && c2 === '*') { mode = 'block'; i += 2; continue; }
      if (c === '/' && regexAllowed(last)) {
        // Regex literal: consume to the unescaped `/` (a `/` inside [...] does
        // not terminate), then the flag suffix.
        i++;
        let inClass = false;
        while (i < n) {
          const r = code[i];
          if (r === '\\') { i += 2; continue; }
          if (r === '[') inClass = true;
          else if (r === ']') inClass = false;
          else if (r === '/' && !inClass) break;
          i++;
        }
        while (i < n && /[a-z]/.test(code[i])) i++; // closing / + flags
        out += '/re/';
        last = 'ident';
        continue;
      }
      if (c === "'" || c === '"' || c === '`') {
        mode = c === "'" ? 'sq' : c === '"' ? 'dq' : 'tpl';
        if (c === '`') tplStack.push(0);
        out += c;
        last = 'ident';
        i++;
        continue;
      }
      if (c === '}' && tplStack.length > 0) {
        // Closes the innermost `${...}`: resume its template literal.
        out += c;
        mode = 'tpl';
        last = 'ident';
        i++;
        continue;
      }
      out += c;
      if (/[a-zA-Z_$]/.test(c)) {
        const start = i;
        while (i + 1 < n && /[a-zA-Z0-9_$]/.test(code[i + 1])) { out += code[i + 1]; i++; }
        const word = code.slice(start, i + 1);
        last = REGEX_KEYWORDS.has(word) ? word : 'ident';
      } else {
        last = c;
      }
      i++;
      continue;
    }
    if (mode === 'sq' || mode === 'dq') {
      const closer = mode === 'sq' ? "'" : '"';
      if (c === '\\') { out += code.slice(i, i + 2); i += 2; continue; }
      if (c === closer) { mode = 'code'; last = 'ident'; }
      out += c;
      i++;
      continue;
    }
    if (mode === 'tpl') {
      if (c === '\\') { out += code.slice(i, i + 2); i += 2; continue; }
      if (c === '`') { tplStack.pop(); mode = 'code'; last = 'ident'; out += c; i++; continue; }
      if (c === '$' && c2 === '{') {
        tplStack[tplStack.length - 1] += 1; // inside ${...} interpolation
        mode = 'code';
        out += '${';
        last = '{';
        i += 2;
        continue;
      }
      out += c;
      i++;
      continue;
    }
    if (mode === 'block') {
      if (c === '*' && c2 === '/') { mode = 'code'; last = 'ident'; i += 2; continue; }
      out += c === '\n' ? '\n' : ' ';
      i++;
      continue;
    }
    if (mode === 'line') {
      if (c === '\n') { mode = 'code'; out += '\n'; }
      i++;
      continue;
    }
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

main();
