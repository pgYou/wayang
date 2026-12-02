/**
 * electron-builder 配置（desktop-app-design §2.10）。
 *
 * 脚本里用 `--config electron-builder.config.ts` 显式加载：electron-builder 只认
 * package.json 的 `build` 字段或 electron-builder.{js,ts,…}；单独的配置文件是为了
 * 带上注释（package.json 里写不了）。
 *
 * 目标只有 Apple Silicon macOS 的 dmg；x64 / universal / Windows / Linux 不做。
 */

import type { Configuration } from 'electron-builder';
import desktopPackage from './package.json';
import cliPackage from '../cli/package.json';

/**
 * desktop 与 CLI 的版本必须一致：发布 workflow 以 `apps/cli` 的版本核对 tag，而
 * dmg 的文件名和 Info.plist 跟着 desktop 的版本走——两边一旦分叉，发出去的安装包
 * 就挂在了错误的发布版本下。
 */
export function assertVersionsAligned(desktopVersion: string, cliVersion: string): void {
  if (desktopVersion !== cliVersion) {
    throw new Error(
      `@wayang-ai/desktop ${desktopVersion} 与 @wayang-ai/cli ${cliVersion} 版本不一致：先对齐再打包`,
    );
  }
}

assertVersionsAligned(desktopPackage.version, cliPackage.version);

const config: Configuration = {
  appId: 'ai.wayang.desktop',
  productName: 'Wayang',
  // electron-builder 不会自己把 productName 写进打包后的 package.json；应用名
  // （userData 目录 `Application Support/Wayang`）取的是它。
  extraMetadata: { productName: 'Wayang' },
  directories: { output: 'release' },
  artifactName: '${productName}-${version}-${arch}.${ext}',
  files: [
    'out/**',
    {
      // 运行期 node_modules：electron-vite 把源码全部内联进 out/，只剩 ajv 生成代码
      // 在运行期 require 裸包名。scripts/stage-runtime-deps.mjs 按解析闭包把这几个包
      // 复制到 .runtime-node-modules/，这里整棵放进包内的 node_modules（electron-builder
      // 自己收集依赖在这个 workspace 布局下不稳定，不依赖它）。
      from: '.runtime-node-modules',
      to: 'node_modules',
      filter: ['**/*'],
    },
  ],
  // 整目录解包：utility 入口与 MCP 桥以构建哈希 chunk 命名，按清单写 unpack 会随
  // 哈希漂移静默失效；fork / spawn 需要物理文件。
  asarUnpack: ['out/main/**'],
  mac: {
    category: 'public.app-category.developer-tools',
    // 只出 arm64 的 dmg（产物名带 -arm64）。
    target: [{ target: 'dmg', arch: ['arm64'] }],
    // scripts/gen-app-icon.mjs 从 assets/logo/wayang-mark-icon.svg 生成的全套 icns。
    icon: '../../assets/logo/wayang-app-icon.icns',
    // ad-hoc 签名——没有 Developer ID 证书时的形态。electron-builder 26 找不到证书时
    // 会整个跳过签名（没有自动 ad-hoc 兜底），而打包过程改写过 bundle 的 Info.plist，
    // 留着 Electron 原签名已经对不上。ad-hoc 重签一遍，包的签名自洽、
    // `codesign --verify` 能过；Gatekeeper 仍不放行别的机器上下载来的包——那需要
    // Developer ID 签名 + 公证（到时去掉这里的 identity，并打开 hardenedRuntime）。
    identity: '-',
    // ad-hoc 签名没有 Team ID，配 hardened runtime 需要 disable-library-validation
    // 才能启动；没有证书时也用不上 hardened runtime（它是公证的前提，不是运行的前提）。
    hardenedRuntime: false,
  },
  dmg: {
    backgroundColor: '#f7f9fc',
  },
};

export default config;
