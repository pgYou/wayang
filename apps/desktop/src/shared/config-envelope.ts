/**
 * Envelope parsing for the desktop-native config store (desktop-app-design
 * §2.11, 决策九). Pure protocol-level logic shared by:
 * - the main process's `ConfigStore` (src/main/config-store.ts) — the
 *   authoritative reader/writer of `<userData>/config.json`;
 * - the utility entry's standalone `--config` fallback, which accepts either
 *   an envelope or a plain `WayangConfig` file for manual runs.
 *
 * The envelope keeps the core config byte-compatible with protocol's
 * `WayangConfig` (`validateConfig` reused verbatim) and reserves a `desktop`
 * section for future host preferences (theme, window settings).
 */

import {
  LEGACY_GLOBAL_ALLOWED_DIRS_KEYS,
  findLegacyConfigKeys,
  normalizeConfig,
  validateConfig,
  workerEntryProblem,
  type WayangConfig,
} from '@wayang-ai/protocol';

/** Envelope schema version this build reads and writes. */
export const CONFIG_SCHEMA_VERSION = 1;

/** 一行在导入时因为不合法被置为停用的第三方 worker。 */
export interface ImportedWorkerDisabled {
  /** `workers` 的键。 */
  id: string;
  /** protocol 的校验原因（`workerEntryProblem` 的原话）。 */
  problem: string;
}

/** 「导入 CLI 配置」的结果：配置本体 + 被置为停用的行。 */
export interface ImportCliConfigResult {
  config: WayangConfig;
  disabledWorkers: ImportedWorkerDisabled[];
}

/**
 * 把第三方 worker 里不合法的行置为停用，而不是让整个导入失败：onboard 不提供
 * 这些行的预览和修改，导入时不因为它们拦下整份配置。停用的行不参与校验
 * （protocol `validateConfig`），用户之后在设置页修正后再启用——启用时会校验。
 * 已经是停用的行不动、也不报告；不是对象的行留给校验去报错。
 */
export function disableInvalidWorkers(config: WayangConfig): ImportCliConfigResult {
  const workers = { ...(config.workers ?? {}) };
  const disabledWorkers: ImportedWorkerDisabled[] = [];
  for (const [id, worker] of Object.entries(workers)) {
    if (typeof worker !== 'object' || worker === null || worker.enable === false) continue;
    const problem = workerEntryProblem(config, id);
    if (problem === null) continue;
    workers[id] = { ...worker, enable: false };
    disabledWorkers.push({ id, problem });
  }
  return { config: disabledWorkers.length > 0 ? { ...config, workers } : config, disabledWorkers };
}

/** The desktop config envelope: `{ schemaVersion, wayangConfig, desktop }`. */
export interface ConfigEnvelope {
  schemaVersion: number;
  wayangConfig: WayangConfig;
  /** Desktop-only preferences (future: theme, window state). Empty for now. */
  desktop: Record<string, unknown>;
}

/** Build a fresh envelope around a validated config. */
export function makeEnvelope(wayangConfig: WayangConfig, desktop: Record<string, unknown> = {}): ConfigEnvelope {
  return { schemaVersion: CONFIG_SCHEMA_VERSION, wayangConfig, desktop };
}

/**
 * validateConfig assumes the config's top-level shape; a structurally broken
 * payload (missing `controller`, etc.) makes it throw instead of returning a
 * problem string. Wrap it so any malformed input is a clean rejection with a
 * precise message, never a TypeError escaping the loader.
 */
export function validateOrReject(config: WayangConfig, label: string): void {
  let problem: string | null;
  try {
    problem = validateConfig(config);
  } catch (err) {
    throw new Error(`invalid ${label}: malformed config (${(err as Error).message})`);
  }
  if (problem) throw new Error(`invalid ${label}: ${problem}`);
}

/**
 * 桌面配置的严格门槛（envelope 读取与 renderer save 共用）：桌面应用内部
 * 只认、只存规范格式（顶层 `models` + `model` 引用）。旧版 CLI 写法只在
 * 「导入 CLI 配置」入口经 protocol 的 normalizeConfig 翻译一次；撞上任何
 * 废弃键说明是旧版本残留或外来文件——报错让人重新 onboard / 导入，不做
 * 静默兼容。与 core 准入（validateCanonicalConfig）同一个条件，只是报错
 * 文案面向桌面用户。
 *
 * 唯一的例外是桌面自己早期版本写下的两个键（见 readConfigEnvelope）：那不是
 * 外来文件，读取时迁移，不走到这里。
 *
 * 先于 validateOrReject 调用：validateConfig 只认规范格式，旧版配置若先过
 * 结构校验，报出来的是「缺 baseURL」而不是「含旧版键、请重新导入」。
 */
export function assertCanonicalConfig(config: WayangConfig, label: string): void {
  let legacyKeys: string[];
  try {
    legacyKeys = findLegacyConfigKeys(config);
  } catch {
    // 顶层结构坏了：交给 validateOrReject 报「malformed config」。
    return;
  }
  if (legacyKeys.length === 0) return;
  throw new Error(
    `invalid ${label}: 含旧版配置键 ${legacyKeys.join('、')}——桌面配置只存规范格式，请重新 onboard（可重新导入 CLI 配置）`,
  );
}

/** Structural sniff: does a parsed JSON object look like our envelope? */
export function isEnvelopeLike(value: unknown): value is { schemaVersion: unknown; wayangConfig: unknown; desktop: unknown } {
  return (
    typeof value === 'object' && value !== null && !Array.isArray(value) &&
    'schemaVersion' in value && 'wayangConfig' in value
  );
}

/** 读取一个 envelope 的结果：配置本体 + 读取时迁移掉的旧键（空 = 文件本来就是规范格式）。 */
export interface ReadConfigEnvelopeResult {
  envelope: ConfigEnvelope;
  migratedKeys: string[];
}

/**
 * Parse + validate one envelope: schema version must be exactly the one this
 * build speaks, and the embedded `wayangConfig` must be canonical (no legacy
 * key — see assertCanonicalConfig, checked FIRST) and pass `validateConfig`.
 * Throws with a precise message on any rejection.
 *
 * Before that strictness applies, the two keys this app's own earlier builds
 * wrote are folded: `permission.allowedDirs` / `autoAllowRoots` became
 * `permission.globalAllowedDirs` (issue #163) — a file written by desktop ≤1.1
 * is not a foreign file, so it is migrated here (protocol `normalizeConfig`,
 * the one place the merge rule lives) rather than rejected. Every OTHER legacy
 * key (the CLI's pre-#88 spellings) is still rejected as before: the migration
 * runs only when nothing else is legacy.
 */
export function readConfigEnvelope(raw: string): ReadConfigEnvelopeResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(`config file is not valid JSON: ${(err as Error).message}`);
  }
  if (!isEnvelopeLike(parsed)) {
    throw new Error('config file is not a desktop envelope (expected { schemaVersion, wayangConfig, desktop })');
  }
  if (parsed.schemaVersion !== CONFIG_SCHEMA_VERSION) {
    throw new Error(
      `unsupported config envelope schemaVersion ${String(parsed.schemaVersion)} (expected ${CONFIG_SCHEMA_VERSION})`,
    );
  }
  const desktop =
    typeof parsed.desktop === 'object' && parsed.desktop !== null && !Array.isArray(parsed.desktop)
      ? (parsed.desktop as Record<string, unknown>)
      : {};
  const config = parsed.wayangConfig as WayangConfig;
  const { config: migrated, migratedKeys } = migrateSelfWrittenLegacyKeys(config);
  assertCanonicalConfig(migrated, 'wayangConfig in envelope');
  validateOrReject(migrated, 'wayangConfig in envelope');
  return { envelope: { schemaVersion: CONFIG_SCHEMA_VERSION, wayangConfig: migrated, desktop }, migratedKeys };
}

/** `readConfigEnvelope` without the migration bookkeeping — for callers that only need the envelope. */
export function parseConfigEnvelope(raw: string): ConfigEnvelope {
  return readConfigEnvelope(raw).envelope;
}

/**
 * Fold the keys this app itself wrote before issue #163 (`permission.allowedDirs`
 * / `autoAllowRoots` → `globalAllowedDirs`). Runs only when they are the ONLY
 * legacy keys present — anything else legacy stays for assertCanonicalConfig to
 * reject. A broken top level is left for validateOrReject to report.
 */
function migrateSelfWrittenLegacyKeys(config: WayangConfig): { config: WayangConfig; migratedKeys: string[] } {
  const selfWritten: readonly string[] = LEGACY_GLOBAL_ALLOWED_DIRS_KEYS;
  let legacyKeys: string[];
  try {
    legacyKeys = findLegacyConfigKeys(config);
  } catch {
    return { config, migratedKeys: [] };
  }
  const own = legacyKeys.filter((key) => selfWritten.includes(key));
  if (own.length === 0 || own.length !== legacyKeys.length) return { config, migratedKeys: [] };
  try {
    return { config: normalizeConfig(config).config, migratedKeys: own };
  } catch {
    // normalizeConfig assumes a well-shaped top level; let validateOrReject report it instead.
    return { config, migratedKeys: [] };
  }
}
