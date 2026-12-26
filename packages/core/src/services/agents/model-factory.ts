import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import type { LanguageModel } from 'ai';
import type { ResolvedModel } from '../config/model-resolution';

/**
 * Create a language model using the OpenAI-compatible chat completions endpoint.
 *
 * openai-compatible (not @ai-sdk/openai) is required for thinking models:
 * it parses `reasoning_content` from responses into reasoning parts and passes
 * them back on replay — DeepSeek/GLM-style thinking APIs reject requests whose
 * assistant tool-call messages lack `reasoning_content`.
 *
 * A role's `requestParams` (extra request-body fields) is laid OVER the body
 * the SDK builds through the provider's `transformRequestBody` hook, which
 * receives that body complete — so a same-named key here wins over Wayang's
 * own temperature / max output / `reasoning_effort`. It rides the model
 * instance, hence every call the role's agent makes (main loop, compaction,
 * tool-call repair). Without it no hook is installed and the body is exactly
 * what it was.
 */
export function createModel(model: ResolvedModel): LanguageModel {
  const params = model.requestParams;
  const compatible = createOpenAICompatible({
    name: 'wayang',
    baseURL: model.baseURL,
    apiKey: model.apiKey,
    ...(params !== undefined && Object.keys(params).length > 0 && {
      transformRequestBody: (body: Record<string, unknown>) => ({ ...body, ...params }),
    }),
  });
  return compatible.chatModel(model.modelName);
}
