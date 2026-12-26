// Extra request-body fields (#153 follow-up) — the role-level `requestParams`
// (`controller.requestParams` / `worker.requestParams`): a JSON object core
// merges verbatim into the OpenAI-compatible request body. It is the fallback
// for models the built-in reasoning-effort table does not cover: the user
// writes the vendor's own switch there (`enable_thinking`, `reasoning_effort`
// with other level names, `thinking.type`, …).
//
// Zero Node built-ins in this file (protocol discipline).

/** A JSON value — what a `requestParams` value may be. */
export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

/** A role's extra request-body fields. */
export type RequestParams = Record<string, JsonValue>;

/**
 * Request-body fields Wayang sends itself as request STRUCTURE. `requestParams`
 * exists for the endpoint's extra parameters, so it may not override them.
 */
export const REQUEST_PARAMS_RESERVED_KEYS: readonly string[] = ['model', 'messages', 'tools', 'tool_choice', 'stream', 'stream_options'];

/**
 * A role's `requestParams` problem, or null: it must be an object (not an array
 * or a scalar) whose keys stay off `REQUEST_PARAMS_RESERVED_KEYS`. Checked on
 * load and on every hot-update candidate (`validateConfig` runs it); hosts also
 * call it for a field-level message.
 */
export function requestParamsProblem(value: unknown, at: string): string | null {
  if (value === undefined) return null;
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return `${at} must be an object (got ${JSON.stringify(value)})`;
  }
  for (const key of REQUEST_PARAMS_RESERVED_KEYS) {
    if (Object.hasOwn(value, key)) return `${at} must not override "${key}"`;
  }
  return null;
}
