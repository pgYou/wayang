import { describe, it, expect } from 'vitest';
import { validateConfig, type WayangConfig } from '@wayang-ai/protocol/types/config';

/**
 * Canonical config (#88): models + model refs — the only shape validateConfig
 * understands. The pre-#88 spellings are translated by the host at its config
 * entry (protocol normalizeConfig, covered by its own suite) and refused by
 * core's intake (validateCanonicalConfig).
 */
function newConfig(overrides: Partial<WayangConfig> = {}): WayangConfig {
  return {
    providers: { openai: { baseURL: 'https://api.openai.com/v1', apiKey: 'sk-x' } },
    models: { 'gpt-4o': { provider: 'openai', name: 'gpt-4o' } },
    controller: { model: 'gpt-4o' },
    worker: { maxConcurrency: 1 },
    ...overrides,
  };
}

describe('validateConfig: models (#88)', () => {
  it('accepts a models + model-ref config', () => {
    expect(validateConfig(newConfig())).toBeNull();
  });

  it('rejects a provider without a base URL', () => {
    expect(validateConfig(newConfig({ providers: { openai: { apiKey: 'k' } } }))).toBe('providers.openai.baseURL is required');
  });

  it('does not understand the legacy endpoint alias — the host translates it before validation', () => {
    const legacy = newConfig({
      providers: { openai: { endpoint: 'http://alias', apiKey: 'k' } } as unknown as WayangConfig['providers'],
    });
    expect(validateConfig(legacy)).toBe('providers.openai.baseURL is required');
  });

  it('rejects a provider type other than openai-compatible', () => {
    const err = validateConfig(
      newConfig({ providers: { openai: { baseURL: 'http://x', apiKey: 'k', type: 'anthropic' as never } } }),
    );
    expect(err).toContain("providers.openai.type must be 'openai-compatible'");
  });

  it('rejects a models entry whose provider does not exist, listing the available providers', () => {
    const err = validateConfig(newConfig({ models: { m: { provider: 'nope', name: 'x' } } }));
    expect(err).toContain('models.m.provider "nope" not found');
    expect(err).toContain('openai');
  });

  it('rejects an empty model name', () => {
    expect(validateConfig(newConfig({ models: { m: { provider: 'openai', name: '' } } }))).toContain(
      'models.m.name must be a non-empty string',
    );
  });

  it.each([0, -1, 1.5])('rejects a non-positive-integer contextWindowTokens (%s)', (bad) => {
    expect(validateConfig(newConfig({ models: { m: { provider: 'openai', name: 'x', contextWindowTokens: bad } } }))).toContain(
      'models.m.contextWindowTokens must be a positive integer',
    );
  });
});

describe('validateConfig: model refs (#88)', () => {
  it('accepts a models key, a "provider/name" composite, and an inline object', () => {
    expect(validateConfig(newConfig())).toBeNull();
    expect(validateConfig(newConfig({ controller: { model: 'openai/other' } }))).toBeNull();
    expect(validateConfig(newConfig({ controller: { model: { provider: 'openai', name: 'inline-model' } } }))).toBeNull();
  });

  it('rejects an unknown controller.model string and lists the available model names', () => {
    const err = validateConfig(newConfig({ controller: { model: 'nope' } }));
    expect(err).toContain('controller.model "nope" is not a known model');
    expect(err).toContain('gpt-4o');
    expect(err).toContain('provider/name');
  });

  it('rejects an unknown worker.model string and an unknown workers.<id>.model string', () => {
    expect(validateConfig(newConfig({ worker: { maxConcurrency: 1, model: 'nope' } }))).toContain('worker.model "nope"');
    expect(
      validateConfig(
        newConfig({
          workers: { 'claude-code': { type: 'claude-code', description: 'x', model: 'nope' } },
        }),
      ),
    ).toContain('workers.claude-code.model "nope"');
  });
});

describe('validateConfig: role-level reasoningEffort (#153)', () => {
  it('accepts every vocabulary member on both sections', () => {
    for (const effort of ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'disabled', 'enabled'] as const) {
      expect(validateConfig(newConfig({ controller: { model: 'gpt-4o', reasoningEffort: effort } }))).toBeNull();
      expect(validateConfig(newConfig({ worker: { maxConcurrency: 1, reasoningEffort: effort } }))).toBeNull();
    }
  });

  it('is unset by default — omitting it validates', () => {
    expect(validateConfig(newConfig())).toBeNull();
  });

  it.each(['ultra', 7, null, ''])('rejects controller.reasoningEffort = %j with the vocabulary listed', (bad) => {
    const err = validateConfig(newConfig({ controller: { model: 'gpt-4o', reasoningEffort: bad as any } }));
    expect(err).toBe('controller.reasoningEffort must be one of none, minimal, low, medium, high, xhigh, max, disabled, enabled (got ' + JSON.stringify(bad) + ')');
  });

  it('names the worker section in its error', () => {
    const err = validateConfig(newConfig({ worker: { maxConcurrency: 1, reasoningEffort: 'turbo' as any } }));
    expect(err).toContain('worker.reasoningEffort must be one of');
  });
});

describe('validateConfig: role-level requestParams (#153 follow-up)', () => {
  it('accepts a JSON object on both sections, and is unset by default', () => {
    expect(validateConfig(newConfig())).toBeNull();
    expect(
      validateConfig(
        newConfig({ controller: { model: 'gpt-4o', requestParams: { enable_thinking: false, thinking: { type: 'enabled' }, top_k: [1, 2] } } }),
      ),
    ).toBeNull();
    expect(validateConfig(newConfig({ worker: { maxConcurrency: 1, requestParams: { reasoning_effort: 'low' } } }))).toBeNull();
  });

  it.each(['x', 7, true, [], null])('rejects controller.requestParams = %j — it must be an object', (bad) => {
    const err = validateConfig(newConfig({ controller: { model: 'gpt-4o', requestParams: bad as any } }));
    expect(err).toBe(`controller.requestParams must be an object (got ${JSON.stringify(bad)})`);
  });

  it.each(['model', 'messages', 'tools', 'tool_choice', 'stream', 'stream_options'])(
    'refuses to override the request-structure field "%s", naming the key',
    (key) => {
      const err = validateConfig(newConfig({ worker: { maxConcurrency: 1, requestParams: { [key]: 'x' } } }));
      expect(err).toBe(`worker.requestParams must not override "${key}"`);
    },
  );

  it('lets the same-named tunables through — they are meant to be overridden', () => {
    const params = { reasoning_effort: 'low', temperature: 0.2, max_tokens: 99 };
    expect(validateConfig(newConfig({ controller: { model: 'gpt-4o', requestParams: params } }))).toBeNull();
  });
});

describe('validateConfig: a model entry\'s reasoning levels and map (#153 follow-up)', () => {
  const withModel = (reasoning: unknown): WayangConfig =>
    newConfig({
      controller: { model: 'custom' },
      models: { 'gpt-4o': { provider: 'openai', name: 'gpt-4o' }, custom: { provider: 'openai', name: 'my-model', reasoning } as never },
    });

  it('accepts an absent declaration and a complete one', () => {
    expect(validateConfig(withModel(undefined))).toBeNull();
    expect(
      validateConfig(
        withModel({ levels: ['disabled', 'enabled'], map: { disabled: { thinking: { type: 'disabled' } }, enabled: { thinking: { type: 'enabled' } } } }),
      ),
    ).toBeNull();
  });

  it('rejects a broken declaration at the model entry, naming the path', () => {
    expect(validateConfig(withModel('x'))).toBe('models.custom.reasoning must be an object (got "x")');
    expect(validateConfig(withModel({ levels: ['ultra'] }))).toMatch(/^models\.custom\.reasoning\.levels may only contain/);
    expect(validateConfig(withModel({ map: {} }))).toBe('models.custom.reasoning.map needs levels: set models.custom.reasoning.levels, or use a model ID from the built-in table');
    expect(validateConfig(withModel({ levels: ['none', 'high'], map: { none: { reasoning_effort: 'none' } } }))).toBe(
      'models.custom.reasoning: level high has no entry in the reasoning map',
    );
    expect(validateConfig(withModel({ levels: ['none'], map: { none: { stream: true } } }))).toBe('models.custom.reasoning.map.none must not override "stream"');
  });

  it('checks an entry override against the built-in recommendation of its model ID', () => {
    const base = newConfig({ controller: { model: 'hy' } });
    // `hy3` is registered with a map covering none / low / high: a subset is fine, an extra level is not.
    expect(validateConfig({ ...base, models: { hy: { provider: 'openai', name: 'hy3', reasoning: { levels: ['none', 'high'] } } } })).toBeNull();
    expect(
      validateConfig({ ...base, models: { hy: { provider: 'openai', name: 'hy3', reasoning: { levels: ['none', 'low', 'high', 'max'] } } } }),
    ).toBe('models.hy.reasoning: level max has no entry in the reasoning map');
  });
});
