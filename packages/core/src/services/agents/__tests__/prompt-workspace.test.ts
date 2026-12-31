/**
 * Prompt-level workspace rules — the general workspace, the `.agents/tmp`
 * scratch convention, and the pre-dispatch decision (worker type, workspace,
 * allowedDirs, parallelism) are stated where the agent acts, not appended at
 * the end:
 *   - Controller: inside "Assigning work", next to the other dispatch rules,
 *     with the general workspace's RESOLVED absolute path (never `~/…`); the
 *     scratch-file rule sits with the task-description rules (issue #120
 *     moved both here out of "Working principles").
 *   - Worker: inside "Doing the work → Files".
 *   - Third-party worker: a single line in its <Rules> block.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SkillRegistry } from '@/services/skills/registry';
import { buildControllerSystemPrompt } from '@/services/agents/prompts/controller-prompt';
import { buildWorkerSystemPrompt } from '@/services/agents/prompts/worker-prompt';
import { buildThirdPartyPrompt } from '@/services/agents/prompts/third-party-prompt';
import { createMockCtx } from '@/__tests__/helpers';

let homeDir: string;
let sessionDir: string;

beforeEach(() => {
  homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wayang-prompt-ws-'));
  sessionDir = path.join(homeDir, '.wayang', 'sessions', 's-1');
});

afterEach(() => {
  fs.rmSync(homeDir, { recursive: true, force: true });
});

const generalWorkspace = () => path.join(homeDir, '.wayang', 'workspace');

/** Mock ctx with the CLI-default deployment contracts (design 4.2). */
const mockCtx = () =>
  createMockCtx({
    sessionDir,
    workspaceDir: homeDir,
    storagePaths: { dataDir: path.join(homeDir, '.wayang'), logDir: sessionDir, cacheDir: sessionDir },
  });

/** The controller's "Assigning work" section: where the dispatch rules live. */
const dispatchBlock = (prompt: string) =>
  prompt.slice(prompt.indexOf('# Assigning work'), prompt.indexOf('# Checking and troubleshooting'));

describe('controller prompt — workspace rules', () => {
  it('carries the resolved general workspace path inside the dispatch rules', () => {
    const prompt = buildControllerSystemPrompt(
      mockCtx(),
      new SkillRegistry([]),
    );

    expect(prompt).toContain(`use the general workspace ${generalWorkspace()}`);
    // An absolute path, not the `~/…` spelling an agent would have to expand.
    const block = dispatchBlock(prompt);
    expect(block).toContain(generalWorkspace());
    expect(block).not.toContain('~/.wayang');
  });

  it('tells the controller to route scratch files to .agents/tmp, with the task-description rules', () => {
    const prompt = buildControllerSystemPrompt(
      mockCtx(),
      new SkillRegistry([]),
    );

    // Anchored on the first numbered item, not the lead-in sentence: the
    // lead-in gets reworded (PR #190), the list itself is what the rule sits in.
    const descriptionRules = prompt.slice(
      prompt.indexOf('1. What to do'),
      prompt.indexOf('In every add_task call'),
    );
    expect(descriptionRules).toContain('`.agents/tmp/` inside the task workspace, not `/tmp`');
  });

  it('builds the prompt without creating the general workspace', () => {
    buildControllerSystemPrompt(mockCtx(), new SkillRegistry([]));
    expect(fs.existsSync(generalWorkspace())).toBe(false);
  });
});

describe('controller prompt — dispatch decision (worker, workspace, allowedDirs)', () => {
  const buildPrompt = () => buildControllerSystemPrompt(
    mockCtx(),
    new SkillRegistry([]),
  );
  // The dispatch rules live inside "Assigning work", next to the task split
  // and the design/implementation split they belong to — not in a section of
  // their own.
  const workspaceBlock = dispatchBlock;

  it('settles worker type, workspace and allowedDirs as one pre-dispatch decision', () => {
    const block = workspaceBlock(buildPrompt());

    expect(block).toContain('Settle three things first');
    expect(block).toContain('claude-code suits implementation, refactoring and debugging');
    expect(block).toContain('puppet suits file operations, search and mechanical execution');
    expect(block).toContain('**Which directory.** Write `workspace` in every task');
    expect(block).toContain('**Whether it needs allowedDirs.**');
  });

  it('demands an explicit workspace and allowedDirs at boundaries', () => {
    const block = workspaceBlock(buildPrompt());

    expect(block).toContain('Write `workspace` in every task');
    expect(block).toContain('whenever the task crosses repositories or worktrees, or reads outside its own directory');
    expect(block).toContain('the worker hits an approval on every command');
  });

  it('keeps same-workspace writes serial and different-worktree tasks parallel', () => {
    const prompt = buildPrompt();
    const block = workspaceBlock(prompt);

    expect(block).toContain('Split along dependencies');
    expect(block).toContain('Tasks that write files in the same workspace run one after another');
    expect(block).toContain('only separate worktrees run in parallel');
    expect(block).toContain("Don't chain a parallelisable request into one long line");
    // The old 【并行】 phrasing is gone: the rule is stated once, as part of
    // the dispatch decision, instead of twice in slightly different words.
    expect(prompt).not.toContain('只有独立工作区才能并行');
  });
});

describe('worker prompt — scratch file convention', () => {
  it('puts the .agents/tmp rule in the file-operations section', () => {
    const prompt = buildWorkerSystemPrompt(
      mockCtx(),
      new SkillRegistry([]),
      homeDir,
    );

    const fileOps = prompt.slice(prompt.indexOf('## Files'), prompt.indexOf('## Reading'));
    expect(fileOps).toContain('.agents/tmp/');
    expect(fileOps).toContain('Never `/tmp`');
    expect(fileOps).toContain('confirm which workspace you are in');
  });

  it('separates durable output from one-off intermediates', () => {
    const prompt = buildWorkerSystemPrompt(mockCtx(), new SkillRegistry([]), homeDir);

    expect(prompt).toContain('Anything worth keeping goes to a normal path in the workspace');
    expect(prompt).toContain('one-off intermediates stay in `.agents/tmp/`');
  });

  it('makes the task-declared workspace outrank the worker\'s own assumptions', () => {
    const prompt = buildWorkerSystemPrompt(
      mockCtx(),
      new SkillRegistry([]),
      homeDir,
    );

    const fileOps = prompt.slice(prompt.indexOf('## Files'), prompt.indexOf('## Reading'));
    expect(fileOps).toContain('that one outranks any path you assume');
    expect(fileOps).toContain('Do not override it with a location you merely think the project lives in');
  });

  it('tells the worker to state out-of-workspace needs up front instead of probing', () => {
    const prompt = buildWorkerSystemPrompt(
      mockCtx(),
      new SkillRegistry([]),
      homeDir,
    );

    const fileOps = prompt.slice(prompt.indexOf('## Files'), prompt.indexOf('## Reading'));
    expect(fileOps).toContain('needs a path outside the task workspace');
    expect(fileOps).toContain('instead of probing repeatedly');
  });
});

describe('third-party prompt — scratch file convention', () => {
  it('states the .agents/tmp rule inside the rules block', () => {
    const prompt = buildThirdPartyPrompt(new SkillRegistry([]));

    const rules = prompt.slice(prompt.indexOf('<Rules>'), prompt.indexOf('</Rules>'));
    expect(rules).toContain('`.agents/tmp/` inside the task workspace');
    expect(rules).toContain('never `/tmp`');
  });
});

describe('third-party prompt — closing contract (#83)', () => {
  it('requires a deliverable final summary instead of forbidding one', () => {
    const prompt = buildThirdPartyPrompt(new SkillRegistry([]));
    const rules = prompt.slice(prompt.indexOf('<Rules>'), prompt.indexOf('</Rules>'));

    // The old rule was the contradiction: the system captures exactly that
    // last message, so the prompt must not tell the agent to skip it.
    expect(rules).not.toContain('Do NOT output a final summary');
    expect(rules).not.toContain('the system already captures the result separately');
    // The replacement names the contract and the missing done/fail tool.
    expect(rules).toContain('Your LAST message before the turn ends MUST be the deliverable final summary');
    expect(rules).toContain('that message IS the result the system captures');
    expect(rules).toContain('You have no done/fail tool: ending the turn is how you express completion');
  });
});
