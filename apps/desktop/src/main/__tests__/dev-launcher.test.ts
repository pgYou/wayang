import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * `pnpm run dev` 启动壳（scripts/dev.mjs）：dev 的运行期数据与日志经
 * `WAYANG_DESKTOP_*` env 指进仓库目录，electron-vite 原样拉起。黑盒跑法：
 * PATH 上放一个假的 electron-vite，记下它收到的参数与 env 后退出。
 */

const appDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const repoRoot = join(appDir, '..', '..');
const launcher = join(appDir, 'scripts', 'dev.mjs');
const devRoot = join(repoRoot, '.wayang-desktop');

let tmp = '';
let stubOut = '';
let stubBin = '';

/** A stand-in `electron-vite` on PATH: records its argv and the override env, then exits 7. */
function installStub(): void {
  const stub = join(stubBin, 'electron-vite');
  writeFileSync(
    stub,
    ['#!/bin/sh', `{ echo "argv: $*"; env | grep '^WAYANG_DESKTOP_' | sort; } > "$STUB_OUT"`, 'exit 7', ''].join('\n'),
  );
  chmodSync(stub, 0o755);
}

/** The test runner's env minus any WAYANG_DESKTOP_* left over from the shell. */
function cleanEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const name of Object.keys(env)) {
    if (name.startsWith('WAYANG_DESKTOP_')) delete env[name];
  }
  return env;
}

function runLauncher(options: { args?: string[]; env?: NodeJS.ProcessEnv; path?: string } = {}) {
  return spawnSync(process.execPath, [launcher, ...(options.args ?? [])], {
    cwd: appDir,
    encoding: 'utf8',
    env: {
      ...cleanEnv(),
      PATH: options.path ?? `${stubBin}${delimiter}${process.env.PATH ?? ''}`,
      STUB_OUT: stubOut,
      ...options.env,
    },
  });
}

/** What the stub electron-vite was handed. */
function recorded(): { argv: string; env: Record<string, string> } {
  const lines = readFileSync(stubOut, 'utf8').trim().split('\n');
  const argv = lines.find((line) => line.startsWith('argv: '))?.slice('argv: '.length);
  const env: Record<string, string> = {};
  for (const line of lines) {
    const eq = line.indexOf('=');
    if (eq > 0 && line.startsWith('WAYANG_DESKTOP_')) env[line.slice(0, eq)] = line.slice(eq + 1);
  }
  return { argv: argv ?? '', env };
}

describe('dev launcher (scripts/dev.mjs)', () => {
  beforeAll(() => {
    tmp = mkdtempSync(join(tmpdir(), 'wayang-dev-launcher-'));
    stubBin = join(tmp, 'bin');
    mkdirSync(stubBin);
    stubOut = join(tmp, 'stub.out');
    installStub();
  });

  afterAll(() => {
    rmSync(tmp, { recursive: true, force: true });
  });

  it('points dev data, logs and caches at the directory inside the repo', () => {
    const result = runLauncher();
    // The child's exit code is passed through.
    expect(result.status).toBe(7);
    expect(recorded().env).toEqual({
      WAYANG_DESKTOP_USER_DATA: join(devRoot, 'data'),
      WAYANG_DESKTOP_LOGS: join(devRoot, 'logs'),
      WAYANG_DESKTOP_CACHES: join(devRoot, 'caches'),
    });
  });

  it('starts electron-vite dev and passes extra arguments through', () => {
    runLauncher({ args: ['--sourcemap', '--rendererOnly'] });
    expect(recorded().argv).toBe('dev --sourcemap --rendererOnly');
  });

  it('prints where the data and logs go', () => {
    const result = runLauncher();
    expect(result.stdout).toContain(`[dev] WAYANG_DESKTOP_USER_DATA: ${join(devRoot, 'data')}`);
    expect(result.stdout).toContain(`[dev] WAYANG_DESKTOP_LOGS: ${join(devRoot, 'logs')}`);
  });

  it('keeps an override that is already set (swap one directory without editing the script)', () => {
    runLauncher({ env: { WAYANG_DESKTOP_LOGS: '/elsewhere/logs' } });
    expect(recorded().env.WAYANG_DESKTOP_LOGS).toBe('/elsewhere/logs');
    expect(recorded().env.WAYANG_DESKTOP_USER_DATA).toBe(join(devRoot, 'data'));
  });

  it('fails with a diagnostic when electron-vite is not on PATH', () => {
    const noBin = join(tmp, 'no-bin');
    mkdirSync(noBin);
    const result = runLauncher({ path: noBin });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('[dev]');
  });

  it('is what `pnpm run dev` executes, and the dev directory is ignored by git', () => {
    const pkg = JSON.parse(readFileSync(join(appDir, 'package.json'), 'utf-8')) as { scripts: Record<string, string> };
    expect(pkg.scripts.dev).toBe('node scripts/dev.mjs');
    const gitignore = readFileSync(join(repoRoot, '.gitignore'), 'utf-8');
    expect(gitignore).toContain('.wayang-desktop/');
  });
});
