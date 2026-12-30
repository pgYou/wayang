import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import type { LanguageModel } from 'ai';
import { passthroughReasoningEffort } from '@wayang-ai/protocol/types/reasoning-effort';
import type { RequestParams } from '@wayang-ai/protocol/types/request-params';
import type { ResolvedModel } from '../config/model-resolution';

/**
 * Create a language model using the OpenAI-compatible chat completions endpoint.
 *
 * openai-compatible (not @ai-sdk/openai) is required for thinking models:
 * it parses `reasoning_content` from responses into reasoning parts and passes
 * them back on replay — DeepSeek/GLM-style thinking APIs reject requests whose
 * assistant tool-call messages lack `reasoning_content`.
 *
 * The provider's `transformRequestBody` hook receives the body the SDK built,
 * complete, and lays two things over it in order (later wins on a clash):
 *
 * 1. The request fields of the role's reasoning level, taken from the model's
 *    reasoning map — `{"reasoning_effort": "high"}` for a pass-through model,
 *    `{"enable_thinking": false}` for a switch-only one. A level the map does
 *    not know falls back to the pass-through, which is what core sent before
 *    maps existed.
 * 2. The role's `requestParams` — the hand-written last resort.
 *
 * Both ride the model instance, hence every call the role's agent makes (main
 * loop, compaction, tool-call repair). With neither set no hook is installed
 * and the body is exactly what the SDK built.
 */
export function createModel(model: ResolvedModel): LanguageModel {
  const { reasoning, reasoningEffort, requestParams } = model;
  const levelPatch = reasoningEffort !== undefined ? (reasoning?.map[reasoningEffort] ?? passthroughReasoningEffort(reasoningEffort)) : undefined;
  const patches = [levelPatch, requestParams].filter(
    (patch): patch is RequestParams => patch !== undefined && Object.keys(patch).length > 0,
  );
  const compatible = createOpenAICompatible({
    name: 'wayang',
    baseURL: model.baseURL,
    apiKey: model.apiKey,
    // A deleted binding must still let the session boot so it can be repaired.
    ...(model.removedModelKey && {
      fetch: async () => { throw new Error(`模型「${model.removedModelKey}」已删除，请重新选择模型。`); },
    }),
    ...(patches.length > 0 && {
      transformRequestBody: (body: Record<string, unknown>) => patches.reduce((current, patch) => mergeJson(current, patch), body),
    }),
  });
  return compatible.chatModel(model.modelName);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Deep merge for plain objects: a key both sides hold as an object merges
 * recursively (a hand-written `thinking.budget` lands next to the level's
 * `thinking.type` instead of replacing the whole object); any other value
 * replaces. `null` is a value, not a deletion — these patches are config the
 * user wrote.
 */
function mergeJson(base: Record<string, unknown>, patch: RequestParams): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    const current = out[key];
    out[key] = isPlainObject(current) && isPlainObject(value) ? mergeJson(current, value) : value;
  }
  return out;
}
