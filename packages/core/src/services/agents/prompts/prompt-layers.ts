/**
 * Prompt layers (issue #120) — where a role's prompt comes from, and in which
 * order the sources wrap the built-in body:
 *
 *   built-in body                                 core's own prompt
 *    → user, role level   config.prompts[role]             append / prepend / override
 *    → worker row         workers.<id>.prompt              append only (third-party rows only)
 *    → host               serverMain({ prompts })[role]    append / prepend / override
 *
 * Innermost first. Every layer goes through the one merge rule
 * (`applyPromptInjection`) with the previous result as its body, so appended
 * fragments line up in that order and an `override` replaces only what is
 * inside it — the layers outside still wrap it. The runtime context (worker
 * list, skills, environment, rules files) is appended by the builders after
 * the layered body and is never replaced: only core knows those facts at run
 * time.
 */

import type { PromptInjection, PromptRole, WayangConfig } from '@wayang-ai/protocol';
import { applyPromptInjection } from '@wayang-ai/protocol';
import type { Logger } from '../../../infra/logger';
import { debugLoggingEnabled } from '../utils/llm-call-logging';

/** The prompt layers of one role, innermost first. An absent layer is `undefined`. */
export type PromptLayers = readonly (PromptInjection | undefined)[];

/** The append-only layer a `workers.<id>.prompt` field adds; undefined when it is blank. */
export function rowPromptLayer(prompt: string | undefined): PromptInjection | undefined {
  const text = prompt?.trim();
  return text ? { append: text } : undefined;
}

/**
 * The layers of one role, innermost first: the user's role-level tuning, the
 * worker row's own prompt, the host's injection. `rowPrompt` only applies to
 * `thirdParty` — it is the `workers.<id>.prompt` field of the row about to run.
 */
export function rolePromptLayers(
  config: Pick<WayangConfig, 'prompts'>,
  role: PromptRole,
  host?: PromptInjection,
  rowPrompt?: string,
): PromptLayers {
  return [config.prompts?.[role], rowPromptLayer(rowPrompt), host];
}

/** Wrap `layers` around `builtIn`, innermost first. No layer in effect → `builtIn` as is. */
export function applyPromptLayers(builtIn: string, layers: PromptLayers): string {
  return layers.reduce((body, injection) => applyPromptInjection(body, injection), builtIn);
}

/** Does this injection change the body it is applied to? The merge rule's own notion of "set". */
function hasEffect(injection: PromptInjection | undefined): boolean {
  if (injection === undefined) return false;
  return [injection.override, injection.prepend, injection.append].some(
    (field) => typeof field === 'string' && field.trim().length > 0,
  );
}

/**
 * One debug line per built prompt when something was injected (the
 * acceptance check for "it took effect"): the role, which of the three
 * sources are in effect, and the size of the prompt. Never logs the text.
 *
 * Nothing in effect → no line: the default path stays as quiet as before. And
 * the same fast path as the LLM call logging (issue #52): when DEBUG is off
 * the level check alone decides — no payload work, no call.
 */
export function logPromptLayers(
  logger: Logger,
  role: PromptRole,
  layers: PromptLayers,
  prompt: string,
  extra: Record<string, unknown> = {},
): void {
  const active = layers.map(hasEffect);
  if (!active.some(Boolean)) return;
  if (!debugLoggingEnabled(logger)) return;
  logger.debug(
    { role, user: active[0] ?? false, row: active[1] ?? false, host: active[2] ?? false, chars: prompt.length, ...extra },
    'prompt layers applied',
  );
}
