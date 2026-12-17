import { describe, expect, it } from 'vitest';
import { withHostPrompts, type WayangConfig } from '@wayang-ai/protocol';
import { HOST_PROMPT_TEXT } from '../host-prompts';

/**
 * The desktop's own prompt line (issue #120): how the controller's output may
 * be formatted. The desktop renders the controller's text as Markdown, so it
 * allows basic formatting, used with restraint. Pinned word for word: this
 * wording is the product decision. Workers get nothing from the desktop.
 */
describe('HOST_PROMPT_TEXT (issue #120)', () => {
  it('controller: basic Markdown allowed, sparingly, no headings — the output is rendered as Markdown', () => {
    expect(HOST_PROMPT_TEXT.controller).toBe(
      'Your output is rendered as Markdown. You may use basic Markdown formatting (bold, inline code, code blocks, short lists) ' +
        'where it makes the text easier to read, but use it sparingly and keep replies brief. Do not use headings (`#`).',
    );
  });

  it('puppet and thirdParty: the desktop says nothing', () => {
    expect(HOST_PROMPT_TEXT.puppet).toBeUndefined();
    expect(HOST_PROMPT_TEXT.thirdParty).toBeUndefined();
  });

  it('never carries the CLI\'s plain-text-only rule', () => {
    expect(HOST_PROMPT_TEXT.controller).not.toMatch(/plain text/i);
    expect(HOST_PROMPT_TEXT.controller).not.toMatch(/Do NOT use Markdown/i);
  });
});

describe('what the desktop hands to core (issue #120)', () => {
  it("controller.prompt carries the user's text, then the desktop's line; workers are left as the user wrote them", () => {
    const userConfig: WayangConfig = {
      providers: {},
      controller: { prompt: '汇报先给结论。' },
      worker: { maxConcurrency: 2, prompt: '改完跑一遍测试。' },
      workers: { cc: { type: 'claude-code', description: 'coding', prompt: '提交前先跑 lint。' } },
    };
    const merged = withHostPrompts(userConfig, HOST_PROMPT_TEXT);
    expect(merged.controller.prompt).toBe(`汇报先给结论。\n\n${HOST_PROMPT_TEXT.controller}`);
    expect(merged.worker.prompt).toBe('改完跑一遍测试。');
    expect(merged.workers?.cc.prompt).toBe('提交前先跑 lint。');
  });
});
