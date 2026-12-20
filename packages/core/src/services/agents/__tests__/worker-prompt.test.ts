/**
 * Worker prompt — reporting contract (progress and the ending).
 *
 * Two things a running worker owes the user, and both went missing on real
 * sessions: `update_progress` while it works (in 129 sampled puppet tasks a
 * quarter never called it, and 88% of the progress shown was the fallback
 * repeating stray text), and a `done`/`fail` call at the end (a large share
 * of sampled runs once ended without one). These assertions pin the
 * contract — the closing call and its semantics, what a text-only ending
 * means since issue #131, the progress floor, and the two progress facts the
 * tool description does not carry — so they cannot silently regress.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SkillRegistry } from '@/services/skills/registry';
import { buildWorkerSystemPrompt } from '@/services/agents/prompts/worker-prompt';
import { updateProgressTool } from '@/services/tools/update-progress';
import { doneTool } from '@/services/tools/done';
import { failTool } from '@/services/tools/fail';
import { MAX_PROGRESS_CHARS, PROGRESS_FALLBACK_MS } from '@/services/agents/progress-fallback';
import { createMockCtx } from '@/__tests__/helpers';

let homeDir: string;

beforeEach(() => {
  homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wayang-prompt-report-'));
});

afterEach(() => {
  fs.rmSync(homeDir, { recursive: true, force: true });
});

const build = (session: string): string =>
  buildWorkerSystemPrompt(
    createMockCtx({ sessionDir: path.join(homeDir, '.wayang', 'sessions', session), workspaceDir: homeDir }),
    new SkillRegistry([]),
    homeDir,
  );

/** One top-level section: from its heading to the next `# ` heading. */
const sectionOf = (prompt: string, heading: string): string => {
  const start = prompt.indexOf(heading);
  expect(start).toBeGreaterThan(-1);
  const end = prompt.indexOf('\n# ', start + 1);
  return prompt.slice(start, end === -1 ? undefined : end);
};

describe('worker prompt — reporting contract', () => {
  it('requires exactly one done/fail closing call with clear semantics, a self-check, and no silent ending', () => {
    const prompt = build('s-1');
    const block = prompt.slice(prompt.indexOf('## The ending: done or fail'), prompt.indexOf('# Before you start'));

    // The closing-contract key sentence: exactly one closing call, never prose alone.
    expect(block).toContain('Every run must end with exactly one call to `done` or `fail`');
    expect(block).toContain('never with prose alone');
    // Progress does not close the run.
    expect(block).toContain('does not complete the task');
    // done semantics: completed → conclusion summary (what changed / verified /
    // leftover); an explanation is not a completion.
    expect(block).toContain('`done(summary)`');
    expect(block).toContain('what changed');
    expect(block).toContain('how it was verified');
    expect(block).toContain('what is left over');
    expect(block).toContain('Explaining what you did is NOT completing the task');
    // fail semantics: cannot complete → the reason plus the finished part.
    expect(block).toContain('`fail(error)`');
    expect(block).toContain('the reason and the part you did finish');
    // Self-check trigger before a tool-less final reply.
    expect(block).toContain('no tool calls');
    expect(block).toContain('the task is not finished; keep working');
    // No silent ending, and no masking incompletion with done.
    expect(block).toContain('Never end silently');
    expect(block).toContain('must not be reported as `done`');
    // The result is checked before it is reported as done, and it is complete.
    expect(block).toContain('read back files you wrote, run the code you generated');
    expect(block).toContain('no placeholders, TODOs');
  });

  it('says what a text-only ending means: finished only as a real summary, otherwise a failure (issue #131)', () => {
    const how = sectionOf(build('s-3'), '# How a run works');
    expect(how).toContain('the run counts as finished only when that text is a real final summary');
    expect(how).toContain('is recorded as a failure');
    // The pre-#131 claim — every text-only ending is a failure — is gone.
    expect(how).not.toContain('judged a failure by the engine');
  });

  it('progress: when to report, a floor for long runs, and one line per verifiable step', () => {
    const prompt = build('s-4');
    const reporting = sectionOf(prompt, '# Reporting');
    expect(reporting).toContain('Call update_progress when you enter a new phase');
    expect(reporting).toContain('when a sub-deliverable lands');
    expect(reporting).toContain('once 10 tool calls have passed since your last report');
    // Long tasks report per verifiable step, not saved for the end.
    expect(reporting).toContain('one update_progress line per verifiable step as it lands');
    expect(reporting).toContain('do not save the reporting for the final summary');
    // The old framing that talked the worker out of reporting is gone.
    expect(prompt).not.toContain('sparingly');
  });

  it('states the two progress facts the tool description does not: no percentage, and that each call restarts the fallback window', () => {
    const prompt = build('s-2');
    const reporting = sectionOf(prompt, '# Reporting');

    expect(reporting).toContain('There is no percentage');
    expect(reporting).toContain('restarts the 3-minute fallback window');
    // The limits (one line of at most 200 characters, rejected when longer,
    // details in done/fail, the 3-minute fallback) ride with the tool itself —
    // its description states them (next test); since issue #120 the prompt no
    // longer repeats them.
    expect(reporting).not.toContain('at most 200 characters');
    // The old percent wording is gone from the whole prompt.
    expect(prompt).not.toContain('update_progress(100%)');
    expect(prompt).not.toContain('(N%)');
  });

  it('the limits the prompt no longer repeats are stated by the update_progress tool itself', () => {
    // The worker sees the tool description with every request, so the rule is
    // still in front of the model — pinned here so an edit to the description
    // cannot drop it silently (issue #120).
    const tool = updateProgressTool({ reportProgress: () => undefined }) as { description?: unknown };
    const description = String(tool.description);

    expect(description).toContain(`at most ${MAX_PROGRESS_CHARS} characters`);
    expect(description).toContain('rejected with an error and NOT reported');
    expect(description).toContain('the details belong in the done/fail report');
    expect(description).toContain(`If nothing is reported for ${PROGRESS_FALLBACK_MS / 60_000} minutes`);
    // The description asks for reports instead of talking the worker out of them.
    expect(description).toContain('the only thing the user sees');
    expect(description).toContain('whenever 10 tool calls have passed since your last report');
    expect(description).not.toContain('Use it only at moments');
  });

  it('done and fail carry the summary contract where the call is made', () => {
    const done = String((doneTool({ onComplete: () => undefined }) as { description?: unknown }).description);
    const fail = String((failTool({ onFail: () => undefined }) as { description?: unknown }).description);

    expect(done).toContain('end the run');
    expect(done).toContain('what changed, how it was verified, what is left over');
    expect(fail).toContain('end the run');
    expect(fail).toContain('what part was finished');
  });
});
