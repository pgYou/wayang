// Issue #133 first layer: the add_task title repair hook. Controllers keep
// omitting the required `title` key (31% of add_task calls in the 1.0.1
// dogfooding data; the discriminating variable was key order — calls that
// opened with `description` dropped `title`). This module builds the
// `experimental_repairToolCall` hook that fills the title in BEFORE the SDK
// marks the call invalid, so the task is created without the wasted
// error-and-retry round trip (median 22s, 1,718 output tokens per failure).
//
// Repair strategy (three-level degradation):
//   1. small model (the controller's own model binding) writes the title;
//   2. on LLM failure / timeout / empty output: heuristic — the description's
//      first meaningful line, cleaned;
//   3. no usable source at all → return null and keep the SDK's default
//      invalid / tool-error / retry path (B1).
//
// The hook must NEVER throw — the SDK replaces the original error with
// ToolCallRepairError when it does. Every internal failure returns null.

import { generateText, InvalidToolInputError, type LanguageModel, type ToolCallRepairFunction, type ToolSet } from 'ai';
import type { Logger } from '../../../infra/logger';

/** Small-model budget for one title generation. The hook sits on the step
 *  critical path; the pre-fix failure cost a median 22s, so the repair must
 *  land clearly below that. One attempt, no retry (SDK allows one repair per
 *  call — a retry here would violate that budget). */
export const ADD_TASK_TITLE_TIMEOUT_MS = 8_000;

/** Tracker capacity guard: entries are consumed (query-and-delete) by the
 *  add_task execute path, but a crashed call could leak its marker. Bound the
 *  leak instead of growing forever. */
const TITLE_REPAIR_TRACKER_MAX_ENTRIES = 1000;

const TITLE_SYSTEM_PROMPT = [
  'You write short task titles.',
  'Return ONLY the title itself: no quotes, no backticks, no Markdown, no explanations.',
  'At most 50 characters. Use the same language as the task description.',
].join(' ');

export type TitleRepairSource = 'llm' | 'heuristic';

/**
 * One-shot markers for add_task calls whose title was auto-completed by the
 * repair hook. `register` records (toolCallId → source); the add_task execute
 * path queries via {@link isTitleAutoCompleted}, which CONSUMES the entry
 * (query-and-delete) so a stale marker never leaks into a later call. Shared
 * between the controller's tool layer and the turn loop the same way the
 * `recorder` is (created in ControllerAgent.create, injected into both).
 */
export class TitleRepairTracker {
  private readonly entries = new Map<string, TitleRepairSource>();

  register(toolCallId: string, source: TitleRepairSource): void {
    if (this.entries.size >= TITLE_REPAIR_TRACKER_MAX_ENTRIES && !this.entries.has(toolCallId)) {
      // Map iterates in insertion order — the first key is the oldest.
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) this.entries.delete(oldest);
    }
    this.entries.set(toolCallId, source);
  }

  /** Query-and-delete: true exactly once per registered call. */
  isTitleAutoCompleted(toolCallId: string): boolean {
    if (!this.entries.has(toolCallId)) return false;
    this.entries.delete(toolCallId);
    return true;
  }
}

/** Truncate to at most 50 characters under BOTH counting units: zod 4's
 *  `.max(50)` counts UTF-16 code units (verified: 50 emoji are rejected),
 *  while the code-point cut keeps surrogate pairs intact. Stopping as soon as
 *  the UTF-16 length would exceed the limit satisfies both. */
function truncateTitle(title: string): string {
  let out = '';
  for (const point of Array.from(title)) {
    if (out.length + point.length > 50) break;
    out += point;
  }
  return out;
}

function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/**
 * Clean a small-model title: trim, strip surrounding quotes / backticks /
 * hashes / asterisks (a title that comes back wrapped in `"…"` or `**…**`
 * must not leak the wrapper into TaskDetail), collapse whitespace, truncate.
 */
export function cleanTitle(raw: string): string {
  let text = raw.trim();
  // Strip wrapper runs from each end, repeatedly (independently: '## heading'
  // has only a leading run; '**bold**' has both).
  // eslint-disable-next-line no-constant-condition
  while (true) {
    const stripped = text.replace(/^["'`#*]+/, '').replace(/["'`#*]+$/, '').trim();
    if (stripped === text) break;
    text = stripped;
  }
  return truncateTitle(collapseWhitespace(text));
}

const FENCE_RE = /^\s*(```|~~~)/;
const LEADING_PREFIX_RE = /^\s*(?:#{1,6}|[-*+]|\d+[.)]|>)+\s*/;

/**
 * Heuristic title: the description's first line that survives cleaning
 * (rules from the research memo's resolveTaskTitle): skip blank and fenced
 * lines, strip repeated Markdown prefixes (headings, list markers, quotes),
 * strip emphasis wrappers, drop trailing closing hashes, collapse whitespace.
 * Returns '' when no usable line exists — the caller then returns null so the
 * original validation error reaches the model (B1/B3: no empty-title task).
 */
export function deriveTitleFromDescription(description: string): string {
  for (const rawLine of description.split(/\r?\n/)) {
    if (rawLine.trim() === '' || FENCE_RE.test(rawLine)) continue;
    let line = rawLine.replace(LEADING_PREFIX_RE, '');
    // Emphasis wrappers on both ends.
    line = line.replace(/^\*\*(.+)\*\*$/, '$1').replace(/^__(.+)__$/, '$1');
    line = line.replace(/^\*(.+)\*$/, '$1').replace(/^_(.+)_$/, '$1');
    if (line.trim() === '') continue;
    // Trailing closing hashes (ATX-closed headings).
    line = line.replace(/\s+#+\s*$/, '');
    const collapsed = collapseWhitespace(line);
    if (collapsed === '') continue;
    return truncateTitle(collapsed);
  }
  return '';
}

type TitleLlmResult =
  | { status: 'ok'; text: string }
  | { status: 'timeout' }
  | { status: 'error' };

/**
 * One small-model title generation. The timeout controller mirrors the
 * compaction summarizer pattern; the turn's abort signal is merged in via
 * AbortSignal.any so a user abort (ESC) cancels the request immediately.
 * Never throws — failures come back as status.
 */
async function generateTitleFromModel(
  model: LanguageModel,
  description: string,
  turnSignal: AbortSignal,
  timeoutMs: number = ADD_TASK_TITLE_TIMEOUT_MS,
): Promise<TitleLlmResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const { text } = await generateText({
      model,
      system: TITLE_SYSTEM_PROMPT,
      prompt: description,
      abortSignal: AbortSignal.any([turnSignal, controller.signal]),
    });
    return { status: 'ok', text };
  } catch {
    // A turn abort surfaces the same way as a timeout here; both mean "stop
    // repairing" and are handled by the caller (heuristic fallback, and the
    // abort re-check below drops the repair entirely).
    return controller.signal.aborted ? { status: 'timeout' } : { status: 'error' };
  } finally {
    clearTimeout(timer);
  }
}

function parseArgs(input: unknown): Record<string, unknown> | null {
  if (typeof input !== 'string') return null;
  try {
    const value: unknown = JSON.parse(input);
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
    return value as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** Deps injected by the turn loop; everything the hook needs is closed over
 *  per turn (fresh abort channel + freshly resolved model each run). */
export interface AddTaskTitleRepairDeps {
  tools: ToolSet;
  tracker: TitleRepairTracker;
  model: LanguageModel;
  logger: Logger;
  /** The turn's abort channel — an aborted turn stops repairing. */
  abortSignal: AbortSignal;
  /** Small-model budget override (tests); defaults to ADD_TASK_TITLE_TIMEOUT_MS. */
  timeoutMs?: number;
}

/**
 * Factory for the `experimental_repairToolCall` hook (issue #133, layer 1).
 * Only repairs `add_task` calls that failed input validation
 * (InvalidToolInputError) with a missing `title` and a usable string
 * `description`; every other failure keeps the SDK's default path. The
 * repaired input puts `title` FIRST (the observed key-order discriminator).
 */
export function createAddTaskTitleRepair(deps: AddTaskTitleRepairDeps): ToolCallRepairFunction<ToolSet> {
  const { tracker, model, logger, abortSignal: turnSignal } = deps;
  return async ({ toolCall, tools, error }) => {
    try {
      if (toolCall.toolName !== 'add_task') return null;
      if (!InvalidToolInputError.isInstance(error)) return null;
      // An aborted turn repairs nothing: no small-model request, no task.
      if (turnSignal.aborted) return null;

      const args = parseArgs(toolCall.input);
      if (args === null) return null;
      if ('title' in args) return null; // other validation errors stay as-is
      if (typeof args.description !== 'string') return null; // no title source
      if (turnSignal.aborted) return null;

      const startedAt = Date.now();
      let title = '';
      let source: TitleRepairSource = 'llm';
      let fallbackReason: 'llm_error' | 'llm_timeout' | 'llm_empty' | undefined;

      const llm = await generateTitleFromModel(model, args.description, turnSignal, deps.timeoutMs);
      if (llm.status === 'ok') {
        title = cleanTitle(llm.text);
        if (title === '') fallbackReason = 'llm_empty';
      } else {
        fallbackReason = llm.status === 'timeout' ? 'llm_timeout' : 'llm_error';
      }
      if (title === '') {
        title = deriveTitleFromDescription(args.description);
        source = 'heuristic';
      }
      if (fallbackReason !== undefined) {
        logger.debug(
          { agent: 'controller', toolCallId: toolCall.toolCallId, reason: fallbackReason },
          'add_task title LLM generation failed; using heuristic fallback',
        );
      }
      if (title === '') return null; // no usable source — keep the original error
      if (turnSignal.aborted) return null;

      // Pre-validate against the real add_task schema (the hook's tool set —
      // recordToolCalls preserves inputSchema). A call that is still invalid
      // (e.g. bad priority) keeps its original error for the model to fix.
      const target = tools.add_task ?? deps.tools.add_task;
      const schema = (target as { inputSchema?: { safeParse?: (value: unknown) => { success: boolean } } })
        ?.inputSchema;
      if (!schema || typeof schema.safeParse !== 'function') return null;
      if (!schema.safeParse({ title, ...args }).success) return null;

      tracker.register(toolCall.toolCallId, source);
      logger.warn(
        {
          agent: 'controller',
          toolCallId: toolCall.toolCallId,
          source,
          title,
          durationMs: Date.now() - startedAt,
        },
        'add_task title auto-completed: controller omitted the required title',
      );
      // Title first: the SDK re-parses and re-validates this input; on success
      // the call executes normally with the SAME toolCallId (the tracker key).
      return { ...toolCall, input: JSON.stringify({ title, ...args }) };
    } catch {
      return null; // never let the hook throw (SDK would wrap ToolCallRepairError)
    }
  };
}
