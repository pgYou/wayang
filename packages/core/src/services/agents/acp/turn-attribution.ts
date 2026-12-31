/**
 * Pure ACP turn attribution + loop guard primitives (#56): no IO, no logging,
 * no shared mutable state, and no mutation of arguments.
 */
export type CancelFact = 'abort' | 'prompt-timeout' | 'steer' | null;
export type DenialSource = 'policy' | 'timeout' | 'controller';
export interface TurnDenial {
  source: DenialSource; toolName: string; reason: string;
  sanitizedTarget: string; key: string; injectable: boolean;
}
export type TurnEndCategory = 'our_cancel' | 'our_timeout' | 'denied_by_policy' | 'denied_by_timeout' | 'denied_by_user' | 'agent_ended_unexpectedly' | 'completed';
export interface TurnGuardState {
  denialReissues: number; perKey: Map<string, number>;
  consecutiveDenialTurns: number;
  lastProgressSig: string; stagnantTurns: number;
}
export const TURN_LIMITS = {
  MAX_DENIAL_REISSUES: 3, MAX_PER_KEY: 1,
  MAX_CONSECUTIVE_DENIAL_TURNS: 2, MAX_STAGNANT_TURNS: 2,
} as const;

export interface ClassifyTurnEndInput {
  stopReason: string; cancelFact: CancelFact; denials: TurnDenial[]; hasQueuedMessages: boolean;
  /**
   * Consecutive denial reissues that led into THIS turn's prompt (per-turn:
   * zeroed on every non-reissue turn switch). Deliberately NOT the run-total
   * budget in TurnGuardState.denialReissues — that counter is sticky and
   * would let a much later cancelled turn ride on an old reissue.
   */
  turnDenialReissues?: number;
  /**
   * Trimmed length of THIS turn's assistant text (leading/trailing
   * whitespace excluded). §9.1 effective-body evidence: a residue-completed
   * turn must carry a real final answer, not a lone punctuation mark or
   * acknowledgment token.
   */
  turnTextTrimmedChars?: number;
}
const SOURCE_PRIORITY: readonly DenialSource[] = ['policy', 'timeout', 'controller'];
const CATEGORY_BY_SOURCE: Record<DenialSource, TurnEndCategory> = {
  policy: 'denied_by_policy', timeout: 'denied_by_timeout', controller: 'denied_by_user',
};

/**
 * §9.1 effective-body threshold, applied to both completion paths: a turn
 * carries a deliverable final answer only with trimmed text of at least this
 * many chars (a lone mark or acknowledgment token is intermediate chatter,
 * not a final answer).
 *
 * - residue rule (stopReason 'cancelled'): completed only when
 *   1. this turn is a denial-reissue round (per-turn reissue count > 0);
 *   2. this turn carries an effective body (see above);
 *   3. no external cancel/abort interrupted the turn (cancelFact wins above).
 * - normal end_turn: completed only with an effective body too — the last turn
 *   text is the ONLY result source (acp-worker-run's lastText()), so an
 *   end_turn without a summary would otherwise be "completed with an empty
 *   summary" (#83).
 */
export const MIN_RESIDUE_TURN_TEXT_CHARS = 8;

/** Distinguishable failure text: the agent ended its turn but delivered no
 * final summary — the one case the controller/client must tell apart from a
 * genuine completion (#83). */
export const NO_FINAL_SUMMARY_ERROR = 'ACP worker ended the turn without a final summary';

/** Cancel facts win over everything; a normal end_turn beats denials (the agent
 * saw the refusal and chose to wrap up — that is a completed turn, provided it
 * delivered a body — see MIN_RESIDUE_TURN_TEXT_CHARS); denials beat other stop
 * reasons; a cancelled stopReason in a denial-reissue round with this-turn
 * effective text is a completed turn (04-permissions §9.1: the agent's
 * 'cancelled' is a denial residue, not a cancellation). */
export function classifyTurnEnd(input: ClassifyTurnEndInput): TurnEndCategory {
  const { stopReason, cancelFact, denials } = input;
  if (cancelFact === 'abort') return 'our_cancel';
  if (cancelFact === 'prompt-timeout') return 'our_timeout';
  // #83: end_turn is a completion only when this turn carries the final
  // summary — the same effective-body bar the residue rule uses. Without it
  // the terminal result would be "completed" with an empty summary, which the
  // client cannot tell apart from a real delivery.
  if (stopReason === 'end_turn') {
    return (input.turnTextTrimmedChars ?? 0) >= MIN_RESIDUE_TURN_TEXT_CHARS
      ? 'completed'
      : 'agent_ended_unexpectedly';
  }
  if (denials.length > 0) {
    const present = new Set(denials.map((d) => d.source));
    return CATEGORY_BY_SOURCE[SOURCE_PRIORITY.find((s) => present.has(s)) ?? 'controller'];
  }
  // Denial residue (04-permissions §9.1): after a permission was refused in an
  // earlier turn (a reissue round followed), the agent may comply with the
  // notice, deliver its final text, and STILL end with stopReason 'cancelled'
  // — the stopReason echoes the refused tool call and cannot self-certify a
  // cancellation. Per-turn reissue evidence plus this turn's effective text
  // outrank it. External cancels never reach here (cancelFact won above); a
  // non-reissue turn or a turn without an effective body still ends
  // unexpectedly.
  if (
    stopReason === 'cancelled' &&
    (input.turnDenialReissues ?? 0) > 0 &&
    (input.turnTextTrimmedChars ?? 0) >= MIN_RESIDUE_TURN_TEXT_CHARS
  ) {
    return 'completed';
  }
  return 'agent_ended_unexpectedly';
}
function normalizeForKey(value: string): string { return value.toLowerCase().replace(/\s+/g, ' ').trim(); }
/** Stable budget identity: lower case, whitespace collapsed, source|tool|target. */
export function denialKey(input: { source: string; toolName: string; sanitizedTarget: string }): string {
  return [normalizeForKey(input.source), normalizeForKey(input.toolName), normalizeForKey(input.sanitizedTarget)].join('|');
}
const SENSITIVE_SEGMENT = /key|token|secret|password|credential|id_rsa|\.env/i;
export interface SanitizeTargetOptions { home?: string; workspace?: string }
/** Reduce a target to a low-cardinality label; a sensitive word redacts its whole segment. */
export function sanitizeTarget(target: string, options: SanitizeTargetOptions = {}): string {
  const candidates: Array<{ prefix: string; label: string }> = [];
  if (options.home) candidates.push({ prefix: options.home, label: '<home>' });
  if (options.workspace) candidates.push({ prefix: options.workspace, label: '<ws>' });
  // Workspace often lives under home: the longest matching prefix wins.
  candidates.sort((a, b) => b.prefix.length - a.prefix.length);
  const match = candidates.find((c) => target.startsWith(c.prefix));
  let base = target;
  if (match) base = `${match.label}${target.slice(match.prefix.length)}`;
  else if (target.startsWith('/')) base = `<path>/${target.split('/').filter(Boolean).slice(-2).join('/')}`;
  return base.split('/').map((s) => (SENSITIVE_SEGMENT.test(s) ? '[redacted]' : s)).join('/');
}

/** Flatten untrusted text before it is placed inside an injected notice. */
export function sanitizeForPrompt(text: string): string {
  // Control chars by code point (eslint no-control-regex rejects a control-char regex).
  const flattened = Array.from(text, (ch) => {
    const code = ch.codePointAt(0) ?? 0;
    if (ch === '\r' || ch === '\n') return ' ';
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) return /\s/.test(ch) ? ' ' : '';
    return ch;
  }).join('').replace(/\s+/g, ' ').trim();
  return flattened.length > 200 ? `${flattened.slice(0, 200)}…` : flattened;
}
const NOTICE_MAX_CHARS = 800;
const NOTICE_FIELD_MAX_CHARS = 100;
function clipField(value: string): string {
  const clean = sanitizeForPrompt(value);
  return clean.length > NOTICE_FIELD_MAX_CHARS ? `${clean.slice(0, NOTICE_FIELD_MAX_CHARS)}…` : clean;
}
const ZH_SOURCE: Record<DenialSource, string> = { policy: '策略', timeout: '审批超时', controller: '用户' };
const EN_SOURCE: Record<DenialSource, string> = { policy: 'Policy', timeout: 'Approval timeout', controller: 'User' };
interface NoticeTemplate {
  header: (total: number) => string; line: (index: number, d: TurnDenial) => string;
  omitted: (count: number) => string; footer: string;
}

const ZH_TEMPLATE: NoticeTemplate = {
  header: (total) =>
    `[SYSTEM NOTICE] 非用户消息 | wayang 编排层注入\n上一回合有 ${total} 个工具调用被拒绝，操作均未执行：\n`,
  line: (index, d) =>
    `${index}) 工具=${clipField(d.toolName)}；拒绝来源=${ZH_SOURCE[d.source]}；原因=${clipField(d.reason)}；目标=${clipField(d.sanitizedTarget)}`,
  omitted: (count) => `…(还有 ${count} 条省略)\n`,
  footer:
    '请勿重复上述被拒操作；请改用其它合规方式继续完成任务，若确实无法继续，请明确说明原因。\n[/SYSTEM NOTICE]',
};

const EN_TEMPLATE: NoticeTemplate = {
  header: (total) =>
    `[SYSTEM NOTICE] not a user message | injected by wayang orchestrator\nIn the previous turn, ${total} tool calls were denied; none of them were executed:\n`,
  line: (index, d) =>
    `${index}) tool=${clipField(d.toolName)}; denied by=${EN_SOURCE[d.source]}; reason=${clipField(d.reason)}; target=${clipField(d.sanitizedTarget)}`,
  omitted: (count) => `…(${count} more omitted)\n`,
  footer:
    'Do not retry the denied operations above; use other compliant approaches to continue the task, or state clearly that you cannot proceed.\n[/SYSTEM NOTICE]',
};

/** A reissue notice for the agent. Only injectable denials are rendered; an
 * empty result (nothing injectable) must not be injected by the caller. */
export function buildDenialNotice(denials: TurnDenial[], locale: string = 'zh'): string {
  const injectable = denials.filter((d) => d.injectable === true);
  if (injectable.length === 0) return '';
  const template = locale.toLowerCase().startsWith('en') ? EN_TEMPLATE : ZH_TEMPLATE;
  const header = template.header(injectable.length);
  const lines = injectable.map((d, index) => template.line(index + 1, d));
  const render = (kept: number): string => {
    const omitted = lines.length - kept;
    const note = omitted > 0 ? template.omitted(omitted) : '';
    const body = lines.slice(0, kept).map((line) => `${line}\n`).join('');
    return `${header}${body}${note}${template.footer}`;
  };

  let kept = 0;
  while (kept < lines.length && render(kept + 1).length <= NOTICE_MAX_CHARS) kept += 1;
  const notice = render(kept);
  return notice.length <= NOTICE_MAX_CHARS ? notice : notice.slice(0, NOTICE_MAX_CHARS);
}

export function resetTurnGuard(): TurnGuardState {
  return {
    denialReissues: 0,
    perKey: new Map<string, number>(),
    consecutiveDenialTurns: 0,
    lastProgressSig: '',
    stagnantTurns: 0,
  };
}

export interface AdvanceGuardInput {
  category: TurnEndCategory;
  denials: TurnDenial[];
  progressSig: string;
}

/** Fold one finished turn into a fresh guard state. denialReissues is owned by the caller. */
export function advanceGuard(guard: TurnGuardState, input: AdvanceGuardInput): TurnGuardState {
  const { category, denials, progressSig } = input;
  const perKey = new Map(guard.perKey);
  if (category.startsWith('denied_by_')) {
    for (const d of denials) {
      const key = denialKey(d);
      perKey.set(key, (perKey.get(key) ?? 0) + 1);
    }
  }
  const stagnantTurns =
    progressSig !== '' && progressSig === guard.lastProgressSig ? guard.stagnantTurns + 1 : 0;

  return {
    ...guard,
    perKey,
    consecutiveDenialTurns: category.startsWith('denied_by_')
      ? guard.consecutiveDenialTurns + 1
      : 0,
    lastProgressSig: progressSig,
    stagnantTurns,
  };
}

export interface TurnNextAction {
  action: 'terminate' | 'continue' | 'reissue';
  reason?: string;
}

/**
 * Decide what to do after a turn ended. No wall-clock or turn-count ceiling
 * applies (v0.9.7 removed run-duration limits): the guard only carries the
 * denial budgets and the no-progress detector.
 */
export function decideNextAction(
  guard: TurnGuardState,
  category: TurnEndCategory,
  hasQueuedMessages: boolean,
  denials: TurnDenial[] = [],
): TurnNextAction {
  if (guard.stagnantTurns >= TURN_LIMITS.MAX_STAGNANT_TURNS) {
    return {
      action: 'terminate',
      reason: `no progress across ${TURN_LIMITS.MAX_STAGNANT_TURNS} turns`,
    };
  }
  if (category === 'our_cancel') return { action: 'terminate', reason: 'Aborted' };
  if (category === 'our_timeout') return { action: 'terminate', reason: 'request timed out' };

  if (category === 'denied_by_policy' || category === 'denied_by_timeout' || category === 'denied_by_user') {
    // Every denial source shares the reissue machinery: the refusal goes back
    // to the agent as an injectable SYSTEM NOTICE and the agent decides
    // whether to try a different approach or end. Only an exhausted reissue
    // budget (or a real cancel/timeout above) terminates.
    // Protocol-level denials (permissionMode 'agent') carry injectable=false:
    // there is nothing to put in a follow-up notice. Even though the category
    // is still denied_by_policy, a turn whose denials are ALL non-injectable
    // must terminate instead of reissuing an empty notice.
    if (denials.length > 0 && denials.every((d) => d.injectable === false)) {
      const tool = denials[0].toolName;
      return { action: 'terminate', reason: `non-injectable denial: ${tool}` };
    }
    if (guard.denialReissues >= TURN_LIMITS.MAX_DENIAL_REISSUES) {
      return {
        action: 'terminate',
        reason: `denial reissue budget exhausted (${TURN_LIMITS.MAX_DENIAL_REISSUES}/${TURN_LIMITS.MAX_DENIAL_REISSUES})`,
      };
    }
    // MAX_CONSECUTIVE_DENIAL_TURNS is part of the state contract; two denial
    // turns in a row stop the loop even when each denial has a different key.
    if (guard.consecutiveDenialTurns >= TURN_LIMITS.MAX_CONSECUTIVE_DENIAL_TURNS) {
      return {
        action: 'terminate',
        reason: `consecutive denial turns reached (${TURN_LIMITS.MAX_CONSECUTIVE_DENIAL_TURNS})`,
      };
    }
    const source: DenialSource =
      category === 'denied_by_policy' ? 'policy' : category === 'denied_by_timeout' ? 'timeout' : 'controller';
    for (const d of denials.filter((item) => item.source === source)) {
      for (const key of [d.key, denialKey(d)]) {
        if ((guard.perKey.get(key) ?? 0) >= TURN_LIMITS.MAX_PER_KEY) {
          return { action: 'terminate', reason: `per-key budget exhausted: ${key}` };
        }
      }
    }
    return { action: 'reissue' };
  }

  if (category === 'agent_ended_unexpectedly') {
    return hasQueuedMessages
      ? { action: 'continue' }
      : { action: 'terminate', reason: 'agent ended the turn unexpectedly' };
  }
  return hasQueuedMessages ? { action: 'continue' } : { action: 'terminate' };
}

export interface TurnEndErrorOptions {
  /** stopReason of the turn, used by the 'agent_ended_unexpectedly' wording. */
  stopReason?: string;
}

/** Short error text for the orchestrator. Independent of the injected notice. */
export function turnEndErrorText(
  category: TurnEndCategory,
  denials: TurnDenial[],
  options: TurnEndErrorOptions = {},
): string {
  const winner: DenialSource | null =
    category === 'denied_by_policy'
      ? 'policy'
      : category === 'denied_by_timeout'
        ? 'timeout'
        : category === 'denied_by_user'
          ? 'controller'
          : null;
  if (winner) {
    const toolName =
      denials.find((d) => d.source === winner)?.toolName ?? denials[0]?.toolName ?? 'unknown';
    const wording: Record<DenialSource, string> = {
      policy: `Permission denied by policy: ${toolName}`,
      timeout: `Permission request timed out: ${toolName}`,
      controller: `Permission denied by user: ${toolName}`,
    };
    return wording[winner];
  }
  switch (category) {
    case 'our_cancel':
      return 'Aborted';
    case 'our_timeout':
      return 'ACP worker request timed out';
    case 'agent_ended_unexpectedly':
      // #83: an end_turn that carried no deliverable body has its own wording
      // so completion-without-summary stays countable in the failure stats.
      return options.stopReason === 'end_turn'
        ? NO_FINAL_SUMMARY_ERROR
        : `ACP worker ended the turn unexpectedly (stopReason=${options.stopReason ?? 'unknown'})`;
    case 'completed':
      return '';
    default:
      return '';
  }
}
