// #51 layer 2 — the capability gate: every segment classifies as
// read / write / inert / exec / network / dynamic / unknown, and the historic
// "no path candidate → allow" fallback is replaced by a gate that allows only
// what the capability tables justify: reads inside the allowed directories,
// writes whose resolved targets the path policy allows, side-effect-free
// verbs in a bare segment.

import { resolve as resolvePath } from 'node:path';
import {
  CMDSUBST_PLACEHOLDER,
  isDiscardRedirectTarget,
  type ShellSegment,
} from '../shell-lexer';
import { commandEntry, isInertCommand } from './command-tables';
import { decidePath, toToolDecision, withAskPaths } from './access-verdict';
import { isDateSetFlag, isGitConfigOptionWord, isReadOnlySegment, isWriteCommandHead } from './bash-classification';
import { headCommand, wrapperPrefixWords } from './bash-head';
import { SHELL_COMMANDS } from './shell-script';
import type { ToolAccessDecision, WorkerAccessScope } from './types';

/**
 * What ONE segment is capable of, beyond the read/write access split.
 *
 * `unknown` is split by cause so the ask reason can say WHICH check failed
 * (the review found one blanket "not on the capability tables" message behind
 * three unrelated situations):
 * - `unknown` — the head word is not on any capability table (or there is no
 *   command word at all);
 * - `unknown-subcommand` — the verb IS on a table, but this subcommand / shape
 *   is not covered as read-only (`git branch -D x`, `npm run build`);
 * - `unknown-git-config` — `git -c <name>=<value>` loads external
 *   configuration before the subcommand runs.
 */
export type SegmentCapability =
  | 'read'
  | 'write'
  | 'inert'
  | 'exec'
  | 'network'
  | 'dynamic'
  | 'unknown'
  | 'unknown-subcommand'
  | 'unknown-git-config';

/**
 * Launchers `headCommand` does NOT strip (it strips the wrapper-marked
 * prefixes — sudo / env / nohup / time / nice / ionice / command / exec /
 * builtin): the inner command sits behind the launcher's own arguments, so the
 * head word itself must be unfolded here. `ssh` is folded in: with no remote
 * command it is pure network, with one it launches that command on the far
 * side.
 */
const LAUNCHER_COMMANDS: ReadonlySet<string> = new Set([
  'script', 'su', 'setsid', 'watch', 'timeout', 'ssh',
]);

/** `source` / `.` run a script inside the current shell — inherently dynamic. */
const DYNAMIC_COMMANDS: ReadonlySet<string> = new Set(['source', '.']);

/**
 * Verbs that detach a process from the run that started it: `nohup` (SIGHUP
 * immune), `setsid` (new session), `disown` (removed from the job table). With
 * a trailing `&` these are THE backgrounding idioms; without it `nohup` /
 * `setsid` still escape the task lifecycle. None of them is "read-only".
 */
const DETACHED_COMMANDS: ReadonlySet<string> = new Set(['nohup', 'setsid', 'disown']);

/** A leading shell variable assignment (`FOO=1`), not a command word. */
const ASSIGNMENT_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*=/;
/** Bare numeric words — `timeout 5 cmd`, `watch -n 2 cmd` — not the inner command. */
const NUMERIC_PATTERN = /^\d+$/;
/** A command word built from an expansion (`$X`) or a backtick cannot be judged. */
const DYNAMIC_WORD_PATTERN = /[$`]/;

/** The word tokens of a segment, in source order (redirections dropped). */
function wordTexts(segment: ShellSegment): string[] {
  const words: string[] = [];
  for (const token of segment.tokens) {
    if (token.kind === 'word') words.push(token.word.text);
  }
  return words;
}

/** `of=../x` → `../x`; a word with no `NAME=` prefix comes back unchanged. */
function stripAssignment(word: string): string {
  const match = word.match(/^[A-Za-z_][A-Za-z0-9_]*=(.*)$/);
  return match === null ? word : match[1];
}

/**
 * The RELATIVE operand words of a command (options, absolute / `~` words and
 * command substitutions excluded). Absolute and `~` spellings were already
 * judged as path candidates by the sweep in `evaluateBashCommand`; relative
 * spellings were not — they are the ones this gate resolves against the cwd.
 */
function relativeOperands(words: readonly string[]): string[] {
  const operands: string[] = [];
  for (const word of words.slice(1)) {
    if (word.startsWith('-')) continue;
    if (word.includes(CMDSUBST_PLACEHOLDER)) continue;
    const value = stripAssignment(word);
    if (value === '' || value.startsWith('/') || value.startsWith('~')) continue;
    operands.push(value);
  }
  return operands;
}

/** Does this segment redirect stdout/stderr into a real (non-discard) file? */
function hasOutputRedirect(segment: ShellSegment): boolean {
  for (const token of segment.tokens) {
    if (token.kind !== 'redirect') continue;
    const { redirect } = token;
    if (redirect.kind !== 'output') continue;
    if (isDiscardRedirectTarget(redirect.target?.text)) continue;
    return true;
  }
  return false;
}

/** This segment's relative `< file` input targets (absolute ones were candidates). */
function relativeInputTargets(segment: ShellSegment): string[] {
  const targets: string[] = [];
  for (const token of segment.tokens) {
    if (token.kind !== 'redirect') continue;
    const { redirect } = token;
    if (redirect.kind !== 'input') continue;
    const target = redirect.target?.text;
    if (target === undefined || isDiscardRedirectTarget(target)) continue;
    if (target.includes(CMDSUBST_PLACEHOLDER)) continue;
    if (target.startsWith('/') || target.startsWith('~')) continue;
    targets.push(target);
  }
  return targets;
}

/**
 * Judge a RELATIVE write target, already resolved against the command's cwd
 * (#183): it goes through the same `decidePath` an absolute spelling gets, so
 * a `globalAllowedDirs` / `taskAllowedDirs` directory is not refused merely
 * for being spelled relatively. `allow` → silent; a sensitive-list hit → the
 * policy's own verdict (its priority over every allow rule is unchanged, and
 * `sensitiveMode: 'deny'` stays a deny); anything else → the `write-scope`
 * ask with the caller's copy. No `askPaths`: approval memory must not widen.
 */
function relativeWriteAsk(
  scope: WorkerAccessScope,
  abs: string,
  reason: string,
): ToolAccessDecision | undefined {
  const verdict = decidePath(scope, abs, 'write');
  if (verdict.decision === 'allow') return undefined;
  if (verdict.decision === 'deny' || verdict.matchedRule === 'sensitive-list') {
    return toToolDecision(verdict, 'write');
  }
  return ask('write-scope', reason);
}

/** Classify a word list from its first non-assignment word (the command). */
function capabilityFromWords(words: readonly string[]): SegmentCapability {
  let start = 0;
  while (start < words.length && ASSIGNMENT_PATTERN.test(words[start])) start += 1;
  const command = words[start];
  if (command === undefined) return 'unknown';
  return capabilityOfHead(command, words.slice(start));
}

/**
 * The launcher split: `timeout 5 python x`, `watch -n 2 ls`, `su -c true` all
 * hide the real command behind the launcher's arguments. The first word that is
 * neither an option nor a bare number is taken as the inner command and
 * classified recursively; `script` / `su` with `-c` take the option's VALUE
 * (a command string) as the inner line; `ssh` skips the host first and is pure
 * network when nothing follows it. No inner command found → `exec`.
 */
function launcherCapability(command: string, words: readonly string[]): SegmentCapability {
  const args = words.slice(1);
  for (let i = 0; i < args.length; i += 1) {
    const word = args[i];
    if ((command === 'script' || command === 'su') && word === '-c') {
      const script = args[i + 1];
      return script === undefined
        ? 'exec'
        : capabilityFromWords(script.split(/\s+/).filter(Boolean));
    }
    if (word.startsWith('-')) continue;
    if (NUMERIC_PATTERN.test(word)) continue;
    if (command === 'ssh') {
      const remote = args.slice(i + 1).filter((w) => !w.startsWith('-'));
      return remote.length === 0 ? 'network' : capabilityFromWords(remote);
    }
    return capabilityFromWords(args.slice(i));
  }
  return 'exec';
}

/** Classify a command word (with its words, starting at the command itself). */
function capabilityOfHead(command: string, words: readonly string[]): SegmentCapability {
  if (DYNAMIC_WORD_PATTERN.test(command) || command.includes(CMDSUBST_PLACEHOLDER)) return 'dynamic';
  if (DYNAMIC_COMMANDS.has(command)) return 'dynamic';
  // `git -c <name>=<value>` — split or glued (see `isGitConfigOptionWord`) —
  // pulls in external configuration before the subcommand runs: the read
  // classification does not cover that shape.
  if (command === 'git' && words.slice(1).some((word) => isGitConfigOptionWord(word))) {
    return 'unknown-git-config';
  }
  // `env -S <string>` builds a command line from the string: a shell shape.
  if (command === 'env' && words.includes('-S')) return 'exec';
  if (LAUNCHER_COMMANDS.has(command)) return launcherCapability(command, words);
  const entry = commandEntry(command);
  if (entry === undefined) return 'unknown';
  if (entry.capability === 'exec') return 'exec';
  if (entry.capability === 'network') return 'network';
  // A write the DIRECTION split does not know (`rsync`): the head classifier
  // itself must say write, or a launcher interior (`timeout 5 rsync a b`)
  // would lose the verdict. Direction write verbs (`rm`, `mv`, …) do NOT take
  // this branch — in a launcher interior they keep the historic `unknown`
  // ask, and on the direct path `isWriteCommandHead` settles them earlier.
  if (entry.capability === 'write' && entry.capabilityOnlyWrite === true) return 'write';
  // The verb IS on a table, but this subcommand / shape is not covered as
  // read-only (a non-read git subcommand, `npm run build`, a non-bare inert
  // verb, a `wrapper` / `danger` entry). Distinguished from an off-table verb
  // so the ask reason names the real cause.
  return 'unknown-subcommand';
}

/**
 * Does this segment carry a `-c` script that `evaluateShellScripts` has ALREADY
 * judged recursively (bash / sh / dash / zsh only — `ksh` and friends are not
 * on that table, so for them the head word itself stays the verdict)? Such a
 * segment contributes nothing to the capability gate: reaching this point
 * means the inner script was analyzed and allowed.
 */
function isJudgedShellScript(head: { command: string; words: string[] }): boolean {
  if (!SHELL_COMMANDS.has(head.command)) return false;
  return head.words
    .slice(1)
    .some(
      (word) =>
        word === '-c' ||
        word.startsWith('--command') ||
        (word.startsWith('-') && !word.startsWith('--') && word.includes('c')),
    );
}

/**
 * Is this segment side-effect-free (`inert`)? The head must sit on the inert
 * capability in the command table, and the WHOLE segment must be bare: any
 * redirection disqualifies it (`sleep 1 > out.txt` is judged as the write it
 * is, `test < f` as a read), a `$` / backtick / command-substitution word is a
 * dynamic construct, and an absolute or `~` operand is a path judged by the
 * candidate sweep. Shapes that do not qualify fall back to their original
 * classification — `sleep $N` stays an unknown verb. The six verbs that used
 * to sit on both the read and the inert tables (`echo`, `printf`, `date`,
 * `pwd`, `which`, `command`) are reads now: a bare shape still allows (its
 * operands resolve against the in-workspace cursor), but its operands go
 * through the policy instead of riding the inert allow.
 */
function isInertSegment(segment: ShellSegment, head: { command: string; words: string[] }): boolean {
  if (!isInertCommand(head.command)) return false;
  const args = head.words.slice(1);
  if (head.command === 'date' && args.some(isDateSetFlag)) return false;
  if (head.command === 'command' && args[0] !== '-v' && args[0] !== '-V') return false;
  for (const token of segment.tokens) {
    if (token.kind === 'redirect') return false;
  }
  for (const word of head.words) {
    if (word.includes(CMDSUBST_PLACEHOLDER) || /[$`]/.test(word)) return false;
    const value = stripAssignment(word);
    if (value.startsWith('/') || value.startsWith('~')) return false;
  }
  return true;
}

/**
 * The capability of ONE segment. A redirection into a real file settles the
 * segment as a write FIRST (exactly like `classifySegment`); a write VERB at
 * the command position (head-based, so an `install` in argument position of
 * `npm` does not count) is a write; a shell whose `-c` script was already
 * judged recursively contributes nothing; a bare side-effect-free verb is
 * inert; a verified read-only table command is a read; everything else is
 * classified from its head word — exec, network, dynamic, or unknown.
 */
export function segmentCapability(segment: ShellSegment): SegmentCapability {
  if (hasOutputRedirect(segment)) return 'write';
  const head = headCommand(segment);
  if (head !== undefined && isJudgedShellScript(head)) return 'read'; // already judged inside
  if (head !== undefined && isWriteCommandHead(head.command, head.words)) return 'write';
  if (head !== undefined && isInertSegment(segment, head)) return 'inert';
  if (isReadOnlySegment(segment)) return 'read';
  if (head === undefined) {
    // No command word: assignments only, a wrapper that consumed everything
    // (`sudo -i`, already escalated by the destructive tier), or a command
    // substitution sitting IN the command position (judged by the
    // substitution tier; fail closed here). The `env -S` shape is exec.
    const words = wordTexts(segment);
    let i = 0;
    while (i < words.length && ASSIGNMENT_PATTERN.test(words[i])) i += 1;
    const first = words[i];
    if (first === undefined) return 'unknown';
    if (first === 'env' && words.includes('-S')) return 'exec';
    if (DYNAMIC_WORD_PATTERN.test(first) || first.includes(CMDSUBST_PLACEHOLDER)) return 'dynamic';
    return 'unknown';
  }
  return capabilityOfHead(head.command, head.words);
}

/** The head word of a segment, for the ask reasons. */
function headWord(segment: ShellSegment): string {
  const head = headCommand(segment);
  if (head !== undefined) return head.command;
  const words = wordTexts(segment);
  return words.find((word) => !ASSIGNMENT_PATTERN.test(word)) ?? words[0] ?? '…';
}

function ask(matchedRule: ToolAccessDecision['matchedRule'], reason: string): ToolAccessDecision {
  return { decision: 'ask', matchedRule, reason };
}

/**
 * The #51 layer 2 gate. Called from `evaluateBashCommand` after every earlier
 * tier kept its priority; it receives the post-`cd`-slice segments and the cwd
 * cursor the slice ended on. Returns `undefined` when the line may run
 * silently — every segment sits in a capability table AND its targets stay in
 * scope — or the escalation to surface instead of the historic allow.
 *
 * The unanalyzed-inner-command shapes (#51 layer 1) are NOT checked here:
 * `evaluateBashCommand` runs that tier before its path-candidate asks, so a
 * line with an inner command never reaches this gate — its ask must not be
 * outranked by, or carry the `askPaths` of, a path-candidate ask the approval
 * memory could reuse. What this gate adds is everything else: dynamic
 * constructs, write / read targets the path policy refuses, exec / network
 * classes and unknown verbs (a head word no capability table knows).
 *
 * Ordering across segments: a dynamic construct or a write target the policy
 * refuses (the two shapes that say something specific about WHAT runs) wins
 * over a read path ask, which wins over the capability classes exec → network
 * → unknown. All of them are asks; the order only picks the reason.
 */
export function evaluateCapabilityGate(
  scope: WorkerAccessScope,
  segments: readonly ShellSegment[],
  cursor: string,
): ToolAccessDecision | undefined {
  let execAsk: ToolAccessDecision | undefined;
  let networkAsk: ToolAccessDecision | undefined;
  let unknownAsk: ToolAccessDecision | undefined;

  for (const segment of segments) {
    const capability = segmentCapability(segment);

    // Side-effect-free by classification: no targets to keep in scope.
    if (capability === 'inert') continue;

    if (capability === 'dynamic') {
      const word = headWord(segment);
      const reason = DYNAMIC_COMMANDS.has(word)
        ? `\`${word}\` runs a script inside the current shell — controller approval is required`
        : `the command word "${word}" is dynamically constructed — controller approval is required`;
      return ask('dynamic-shell', reason);
    }

    if (capability === 'write') {
      const head = headCommand(segment);
      const operands = relativeOperands(head !== undefined ? head.words : wordTexts(segment));
      for (const operand of operands) {
        const abs = resolvePath(cursor, operand);
        const writeAsk = relativeWriteAsk(
          scope,
          abs,
          `write target "${operand}" resolves outside the workspace (${abs}) — controller approval is required`,
        );
        if (writeAsk !== undefined) return writeAsk;
      }
      continue;
    }

    if (capability === 'read') {
      const head = headCommand(segment);
      const operands = head !== undefined ? relativeOperands(head.words) : [];
      for (const operand of [...operands, ...relativeInputTargets(segment)]) {
        const abs = resolvePath(cursor, operand);
        const verdict = decidePath(scope, abs, 'read');
        if (verdict.decision === 'deny') return toToolDecision(verdict, 'read');
        // A home read arrives as the policy's `read-within-home` ask already
        // (`allowReadWithinHome: false` on decidePath) — no downgrade here.
        const narrowed = withAskPaths(toToolDecision(verdict, 'read'));
        if (narrowed.decision === 'ask') {
          return { ...narrowed, askPaths: [narrowed.resolvedPath ?? abs] };
        }
      }
      continue;
    }

    if (capability === 'exec') {
      execAsk ??= ask(
        'exec-capability',
        `\`${headWord(segment)}\` runs a shell or interpreter — controller approval is required (exec capability)`,
      );
    } else if (capability === 'network') {
      networkAsk ??= ask(
        'network-capability',
        `\`${headWord(segment)}\` reaches the network — controller approval is required (network capability)`,
      );
    } else if (capability === 'unknown' || capability === 'unknown-subcommand' || capability === 'unknown-git-config') {
      unknownAsk ??= ask('unknown-capability', unknownCapabilityReason(segment, capability));
    }
  }

  return execAsk ?? networkAsk ?? unknownAsk;
}

/**
 * The reason text for an `unknown` verdict, naming the check that actually
 * failed. The review found one blanket "not on the capability tables" message
 * behind three unrelated situations, which sent debugging down the wrong path.
 */
function unknownCapabilityReason(
  segment: ShellSegment,
  capability: 'unknown' | 'unknown-subcommand' | 'unknown-git-config',
): string {
  const word = headWord(segment);
  switch (capability) {
    case 'unknown-git-config':
      return '`git -c <name>=<value>` loads external configuration before the subcommand runs — '
        + 'controller approval is required (unknown capability)';
    case 'unknown-subcommand':
      return `\`${word}\` is on the capability tables, but this subcommand / shape is not covered as read-only — `
        + 'controller approval is required (unknown capability)';
    default:
      return `\`${word}\` is not on the bash capability tables — controller approval is required (unknown capability)`;
  }
}

/**
 * The write-scope check for output redirection targets (issue #51 layer 2),
 * called from the redirection tier of `evaluateBashCommand`. Relative targets
 * were never path candidates, so they are resolved against the cwd cursor
 * here and judged by `relativeWriteAsk` (#183): every target the policy
 * allows → `undefined`; otherwise the ask / deny it returns. Absolute and `~`
 * spellings were already judged by the candidate sweep and are left to the
 * verdict that sweep produced.
 */
export function redirectWriteScopeAsk(
  scope: WorkerAccessScope,
  targets: readonly string[],
  cursor: string,
): ToolAccessDecision | undefined {
  for (const target of targets) {
    if (target.startsWith('/') || target.startsWith('~')) continue;
    const abs = resolvePath(cursor, target);
    const writeAsk = relativeWriteAsk(
      scope,
      abs,
      `output redirection target "${target}" resolves outside the workspace (${abs}) — controller approval is required`,
    );
    if (writeAsk !== undefined) return writeAsk;
  }
  return undefined;
}

/**
 * The background / detached tier (#86): a segment terminated by the background
 * operator `&`, or carrying a detached-process verb (`nohup`, `setsid`,
 * `disown`) in its wrapper prefix or command position, runs OUTSIDE the task
 * lifecycle — the worker cannot observe the process's exit and abort /
 * abortAll cannot clean it up. A read-only inner command does not change that:
 * `nohup git status &` backgrounds a read, and `nohup bash -c '<judged read>'`
 * detaches a script this gate already allowed. The caller therefore runs this
 * tier BEFORE every tier that can allow the line, and the resulting ask
 * carries no `askPaths` — an approval-memory grant for the inner command must
 * never cover a detached run.
 *
 * Returns the ask REASON (the caller attaches the matched rule and any
 * sensitive-hit fields), or `undefined` when no segment detaches.
 */
export function detachedExecutionAsk(segments: readonly ShellSegment[]): string | undefined {
  for (const segment of segments) {
    // The lexer records the terminating operator verbatim (`&&`, `||`, `|&`,
    // `;;`, …); only a single `&` backgrounds the segment's command.
    if (segment.operator === '&') {
      return (
        `\`${headWord(segment)} … &\` runs in the background, detached from the task lifecycle — ` +
        'the worker cannot observe its exit and abort cannot clean it up — ' +
        'controller approval is required (fail-closed)'
      );
    }
    const head = headCommand(segment);
    const detached =
      wrapperPrefixWords(wordTexts(segment)).find((word) => DETACHED_COMMANDS.has(word)) ??
      (head !== undefined && DETACHED_COMMANDS.has(head.command) ? head.command : undefined);
    if (detached !== undefined) {
      return (
        `\`${detached}\` starts a process detached from the task lifecycle ` +
        '(background / SIGHUP-immune: the worker cannot observe its exit, abort cannot clean it up) — ' +
        'controller approval is required (fail-closed)'
      );
    }
  }
  return undefined;
}
