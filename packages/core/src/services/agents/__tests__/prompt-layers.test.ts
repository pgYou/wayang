/**
 * Prompt layers (issue #120) — the layering contract:
 *   built-in body → user role level → worker row → host, innermost first;
 * the runtime context is appended after the layered body and never replaced.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { PromptInjection, WayangConfig } from '@wayang-ai/protocol';
import { SkillRegistry } from '@/services/skills/registry';
import { buildControllerSystemPrompt } from '@/services/agents/prompts/controller-prompt';
import { buildWorkerSystemPrompt } from '@/services/agents/prompts/worker-prompt';
import { buildThirdPartyPrompt, buildThirdPartyRowPrefix } from '@/services/agents/prompts/third-party-prompt';
import { applyPromptLayers, rolePromptLayers, rowPromptLayer } from '@/services/agents/prompts/prompt-layers';
import { createMockCtx, createMockLogger } from '@/__tests__/helpers';

const noSkills = () => new SkillRegistry([]);

/** A mock ctx carrying the given config on top of the empty defaults. */
const ctxWith = (config: Partial<WayangConfig>) =>
  createMockCtx({ config: { providers: {}, controller: {}, worker: {}, ...config } as WayangConfig });

describe('rolePromptLayers / rowPromptLayer / applyPromptLayers', () => {
  it('orders the three sources innermost first: user, row, host', () => {
    const user = { append: 'USER' };
    const host = { append: 'HOST' };
    expect(rolePromptLayers({ prompts: { puppet: user } }, 'puppet', host, 'ROW')).toEqual([user, { append: 'ROW' }, host]);
  });

  it('an absent source leaves its slot undefined', () => {
    expect(rolePromptLayers({}, 'controller')).toEqual([undefined, undefined, undefined]);
  });

  it('a blank workers.<id>.prompt adds no layer; a non-blank one loses its surrounding whitespace', () => {
    expect(rowPromptLayer(undefined)).toBeUndefined();
    expect(rowPromptLayer('   ')).toBeUndefined();
    expect(rowPromptLayer('  ROW  ')).toEqual({ append: 'ROW' });
  });

  it('returns the body untouched when no layer is in effect', () => {
    const body = ' BODY \n';
    expect(applyPromptLayers(body, [])).toBe(body);
    expect(applyPromptLayers(body, [undefined, { append: ' ' }, {}])).toBe(body);
  });

  it('appended fragments line up user → row → host', () => {
    expect(
      applyPromptLayers('BODY', [{ append: 'USER' }, { append: 'ROW' }, { prepend: 'HOST-PRE', append: 'HOST-APP' }]),
    ).toBe('HOST-PRE\n\nBODY\n\nUSER\n\nROW\n\nHOST-APP');
  });

  it('an inner override replaces everything inside it and is still wrapped by the outer layers', () => {
    expect(applyPromptLayers('BODY', [{ override: 'USER' }, { append: 'ROW' }, { append: 'HOST' }])).toBe(
      'USER\n\nROW\n\nHOST',
    );
  });

  it('an outer override replaces every layer inside it', () => {
    expect(applyPromptLayers('BODY', [{ append: 'USER' }, { override: 'HOST' }])).toBe('HOST');
  });
});

describe('controller prompt under layers', () => {
  const build = (layers: readonly (PromptInjection | undefined)[], config: Partial<WayangConfig> = {}) =>
    buildControllerSystemPrompt(ctxWith(config), noSkills(), { layers });

  it('with no layer in effect it is the built-in prompt, nothing added', () => {
    const plain = build([]);
    expect(build([undefined, { append: '  ' }, undefined])).toBe(plain);
    expect(plain.startsWith('# Identity\n')).toBe(true);
  });

  it('appends after the body and ahead of the runtime context, user before host', () => {
    const prompt = build([{ append: 'USER-APPEND' }, { append: 'HOST-APPEND' }]);
    const user = prompt.indexOf('USER-APPEND');
    const host = prompt.indexOf('HOST-APPEND');
    expect(user).toBeGreaterThan(prompt.indexOf('# Hard constraints'));
    expect(host).toBeGreaterThan(user);
    expect(prompt.indexOf('# Available workers')).toBeGreaterThan(host);
  });

  it('an override replaces the body only — the runtime context is still appended', () => {
    const prompt = build([{ override: 'MINE' }]);
    expect(prompt.startsWith('MINE\n\n# Available workers')).toBe(true);
    expect(prompt).toContain('# Environment');
    expect(prompt).not.toContain('# Handling signals');
  });

  it('a user override is kept, and still wrapped, by the host layer', () => {
    const prompt = build([{ override: 'USER-BODY' }, { prepend: 'HOST-PRE', append: 'HOST-APP' }]);
    expect(prompt.startsWith('HOST-PRE\n\nUSER-BODY\n\nHOST-APP\n\n# Available workers')).toBe(true);
  });
});

describe('worker prompt under layers', () => {
  let workspace: string;

  beforeEach(() => {
    workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'wayang-prompt-layers-'));
  });

  afterEach(() => {
    fs.rmSync(workspace, { recursive: true, force: true });
  });

  const build = (layers: readonly (PromptInjection | undefined)[]) =>
    buildWorkerSystemPrompt(createMockCtx({ workspaceDir: workspace }), noSkills(), workspace, { layers });

  it('with no layer in effect it is the built-in prompt, nothing added', () => {
    expect(build([])).toBe(buildWorkerSystemPrompt(createMockCtx({ workspaceDir: workspace }), noSkills(), workspace));
  });

  it('appends after the body: after Progress reporting, ahead of Environment', () => {
    const prompt = build([{ append: 'APPENDED' }]);
    const appended = prompt.indexOf('APPENDED');
    expect(appended).toBeGreaterThan(prompt.indexOf('# Progress reporting'));
    expect(appended).toBeLessThan(prompt.indexOf('# Environment'));
  });

  it('project rules are runtime context: after the body, and kept under an override', () => {
    fs.writeFileSync(path.join(workspace, 'AGENTS.md'), '# Repo rules\n\nRun the tests.\n');
    const withAppend = build([{ append: 'APPENDED' }]);
    const rules = withAppend.indexOf('# Project rules (AGENTS.md)');
    expect(withAppend.indexOf('APPENDED')).toBeLessThan(rules);
    expect(rules).toBeLessThan(withAppend.indexOf('# Environment'));

    // The body is gone, the repo's rules are not.
    const overridden = build([{ override: 'MINE' }]);
    expect(overridden.startsWith('MINE\n\n# Project rules (AGENTS.md)')).toBe(true);
    expect(overridden).toContain('Run the tests.');
    expect(overridden).not.toContain('# Tool usage');
  });
});

describe('third-party prefix under layers', () => {
  it('keeps exactly one <Rules> block and ends with the separator', () => {
    const prefix = buildThirdPartyPrompt(noSkills(), [{ append: 'APPENDED' }]);
    expect(prefix.match(/<Rules>/g)).toHaveLength(1);
    expect(prefix.startsWith('<Rules>\n')).toBe(true);
    expect(prefix.endsWith('</Rules>\n\nAPPENDED\n\n---\n\n')).toBe(true);
  });

  it('an override replaces the block only; the separator is transport glue and stays', () => {
    expect(buildThirdPartyPrompt(noSkills(), [{ override: 'MINE' }])).toBe('MINE\n\n---\n\n');
  });
});

describe('buildThirdPartyRowPrefix', () => {
  it('lays user → row → host after the rules block and says which of them took effect', () => {
    const logger = createMockLogger();
    const config: Pick<WayangConfig, 'prompts'> = { prompts: { thirdParty: { append: 'USER-T' } } };
    const prefix = buildThirdPartyRowPrefix(
      config,
      { prompt: '  ROW-P  ' },
      { append: 'HOST-T' },
      noSkills(),
      logger,
      { workerId: 'cw-1' },
    );
    expect(prefix.endsWith('</Rules>\n\nUSER-T\n\nROW-P\n\nHOST-T\n\n---\n\n')).toBe(true);
    expect(logger.debug).toHaveBeenCalledWith(
      { role: 'thirdParty', user: true, row: true, host: true, chars: prefix.length, workerId: 'cw-1' },
      'prompt layers applied',
    );
  });

  it('with nothing set it is the built-in prefix, and no debug line is written', () => {
    const logger = createMockLogger();
    const prefix = buildThirdPartyRowPrefix({}, { prompt: ' ' }, undefined, noSkills(), logger);
    expect(prefix).toBe(buildThirdPartyPrompt(noSkills()));
    expect(logger.debug).not.toHaveBeenCalled();
  });

  it('stays silent when DEBUG is off, even with layers in effect (issue #52)', () => {
    const logger = createMockLogger();
    logger.isLevelEnabled = () => false;
    buildThirdPartyRowPrefix({ prompts: { thirdParty: { append: 'USER-T' } } }, {}, undefined, noSkills(), logger);
    expect(logger.debug).not.toHaveBeenCalled();
  });
});
