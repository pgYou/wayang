/**
 * Worker prompt — closing contract (done/fail).
 *
 * A puppet run that ends without calling done/fail is judged failed by the
 * engine (worker-agent.ts), and a large share of sampled runs ended exactly
 * that way. The Mandatory termination block is the prompt-side fix: these
 * assertions pin the closing-contract key sentence and the done/fail
 * semantics so they cannot silently regress.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SkillRegistry } from '@/services/skills/registry';
import { buildWorkerSystemPrompt } from '@/services/agents/prompts/worker-prompt';
import { updateProgressTool } from '@/services/tools/update-progress';
import { MAX_PROGRESS_CHARS, PROGRESS_FALLBACK_MS } from '@/services/agents/progress-fallback';
import { createMockCtx } from '@/__tests__/helpers';

let homeDir: string;

beforeEach(() => {
  homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wayang-prompt-close-'));
});

afterEach(() => {
  fs.rmSync(homeDir, { recursive: true, force: true });
});

describe('worker prompt — closing contract', () => {
  it('requires exactly one done/fail closing call with clear semantics, a self-check, and no silent ending', () => {
    const prompt = buildWorkerSystemPrompt(
      createMockCtx({ sessionDir: path.join(homeDir, '.wayang', 'sessions', 's-1'), workspaceDir: homeDir }),
      new SkillRegistry([]),
      homeDir,
    );
    const block = prompt.slice(prompt.indexOf('## Mandatory termination'), prompt.indexOf('## Tool selection priority'));

    // The closing-contract key sentence: exactly one closing call, no exceptions.
    expect(block).toContain('Every run MUST end with exactly one call to `done` or `fail`');
    // done semantics: completed → conclusion summary (what changed / verified /
    // leftover); an explanation is not a completion.
    expect(block).toContain('`done(summary)`');
    expect(block).toContain('what changed');
    expect(block).toContain('Explaining what you did is NOT completing the task');
    // fail semantics: cannot complete → the reason plus the finished part.
    expect(block).toContain('`fail(error)`');
    expect(block).toContain('the reason and the part you did finish');
    // Self-check trigger before a tool-less final reply.
    expect(block).toContain('no tool calls');
    expect(block).toContain('the task is not finished; keep working');
    // No silent ending — the engine judges a text-only ending as a failure —
    // and no masking incompletion with done.
    expect(block).toContain('Never end silently');
    expect(block).toContain('judged a failure by the engine');
    expect(block).toContain('must not be reported as `done`');
    // Long tasks report one line per verifiable step, not saved for the end.
    expect(prompt).toContain('one update_progress line per verifiable step as it lands');
  });

  it('states the two progress facts the tool description does not: no percentage, and that each call restarts the fallback window', () => {
    const prompt = buildWorkerSystemPrompt(
      createMockCtx({ sessionDir: path.join(homeDir, '.wayang', 'sessions', 's-2'), workspaceDir: homeDir }),
      new SkillRegistry([]),
      homeDir,
    );
    // The section runs from its heading to the next top-level heading.
    const start = prompt.indexOf('# Progress reporting');
    const end = prompt.indexOf('\n# ', start + 1);
    const block = prompt.slice(start, end === -1 ? undefined : end);

    expect(block).toContain('There is no percentage');
    expect(block).toContain('restarts the 3-minute fallback window');
    // The limits (one line of at most 200 characters, rejected when longer,
    // details in done/fail, the 3-minute fallback) ride with the tool itself —
    // its description states them (next test); since issue #120 the prompt no
    // longer repeats them.
    expect(block).not.toContain('at most 200 characters');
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
  });
});
