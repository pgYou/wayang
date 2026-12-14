import { describe, expect, it } from 'vitest';
import { HOST_PROMPTS } from '../host-prompts';
import { PROMPT_ROLES, validatePromptInjections, type PromptRole } from '@wayang-ai/protocol';

/**
 * The CLI's host prompt injection (issue #120): the terminal's plain-text
 * rule, which core's built-in prompts leave to the host. Pinned word for
 * word — it is the reason the rule could leave core at all.
 */
describe('HOST_PROMPTS (issue #120)', () => {
  it('covers every role, append-only, and passes the same validation serverMain runs', () => {
    expect(Object.keys(HOST_PROMPTS).sort()).toEqual([...PROMPT_ROLES].sort());
    for (const role of PROMPT_ROLES as readonly PromptRole[]) {
      expect(Object.keys(HOST_PROMPTS[role]!)).toEqual(['append']);
    }
    expect(validatePromptInjections(HOST_PROMPTS)).toBeNull();
  });

  it('controller: plain text, no Markdown, because the output renders in a terminal', () => {
    expect(HOST_PROMPTS.controller?.append).toBe(
      'Output plain text only. Do NOT use Markdown formatting (no bold, no code blocks, no headings, no tables). ' +
        'Your output renders in a terminal that does not support Markdown rendering.',
    );
  });

  it('puppet: the same rule for the built-in worker', () => {
    expect(HOST_PROMPTS.puppet?.append).toBe(
      'Output plain text only. Do NOT use Markdown formatting (no bold, no code blocks, no headings, no tables). ' +
        'Your output renders in a terminal.',
    );
  });

  it('thirdParty: the one-line form for the first-message prefix', () => {
    expect(HOST_PROMPTS.thirdParty?.append).toBe('Output plain text only. No Markdown formatting.');
  });
});
