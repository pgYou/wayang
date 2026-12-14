// --- Prompt injection (issue #120) ---

/**
 * The agents a prompt injection can target. `puppet` is the built-in worker.
 * `thirdParty` covers every `workers.<id>` row (claude-code and the ACP rows):
 * those channels have no system prompt of their own, so what is injected there
 * is the prefix of the first message.
 */
export type PromptRole = 'controller' | 'puppet' | 'thirdParty';

/** Every role a `prompts` section may name. */
export const PROMPT_ROLES: readonly PromptRole[] = ['controller', 'puppet', 'thirdParty'];

/**
 * One role's prompt injection. A field that is not a string, or nothing but
 * whitespace, counts as unset.
 *
 * `override` replaces the prompt BODY outright — `prepend` / `append` are then
 * ignored. Only the body: the runtime context (worker list, skills,
 * environment, rules files) is still appended by core, since only core knows
 * those facts at run time.
 */
export interface PromptInjection {
  /** 整段替换：不使用传入的正文，只用这段文本。设置后 prepend / append 不生效。 */
  override?: string;
  /** 拼在正文之前。 */
  prepend?: string;
  /** 拼在正文之后。 */
  append?: string;
}

/**
 * At most one injection per role. This is both the type of the `prompts`
 * option hosts hand to `serverMain` and the type of `WayangConfig.prompts`.
 */
export type PromptInjections = Partial<Record<PromptRole, PromptInjection>>;

const INJECTION_FIELDS = ['override', 'prepend', 'append'] as const;
type PromptInjectionField = (typeof INJECTION_FIELDS)[number];

/**
 * UTF-8 byte cap of a fragment (`prepend` / `append`) — and of
 * `workers.<id>.prompt`, which is an append too. Fragments ride along on every
 * request, so they stay short. Exported for the hosts' byte counters.
 */
export const PROMPT_APPEND_MAX_BYTES = 8 * 1024;

/**
 * UTF-8 byte caps. A replacement may be a whole prompt, so it gets 32KB; the
 * fragments stay short.
 */
const FIELD_MAX_BYTES: Record<PromptInjectionField, number> = {
  override: 32 * 1024,
  prepend: PROMPT_APPEND_MAX_BYTES,
  append: PROMPT_APPEND_MAX_BYTES,
};

/** Cap for `workers.<id>.prompt` — the same as an `append` fragment. */
export const WORKER_PROMPT_MAX_BYTES = PROMPT_APPEND_MAX_BYTES;

/** Length of `text` in UTF-8 bytes (TextEncoder, not Buffer: the renderer imports this module too). */
export function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

/** A field's text, or undefined when it is unset: not a string, or blank. Non-blank text loses its surrounding whitespace. */
function textOf(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Apply one injection to a prompt body. Pure, and the identity when there is
 * nothing to apply: with no injection — or one whose fields are all blank —
 * the body comes back untouched, not trimmed and not reordered, so a host and
 * a config that set nothing get the built-in prompt verbatim.
 */
export function applyPromptInjection(builtIn: string, injection: PromptInjection | undefined): string {
  const override = textOf(injection?.override);
  if (override !== undefined) return override;
  const prepend = textOf(injection?.prepend);
  const append = textOf(injection?.append);
  if (prepend === undefined && append === undefined) return builtIn;
  return [prepend, builtIn, append].filter((part): part is string => part !== undefined).join('\n\n');
}

/**
 * One prompt text's problem, or null. An absent value is fine; a present one
 * has to be a string of at most `maxBytes` UTF-8 bytes. Blank is fine too (it
 * counts as unset). An oversized value is an error, never a silent cut.
 */
export function promptTextProblem(value: unknown, at: string, maxBytes: number): string | null {
  if (value === undefined) return null;
  if (typeof value !== 'string') return `${at} must be a string (got ${JSON.stringify(value)})`;
  const bytes = utf8ByteLength(value);
  if (bytes > maxBytes) return `${at} is ${bytes} bytes, over the ${maxBytes}-byte limit`;
  return null;
}

/**
 * Validate a `prompts` section — or the same shape handed to `serverMain`.
 * Returns the problem or null. Blank fields are accepted: they are unset.
 */
export function validatePromptInjections(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) {
    return `prompts must be an object (got ${JSON.stringify(value)})`;
  }
  for (const [role, injection] of Object.entries(value as Record<string, unknown>)) {
    const at = `prompts.${role}`;
    if (!(PROMPT_ROLES as readonly string[]).includes(role)) {
      return `${at} is not a known role (allowed: ${PROMPT_ROLES.join(', ')})`;
    }
    if (typeof injection !== 'object' || injection === null || Array.isArray(injection)) {
      return `${at} must be an object (got ${JSON.stringify(injection)})`;
    }
    for (const [field, content] of Object.entries(injection as Record<string, unknown>)) {
      if (!(INJECTION_FIELDS as readonly string[]).includes(field)) {
        return `${at}.${field} is not a known field (allowed: ${INJECTION_FIELDS.join(', ')})`;
      }
      const problem = promptTextProblem(content, `${at}.${field}`, FIELD_MAX_BYTES[field as PromptInjectionField]);
      if (problem) return problem;
    }
  }
  return null;
}
