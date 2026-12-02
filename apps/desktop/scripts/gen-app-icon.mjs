#!/usr/bin/env node

/**
 * 从品牌标（`assets/logo/wayang-mark-icon.svg`，深色底 W）生成 macOS 应用图标。
 *
 * 源头只有那一个 svg，本脚本从它派生三个产物（都提交入库）：
 *
 *   assets/logo/wayang-app-icon-1024.png       1024×1024 母版（icns 的来源）
 *   assets/logo/wayang-app-icon.icns           icns 全套（16 → 1024，共 10 档）
 *   assets/logo/wayang-app-icon-dev-1024.png   dev 变体：左上角一条 DEV 缎带
 *
 * 留边：macOS 不给自定义图标套圆角遮罩，图标网格里圆角方块只占画布的
 * 824/1024。源标是满幅的，这里缩到 824、四边各留 100，和 Dock 里的邻居等大。
 *
 * dev 变体只给 dev 进程的 Dock 图标用（`src/main/app-icon.ts`）：dev 跑的是
 * node_modules 里的 Electron.app，和打包版同时开着时靠这条缎带分得清。缎带上
 * 的字用系统字体渲染（产物入库后不再依赖字体）。
 *
 * 打包不跑这个脚本（产物已入库），标变了才手工重跑：
 *
 *   node scripts/gen-app-icon.mjs
 *
 * 依赖 macOS 自带的 sips / iconutil，以及 Google Chrome（无头渲染 svg；
 * 装在别处用 CHROME_BIN 指定）。
 */

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = resolve(appDir, '../..');

const SOURCE_SVG = join(repoRoot, 'assets/logo/wayang-mark-icon.svg');
const OUT_PNG = join(repoRoot, 'assets/logo/wayang-app-icon-1024.png');
const OUT_ICNS = join(repoRoot, 'assets/logo/wayang-app-icon.icns');
const OUT_DEV_PNG = join(repoRoot, 'assets/logo/wayang-app-icon-dev-1024.png');

// Chrome 的临时 profile 与 iconset 的中转目录：放 node_modules 里——在
// workspace 内，又不会被提交。
const scratchRoot = join(appDir, 'node_modules/.cache/wayang-gen-app-icon');

/** 画布 1024；Apple 的 macOS 图标网格：圆角方块 824，四边各留 100。 */
const CANVAS = 1024;
const ART = 824;
const MARGIN = (CANVAS - ART) / 2;

/** dev 缎带：琥珀色配深色字，和品牌的冷色系拉开，一眼看得出是标记而不是设计的一部分。 */
const RIBBON = '#f59e0b';
const INK = '#0b1020';
const FONT = `font-family="-apple-system, 'Helvetica Neue', Helvetica, Arial, sans-serif" font-weight="700"`;

/** icns 的 10 档表示：[点尺寸, 倍率]。 */
const REPRESENTATIONS = [
  [16, 1],
  [16, 2],
  [32, 1],
  [32, 2],
  [128, 1],
  [128, 2],
  [256, 1],
  [256, 2],
  [512, 1],
  [512, 2],
];

const CHROME_CANDIDATES = [
  process.env.CHROME_BIN,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  join(homedir(), 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome'),
].filter(Boolean);

/** 源标的 viewBox 宽度 → 缩放到 ART 的比例。 */
function markScale(mark) {
  const viewBox = mark.match(/\bviewBox="0 0 (\d+) (\d+)"/);
  if (!viewBox) throw new Error('mark svg has no viewBox="0 0 w h"');
  return ART / Number(viewBox[1]);
}

/** 源 svg 的内容按 viewBox 缩放到 ART、居中放进画布，返回包好的 <g>。 */
function insetMark(mark) {
  const inner = mark.replace(/^<svg\b[^>]*>/, '').replace(/<\/svg>\s*$/, '');
  return `<g transform="translate(${MARGIN} ${MARGIN}) scale(${markScale(mark)})">${inner.trim()}</g>`;
}

/**
 * 左上角的 DEV 缎带：斜跨圆角方块的那个角，裁在方块内（圆角半径跟着源标
 * rect 的 rx 走），字顺着缎带方向排。
 */
function devRibbon(mark) {
  const radius = Number(mark.match(/<rect[^>]*\brx="(\d+)"/)?.[1] ?? 0) * markScale(mark);
  const near = 220; // 缎带靠角的那条边离角的距离（沿边量）
  const far = 400; // 远的那条边
  return (
    `<defs><clipPath id="mark"><rect x="${MARGIN}" y="${MARGIN}" width="${ART}" height="${ART}" rx="${radius}"/></clipPath></defs>` +
    `<g clip-path="url(#mark)"><polygon points="${MARGIN},${MARGIN + near} ${MARGIN + near},${MARGIN} ${MARGIN + far},${MARGIN} ${MARGIN},${MARGIN + far}" fill="${RIBBON}"/></g>` +
    `<g transform="translate(${MARGIN + (near + far) / 4} ${MARGIN + (near + far) / 4}) rotate(-45)" ${FONT} text-anchor="middle">` +
    `<text font-size="84" fill="${INK}" dominant-baseline="central" letter-spacing="4">DEV</text></g>`
  );
}

/** 1024×1024 的 svg 文档。 */
function svgDocument(body) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${CANVAS} ${CANVAS}" width="${CANVAS}" height="${CANVAS}">${body}</svg>`;
}

/** 无头 Chrome 把 svg 画成透明底的 CANVAS×CANVAS png。 */
function renderPng(svg, outPng) {
  const chrome = CHROME_CANDIDATES.find((candidate) => existsSync(candidate));
  if (!chrome) {
    throw new Error(`找不到 Google Chrome（用于渲染 svg）。已找过：\n  ${CHROME_CANDIDATES.join('\n  ')}\n装在别处请用 CHROME_BIN 指定。`);
  }
  const profileDir = join(scratchRoot, 'chrome-profile');
  mkdirSync(profileDir, { recursive: true });
  const url = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  const args = [
    '--headless=new',
    `--user-data-dir=${profileDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--hide-scrollbars',
    '--force-device-scale-factor=1',
    `--window-size=${CANVAS},${CANVAS}`,
    '--default-background-color=00000000',
    `--screenshot=${outPng}`,
    url,
  ];
  try {
    // stdout / stderr 只在失败时才有用，平时丢掉（Chrome 会刷启动噪音）。
    execFileSync(chrome, args, { timeout: 60_000, stdio: ['ignore', 'ignore', 'pipe'] });
  } catch (err) {
    const detail = err.stderr ? `\n${String(err.stderr).trim()}` : '';
    throw new Error(`Chrome 渲染失败：${err.message}${detail}`, { cause: err });
  }
}

/** sips 读出的尺寸 / alpha 信息。 */
function pngInfo(png) {
  const out = execFileSync('sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', '-g', 'hasAlpha', png], { encoding: 'utf8' });
  const pick = (key) => out.split('\n').find((line) => line.trim().startsWith(key))?.split(':')[1]?.trim();
  return { width: Number(pick('pixelWidth')), height: Number(pick('pixelHeight')), hasAlpha: pick('hasAlpha') === 'yes' };
}

/** 由母版逐档缩出 iconset，再交给 iconutil 合成 icns。 */
function buildIcns(masterPng) {
  const iconset = join(scratchRoot, 'wayang-app-icon.iconset');
  rmSync(iconset, { recursive: true, force: true });
  mkdirSync(iconset, { recursive: true });
  for (const [points, scale] of REPRESENTATIONS) {
    const px = points * scale;
    const name = scale === 1 ? `icon_${points}x${points}.png` : `icon_${points}x${points}@2x.png`;
    execFileSync('sips', ['-z', String(px), String(px), masterPng, '--out', join(iconset, name)], { stdio: 'ignore' });
  }
  execFileSync('iconutil', ['-c', 'icns', iconset, '-o', OUT_ICNS], { stdio: 'inherit' });
}

function main() {
  const mark = readFileSync(SOURCE_SVG, 'utf8');
  const inset = insetMark(mark);
  try {
    renderPng(svgDocument(inset), OUT_PNG);
    renderPng(svgDocument(inset + devRibbon(mark)), OUT_DEV_PNG);
    for (const png of [OUT_PNG, OUT_DEV_PNG]) {
      const info = pngInfo(png);
      if (info.width !== CANVAS || info.height !== CANVAS || !info.hasAlpha) {
        throw new Error(`母版不对：要 ${CANVAS}×${CANVAS} 带透明通道，得到 ${info.width}×${info.height} alpha=${info.hasAlpha}（${png}）`);
      }
    }
    buildIcns(OUT_PNG);
  } finally {
    rmSync(scratchRoot, { recursive: true, force: true });
  }
  for (const file of [OUT_PNG, OUT_DEV_PNG]) console.log(`generated ${relative(repoRoot, file)} (${infoLine(file)})`);
  console.log(`generated ${relative(repoRoot, OUT_ICNS)} (${statSync(OUT_ICNS).size} bytes, ${REPRESENTATIONS.length} representations)`);
}

function infoLine(file) {
  const { width, height } = pngInfo(file);
  return `${width}×${height}, ${statSync(file).size} bytes`;
}

main();
