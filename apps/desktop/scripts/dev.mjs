#!/usr/bin/env node
/**
 * `pnpm run dev` 的启动壳：把 dev 运行期的数据与日志收进仓库目录下的
 * `.wayang-desktop/`（已 gitignore），不再写 Electron 的默认目录
 * （`~/Library/Application Support/@wayang-ai/desktop`、`~/Library/Logs/…`）。
 * 每个 checkout 各有一份——两份 worktree 可以同时跑 dev（单实例锁在
 * userData 里，也就各自独立）。
 *
 * 只做三件事：算出绝对路径、经 `WAYANG_DESKTOP_*` env 交给应用、拉起
 * `electron-vite dev`（参数原样透传，退出码与信号跟随）。建立目录与
 * Electron 侧的重定向都在应用代码里（`src/shared/platform-config.ts`），
 * 这里不重复实现。已经设好的 `WAYANG_DESKTOP_*` 原样保留（临时换个目录
 * 调试不用改脚本）；绕过本脚本直接跑 `electron-vite dev` 就是默认目录。
 *
 * 需要经 `pnpm run dev` 启动：electron-vite 是从 PATH 上找到的。
 */

import { spawn } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// scripts/ → apps/desktop → apps → 仓库根（与 electron.vite.config.ts 的 `../..` 同一个假设）。
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

/** dev 运行期目录；对应仓库根 .gitignore 的 `.wayang-desktop/`。 */
const devRoot = join(repoRoot, '.wayang-desktop');

/** env 名 → 目录：应用侧由 platform-config 的 ENV_OVERRIDES 读同名 env。 */
const DEV_DIRS = {
  WAYANG_DESKTOP_USER_DATA: join(devRoot, 'data'),
  WAYANG_DESKTOP_LOGS: join(devRoot, 'logs'),
  WAYANG_DESKTOP_CACHES: join(devRoot, 'caches'),
};

const env = { ...process.env };
for (const [name, dir] of Object.entries(DEV_DIRS)) {
  env[name] ??= dir;
  console.log(`[dev] ${name}: ${env[name]}`);
}

const child = spawn('electron-vite', ['dev', ...process.argv.slice(2)], { stdio: 'inherit', env });

child.on('error', (err) => {
  if (err.code === 'ENOENT') {
    console.error('[dev] PATH 上找不到 electron-vite —— 请经 `pnpm run dev` 启动（pnpm 会把 node_modules/.bin 加进 PATH）');
  } else {
    console.error(`[dev] electron-vite 没能启动：${err.message}`);
  }
  process.exit(1);
});

// 父进程（pnpm / turbo）只把信号发给本进程，转发给 electron-vite；
// 终端里的 Ctrl-C 两者都直接收到，转发是多余的但无害。
const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'];
for (const signal of SIGNALS) {
  process.on(signal, () => child.kill(signal));
}

child.on('exit', (code, signal) => {
  if (signal) {
    // 以同一个信号退出：父进程看到的结束原因与直接跑 electron-vite 时一致。
    for (const name of SIGNALS) process.removeAllListeners(name);
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 1);
});
