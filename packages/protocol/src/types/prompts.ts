// --- Prompt injection (issue #120) ---

/**
 * The one prompt injection an agent's built-in prompt gets (issue #120). Core
 * applies it once, to the body it is handed. Where the text came from is not
 * core's business: each agent's config carries it (`controller.prompt`,
 * `worker.prompt`, `workers.<id>.prompt`), and a host writes its own line
 * into those fields at its config entry (`withHostPrompts`, host-prompts.ts).
 *
 * `override` replaces the prompt BODY it is applied to; `prepend` and
 * `append` then wrap the replacement as they would wrap the built-in text.
 * Only the body: the runtime context (worker list, skills, environment,
 * rules files) is still appended by core, since only core knows those facts
 * at run time. Nothing uses `override` / `prepend` today — the config fields
 * are plain text to append — but the merge rule is complete.
 */
export interface PromptInjection {
  /** 整段替换：不使用内置的正文，改用这段文本。同一份注入里的 prepend / append 照常拼在它前后。 */
  override?: string;
  /** 拼在正文之前。 */
  prepend?: string;
  /** 拼在正文之后。 */
  append?: string;
}

/**
 * UTF-8 byte cap of an agent's `prompt` field as core receives it: the user's
 * text plus whatever the host adds to it.
 */
export const PROMPT_MAX_BYTES = 32 * 1024;

/**
 * UTF-8 byte cap of the text a user types into a prompt field (the settings
 * page, a worker form). Smaller than `PROMPT_MAX_BYTES`, so the host's line
 * still fits under it.
 */
export const PROMPT_APPEND_MAX_BYTES = 8 * 1024;

/** Length of `text` in UTF-8 bytes (TextEncoder, not Buffer: the renderer imports this module too). */
export function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

/** A field's text, or undefined when it is unset: not a string, or blank. Non-blank text loses its surrounding whitespace. */
export function promptTextOf(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Apply one injection to a prompt body. Pure, and the identity when there is
 * nothing to apply: with no injection — or one whose fields are all blank —
 * the body comes back untouched, not trimmed and not reordered, so an agent
 * without a `prompt` gets the built-in prompt verbatim.
 *
 * `override` replaces the body only. `prepend` and `append` wrap whatever the
 * body became — the built-in text, or the `override` that replaced it.
 */
export function applyPromptInjection(builtIn: string, injection: PromptInjection | undefined): string {
  const override = promptTextOf(injection?.override);
  const prepend = promptTextOf(injection?.prepend);
  const append = promptTextOf(injection?.append);
  if (override === undefined && prepend === undefined && append === undefined) return builtIn;
  return [prepend, override ?? builtIn, append].filter((part): part is string => part !== undefined).join('\n\n');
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
