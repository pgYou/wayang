import { describe, expect, it } from 'vitest';
import { withHostPrompts, type WayangConfig } from '@wayang-ai/protocol';
import { HOST_PROMPT_TEXT } from '../host-prompts';

/**
 * The CLI's own prompt lines (issue #120): the terminal's plain-text rule,
 * which core's built-in prompts leave to the host. Pinned word for word — it
 * is the reason the rule could leave core at all.
 */
describe('HOST_PROMPT_TEXT (issue #120)', () => {
  it('controller: plain text, no Markdown, because the output renders in a terminal', () => {
    expect(HOST_PROMPT_TEXT.controller).toBe(
      'Output plain text only. Do NOT use Markdown formatting (no bold, no code blocks, no headings, no tables). ' +
        'Your output renders in a terminal that does not support Markdown rendering.',
    );
  });

  it('puppet: the same rule for the built-in worker', () => {
    expect(HOST_PROMPT_TEXT.puppet).toBe(
      'Output plain text only. Do NOT use Markdown formatting (no bold, no code blocks, no headings, no tables). ' +
        'Your output renders in a terminal.',
    );
  });

  it('thirdParty: the one-line form for the first-message prefix', () => {
    expect(HOST_PROMPT_TEXT.thirdParty).toBe('Output plain text only. No Markdown formatting.');
  });
});

describe("what the CLI hands to core (issue #120)", () => {
  const userConfig: WayangConfig = {
    providers: {},
    controller: { prompt: '汇报先给结论。' },
    worker: { maxConcurrency: 2 },
    workers: { cc: { type: 'claude-code', description: 'coding', prompt: '提交前先跑 lint。' } },
  };

  it("each agent's prompt field carries the user's text, then the terminal's line", () => {
    const merged = withHostPrompts(userConfig, HOST_PROMPT_TEXT);
    expect(merged.controller.prompt).toBe(`汇报先给结论。\n\n${HOST_PROMPT_TEXT.controller}`);
    expect(merged.worker.prompt).toBe(HOST_PROMPT_TEXT.puppet);
    expect(merged.workers?.cc.prompt).toBe(`提交前先跑 lint。\n\n${HOST_PROMPT_TEXT.thirdParty}`);
  });

  it('is a copy: the config the CLI loaded stays as the user wrote it', () => {
    withHostPrompts(userConfig, HOST_PROMPT_TEXT);
    expect(userConfig.controller.prompt).toBe('汇报先给结论。');
    expect(userConfig.worker.prompt).toBeUndefined();
  });
});
