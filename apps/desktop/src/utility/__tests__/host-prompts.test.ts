import { describe, expect, it } from 'vitest';
import { PROMPT_ROLES, validatePromptInjections, type PromptInjections, type PromptRole } from '@wayang-ai/protocol';
import { HOST_PROMPTS } from '../host-prompts';

/**
 * The desktop's host prompt injection (issue #120): the plain-text rule that
 * core's built-in prompts leave to the host. Pinned word for word — it is
 * what keeps the desktop's behaviour unchanged now that the rule left core.
 */
describe('HOST_PROMPTS (issue #120)', () => {
  it('covers every role, append-only, and passes the same validation serverMain runs', () => {
    expect(Object.keys(HOST_PROMPTS).sort()).toEqual([...PROMPT_ROLES].sort());
    for (const role of PROMPT_ROLES as readonly PromptRole[]) {
      expect(Object.keys(HOST_PROMPTS[role]!)).toEqual(['append']);
    }
    expect(validatePromptInjections(HOST_PROMPTS)).toBeNull();
  });

  it('controller: plain text, no Markdown, because the output is shown as plain text', () => {
    expect(HOST_PROMPTS.controller?.append).toBe(
      'Output plain text only. Do NOT use Markdown formatting (no bold, no code blocks, no headings, no tables). ' +
        'Your output is shown as plain text and is not rendered as Markdown.',
    );
  });

  it('puppet: the same rule for the built-in worker', () => {
    expect(HOST_PROMPTS.puppet?.append).toBe(
      'Output plain text only. Do NOT use Markdown formatting (no bold, no code blocks, no headings, no tables). ' +
        'Your output is shown as plain text.',
    );
  });

  it('thirdParty: the one-line form for the first-message prefix', () => {
    expect(HOST_PROMPTS.thirdParty?.append).toBe('Output plain text only. No Markdown formatting.');
  });

  it('the first sentence is the one the CLI injects too — only the rendering clause differs', async () => {
    // Both hosts moved the same sentence out of core; the desktop build cannot
    // import the CLI, so compare against the sentence core used to carry.
    const coreSentence =
      'Output plain text only. Do NOT use Markdown formatting (no bold, no code blocks, no headings, no tables).';
    for (const role of ['controller', 'puppet'] as const) {
      expect((HOST_PROMPTS as PromptInjections)[role]?.append?.startsWith(`${coreSentence} `)).toBe(true);
    }
  });
});
