// Behavioural lock for the prompt-injection contract (issue #120): the merge
// rule `applyPromptInjection`, its validator, and the two config keys that
// carry an injection — `WayangConfig.prompts` and `workers.<id>.prompt`.

import { describe, it, expect } from 'vitest';
import {
  applyPromptInjection,
  promptTextProblem,
  validatePromptInjections,
  utf8ByteLength,
  WORKER_PROMPT_MAX_BYTES,
} from '../prompts';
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

  it('override leaves only the replacement text', () => {
    expect(applyPromptInjection('BODY', { override: ' mine ' })).toBe('mine');
  });

  it('override wins over append and prepend — they are ignored, not wrapped around it', () => {
    expect(applyPromptInjection('BODY', { override: 'mine', prepend: 'before', append: 'after' })).toBe('mine');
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

describe('validatePromptInjections', () => {
  it('accepts an absent section', () => {
    expect(validatePromptInjections(undefined)).toBeNull();
    expect(validatePromptInjections(null)).toBeNull();
  });

  it('accepts every role with every field, blank fields included', () => {
    expect(
      validatePromptInjections({
        controller: { override: 'x', prepend: 'y', append: 'z' },
        puppet: { append: '' },
        thirdParty: {},
      }),
    ).toBeNull();
  });

  it('refuses a section that is not an object', () => {
    expect(validatePromptInjections('nope')).toBe('prompts must be an object (got "nope")');
    expect(validatePromptInjections([])).toBe('prompts must be an object (got [])');
  });

  it('refuses an unknown role, listing the allowed ones', () => {
    expect(validatePromptInjections({ worker: { append: 'x' } })).toBe(
      'prompts.worker is not a known role (allowed: controller, puppet, thirdParty)',
    );
  });

  it('refuses a role whose value is not an object', () => {
    expect(validatePromptInjections({ controller: 'just text' })).toBe('prompts.controller must be an object (got "just text")');
  });

  it('refuses an unknown field, listing the allowed ones', () => {
    expect(validatePromptInjections({ puppet: { system: 'x' } })).toBe(
      'prompts.puppet.system is not a known field (allowed: override, prepend, append)',
    );
  });

  it('refuses a non-string field', () => {
    expect(validatePromptInjections({ puppet: { append: 5 } })).toBe('prompts.puppet.append must be a string (got 5)');
  });

  it('caps override at 32KB and prepend / append at 8KB, in UTF-8 bytes', () => {
    const cjk = '字'.repeat(3000); // 9000 bytes
    expect(validatePromptInjections({ controller: { override: cjk } })).toBeNull();
    expect(validatePromptInjections({ controller: { append: cjk } })).toBe(
      'prompts.controller.append is 9000 bytes, over the 8192-byte limit',
    );
    expect(validatePromptInjections({ controller: { prepend: cjk } })).toBe(
      'prompts.controller.prepend is 9000 bytes, over the 8192-byte limit',
    );
    const big = 'a'.repeat(32 * 1024 + 1);
    expect(validatePromptInjections({ controller: { override: big } })).toBe(
      'prompts.controller.override is 32769 bytes, over the 32768-byte limit',
    );
  });
});

describe('validateConfig: the prompts section and workers.<id>.prompt', () => {
  it('a valid section and a valid worker prompt pass', () => {
    const config: WayangConfig = {
      ...valid,
      prompts: { controller: { append: '汇报先给结论。' } },
      workers: { cc: { type: 'claude-code', description: 'coding', prompt: '提交前先跑 lint。' } },
    };
    expect(validateConfig(config)).toBeNull();
  });

  it('a blank worker prompt passes — it counts as unset', () => {
    const config = raw({ ...valid, workers: { cc: { type: 'claude-code', description: 'coding', prompt: '   ' } } });
    expect(validateConfig(config)).toBeNull();
  });

  it('a malformed prompts section fails validation with the section problem', () => {
    expect(validateConfig(raw({ ...valid, prompts: { puppet: { append: {} } } }))).toBe(
      'prompts.puppet.append must be a string (got {})',
    );
  });

  it('a non-string workers.<id>.prompt is reported through workerEntryProblem', () => {
    const config = raw({ ...valid, workers: { cc: { type: 'claude-code', description: 'coding', prompt: ['a'] } } });
    expect(workerEntryProblem(config, 'cc')).toBe('workers.cc.prompt must be a string (got ["a"])');
    expect(validateConfig(config)).toBe('workers.cc.prompt must be a string (got ["a"])');
  });

  it(`a workers.<id>.prompt over ${WORKER_PROMPT_MAX_BYTES} bytes is refused, not cut`, () => {
    const config = raw({ ...valid, workers: { cc: { type: 'claude-code', description: 'coding', prompt: 'x'.repeat(WORKER_PROMPT_MAX_BYTES + 1) } } });
    expect(workerEntryProblem(config, 'cc')).toBe(`workers.cc.prompt is ${WORKER_PROMPT_MAX_BYTES + 1} bytes, over the ${WORKER_PROMPT_MAX_BYTES}-byte limit`);
  });

  it('a disabled row is not checked, like its other fields', () => {
    const config = raw({
      ...valid,
      workers: { cc: { type: 'claude-code', description: 'coding', enable: false, prompt: 3 } },
    });
    expect(validateConfig(config)).toBeNull();
  });

  it('normalizeConfig carries both keys through untouched', () => {
    const prompts = { controller: { append: 'a' }, thirdParty: { override: 'b' } };
    const worker = { type: 'claude-code', description: 'coding', prompt: 'p' };
    const result = normalizeConfig(raw({ ...valid, prompts, workers: { cc: worker } }));
    expect(result.config.prompts).toEqual(prompts);
    expect(result.config.workers?.cc.prompt).toBe('p');
    expect(result.notes).toEqual([]);
  });
});
