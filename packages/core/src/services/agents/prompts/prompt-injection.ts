/**
 * Prompt injection (issue #120): the one each agent's built-in prompt gets.
 *
 * The text lives in the agent's own config field — `controller.prompt`,
 * `worker.prompt`, `workers.<id>.prompt` — and core applies it once, when it
 * builds the agent's prompt. Where the text came from (the user's config, a
 * host's own line) is settled before core sees the config: a host writes its
 * line into those fields at its config entry (protocol `withHostPrompts`).
 * Core never learns which part is whose, and knows nothing of layers.
 *
 * The merge rule is protocol's `applyPromptInjection`: an agent's text is the
 * `append` of a single injection. `override` and `prepend` belong to that
 * rule; nothing produces them today.
 */

import { applyPromptInjection, type PromptInjection } from '@wayang-ai/protocol';
import type { Logger } from '../../../infra/logger';
import { debugLoggingEnabled } from '../utils/llm-call-logging';

export { applyPromptInjection };

/** The injection standing for an agent's `prompt` field: an `append`, or undefined when the text is blank. */
export function promptInjectionOf(text: string | undefined): PromptInjection | undefined {
  const trimmed = text?.trim();
  return trimmed ? { append: trimmed } : undefined;
}

/** Does this injection change the prompt it is applied to? The merge rule's own notion of "set". */
function hasEffect(injection: PromptInjection | undefined): boolean {
  if (injection === undefined) return false;
  return [injection.override, injection.prepend, injection.append].some(
    (field) => typeof field === 'string' && field.trim().length > 0,
  );
}

/**
 * One debug line per built prompt when something was injected (the
 * acceptance check for "it took effect"): which agent, and the size of the
 * prompt. Never logs the text.
 *
 * Nothing injected → no line: the default path stays as quiet as before. And
 * the same fast path as the LLM call logging (issue #52): when DEBUG is off
 * the level check alone decides — no payload work, no call.
 */
export function logPromptInjection(
  logger: Logger,
  agent: 'controller' | 'puppet' | 'thirdParty',
  injection: PromptInjection | undefined,
  prompt: string,
  extra: Record<string, unknown> = {},
): void {
  if (!hasEffect(injection)) return;
  if (!debugLoggingEnabled(logger)) return;
  logger.debug({ agent, chars: prompt.length, ...extra }, 'prompt injection applied');
}
