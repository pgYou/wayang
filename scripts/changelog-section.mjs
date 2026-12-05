#!/usr/bin/env node
/**
 * 打印 CHANGELOG 文件里某个版本段落的正文（不含标题行，到下一个 `## ` 为止）。
 * 发版 workflow 由此生成 GitHub Release 的说明 / 校验段落存在；CHANGELOG 已按实际交付
 * 校准是发版前置条件，所以找不到段落时以非零退出，让发布停在这里。
 *
 * CHANGELOG 按产品放在各自子包内（AGENTS.md「版本迭代流程」）：
 *   node scripts/changelog-section.mjs <version> apps/cli/CHANGELOG.md      # release.yml：v* tag
 *   node scripts/changelog-section.mjs <version> apps/desktop/CHANGELOG.md  # desktop-release.yml：desktop-v* tag
 * 第二个参数是文件路径（相对当前目录）；省略时读仓库根的 CHANGELOG.md——它现在只是拆分指引，
 * 不承载版本段落，所以发版 workflow 都显式传子包路径。
 *
 * 退出码：0 找到并打印；1 没有该版本段落或段落为空；2 用法错误。
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const [version, file = 'CHANGELOG.md'] = process.argv.slice(2);
if (!version) {
  console.error('usage: changelog-section.mjs <version> [changelog.md]');
  process.exit(2);
}

// 报错按传入路径点名（两个子包的文件同名 CHANGELOG.md，只报 basename 分不清是谁）。
const path = resolve(file);
const name = file;
const lines = readFileSync(path, 'utf8').split('\n');

// 标题形如 `## v1.0.0` 或 `## v1.0.0 (2026-12-01)`：版本号后面必须是空白或行尾，
// 否则 `v1.0.0` 会误中 `v1.0.01`、`v1.0.0-beta.1`。
const escaped = version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const heading = new RegExp(`^## v${escaped}(\\s|$)`);

const start = lines.findIndex((line) => heading.test(line));
if (start < 0) {
  console.error(`${name} has no section for v${version} — calibrate the changelog before releasing`);
  process.exit(1);
}
let end = lines.findIndex((line, i) => i > start && /^## /.test(line));
if (end < 0) end = lines.length;

const body = lines.slice(start + 1, end).join('\n').trim();
if (!body) {
  console.error(`the v${version} section of ${name} is empty`);
  process.exit(1);
}
process.stdout.write(`${body}\n`);
