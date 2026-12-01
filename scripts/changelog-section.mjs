#!/usr/bin/env node
/**
 * 打印 CHANGELOG.md 里某个版本段落的正文（不含标题行，到下一个 `## ` 为止）。
 * 发版 workflow 由此生成 GitHub Release 的说明；CHANGELOG 已按实际交付校准是发版
 * 前置条件，所以找不到段落时以非零退出，让发布停在这里。
 *
 *   node scripts/changelog-section.mjs <version> [changelog.md]
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const [version, file = 'CHANGELOG.md'] = process.argv.slice(2);
if (!version) {
  console.error('usage: changelog-section.mjs <version> [changelog.md]');
  process.exit(2);
}

const lines = readFileSync(resolve(file), 'utf8').split('\n');

// 标题形如 `## v1.0.0` 或 `## v1.0.0 (2026-12-01)`：版本号后面必须是空白或行尾，
// 否则 `v1.0.0` 会误中 `v1.0.01`、`v1.0.0-beta.1`。
const escaped = version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const heading = new RegExp(`^## v${escaped}(\\s|$)`);

const start = lines.findIndex((line) => heading.test(line));
if (start < 0) {
  console.error(`CHANGELOG.md has no section for v${version} — calibrate the changelog before releasing`);
  process.exit(1);
}
let end = lines.findIndex((line, i) => i > start && /^## /.test(line));
if (end < 0) end = lines.length;

const body = lines.slice(start + 1, end).join('\n').trim();
if (!body) {
  console.error(`the v${version} section of CHANGELOG.md is empty`);
  process.exit(1);
}
process.stdout.write(`${body}\n`);
