// Reasoning-effort enum + built-in model table (#153). The table is what the
// desktop picker consults; protocol/core never read it (validation only checks
// the closed enum), so these tests pin both halves separately.

import { describe, it, expect } from 'vitest';
import { REASONING_EFFORTS, isReasoningEffort, REASONING_EFFORT_MODELS, reasoningEffortsFor } from '../reasoning-effort';

describe('ReasoningEffort: the closed seven-value enum', () => {
  it('is exactly the union of the documented vendor values, no duplicates', () => {
    expect([...REASONING_EFFORTS].sort()).toEqual(
      ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].sort(),
    );
    expect(new Set(REASONING_EFFORTS).size).toBe(7);
  });

  it('isReasoningEffort accepts every member and nothing else', () => {
    for (const value of REASONING_EFFORTS) expect(isReasoningEffort(value)).toBe(true);
    expect(isReasoningEffort('ultra')).toBe(false);
    expect(isReasoningEffort('High')).toBe(false);
    expect(isReasoningEffort(7)).toBe(false);
    expect(isReasoningEffort(null)).toBe(false);
    expect(isReasoningEffort(undefined)).toBe(false);
  });
});

describe('REASONING_EFFORT_MODELS: the built-in model table', () => {
  it('only lists efforts that are in the enum (every row, every effort)', () => {
    const rows = Object.values(REASONING_EFFORT_MODELS);
    expect(rows.length).toBeGreaterThan(0);
    for (const efforts of rows) {
      for (const effort of efforts) expect(isReasoningEffort(effort)).toBe(true);
    }
  });

  it('keys are lower-case model IDs (the lookup normalises to lower-case)', () => {
    for (const key of Object.keys(REASONING_EFFORT_MODELS)) expect(key).toBe(key.toLowerCase());
  });
});

describe('reasoningEffortsFor: exact match after normalising', () => {
  it('matches a registered model ID exactly', () => {
    expect(reasoningEffortsFor('glm-5.3')).toEqual(['low', 'high', 'max']);
    expect(reasoningEffortsFor('glm-5.4')).toEqual(['low', 'high', 'max']);
    for (const id of ['deepseek-flash', 'deepseek-v4-flash', 'deepseek-v4-pro']) {
      expect(reasoningEffortsFor(id)).toEqual(['none', 'low', 'high', 'max']);
    }
  });

  it('ignores surrounding whitespace and letter case', () => {
    expect(reasoningEffortsFor('  GLM-5.3 ')).toEqual(['low', 'high', 'max']);
    expect(reasoningEffortsFor('DeepSeek-V4-Pro')).toEqual(['none', 'low', 'high', 'max']);
  });

  it('strips a trailing date-snapshot suffix before matching', () => {
    expect(reasoningEffortsFor('glm-5.4-2026-01-15')).toEqual(['low', 'high', 'max']);
    expect(reasoningEffortsFor('GLM-5.4-2026-01-15')).toEqual(['low', 'high', 'max']);
  });

  it('registers the vendors added on 2026-12-26 with the levels their docs list', () => {
    expect(reasoningEffortsFor('kimi-k3')).toEqual(['low', 'high', 'max']);
    expect(reasoningEffortsFor('Kimi-K3.1-Pro-HighSpeed')).toEqual(['low', 'high', 'max']);
    expect(reasoningEffortsFor('minimax-m4')).toEqual(['low', 'medium', 'high', 'xhigh', 'max']);
    expect(reasoningEffortsFor('minimax-m3.1-flash')).toEqual(['low', 'medium', 'high', 'xhigh', 'max']);
    expect(reasoningEffortsFor('step-5')).toEqual(['low', 'medium', 'high', 'xhigh', 'max']);
    expect(reasoningEffortsFor('step-3.7-flash')).toEqual(['low', 'medium', 'high']);
    expect(reasoningEffortsFor('grok-4.7')).toEqual(['low', 'medium', 'high', 'xhigh']);
    expect(reasoningEffortsFor('grok-4.3')).toEqual(['none', 'low', 'medium']);
    expect(reasoningEffortsFor('qwen4-max')).toEqual(['none', 'low', 'high', 'xhigh']);
    expect(reasoningEffortsFor('qwen3.8-max')).toEqual(['none', 'low', 'medium', 'xhigh']);
    expect(reasoningEffortsFor('qwen3.8-2.4t-a95b')).toEqual(['low', 'medium', 'xhigh']);
    // Older Qwen models are toggle-only (`enable_thinking`), not `reasoning_effort` — not registered.
    expect(reasoningEffortsFor('qwen-plus')).toBeUndefined();
    expect(reasoningEffortsFor('qwen3.7-max')).toBeUndefined();
  });

  it('is an exact match — no prefix / substring / look-alike hits', () => {
    expect(reasoningEffortsFor('glm-5')).toBeUndefined();
    expect(reasoningEffortsFor('glm-5.4x')).toBeUndefined();
    expect(reasoningEffortsFor('my-glm-5.4')).toBeUndefined();
    // A date-like segment that is not at the end is part of the ID.
    expect(reasoningEffortsFor('glm-2026-01-15-5.4')).toBeUndefined();
  });

  it('returns undefined for unregistered models (undefined = not selectable, not an error)', () => {
    expect(reasoningEffortsFor('gpt-4o')).toBeUndefined();
    expect(reasoningEffortsFor('claude-sonnet-4-5')).toBeUndefined();
    expect(reasoningEffortsFor('')).toBeUndefined();
    expect(reasoningEffortsFor('constructor')).toBeUndefined();
    expect(reasoningEffortsFor('__proto__')).toBeUndefined();
  });
});
