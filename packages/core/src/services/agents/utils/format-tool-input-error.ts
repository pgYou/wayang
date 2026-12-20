// Issue #133 layer 3 — slim the persisted text of tool INPUT validation
// errors. Today the SDK's InvalidToolInputError message embeds the ENTIRE
// argument JSON ("Value: {…1191 chars…}") and a raw zod issue dump; every
// failure was re-sent to the model and stored in the conversation, bloating
// the context. This formatter rewrites the persisted record into a compact
// four-part text (headline / problem lines / received-summary / fix hint)
// that never contains the full argument payload.
//
// It ONLY handles input-validation errors: the tool-error parts that carry an
// InvalidToolInputError (as an instance, or as its message string — the
// streamText path stringifies it before the part reaches us). Everything
// else (e.g. errors thrown from a tool's execute) returns null and the caller
// keeps the existing text path. Errors thrown from execute keep their
// original message.

import { InvalidToolInputError } from 'ai';

/** Compact expected-type hints for known fields (matches the issue example:
 *  `Missing required: title (string, max 50 chars)`). */
const FIELD_HINTS: Record<string, string> = {
  'add_task.title': 'string, max 50 chars',
};

const ADD_TASK_MISSING_TITLE_FIX =
  'Fix: resend with title as the FIRST key; the description can be reused from your previous call.';
const GENERIC_FIX =
  'Fix: resend the call with the fields listed above filled in; the other arguments can be reused.';
const GENERIC_FALLBACK_FIX =
  'Fix: check the arguments against the tool schema and resend.';

/** Strings at or below this length are echoed as values instead of lengths. */
const SHORT_STRING_MAX = 20;

interface ZodIssueLike {
  code?: string;
  path?: Array<string | number | symbol>;
  message?: string;
  expected?: string;
  maximum?: number;
  options?: Array<string | number>;
}

export interface FormatToolInputValidationInput {
  toolName: string;
  /** The tool-error part's `error` field: InvalidToolInputError instance or its message string. */
  error: unknown;
  /** The tool-error part's `input` field (parsed args object, or raw text when unparseable). */
  input?: unknown;
}

/**
 * Format a tool input-validation error for the persisted record.
 * Returns null when this is NOT an input-validation error (unknown shape or
 * a different tool's message) — the caller then keeps the existing text.
 */
export function formatToolInputValidation({
  toolName,
  error,
  input,
}: FormatToolInputValidationInput): string | null {
  const issues = extractIssues(toolName, error);
  if (issues === null) return null;

  const lines: string[] = [`Invalid input for tool ${toolName}.`];
  if (issues.length === 0) {
    // Recognized as a validation error but no parsable problems: generic
    // two-line fallback, no argument data.
    return `${lines[0]}\n${GENERIC_FALLBACK_FIX}`;
  }

  const received = isRecord(input) ? input : undefined;
  const problemLines = issues.map((issue) => renderIssue(toolName, issue, received));
  const missingFields = issues
    .filter((issue) => issue.code === 'invalid_type' && getField(issue) !== undefined
      && received !== undefined && received[getField(issue) as string] === undefined)
    .map((issue) => getField(issue) as string);
  const isAddTaskMissingTitle = toolName === 'add_task' && missingFields.includes('title');

  lines.push(...problemLines);

  // Received: keys, types and lengths only — never the full content.
  if (typeof input === 'string') {
    lines.push(`Received: unparseable argument text (${input.length} chars)`);
  } else if (received !== undefined) {
    const summary = Object.entries(received).map(([key, value]) => {
      const hint = receivedHint(value);
      return hint === null ? null : `${key} (${hint})`;
    });
    const printable = summary.filter((entry): entry is string => entry !== null);
    if (printable.length > 0) lines.push(`Received: ${printable.join(', ')}`);
  }

  lines.push(isAddTaskMissingTitle ? ADD_TASK_MISSING_TITLE_FIX : GENERIC_FIX);
  return lines.join('\n');
}

/** Only InvalidToolInputError messages are recognized: an instance (checked
 *  via isInstance + toolName), or a string with the SDK's default message
 *  prefix. Anything else → null (not an input-validation error). */
function extractIssues(toolName: string, error: unknown): ZodIssueLike[] | null {
  if (typeof error === 'string') {
    if (!error.startsWith(`Invalid input for tool ${toolName}:`)) return null;
    return parseIssuesFromMessage(error);
  }
  if (InvalidToolInputError.isInstance(error)) {
    const instance = error as { toolName?: string; cause?: { issues?: unknown; cause?: { issues?: unknown } }; message?: string };
    if (instance.toolName !== undefined && instance.toolName !== toolName) return null;
    const direct = asIssues(instance.cause?.issues);
    if (direct !== null) return direct;
    const nested = asIssues(instance.cause?.cause?.issues);
    if (nested !== null) return nested;
    // Fall back to parsing the message (it embeds the issues as JSON).
    if (typeof instance.message === 'string' && instance.message.startsWith(`Invalid input for tool ${toolName}:`)) {
      return parseIssuesFromMessage(instance.message);
    }
    return [];
  }
  return null;
}

function asIssues(value: unknown): ZodIssueLike[] | null {
  return Array.isArray(value) ? (value as ZodIssueLike[]) : null;
}

/** The zod issues ride behind the final `\nError message: ` marker (the args
 *  JSON precedes them, so the LAST occurrence is the real one). */
function parseIssuesFromMessage(message: string): ZodIssueLike[] {
  const marker = 'Error message: ';
  const idx = message.lastIndexOf(marker);
  if (idx === -1) return [];
  try {
    const parsed: unknown = JSON.parse(message.slice(idx + marker.length));
    if (Array.isArray(parsed)) return parsed as ZodIssueLike[];
  } catch {
    // fall through
  }
  return [];
}

function getField(issue: ZodIssueLike): string | undefined {
  const path = issue.path;
  if (!Array.isArray(path) || path.length === 0) return undefined;
  return path.map(String).join('.');
}

function typeName(value: unknown): string {
  if (value === null) return 'null';
  return typeof value;
}

function fieldHint(toolName: string, field: string, expected: string | undefined): string {
  return FIELD_HINTS[`${toolName}.${field}`] ?? expected ?? 'unknown';
}

function renderIssue(toolName: string, issue: ZodIssueLike, received: Record<string, unknown> | undefined): string {
  const field = getField(issue) ?? '(root)';
  switch (issue.code) {
    case 'invalid_type': {
      const value = received?.[field];
      if (value === undefined) {
        return `Missing required: ${field} (${fieldHint(toolName, field, issue.expected)})`;
      }
      return `${field}: expected ${fieldHint(toolName, field, issue.expected)}, received ${typeName(value)}`;
    }
    case 'too_big':
      return `${field}: must be ≤ ${issue.maximum}`;
    case 'invalid_enum_value':
      return `${field}: expected one of ${(issue.options ?? []).map(String).join(', ')}`;
    default:
      return `${field}: ${issue.message ?? 'Invalid input'}`;
  }
}

/** One received-entry summary: key (type[, length]) — content only for short
 *  scalars (matches the issue example: `priority ("high")`,
 *  `multiStage (false)` vs `description (string, 1191 chars)`). */
function receivedHint(value: unknown): string | null {
  if (typeof value === 'string') {
    return value.length <= SHORT_STRING_MAX ? JSON.stringify(value) : `string, ${value.length} chars`;
  }
  if (typeof value === 'number' || typeof value === 'boolean' || value === null) return String(value);
  if (Array.isArray(value)) return `array, ${value.length} items`;
  if (isRecord(value)) return `object, ${Object.keys(value).length} keys`;
  return null; // symbols / functions etc. — omit the entry
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
