/**
 * Desktop-native config store (desktop-app-design §2.11, 决策九).
 *
 * Single-file envelope persistence at `<userData>/config.json` (path sourced
 * from the platform config module — 决策十). The envelope keeps the core
 * config as protocol's `WayangConfig` and reserves a `desktop` section for
 * host preferences. Writes are atomic (temp file + rename) so a crash
 * mid-write can never leave a half-written config behind.
 *
 * No implicit CLI fallback: a missing/invalid envelope means the welcome page
 * (域三 决策九落地) — importing the CLI config is an EXPLICIT user action
 * (`importFrom`, read-only, never writes the CLI file). Beyond that one
 * explicit import this store never touches CLI files.
 */

import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { normalizeConfig, type WayangConfig } from '@wayang-ai/protocol';
import { readConfigEnvelope, disableInvalidWorkers, validateOrReject, type ConfigEnvelope, type ImportCliConfigResult } from '../shared/config-envelope';

export { CONFIG_SCHEMA_VERSION } from '../shared/config-envelope';
export type { ConfigEnvelope } from '../shared/config-envelope';

export class ConfigStore {
  /** @param configPath full path of the envelope file (`<userData>/config.json`). */
  constructor(readonly configPath: string) {}

  private get tmpPath(): string {
    return `${this.configPath}.tmp`;
  }

  /**
   * Read and validate the envelope; null when the file does not exist yet.
   * A file still carrying the two permission keys this app's earlier builds
   * wrote (issue #163) is folded on read and written straight back, so the
   * file converges to the canonical shape without waiting for a setting change.
   */
  async load(): Promise<ConfigEnvelope | null> {
    let raw: string;
    try {
      raw = await readFile(this.configPath, 'utf-8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw err;
    }
    const { envelope, migratedKeys } = readConfigEnvelope(raw);
    // The write-back is best effort: a failed write must not turn a readable config into "missing".
    if (migratedKeys.length > 0) await this.save(envelope).catch(() => undefined);
    return envelope;
  }

  /** Atomically persist an envelope (temp file + rename, single file). */
  async save(envelope: ConfigEnvelope): Promise<void> {
    await mkdir(dirname(this.configPath), { recursive: true });
    const raw = `${JSON.stringify(envelope, null, 2)}\n`;
    // Atomic single-file semantics: write the sibling temp file fully, then
    // rename over the target — readers observe either the old or the new
    // content, never a partial write.
    try {
      await writeFile(this.tmpPath, raw, 'utf-8');
      await rename(this.tmpPath, this.configPath);
    } catch (err) {
      // Leave no temp residue behind on failure; the previous file (if any)
      // stays untouched.
      await unlink(this.tmpPath).catch(() => undefined);
      throw err;
    }
  }

  /**
   * Explicit CLI-config import (§2.11「导入 CLI 配置」, 决策九): read the
   * given file (the legacy `~/.wayang.config.json`, read-only), translate it
   * to the canonical shape and validate it with the shared protocol
   * validator; the caller decides what to do with the result (the welcome page
   * writes it straight into the envelope). Third-party worker rows that do
   * not validate come back disabled instead of failing the whole import
   * (see `disableInvalidWorkers`). This is the ONLY touch of the CLI config
   * domain — and the only place legacy spellings are translated (protocol
   * `normalizeConfig`): the file is never written, and nothing downstream sees
   * a legacy key.
   */
  async importFrom(legacyConfigPath: string): Promise<ImportCliConfigResult> {
    let raw: string;
    try {
      raw = await readFile(legacyConfigPath, 'utf-8');
    } catch (err) {
      throw new Error(`无法读取 CLI 配置 ${legacyConfigPath}（${(err as Error).message}）`);
    }
    let imported: WayangConfig;
    try {
      imported = JSON.parse(raw) as WayangConfig;
    } catch (err) {
      throw new Error(`CLI 配置 ${legacyConfigPath} 不是有效 JSON：${(err as Error).message}`);
    }
    // 翻译先于校验：旧版写法（endpoint 别名、provider 隐式模型、provider
    // 键绑定…）在这里一次性落成规范格式，校验与下游只面对规范格式。
    const { config } = normalizeConfig(imported);
    // 不合法的第三方 worker 行置为停用（停用的行不参与校验），其余照常校验。
    const result = disableInvalidWorkers(config);
    validateOrReject(result.config, `CLI config ${legacyConfigPath}`);
    return result;
  }
}
