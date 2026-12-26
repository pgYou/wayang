// Reasoning effort (#153) — the role-level "thinking intensity" knob
// (`controller.reasoningEffort` / `worker.reasoningEffort`). `undefined` means
// "do not send anything"; when set, core sends it as
// `providerOptions.openaiCompatible.reasoningEffort` → `reasoning_effort` on
// the wire.
//
// Zero Node built-ins in this file (protocol discipline). Written as a TS data
// module rather than a JSON file so desktop bundling and the CLI need no extra
// file loading.
//
// The model table is consulted by the DESKTOP PICKER ONLY: protocol and core
// never read it. Validation checks the closed enum alone — the table goes
// stale and gateways rewrite model IDs, so using it to validate would let one
// update outlaw a config that still works.

/**
 * The closed enum — the union of the documented `reasoning_effort` values of
 * OpenAI (none / minimal / low / medium / high / xhigh / max, per model),
 * DeepSeek (none / low / high / max) and GLM-5.x (low / high / max). Single source of
 * truth: the type is derived from this array.
 */
export const REASONING_EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;

export type ReasoningEffort = (typeof REASONING_EFFORTS)[number];

/** Type guard for the closed enum (used by config validation and the hot-update wire). */
export function isReasoningEffort(value: unknown): value is ReasoningEffort {
  return (REASONING_EFFORTS as readonly unknown[]).includes(value);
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

/**
 * Built-in model table: model ID (lower-case) → the efforts that endpoint
 * accepts, in display order. Only models whose official docs were checked
 * are listed; an unregistered model is not selectable in the desktop picker
 * (hand-written config still validates — see the module comment).
 *
 * - GLM-5.3 / 5.4: low / high / max, default max (thinking always on).
 * - DeepSeek: https://api-docs.deepseek.com/zh-cn/api/create-chat-completion
 *   Keep the previous Flash ID for existing configurations.
 * - Kimi / MiniMax / StepFun / xAI / Qwen: checked against the vendors' docs
 *   on 2026-12-26 (sources in
 *   docs/develop/desktop-v1.2.0/reasoning-effort-model-coverage.md). Only
 *   models that take `reasoning_effort` with these very level names are
 *   listed; Qwen lists only the levels that make a real difference (a value
 *   the endpoint maps onto another level is left out).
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
};

/** Trailing date-snapshot suffix, e.g. `glm-5.4-2026-01-15`. */
const DATE_SUFFIX = /-\d{4}-\d{2}-\d{2}$/;

/**
 * The efforts a model ID is registered for, or `undefined` when it is not in
 * the table. Normalises (`trim`, lower-case), strips ONE trailing
 * `-\d{4}-\d{2}-\d{2}` snapshot suffix, then matches EXACTLY — no prefix,
 * substring or fuzzy hits.
 */
export function reasoningEffortsFor(modelId: string): readonly ReasoningEffort[] | undefined {
  const id = modelId.trim().toLowerCase().replace(DATE_SUFFIX, '');
  return Object.hasOwn(REASONING_EFFORT_MODELS, id) ? REASONING_EFFORT_MODELS[id] : undefined;
}
