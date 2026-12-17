// Behavioural lock for the prompt-injection contract (issue #120): the merge
// rule `applyPromptInjection`, the three config fields that carry an agent's
// prompt (`controller.prompt`, `worker.prompt`, `workers.<id>.prompt`), and
// the host's config-entry merge `withHostPrompts`.

import { describe, it, expect } from 'vitest';
import {
  applyPromptInjection,
  promptTextProblem,
  withHostPrompts,
  utf8ByteLength,
  PROMPT_MAX_BYTES,
  type HostPromptText,
} from '../index';
import { normalizeConfig } from '../config-normalize';
import { validateConfig, workerEntryProblem, type WayangConfig } from '../config';

// --- Fixtures ------------------------------------------------------------

const valid: WayangConfig = {
  providers: { hub: { apiKey: 'k', baseURL: 'https://hub/v1' } },
  controller: {},
  worker: { maxConcurrency: 2 },
  workers: { cc: { type: 'claude-code', description: 'coding' } },
};

/** A config off disk is untyped — build malformed fixtures the same way. */
const raw = (config: unknown): WayangConfig => config as WayangConfig;

describe('applyPromptInjection', () => {
  const builtIn = '  built-in body  \nkeep spacing ';

  it('is the identity when there is no injection — the body is returned as is, not trimmed', () => {
    expect(applyPromptInjection(builtIn, undefined)).toBe(builtIn);
  });

  it('treats an empty object and all-blank fields as unset', () => {
    expect(applyPromptInjection(builtIn, {})).toBe(builtIn);
    expect(applyPromptInjection(builtIn, { override: '   ', prepend: '', append: '\n\t' })).toBe(builtIn);
  });

  it('treats a non-string field as unset', () => {
    expect(applyPromptInjection(builtIn, { append: 42 as unknown as string })).toBe(builtIn);
  });

  it('prepends', () => {
    expect(applyPromptInjection('BODY', { prepend: 'before' })).toBe('before\n\nBODY');
  });

  it('appends', () => {
    expect(applyPromptInjection('BODY', { append: 'after' })).toBe('BODY\n\nafter');
  });

  it('wraps with both', () => {
    expect(applyPromptInjection('BODY', { prepend: 'before', append: 'after' })).toBe('before\n\nBODY\n\nafter');
  });

  it('trims the surrounding whitespace of a non-blank fragment', () => {
    expect(applyPromptInjection('BODY', { append: '\n  after  \n' })).toBe('BODY\n\nafter');
  });

  it('override replaces the body with the text alone', () => {
    expect(applyPromptInjection('BODY', { override: ' mine ' })).toBe('mine');
  });

  it('override replaces the body only — prepend and append still wrap around it', () => {
    expect(applyPromptInjection('BODY', { override: 'mine', prepend: 'before', append: 'after' })).toBe(
      'before\n\nmine\n\nafter',
    );
  });

  it('override with one fragment: that fragment still applies', () => {
    expect(applyPromptInjection('BODY', { override: 'mine', prepend: 'before' })).toBe('before\n\nmine');
    expect(applyPromptInjection('BODY', { override: 'mine', append: 'after' })).toBe('mine\n\nafter');
  });

  it('a blank override does not count — the fragments still apply', () => {
    expect(applyPromptInjection('BODY', { override: ' ', append: 'after' })).toBe('BODY\n\nafter');
  });
});

describe('promptTextProblem', () => {
  it('accepts a string within the cap, blank included', () => {
    expect(promptTextProblem('', 'at', 8)).toBeNull();
    expect(promptTextProblem('abc', 'at', 3)).toBeNull();
  });

  it('counts UTF-8 bytes, not characters — 3 CJK characters are 9 bytes', () => {
    expect(utf8ByteLength('提示词')).toBe(9);
    expect(promptTextProblem('提示词', 'at', 9)).toBeNull();
    expect(promptTextProblem('提示词', 'at', 8)).toBe('at is 9 bytes, over the 8-byte limit');
  });

  it('rejects a non-string', () => {
    expect(promptTextProblem(7, 'at', 8)).toBe('at must be a string (got 7)');
    expect(promptTextProblem(null, 'at', 8)).toBe('at must be a string (got null)');
  });
});

describe('withHostPrompts', () => {
  const host: HostPromptText = { controller: 'HOST-C', puppet: 'HOST-P', thirdParty: 'HOST-T' };

  it("puts the host's line after the user's text on every agent", () => {
    const config = raw({
      ...valid,
      controller: { prompt: '用户给 controller 的' },
      worker: { maxConcurrency: 2, prompt: '用户给 puppet 的' },
      workers: { cc: { type: 'claude-code', description: 'coding', prompt: '用户给这一行的' } },
    });
    const merged = withHostPrompts(config, host);
    expect(merged.controller.prompt).toBe('用户给 controller 的\n\nHOST-C');
    expect(merged.worker.prompt).toBe('用户给 puppet 的\n\nHOST-P');
    expect(merged.workers?.cc.prompt).toBe('用户给这一行的\n\nHOST-T');
  });

  it("is the host's line alone when the user wrote nothing, and nothing at all when neither did", () => {
    const merged = withHostPrompts(valid, { ...host, puppet: undefined });
    expect(merged.controller.prompt).toBe('HOST-C');
    expect(merged.workers?.cc.prompt).toBe('HOST-T');
    expect('prompt' in merged.worker).toBe(false);
    expect(merged.worker).toEqual({ maxConcurrency: 2 });
  });

  it("leaves the user's text alone where the host says nothing, and drops a blank one", () => {
    const config = raw({
      ...valid,
      controller: { prompt: '  只有用户的  ' },
      worker: { maxConcurrency: 2, prompt: '   ' },
      workers: { cc: { type: 'claude-code', description: 'coding', prompt: '行自己的' } },
    });
    const merged = withHostPrompts(config, {});
    expect(merged.controller.prompt).toBe('只有用户的');
    expect('prompt' in merged.worker).toBe(false);
    expect(merged.workers?.cc.prompt).toBe('行自己的');
  });

  it('is a copy: the config the host loaded stays as the user wrote it', () => {
    const config = raw({ ...valid, controller: { prompt: '用户的' } });
    const before = JSON.stringify(config);
    withHostPrompts(config, host);
    expect(JSON.stringify(config)).toBe(before);
    expect(config.controller.prompt).toBe('用户的');
    expect(config.workers?.cc.prompt).toBeUndefined();
  });

  it('leaves a disabled worker row untouched', () => {
    const config = raw({
      ...valid,
      workers: { cc: { type: 'claude-code', description: 'coding', enable: false, prompt: 3 } },
    });
    expect(withHostPrompts(config, host).workers?.cc.prompt).toBe(3);
  });
});

describe('validateConfig: the three prompt fields', () => {
  const configured = (): WayangConfig => ({
    ...valid,
    controller: { prompt: '汇报先给结论。' },
    worker: { maxConcurrency: 2, prompt: '改完跑一遍测试。' },
    workers: { cc: { type: 'claude-code', description: 'coding', prompt: '提交前先跑 lint。' } },
  });

  it('valid texts pass', () => {
    expect(validateConfig(configured())).toBeNull();
  });

  it('blank counts as unset', () => {
    const config = raw({ ...configured(), controller: { prompt: '   ' }, worker: { maxConcurrency: 2, prompt: '' } });
    expect(validateConfig(config)).toBeNull();
  });

  it('a non-string is reported where it sits', () => {
    expect(validateConfig(raw({ ...configured(), controller: { prompt: {} } }))).toBe('controller.prompt must be a string (got {})');
    expect(validateConfig(raw({ ...configured(), worker: { maxConcurrency: 2, prompt: 7 } }))).toBe('worker.prompt must be a string (got 7)');
    const config = raw({ ...configured(), workers: { cc: { type: 'claude-code', description: 'coding', prompt: ['a'] } } });
    expect(workerEntryProblem(config, 'cc')).toBe('workers.cc.prompt must be a string (got ["a"])');
    expect(validateConfig(config)).toBe('workers.cc.prompt must be a string (got ["a"])');
  });

  it(`caps every field at ${PROMPT_MAX_BYTES} bytes — the user's text plus the host's line — and never cuts`, () => {
    const over = 'x'.repeat(PROMPT_MAX_BYTES + 1);
    expect(validateConfig(raw({ ...configured(), controller: { prompt: over } }))).toBe(
      `controller.prompt is ${PROMPT_MAX_BYTES + 1} bytes, over the ${PROMPT_MAX_BYTES}-byte limit`,
    );
    expect(validateConfig(raw({ ...configured(), worker: { maxConcurrency: 2, prompt: over } }))).toBe(
      `worker.prompt is ${PROMPT_MAX_BYTES + 1} bytes, over the ${PROMPT_MAX_BYTES}-byte limit`,
    );
    const config = raw({ ...configured(), workers: { cc: { type: 'claude-code', description: 'coding', prompt: over } } });
    expect(workerEntryProblem(config, 'cc')).toBe(`workers.cc.prompt is ${PROMPT_MAX_BYTES + 1} bytes, over the ${PROMPT_MAX_BYTES}-byte limit`);
  });

  it('a disabled row is not checked, like its other fields', () => {
    const config = raw({
      ...configured(),
      workers: { cc: { type: 'claude-code', description: 'coding', enable: false, prompt: 3 } },
    });
    expect(validateConfig(config)).toBeNull();
  });

  it('normalizeConfig carries the three fields through untouched', () => {
    const result = normalizeConfig(configured());
    expect(result.config.controller.prompt).toBe('汇报先给结论。');
    expect(result.config.worker.prompt).toBe('改完跑一遍测试。');
    expect(result.config.workers?.cc.prompt).toBe('提交前先跑 lint。');
  });
});
