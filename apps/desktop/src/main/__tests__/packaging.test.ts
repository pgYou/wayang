import { describe, it, expect } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import builderConfig from '../../../electron-builder.config';

/**
 * Packaging config pin tests (§2.10, 4.4 域四): the electron-builder setup is
 * verified at the file level — appId / productName / output dir, the
 * arm64-only dmg target, the ad-hoc signing shape, the whole-directory
 * asarUnpack of out/main/** (chunk-hash-named entries make manifest-style
 * unpack silently stale), the committed app icon (generated from the mark
 * svg), the runtime dependency set (the bundle's ajv runtime requires), the
 * dist scripts and their root-level turbo entry.
 */

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = join(here, '../../..');
const repoRoot = join(pkgRoot, '../..');
const desktopSrcRoot = join(here, '../..');

const pkg = JSON.parse(readFileSync(join(pkgRoot, 'package.json'), 'utf-8')) as {
  version: string;
  main: string;
  scripts: Record<string, string>;
  dependencies: Record<string, string>;
  devDependencies: Record<string, string>;
  build?: unknown;
};

const turbo = JSON.parse(readFileSync(join(repoRoot, 'turbo.json'), 'utf-8')) as {
  tasks: Record<string, { dependsOn?: string[]; cache?: boolean } | undefined>;
};
const rootScripts = (JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf-8')) as {
  scripts: Record<string, string>;
}).scripts;

if (!builderConfig.mac) throw new Error('electron-builder.config.ts has no mac section');
const mac = builderConfig.mac;

/** ICNS: the `icns` magic, then type(4) + length(4) entries through the end of the file. */
function icnsTypes(icns: Buffer): string[] {
  expect(icns.subarray(0, 4).toString('latin1')).toBe('icns');
  const types: string[] = [];
  for (let offset = 8; offset + 8 <= icns.length; ) {
    types.push(icns.subarray(offset, offset + 4).toString('latin1'));
    offset += icns.readUInt32BE(offset + 4);
  }
  return types;
}

/** PNG IHDR: width / height are big-endian u32 at offsets 16 / 20; the color type (6 = RGBA) at 25. */
function pngHeader(png: Buffer): { width: number; height: number; colorType: number } {
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20), colorType: png.readUInt8(25) };
}

describe('electron-builder packaging config (§2.10, 4.4 域四)', () => {
  it('lives in electron-builder.config.ts — package.json carries no second copy', () => {
    expect(pkg.build).toBeUndefined();
  });

  it('points main at the built output entry', () => {
    expect(pkg.main).toBe('./out/main/index.js');
  });

  it('pins appId / productName / output dir', () => {
    expect(builderConfig.appId).toBe('ai.wayang.desktop');
    expect(builderConfig.productName).toBe('Wayang');
    expect(builderConfig.directories?.output).toBe('release');
  });

  it('targets only the arm64 dmg (Apple Silicon macOS)', () => {
    expect(mac.target).toEqual([{ target: 'dmg', arch: ['arm64'] }]);
    expect(builderConfig.artifactName).toBe('${productName}-${version}-${arch}.${ext}');
  });

  it('signs ad-hoc without hardened runtime — the no-certificate shape', () => {
    // electron-builder 26 skips signing entirely when no identity is found;
    // ad-hoc keeps the bundle's signature self-consistent after it rewrote Info.plist.
    expect(mac.identity).toBe('-');
    expect(mac.hardenedRuntime).toBe(false);
  });

  it('packs out/ as the app payload plus the staged runtime node_modules', () => {
    expect(builderConfig.files).toContain('out/**');
    // The ajv runtime closure is staged deterministically (electron-builder's
    // auto collection drops workspace-hoisted deps on some environments).
    expect(builderConfig.files).toContainEqual({ from: '.runtime-node-modules', to: 'node_modules', filter: ['**/*'] });
  });

  it('unpacks the whole out/main directory — fork/spawn entries must not live in the archive', () => {
    // utility-entry.js and mcp-bridge-entry.js are forked/spawned by path;
    // build chunks carry hash names, so per-file manifests go silently
    // stale. Only the whole-directory pattern is stable (§2.10).
    const unpack = builderConfig.asarUnpack;
    const patterns = Array.isArray(unpack) ? unpack : unpack ? [unpack] : [];
    expect(patterns).toContain('out/main/**');
    for (const pattern of patterns) {
      expect(pattern).not.toMatch(/chunk-|utility-entry|mcp-bridge-entry/);
    }
  });

  it('ships the committed app icon — the full icns generated from the mark svg', () => {
    const icon = mac.icon;
    if (!icon) throw new Error('mac.icon is not set');
    expect(icon).toBe('../../assets/logo/wayang-app-icon.icns');
    const iconPath = join(pkgRoot, icon);
    expect(iconPath.startsWith(join(repoRoot, 'assets/logo'))).toBe(true);
    // All ten image representations, 16 px (ic04) through 1024 px (ic10); the
    // trailing `info` entry is iconutil's metadata, not an image.
    const types = icnsTypes(readFileSync(iconPath)).filter((type) => type !== 'info');
    expect(types).toHaveLength(10);
    for (const type of ['ic04', 'ic09', 'ic10']) expect(types).toContain(type);
    // Generated from the single brand source; packaging itself never runs the generator.
    expect(existsSync(join(pkgRoot, 'scripts/gen-app-icon.mjs'))).toBe(true);
    expect(existsSync(join(repoRoot, 'assets/logo/wayang-mark-icon.svg'))).toBe(true);
  });

  it('keeps the 1024px transparent masters: the icns source and the DEV-ribbon variant dev shows in the Dock', () => {
    for (const file of ['wayang-app-icon-1024.png', 'wayang-app-icon-dev-1024.png']) {
      const master = readFileSync(join(repoRoot, 'assets/logo', file));
      expect(pngHeader(master), file).toEqual({ width: 1024, height: 1024, colorType: 6 });
    }
  });

  it('declares only the runtime dependency set — the ajv modules the bundle requires', () => {
    // electron-vite bundles everything; the only runtime requires left in
    // out/main are ajv's generated-code lookups, so the packaged app ships
    // exactly ajv + ajv-formats (everything else is a devDependency).
    expect(Object.keys(pkg.dependencies).sort()).toEqual(['ajv', 'ajv-formats']);
    expect(pkg.devDependencies['electron-builder']).toBeDefined();
  });

  it('wires dist scripts through the build, the dep staging, the bare-import self check and the explicit config (dmg + dir smoke)', () => {
    const tail = ' && node scripts/stage-runtime-deps.mjs && node scripts/check-external-imports.mjs && electron-builder --mac';
    expect(pkg.scripts.dist).toBe(`pnpm run build${tail} --config electron-builder.config.ts`);
    expect(pkg.scripts['dist:dir']).toBe(`pnpm run build${tail} --dir --config electron-builder.config.ts`);
  });

  it('guards the dist chain with the post-build self check, after staging and before electron-builder', () => {
    // issue #132: claude-agent-sdk used to be force-externalized while nothing
    // shipped it — the packaged app crashed the claude-code worker on a bare
    // import nothing could resolve. check-external-imports.mjs fails dist if
    // out/main ever regresses to that shape (the SDK is inlined now).
    expect(existsSync(join(pkgRoot, 'scripts/check-external-imports.mjs'))).toBe(true);
    for (const script of [pkg.scripts.dist, pkg.scripts['dist:dir']]) {
      const staging = script.indexOf('node scripts/stage-runtime-deps.mjs');
      const check = script.indexOf('node scripts/check-external-imports.mjs');
      const builder = script.indexOf('electron-builder');
      expect(staging).toBeGreaterThan(-1);
      expect(check).toBeGreaterThan(staging);
      expect(builder).toBeGreaterThan(check);
    }
  });

  it('exposes both dist entry points from the repo root, after the upstream builds', () => {
    // desktop's build copies the MCP bridge out of apps/cli/dist — an edge the
    // dependency graph cannot see, spelled out as @wayang-ai/cli#build.
    const task = { dependsOn: ['^build', '@wayang-ai/cli#build'], cache: false };
    expect(turbo.tasks.dist).toEqual(task);
    expect(turbo.tasks['dist:dir']).toEqual(task);
    expect(rootScripts['desktop:dist']).toBe('turbo run dist --filter=@wayang-ai/desktop');
    expect(rootScripts['desktop:dist:dir']).toBe('turbo run dist:dir --filter=@wayang-ai/desktop');
  });

  it('stages the full ajv runtime closure into node_modules layout', () => {
    // Integration: run the stager into a scratch dir and verify the tree the
    // bundle's generated requires will resolve against — ajv v8 with the
    // validation_error runtime entry, ajv-formats with the formats module,
    // and the transitive leaves.
    const out = mkdtempSync(join(tmpdir(), 'wayang-stage-'));
    try {
      execFileSync('node', [join(pkgRoot, 'scripts/stage-runtime-deps.mjs'), out], { cwd: desktopSrcRoot });
      expect(existsSync(join(out, 'ajv/package.json'))).toBe(true);
      expect(existsSync(join(out, 'ajv/dist/runtime/validation_error.js'))).toBe(true);
      expect(JSON.parse(readFileSync(join(out, 'ajv/package.json'), 'utf-8')).version).toMatch(/^8\./);
      expect(existsSync(join(out, 'ajv-formats/package.json'))).toBe(true);
      expect(existsSync(join(out, 'ajv-formats/dist/formats.js'))).toBe(true);
      for (const leaf of ['fast-deep-equal', 'fast-uri', 'json-schema-traverse', 'require-from-string']) {
        expect(existsSync(join(out, leaf, 'package.json'))).toBe(true);
      }
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  });

  it('keeps the staging dir out of version control', () => {
    const gitignore = readFileSync(join(repoRoot, '.gitignore'), 'utf-8');
    expect(gitignore).toContain('apps/desktop/.runtime-node-modules/');
  });
});

describe('check-external-imports.mjs (issue #132 post-build self check)', () => {
  const script = join(pkgRoot, 'scripts/check-external-imports.mjs');

  /** Build a scratch scenario: out/main with files, and a staged deps dir. */
  function scenario(files: Array<{ path: string; code: string }>, staged: string[]) {
    const root = mkdtempSync(join(tmpdir(), 'wayang-selfcheck-'));
    const outMain = join(root, 'main');
    const deps = join(root, 'runtime-node-modules');
    mkdirSync(outMain, { recursive: true });
    mkdirSync(deps, { recursive: true });
    for (const { path, code } of files) {
      const full = join(outMain, path);
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, code);
    }
    for (const name of staged) {
      const pkgDir = join(deps, name);
      mkdirSync(pkgDir, { recursive: true });
      writeFileSync(join(pkgDir, 'package.json'), '{}');
    }
    return { root, outMain, deps };
  }

  function run(outMain: string, deps: string) {
    return spawnSync(process.execPath, [script, outMain, deps], { encoding: 'utf8' });
  }

  it('passes when inlined code references only builtins, electron, relative paths, staged deps and comment noise', () => {
    // The inlined-bundle shape after #132: no bare import except packages the
    // app ships (ajv closure). Comment text (require('micromatch')) and
    // template strings of ajv's runtime codegen must not be mistaken for
    // code — the regex version of this check misreported ~10 packages.
    // The relative-import line is composed via `relImportCall` so the repo
    // boundary lint (which greps raw dynamic-import literals in src/) does
    // not read it as a relative import of THIS test file.
    const relImportCall = `imp${'ort'}('./chunks/sdk-abc.js')`;
    const { outMain, deps, root } = scenario(
      [
        {
          path: 'utility-entry.js',
          code: [
            "import { app } from 'electron';",
            "import { join } from 'node:path';",
            `const sdk = await ${relImportCall};`,
            "const nodeFs = await import('fs');",
            "var compiled = helper`require(\"ajv/dist/runtime/validation_error\").default`;",
            '/**',
            " * Docs: const mm = require('micromatch'); // from 'yaml'",
            ' */',
            'export default app;',
          ].join('\n'),
        },
        {
          path: 'chunks/sdk-abc.js',
          code: "export const version = '0.2.98';\n",
        },
      ],
      ['ajv'],
    );
    try {
      const result = run(outMain, deps);
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain('check-external-imports: OK');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('fails with a non-zero exit listing the missing bare package and its file (#132 regression shape)', () => {
    const { outMain, deps, root } = scenario(
      [
        {
          path: 'utility-entry.js',
          code: "const sdk = await import('@anthropic-ai/claude-agent-sdk');\n",
        },
      ],
      ['ajv'],
    );
    try {
      const result = run(outMain, deps);
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain('@anthropic-ai/claude-agent-sdk (dynamic import)');
      expect(result.stderr).toContain('utility-entry.js');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('resolves scoped specifiers to the first two segments', () => {
    // '@scope/staged/sub' resolves via runtime-node-modules/@scope/staged;
    // '@scope/missing/sub' is reported under its scoped package name.
    const ok = scenario(
      [{ path: 'index.js', code: "await import('@scope/staged/sub');\n" }],
      ['@scope/staged'],
    );
    const missing = scenario(
      [{ path: 'index.js', code: "await import('@scope/missing/sub');\n" }],
      ['@scope/staged'],
    );
    try {
      expect(run(ok.outMain, ok.deps).status).toBe(0);
      const result = run(missing.outMain, missing.deps);
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain('@scope/missing/sub');
    } finally {
      rmSync(ok.root, { recursive: true, force: true });
      rmSync(missing.root, { recursive: true, force: true });
    }
  });

  it('detects require() calls in code but not inside comments', () => {
    // A real require (rollup's __require is createRequire at runtime) of an
    // unstaged package fails the check; the same text in a comment passes.
    const failing = scenario(
      [
        {
          path: 'index.js',
          code: "var mm = require('micromatch');\n// const noise = require('picomatch');\n",
        },
      ],
      ['ajv'],
    );
    const passing = scenario(
      [
        {
          path: 'index.js',
          code: "// const mm = require('micromatch');\nvar mm = require('ajv');\n",
        },
      ],
      ['ajv'],
    );
    try {
      const result = run(failing.outMain, failing.deps);
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain('micromatch (require)');
      expect(result.stderr).not.toContain('picomatch');
      expect(run(passing.outMain, passing.deps).status).toBe(0);
    } finally {
      rmSync(failing.root, { recursive: true, force: true });
      rmSync(passing.root, { recursive: true, force: true });
    }
  });
});
