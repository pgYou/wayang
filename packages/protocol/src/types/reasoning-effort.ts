// Reasoning effort (#153) — the role-level "thinking intensity" knob
// (`controller.reasoningEffort` / `worker.reasoningEffort`). `undefined` means
// "do not send anything"; when set, core sends the request fields the bound
// model declares for that level (its reasoning map) — by default
// `reasoning_effort: <level>`.
//
// Zero Node built-ins in this file (protocol discipline). Written as a TS data
// module rather than a JSON file so desktop bundling and the CLI need no extra
// file loading.
//
// A level is only a LABEL. What goes on the wire is the map, so a model whose
// "off" is spelled `no_think` still uses the level `none`.
//
// The two tables are the built-in recommendation. They are consulted by the
// desktop picker, by `resolveReasoning` (what core sends) and by the model
// form's placeholders. Validation of the ROLE field checks the closed
// vocabulary alone — the tables go stale and gateways rewrite model IDs, so
// using them to validate would let one update outlaw a config that still works.

import { requestParamsProblem, type RequestParams } from './request-params';

/**
 * The closed vocabulary of level names, ordered from lowest to highest
 * intensity. The first seven are the union of the documented
 * `reasoning_effort` values of OpenAI (none / minimal / low / medium / high /
 * xhigh / max, per model), DeepSeek (none / low / high / max) and GLM-5.x
 * (low / high / max). `disabled` / `enabled` come last: they are the on/off
 * pair for models that only have a thinking switch (`enable_thinking`,
 * `thinking.type`). Single source of truth: the type is derived from this array.
 */
export const REASONING_EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'disabled', 'enabled'] as const;

export type ReasoningEffort = (typeof REASONING_EFFORTS)[number];

/** Type guard for the closed vocabulary (used by config validation and the hot-update wire). */
export function isReasoningEffort(value: unknown): value is ReasoningEffort {
  return (REASONING_EFFORTS as readonly unknown[]).includes(value);
}

/** A level's position in the vocabulary — the settings page keeps levels in this order. */
export function reasoningEffortRank(level: ReasoningEffort): number {
  return REASONING_EFFORTS.indexOf(level);
}

const DEEPSEEK_EFFORTS = ['none', 'low', 'high', 'max'] as const;
const KIMI_K3_EFFORTS = ['low', 'high', 'max'] as const;
const MINIMAX_M4_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
const STEP_5_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
const STEP_5_LITE_EFFORTS = ['low', 'medium', 'high'] as const;
const GROK_46_EFFORTS = ['low', 'medium', 'high', 'xhigh'] as const;
const GROK_45_EFFORTS = ['low', 'medium', 'high'] as const;
const GROK_43_EFFORTS = ['none', 'low', 'medium'] as const;
const QWEN4_EFFORTS = ['none', 'low', 'high', 'xhigh'] as const;
const QWEN38_EFFORTS = ['none', 'low', 'medium', 'xhigh'] as const;
const QWEN38_SMALL_EFFORTS = ['low', 'medium', 'xhigh'] as const;
const DOUBAO_SEED_22_EFFORTS = ['minimal', 'low', 'high', 'max'] as const;
const DOUBAO_SEED_2X_EFFORTS = ['minimal', 'low', 'medium', 'high'] as const;
const HUNYUAN_OFF_OR_HIGH = ['none', 'high'] as const;
const HUNYUAN_3_EFFORTS = ['none', 'low', 'high'] as const;
const SWITCH_EFFORTS = ['disabled', 'enabled'] as const;

/**
 * Built-in recommended levels: model ID (lower-case) → the levels that model
 * accepts, from lowest to highest. Only models whose official docs were
 * checked are listed. A model that sends `reasoning_effort` with these very
 * level names needs nothing but this row (the default map is the pass-through);
 * one whose wire is different also has a row in `REASONING_EFFORT_MAPS`.
 *
 * - GLM-5.3 / 5.4: low / high / max, default max (thinking always on).
 * - DeepSeek: https://api-docs.deepseek.com/zh-cn/api/create-chat-completion
 *   Keep the previous Flash ID for existing configurations.
 * - Kimi / MiniMax / StepFun / xAI / Qwen4 / Qwen3.8: checked 2026-12-26
 *   (docs/develop/desktop-v1.2.0/reasoning-effort-model-coverage.md). Only the
 *   levels that make a real difference are listed — a value the endpoint maps
 *   onto another level is left out.
 * - Hunyuan / Doubao / MiniMax-M3 / MiMo / Spark / the Qwen hybrid-thinking
 *   models: checked 2026-12-27
 *   (docs/develop/desktop-v1.2.0/reasoning-model-settings.md). Doubao's "off"
 *   is the literal `minimal`, so those rows are pass-through too.
 * - OpenAI models: pending the §8 spike (needs tools + the maintainer's API
 *   key) — leave empty until then.
 */
export const REASONING_EFFORT_MODELS: Readonly<Record<string, readonly ReasoningEffort[]>> = {
  'glm-5.3': ['low', 'high', 'max'],
  'glm-5.4': ['low', 'high', 'max'],
  'deepseek-flash': DEEPSEEK_EFFORTS,
  'deepseek-v4-flash': DEEPSEEK_EFFORTS,
  'deepseek-v4-pro': DEEPSEEK_EFFORTS,
  'kimi-k3': KIMI_K3_EFFORTS,
  'kimi-k3.1-pro': KIMI_K3_EFFORTS,
  'kimi-k3.1-pro-highspeed': KIMI_K3_EFFORTS,
  'minimax-m4': MINIMAX_M4_EFFORTS,
  'minimax-m4-highspeed': MINIMAX_M4_EFFORTS,
  'minimax-m3.1-flash': MINIMAX_M4_EFFORTS,
  'step-5': STEP_5_EFFORTS,
  'step-5-preview': STEP_5_LITE_EFFORTS,
  'step-3.7-flash': STEP_5_LITE_EFFORTS,
  'grok-4.7': GROK_46_EFFORTS,
  'grok-4.6': GROK_46_EFFORTS,
  'grok-4.5': GROK_45_EFFORTS,
  'grok-4.3': GROK_43_EFFORTS,
  'qwen4-max': QWEN4_EFFORTS,
  'qwen4-35b-a3b': QWEN4_EFFORTS,
  'qwen3.8-max': QWEN38_EFFORTS,
  'qwen3.8-flash': QWEN38_EFFORTS,
  'qwen3.8-27b': QWEN38_EFFORTS,
  'qwen3.6-flash': QWEN38_EFFORTS,
  'qwen3.8-omni-flash': QWEN38_EFFORTS,
  'qwen3.8-2.4t-a95b': QWEN38_SMALL_EFFORTS,
  'doubao-seed-2-2-turbo-261215': DOUBAO_SEED_22_EFFORTS,
  'doubao-seed-2-1-pro-260915': DOUBAO_SEED_2X_EFFORTS,
  'doubao-seed-2-0-pro-260215': DOUBAO_SEED_2X_EFFORTS,
  'doubao-seed-2-0-lite-260428': DOUBAO_SEED_2X_EFFORTS,
  hy4: HUNYUAN_OFF_OR_HIGH,
  'hy4-flash': HUNYUAN_OFF_OR_HIGH,
  hy3: HUNYUAN_3_EFFORTS,
  'minimax-m3': SWITCH_EFFORTS,
  'mimo-v2.6-flash': SWITCH_EFFORTS,
  'mimo-v2.6-pro': SWITCH_EFFORTS,
  'mimo-v2.6-pro-ultraspeed': SWITCH_EFFORTS,
  'spark-x': SWITCH_EFFORTS,
  'qwen3.7-max': SWITCH_EFFORTS,
  'qwen3.7-plus': SWITCH_EFFORTS,
  'qwen3.7-flash': SWITCH_EFFORTS,
  'qwen3.6-plus': SWITCH_EFFORTS,
  'qwen3.5-plus': SWITCH_EFFORTS,
  'qwen3.5-flash': SWITCH_EFFORTS,
  'qwen-plus': SWITCH_EFFORTS,
  'qwen-plus-latest': SWITCH_EFFORTS,
  'qwen-flash': SWITCH_EFFORTS,
  'qwen-flash-latest': SWITCH_EFFORTS,
};

/** A level → request-fields table, as a model entry declares it (sparse until validated). */
export type ReasoningLevelMap = Readonly<Partial<Record<ReasoningEffort, RequestParams>>>;

/** The default a level sends when no map says otherwise. */
export function passthroughReasoningEffort(level: ReasoningEffort): RequestParams {
  return { reasoning_effort: level };
}

const HUNYUAN_OFF: RequestParams = { reasoning_effort: 'no_think' };
const ENABLE_THINKING: ReasoningLevelMap = { disabled: { enable_thinking: false }, enabled: { enable_thinking: true } };
const THINKING_SWITCH: ReasoningLevelMap = { disabled: { thinking: { type: 'disabled' } }, enabled: { thinking: { type: 'enabled' } } };

/**
 * Built-in recommended maps: model ID (lower-case) → what each level sends,
 * for the models whose wire is NOT `reasoning_effort: <level>`. Every model
 * here also has a row in `REASONING_EFFORT_MODELS`, and the map covers exactly
 * those levels (pinned by test). Sources: see the table above.
 */
export const REASONING_EFFORT_MAPS: Readonly<Record<string, ReasoningLevelMap>> = {
  // 腾讯混元（TokenHub）: `reasoning_effort`, where "off" is the literal `no_think`.
  hy4: { none: HUNYUAN_OFF, high: passthroughReasoningEffort('high') },
  'hy4-flash': { none: HUNYUAN_OFF, high: passthroughReasoningEffort('high') },
  hy3: { none: HUNYUAN_OFF, low: passthroughReasoningEffort('low'), high: passthroughReasoningEffort('high') },
  // MiniMax-M3: `thinking.type`; `adaptive` is the documented "on" on MiniMax and on Bailian.
  'minimax-m3': { disabled: { thinking: { type: 'disabled' } }, enabled: { thinking: { type: 'adaptive' } } },
  // 小米 MiMo v2.6 / 讯飞星火: `thinking.type` enabled / disabled.
  'mimo-v2.6-flash': THINKING_SWITCH,
  'mimo-v2.6-pro': THINKING_SWITCH,
  'mimo-v2.6-pro-ultraspeed': THINKING_SWITCH,
  'spark-x': THINKING_SWITCH,
  // Qwen 混合思考: `enable_thinking`.
  'qwen3.7-max': ENABLE_THINKING,
  'qwen3.7-plus': ENABLE_THINKING,
  'qwen3.7-flash': ENABLE_THINKING,
  'qwen3.6-plus': ENABLE_THINKING,
  'qwen3.5-plus': ENABLE_THINKING,
  'qwen3.5-flash': ENABLE_THINKING,
  'qwen-plus': ENABLE_THINKING,
  'qwen-plus-latest': ENABLE_THINKING,
  'qwen-flash': ENABLE_THINKING,
  'qwen-flash-latest': ENABLE_THINKING,
};

/** Trailing date-snapshot suffix, e.g. `glm-5.4-2026-01-15`. */
const DATE_SUFFIX = /-\d{4}-\d{2}-\d{2}$/;

/** The table key of a model ID: `trim`, lower-case, strip ONE trailing snapshot suffix. */
function reasoningModelKey(modelId: string): string {
  return modelId.trim().toLowerCase().replace(DATE_SUFFIX, '');
}

/**
 * The levels a model ID is registered for, or `undefined` when it is not in
 * the table. Normalises, strips ONE trailing `-\d{4}-\d{2}-\d{2}` snapshot
 * suffix, then matches EXACTLY — no prefix, substring or fuzzy hits.
 */
export function reasoningEffortsFor(modelId: string): readonly ReasoningEffort[] | undefined {
  const key = reasoningModelKey(modelId);
  return Object.hasOwn(REASONING_EFFORT_MODELS, key) ? REASONING_EFFORT_MODELS[key] : undefined;
}

/** The recommended map of a model ID, or `undefined` (the model is a pass-through, or not registered). */
export function reasoningMapFor(modelId: string): ReasoningLevelMap | undefined {
  const key = reasoningModelKey(modelId);
  return Object.hasOwn(REASONING_EFFORT_MAPS, key) ? REASONING_EFFORT_MAPS[key] : undefined;
}

/**
 * What a model entry declares about its reasoning levels. Both halves are
 * optional and override the built-in recommendation independently: omit
 * `levels` to keep the recommended ones, omit `map` to keep the recommended
 * map — or the pass-through when there is none.
 */
export interface ModelReasoning {
  /** Selectable levels, lowest first. Omitted = the built-in recommendation; `[]` = this model has none. */
  levels?: ReasoningEffort[];
  /** Request fields per level. Must cover every effective level. */
  map?: ReasoningLevelMap;
}

/** A fully resolved reasoning spec: which levels a model offers and what each one sends. */
export interface ReasoningSpec {
  levels: readonly ReasoningEffort[];
  /** Has an entry for every level. */
  map: Readonly<Record<string, RequestParams>>;
  /** Where each half came from — the settings page marks inherited values with it. */
  source: { levels: 'entry' | 'recommended'; map: 'entry' | 'recommended' | 'default' };
}

/**
 * Resolve a model's reasoning spec: the entry's declaration over the built-in
 * recommendation. `undefined` = the model offers no levels (nothing to pick,
 * nothing to send). A level the effective map does not cover falls back to the
 * pass-through, so a hand-written config that slipped past validation still
 * sends something defensible — validation refuses it much earlier.
 */
export function resolveReasoning(modelId: string, reasoning: ModelReasoning | undefined): ReasoningSpec | undefined {
  const levels = reasoning?.levels ?? reasoningEffortsFor(modelId);
  if (levels === undefined || levels.length === 0) return undefined;
  const declared = reasoning?.map ?? reasoningMapFor(modelId);
  const map: Record<string, RequestParams> = {};
  for (const level of levels) map[level] = declared?.[level] ?? passthroughReasoningEffort(level);
  return {
    levels,
    map,
    source: {
      levels: reasoning?.levels !== undefined ? 'entry' : 'recommended',
      map: reasoning?.map !== undefined ? 'entry' : declared !== undefined ? 'recommended' : 'default',
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * A model entry's `reasoning` problem, or null: shapes, the vocabulary, and
 * the one rule with teeth — whichever map is in effect (the entry's or the
 * recommended one) must cover EVERY effective level. Checked on load and on
 * every hot-update candidate.
 */
export function modelReasoningProblem(modelId: string, reasoning: unknown, at: string): string | null {
  if (reasoning === undefined) return null;
  if (!isRecord(reasoning)) return `${at} must be an object (got ${JSON.stringify(reasoning)})`;
  const { levels, map } = reasoning;
  if (levels !== undefined) {
    if (!Array.isArray(levels)) return `${at}.levels must be an array`;
    const seen = new Set<unknown>();
    for (const level of levels) {
      if (!isReasoningEffort(level)) return `${at}.levels may only contain ${REASONING_EFFORTS.join(', ')} (got ${JSON.stringify(level)})`;
      if (seen.has(level)) return `${at}.levels must not repeat ${level}`;
      seen.add(level);
    }
  }
  const spec = resolveReasoning(modelId, reasoning as ModelReasoning);
  if (map !== undefined) {
    if (!isRecord(map)) return `${at}.map must be an object (got ${JSON.stringify(map)})`;
    if (spec === undefined) {
      return `${at}.map needs levels: set ${at}.levels, or use a model ID from the built-in table`;
    }
    for (const [key, value] of Object.entries(map)) {
      if (!spec.levels.includes(key as ReasoningEffort)) return `${at}.map must not contain ${JSON.stringify(key)} (not one of the levels)`;
      const problem = value === undefined ? `${at}.map.${key} must be an object` : requestParamsProblem(value, `${at}.map.${key}`);
      if (problem) return problem;
    }
  }
  if (spec !== undefined) {
    // `resolveReasoning` papers over a gap with the pass-through; that is the
    // silent wrong wire a switch-only model must never send, so a gap in the
    // map that is in effect is refused here, naming the level.
    const inEffect: ReasoningLevelMap | undefined = (map as ReasoningLevelMap | undefined) ?? reasoningMapFor(modelId);
    if (inEffect !== undefined) {
      for (const level of spec.levels) {
        if (inEffect[level] === undefined) return `${at}: level ${level} has no entry in the reasoning map`;
      }
    }
  }
  return null;
}
