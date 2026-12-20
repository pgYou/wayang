/**
 * Prompt injection (issue #120) — the contract of the one injection each
 * agent gets: applied once to the built-in body, the runtime context appended
 * after it and never replaced; no injection → the built-in prompt verbatim.
 * The text itself comes from the agent's own config field (`promptInjectionOf`).
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { WayangConfig } from '@wayang-ai/protocol';
import { SkillRegistry } from '@/services/skills/registry';
import {
  buildControllerSystemPrompt,
  type ControllerPromptOptions,
} from '@/services/agents/prompts/controller-prompt';
import { buildWorkerSystemPrompt, type WorkerPromptOptions } from '@/services/agents/prompts/worker-prompt';
import { buildThirdPartyPrompt, buildThirdPartyRowPrefix } from '@/services/agents/prompts/third-party-prompt';
import { promptInjectionOf } from '@/services/agents/prompts/prompt-injection';
import { createMockCtx, createMockLogger } from '@/__tests__/helpers';

const noSkills = () => new SkillRegistry([]);

/** A mock ctx carrying the given config on top of the empty defaults. */
const ctxWith = (config: Partial<WayangConfig>) =>
  createMockCtx({ config: { providers: {}, controller: {}, worker: {}, ...config } as WayangConfig });

describe('promptInjectionOf', () => {
  it('is an append carrying the trimmed text', () => {
    expect(promptInjectionOf('  汇报先给结论。\n')).toEqual({ append: '汇报先给结论。' });
  });

  it('is undefined for a missing or blank text', () => {
    expect(promptInjectionOf(undefined)).toBeUndefined();
    expect(promptInjectionOf('   ')).toBeUndefined();
  });
});

describe('controller prompt under its injection', () => {
  const build = (opts?: ControllerPromptOptions) => buildControllerSystemPrompt(ctxWith({}), noSkills(), opts);

  it('with no injection in effect it is the built-in prompt, nothing added', () => {
    const plain = build(undefined);
    expect(build({ injection: undefined })).toBe(plain);
    expect(build({ injection: { append: '  ' } })).toBe(plain);
    expect(plain.startsWith('# Role\n')).toBe(true);
  });

  it('appends after the body and ahead of the runtime context', () => {
    const prompt = build({ injection: { append: 'APPENDED' } });
    const appended = prompt.indexOf('APPENDED');
    expect(appended).toBeGreaterThan(prompt.indexOf('# Judging and acting'));
    expect(prompt.indexOf('# Available workers')).toBeGreaterThan(appended);
  });

  it('an override replaces the body only — the runtime context is still appended', () => {
    const prompt = build({ injection: { override: 'MINE' } });
    expect(prompt.startsWith('MINE\n\n# Available workers')).toBe(true);
    expect(prompt).toContain('# Environment');
    expect(prompt).not.toContain('# When a worker signals');
  });

  it('prepend, override and append together: all three in place, then the runtime context', () => {
    const prompt = build({ injection: { override: 'MINE', prepend: 'BEFORE', append: 'AFTER' } });
    expect(prompt.startsWith('BEFORE\n\nMINE\n\nAFTER\n\n# Available workers')).toBe(true);
    expect(prompt).not.toContain('# When a worker signals');
  });
});

describe('worker prompt under its injection', () => {
  let workspace: string;

  beforeEach(() => {
    workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'wayang-prompt-injection-'));
  });

  afterEach(() => {
    fs.rmSync(workspace, { recursive: true, force: true });
  });

  const build = (opts?: WorkerPromptOptions) =>
    buildWorkerSystemPrompt(createMockCtx({ workspaceDir: workspace }), noSkills(), workspace, opts);

  it('with no injection in effect it is the built-in prompt, nothing added', () => {
    expect(build()).toBe(build({ injection: { append: ' ' } }));
  });

  it('appends after the body: after When things go wrong, ahead of Environment', () => {
    const prompt = build({ injection: { append: 'APPENDED' } });
    const appended = prompt.indexOf('APPENDED');
    expect(appended).toBeGreaterThan(prompt.indexOf('# When things go wrong'));
    expect(appended).toBeLessThan(prompt.indexOf('# Environment'));
  });

  it('project rules are runtime context: after the body, and kept under an override', () => {
    fs.writeFileSync(path.join(workspace, 'AGENTS.md'), '# Repo rules\n\nRun the tests.\n');
    const withAppend = build({ injection: { append: 'APPENDED' } });
    const rules = withAppend.indexOf('# Project rules (AGENTS.md)');
    expect(withAppend.indexOf('APPENDED')).toBeLessThan(rules);
    expect(rules).toBeLessThan(withAppend.indexOf('# Environment'));

    // The body is gone, the repo's rules are not.
    const overridden = build({ injection: { override: 'MINE' } });
    expect(overridden.startsWith('MINE\n\n# Project rules (AGENTS.md)')).toBe(true);
    expect(overridden).toContain('Run the tests.');
    expect(overridden).not.toContain('# When things go wrong');
  });
});

describe('third-party prefix under its injection', () => {
  it('keeps exactly one <Rules> block and ends with the separator', () => {
    const prefix = buildThirdPartyPrompt(noSkills(), { append: 'APPENDED' });
    expect(prefix.match(/<Rules>/g)).toHaveLength(1);
    expect(prefix.startsWith('<Rules>\n')).toBe(true);
    expect(prefix.endsWith('</Rules>\n\nAPPENDED\n\n---\n\n')).toBe(true);
  });

  it('an override replaces the block only; the separator is transport glue and stays', () => {
    expect(buildThirdPartyPrompt(noSkills(), { override: 'MINE' })).toBe('MINE\n\n---\n\n');
  });

  it('with no injection it is the built-in prefix', () => {
    expect(buildThirdPartyPrompt(noSkills())).toBe(buildThirdPartyPrompt(noSkills(), { append: ' ' }));
  });
});

describe('buildThirdPartyRowPrefix', () => {
  it("puts the row's prompt after the rules block and says that the injection took effect", () => {
    const logger = createMockLogger();
    const prefix = buildThirdPartyRowPrefix({ prompt: '  ROW-P  ' }, noSkills(), logger, { workerId: 'cw-1' });
    expect(prefix.endsWith('</Rules>\n\nROW-P\n\n---\n\n')).toBe(true);
    expect(logger.debug).toHaveBeenCalledWith(
      { agent: 'thirdParty', chars: prefix.length, workerId: 'cw-1' },
      'prompt injection applied',
    );
  });

  it('with no prompt on the row it is the built-in prefix, and no debug line is written', () => {
    const logger = createMockLogger();
    const prefix = buildThirdPartyRowPrefix({ prompt: ' ' }, noSkills(), logger);
    expect(prefix).toBe(buildThirdPartyPrompt(noSkills()));
    expect(logger.debug).not.toHaveBeenCalled();
  });

  it('stays silent when DEBUG is off, even with an injection in effect (issue #52)', () => {
    const logger = createMockLogger();
    logger.isLevelEnabled = () => false;
    buildThirdPartyRowPrefix({ prompt: 'ROW-P' }, noSkills(), logger);
    expect(logger.debug).not.toHaveBeenCalled();
  });
});
