// Per-turn read budget for the controller's read tools (issue #122, §2.5).
//
// The budget is a hard limit at the tool layer: within one controller turn
// (one ControllerLoop wake-up — from the moment the controller is woken
// until its reply ends), the three read tools (search_files, read_file,
// search_content) share a maximum call count. Past the limit a call returns
// an [ERROR] string WITHOUT executing — it still lands in the transcript as
// a failed tool call (the execution recorder wraps this layer from the
// outside), so the timeline shows it, but it never touches the filesystem.
//
// Counting happens at call time: gate-refused calls and retries with another
// path burn budget too — probing the boundary is not a way around the limit.
//
// The limit itself is a HOST decision, not a user-config knob: core exposes
// the parameter and a default (5), the desktop passes { perTurn: 5 }
// explicitly, the CLI passes nothing and gets the default. `null` disables
// the budget entirely.

import type { Tool } from 'ai';

/** The tools whose calls share one per-turn budget. */
export const READ_BUDGET_TOOLS: ReadonlySet<string> = new Set([
  'search_files',
  'read_file',
  'search_content',
]);

/** Core default: five read-tool calls per controller turn (§2.5). */
export const DEFAULT_READ_LIMIT_PER_TURN = 5;

/**
 * The host-facing parameter shape (issue #122 §2.5). `perTurn` is the shared
 * per-turn call limit; `null` means unlimited. Injected via `serverMain` and
 * forwarded verbatim to the controller assembly point; never a user-config
 * value.
 */
export interface ControllerReadLimit {
  perTurn: number | null;
}

/**
 * Validate a host-provided read limit. `perTurn` must be a positive integer
 * or `null`. Runs at the `serverMain` entry so a bad injection fails boot
 * with a clear error instead of silently counting wrong later.
 */
export function assertValidControllerReadLimit(limit: ControllerReadLimit): void {
  const { perTurn } = limit;
  if (perTurn === null) return;
  if (!Number.isInteger(perTurn) || perTurn < 1) {
    throw new Error(
      `controllerReadLimit.perTurn must be a positive integer or null, got ${String(perTurn)}`,
    );
  }
}

/**
 * The per-turn counter. `consume()` is called on EVERY read-tool invocation
 * (allowed or not); `beginTurn()` resets it at the turn boundary, next to
 * `recorder.beginTurn()` in turn-run.ts.
 */
export class TurnReadBudget {
  private used = 0;

  constructor(readonly perTurn: number) {}

  /** Turn boundary — the count starts over each wake-up. */
  beginTurn(): void {
    this.used = 0;
  }

  /** Consume one slot; true when the call may proceed. */
  consume(): boolean {
    this.used += 1;
    return this.used <= this.perTurn;
  }
}

/**
 * Resolve the effective budget: undefined/unset → the core default (5);
 * `perTurn: null` → undefined (no budget layer at all, §2.5: "上限为 null
 * 时不包这一层").
 */
export function resolveTurnReadBudget(limit?: ControllerReadLimit): TurnReadBudget | undefined {
  const perTurn = (limit ?? { perTurn: DEFAULT_READ_LIMIT_PER_TURN }).perTurn;
  return perTurn === null ? undefined : new TurnReadBudget(perTurn);
}

/** The over-limit refusal (§2.5, verbatim wording). */
function limitMessage(toolName: string, perTurn: number): string {
  return `[ERROR] ${toolName}: file-read limit for this turn reached (${perTurn}). This limit is per turn: one turn lasts from the moment you are woken until this reply ends, and the count starts over the next time you are woken. Stop reading files yourself: hand the remaining checks to a worker (add_task), or report what you have verified so far.`;
}

/**
 * Wrap a tool set so the read tools share one per-turn budget.
 *
 * Same layering style as `recordToolCalls` (tool-call-recorder.ts): the
 * original execute is invoked with the same arguments and options; only the
 * budget check is added. Applied BEFORE recordToolCalls (i.e. inside it), so
 * a blocked call still gets an execution record. Tools without an execute
 * function and tools outside the budget list pass through untouched.
 */
export function wrapReadBudget(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- heterogeneous zod-inferred tool set (see common.ts relaxation boundary)
  tools: Record<string, any>,
  budget: TurnReadBudget,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- pass-through of the input tool set's shape
): Record<string, any> {
  const wrapped: Record<string, Tool> = {};
  for (const [name, def] of Object.entries(tools)) {
    if (!READ_BUDGET_TOOLS.has(name) || !def || typeof def.execute !== 'function') {
      wrapped[name] = def;
      continue;
    }
    const original = def.execute;
    wrapped[name] = {
      ...def,
      execute: async (args: unknown, options?: { toolCallId?: string }) => {
        // Counted at call time: refusals and path-probing burn budget too.
        if (!budget.consume()) return limitMessage(name, budget.perTurn);
        return original(args, options);
      },
    };
  }
  return wrapped;
}
