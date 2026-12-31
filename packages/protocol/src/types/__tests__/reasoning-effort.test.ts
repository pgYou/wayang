// Reasoning-effort vocabulary + built-in recommendation (#153 and its follow-up).
// The vocabulary is what the ROLE field is validated against; the tables are the
// built-in recommendation a model entry overrides. These tests pin each half
// and the resolver that composes them.

import { describe, it, expect } from 'vitest';
import {
  REASONING_EFFORTS,
  REASONING_EFFORT_MAPS,
  REASONING_EFFORT_MODELS,
  isReasoningEffort,
  modelReasoningProblem,
  reasoningEffortRank,
  reasoningEffortsFor,
  reasoningMapFor,
  resolveReasoning,
} from '../reasoning-effort';

describe('ReasoningEffort: the closed nine-value vocabulary', () => {
  it('is the seven documented `reasoning_effort` values plus the on/off pair, no duplicates', () => {
    expect([...REASONING_EFFORTS]).toEqual(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'disabled', 'enabled']);
    expect(new Set(REASONING_EFFORTS).size).toBe(9);
  });

  it('isReasoningEffort accepts vendor labels and rejects invalid keys', () => {
    for (const value of REASONING_EFFORTS) expect(isReasoningEffort(value)).toBe(true);
    expect(isReasoningEffort('ultra')).toBe(true);
    expect(isReasoningEffort('High')).toBe(true);
    expect(isReasoningEffort('no_think')).toBe(true);
    expect(isReasoningEffort('__proto__')).toBe(false);
    expect(isReasoningEffort(7)).toBe(false);
    expect(isReasoningEffort(null)).toBe(false);
    expect(isReasoningEffort(undefined)).toBe(false);
  });

  it('reasoningEffortRank gives the low-to-high position the settings page sorts by', () => {
    expect(reasoningEffortRank('none')).toBeLessThan(reasoningEffortRank('low'));
    expect(reasoningEffortRank('max')).toBeLessThan(reasoningEffortRank('disabled'));
  });
});

describe('the built-in recommendation: two consistent tables', () => {
  it('only lists efforts that are in the vocabulary (every row, every effort)', () => {
    for (const efforts of Object.values(REASONING_EFFORT_MODELS)) {
      for (const effort of efforts) expect(isReasoningEffort(effort)).toBe(true);
    }
  });

  it('lists every row from lowest to highest', () => {
    for (const efforts of Object.values(REASONING_EFFORT_MODELS)) {
      const ranks = efforts.map(reasoningEffortRank);
      expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
    }
  });

  it('keys are lower-case model IDs (the lookups normalise to lower-case)', () => {
    for (const key of [...Object.keys(REASONING_EFFORT_MODELS), ...Object.keys(REASONING_EFFORT_MAPS)]) expect(key).toBe(key.toLowerCase());
  });

  it('a model with a recommended map is registered with levels, and the map covers exactly those levels', () => {
    for (const [id, map] of Object.entries(REASONING_EFFORT_MAPS)) {
      const levels = REASONING_EFFORT_MODELS[id];
      expect(levels, id).toBeDefined();
      expect(Object.keys(map).sort(), id).toEqual([...levels!].sort());
    }
  });
});

describe('the built-in lookups: exact match after normalising', () => {
  it('matches a registered model ID exactly', () => {
    expect(reasoningEffortsFor('glm-5.3')).toEqual(['low', 'high', 'max']);
    for (const id of ['deepseek-flash', 'deepseek-v4-flash', 'deepseek-v4-pro']) {
      expect(reasoningEffortsFor(id)).toEqual(['none', 'low', 'high', 'max']);
    }
  });

  it('uses effective levels and wire values for Flash, hosted IDs and earlier GLM', () => {
    for (const id of ['GLM-5.3-Flash', 'glm-5.3-flashx', 'ZHIPU/GLM-5.3-Flash', 'glm-5-3-flash-260828']) {
      const spec = resolveReasoning(id, undefined);
      expect(spec?.levels, id).toEqual(['low', 'high', 'max']);
      expect(spec?.map.high).toEqual({ reasoning_effort: 'high' });
      expect(resolveReasoning(id, { levels: [] })).toBeUndefined();
    }
    expect(reasoningEffortsFor('glm-5.2')).toEqual(['none', 'high', 'max']);
    for (const id of ['glm-5.1', 'glm-5', 'glm-4.7-flash', 'kimi-k2.6']) {
      expect(resolveReasoning(id, undefined)?.map.disabled, id).toEqual({ thinking: { type: 'disabled' } });
    }
    expect(reasoningEffortsFor('kimi-k2.7-code')).toBeUndefined();
  });

  it('distinguishes model generations and endpoint-specific identifiers', () => {
    expect(reasoningEffortsFor('kimi-k3.2-flash')).toEqual(['low', 'medium', 'high', 'xhigh', 'max']);
    expect(reasoningEffortsFor('step-3.5-flash-2603')).toEqual(['low', 'high']);
    expect(reasoningEffortsFor('doubao-seed-2-1-lite-260915')).toEqual(['minimal', 'low', 'medium', 'high']);
    expect(reasoningEffortsFor('deepseek-v4-1-flash-261214')).toEqual(['none', 'low', 'high', 'max']);
    expect(reasoningEffortsFor('deepseek-v4.1-flash')).toEqual(['low', 'high', 'max']);
    expect(reasoningEffortsFor('qwen3.8-max-0902')).toEqual(['none', 'low', 'medium', 'xhigh']);
    expect(reasoningMapFor('qwen3.5-27b')?.enabled).toEqual({ enable_thinking: true });
  });

  it('only offers the Qwen switch on hybrid-thinking snapshots', () => {
    for (const [id, before, since] of [
      ['qwen3.7-max', '2026-05-17', '2026-05-20'],
      ['qwen-plus', '2025-04-27', '2025-04-28'],
      ['qwen-flash', '2025-07-27', '2025-07-28'],
    ]) {
      expect(reasoningEffortsFor(id + '-' + before)).toBeUndefined();
      expect(reasoningMapFor(id + '-' + before)).toBeUndefined();
      expect(reasoningMapFor(id + '-' + since)?.disabled).toEqual({ enable_thinking: false });
    }
  });

  it('ignores surrounding whitespace and letter case, and strips a trailing date-snapshot suffix', () => {
    expect(reasoningEffortsFor('  GLM-5.3 ')).toEqual(['low', 'high', 'max']);
    expect(reasoningEffortsFor('DeepSeek-V4-Pro')).toEqual(['none', 'low', 'high', 'max']);
    expect(reasoningEffortsFor('glm-5.4-2026-01-15')).toEqual(['low', 'high', 'max']);
    expect(reasoningMapFor('HY4-2026-01-15')).toBe(REASONING_EFFORT_MAPS.hy4);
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
  });

  it('registers the switch-style and passthrough-with-quirks vendors added on 2026-12-27', () => {
    // Toggle-only models: an on/off pair, not `reasoning_effort`.
    for (const id of ['minimax-m3', 'mimo-v2.6-flash', 'mimo-v2.6-pro', 'mimo-v2.6-pro-ultraspeed', 'spark-x']) {
      expect(reasoningEffortsFor(id), id).toEqual(['disabled', 'enabled']);
      expect(reasoningMapFor(id), id).toBeDefined();
    }
    for (const id of ['qwen3.7-max', 'qwen3.7-plus', 'qwen3.7-flash', 'qwen3.6-plus', 'qwen3.5-plus', 'qwen3.5-flash', 'qwen-plus', 'qwen-plus-latest', 'qwen-flash', 'qwen-flash-latest']) {
      expect(reasoningEffortsFor(id), id).toEqual(['disabled', 'enabled']);
      expect(reasoningMapFor(id), id).toEqual({ disabled: { enable_thinking: false }, enabled: { enable_thinking: true } });
    }
    // Hunyuan: `reasoning_effort`, but "off" is the literal `no_think`.
    expect(reasoningEffortsFor('hy4')).toEqual(['none', 'high']);
    expect(reasoningEffortsFor('hy3')).toEqual(['none', 'low', 'high']);
    expect(reasoningMapFor('hy3')).toEqual({ none: { reasoning_effort: 'no_think' }, low: { reasoning_effort: 'low' }, high: { reasoning_effort: 'high' } });
    // Doubao: plain `reasoning_effort` whose "off" is the literal `minimal` — pass-through, no map row.
    expect(reasoningEffortsFor('doubao-seed-2-2-turbo-261215')).toEqual(['minimal', 'low', 'high', 'max']);
    expect(reasoningEffortsFor('doubao-seed-2-1-pro-260915')).toEqual(['minimal', 'low', 'medium', 'high']);
    expect(reasoningMapFor('doubao-seed-2-2-turbo-261215')).toBeUndefined();
  });

  it('a pass-through model has no recommended map', () => {
    expect(reasoningMapFor('glm-5.4')).toBeUndefined();
    expect(reasoningMapFor('gpt-4o')).toBeUndefined();
  });

  it('is an exact match — no prefix / substring / look-alike hits', () => {
    expect(reasoningEffortsFor('glm-5.3-flash-preview')).toBeUndefined();
    expect(reasoningEffortsFor('glm-5.4x')).toBeUndefined();
    expect(reasoningEffortsFor('my-glm-5.4')).toBeUndefined();
    expect(reasoningMapFor('my-hy3')).toBeUndefined();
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

describe('resolveReasoning: a model entry over the recommendation', () => {
  it('no levels — an unregistered ID, or an entry that turns them off', () => {
    expect(resolveReasoning('gpt-4o', undefined)).toBeUndefined();
    expect(resolveReasoning('glm-5.4', { levels: [] })).toBeUndefined();
  });

  it('a registered pass-through model sends `reasoning_effort: <level>` for every level', () => {
    expect(resolveReasoning('glm-5.4', undefined)).toEqual({
      levels: ['low', 'high', 'max'],
      map: { low: { reasoning_effort: 'low' }, high: { reasoning_effort: 'high' }, max: { reasoning_effort: 'max' } },
      source: { levels: 'recommended', map: 'default' },
    });
  });

  it('a model with a recommended map sends that', () => {
    expect(resolveReasoning('qwen-plus', undefined)).toEqual({
      levels: ['disabled', 'enabled'],
      map: { disabled: { enable_thinking: false }, enabled: { enable_thinking: true } },
      source: { levels: 'recommended', map: 'recommended' },
    });
    expect(resolveReasoning('hy3', undefined)?.map.none).toEqual({ reasoning_effort: 'no_think' });
    // A custom ID with nothing declared has no levels at all.
    expect(resolveReasoning('my-model', undefined)).toBeUndefined();
  });

  it('the entry may declare a whole spec for an unregistered model', () => {
    const spec = resolveReasoning('my-model', {
      levels: ['none', 'low', 'high'],
      map: { none: { thinking: { type: 'disabled' } }, low: { reasoning_effort: 'low' }, high: { reasoning_effort: 'high' } },
    });
    expect(spec).toEqual({
      levels: ['none', 'low', 'high'],
      map: { none: { thinking: { type: 'disabled' } }, low: { reasoning_effort: 'low' }, high: { reasoning_effort: 'high' } },
      source: { levels: 'entry', map: 'entry' },
    });
  });

  it('levels and map are overridden independently', () => {
    // Only the levels: a subset of a registered model keeps its recommended map.
    expect(resolveReasoning('hy3', { levels: ['none'] })).toEqual({
      levels: ['none'],
      map: { none: { reasoning_effort: 'no_think' } },
      source: { levels: 'entry', map: 'recommended' },
    });
    // Only the map: the recommended levels with the entry's fields.
    expect(resolveReasoning('glm-5.4', { map: { low: { reasoning_effort: 'low' }, high: { reasoning_effort: 'high' }, max: { reasoning_effort: 'max' } } })?.source).toEqual({
      levels: 'recommended',
      map: 'entry',
    });
  });

  it('a level the effective map does not cover falls back to the pass-through (validation refuses it earlier)', () => {
    const spec = resolveReasoning('hy3', { levels: ['none', 'max'] });
    expect(spec?.map).toEqual({ none: { reasoning_effort: 'no_think' }, max: { reasoning_effort: 'max' } });
  });
});

describe('modelReasoningProblem: the model entry\'s `reasoning`', () => {
  const at = 'models.m.reasoning';

  it('accepts an absent, an empty, and a well-formed declaration', () => {
    expect(modelReasoningProblem('gpt-4o', undefined, at)).toBeNull();
    expect(modelReasoningProblem('glm-5.4', {}, at)).toBeNull();
    expect(modelReasoningProblem('glm-5.4', { levels: [] }, at)).toBeNull();
    expect(modelReasoningProblem('gpt-4o', { levels: ['disabled', 'enabled'], map: { disabled: { enable_thinking: false }, enabled: { enable_thinking: true } } }, at)).toBeNull();
    // Only the levels of a registered model, all covered by its recommended map.
    expect(modelReasoningProblem('hy3', { levels: ['none', 'high'] }, at)).toBeNull();
  });

  it('rejects a non-object, a non-array of levels, a foreign level and a repeat', () => {
    expect(modelReasoningProblem('gpt-4o', 'x', at)).toBe(`${at} must be an object (got "x")`);
    expect(modelReasoningProblem('gpt-4o', { levels: 'low' }, at)).toBe(`${at}.levels must be an array`);
    expect(modelReasoningProblem('gpt-4o', { levels: ['ultra'] }, at)).toBeNull();
    expect(modelReasoningProblem('gpt-4o', { levels: ['low', 'low'] }, at)).toBe(`${at}.levels must not repeat low`);
  });

  it('rejects a map without levels', () => {
    expect(modelReasoningProblem('gpt-4o', { map: {} }, at)).toBe(`${at}.map needs levels: set ${at}.levels, or use a model ID from the built-in table`);
    expect(modelReasoningProblem('glm-5.4', { levels: [], map: {} }, at)).toMatch(/map needs levels/);
  });

  it('rejects map keys that are not one of the levels, and values that are not objects or override request structure', () => {
    expect(modelReasoningProblem('hy3', { map: { ...reasoningMapFor('hy3'), medium: { reasoning_effort: 'medium' } } }, at)).toBe(`${at}.map must not contain "medium" (not one of the levels)`);
    expect(modelReasoningProblem('hy3', { map: { none: 'x', low: {}, high: {} } }, at)).toBe(`${at}.map.none must be an object (got "x")`);
    expect(modelReasoningProblem('hy3', { map: { none: { messages: [] }, low: {}, high: {} } }, at)).toBe(`${at}.map.none must not override "messages"`);
  });

  it('refuses a map in effect that does not cover every level, naming the level', () => {
    // The entry's own map is incomplete.
    expect(modelReasoningProblem('gpt-4o', { levels: ['none', 'low', 'high'], map: { none: { reasoning_effort: 'none' } } }, at)).toBe(`${at}: level low has no entry in the reasoning map`);
    // The entry adds a level the recommended map does not know.
    expect(modelReasoningProblem('hy3', { levels: ['none', 'low', 'high', 'max'] }, at)).toBe(`${at}: level max has no entry in the reasoning map`);
    // A pass-through model has no map to be incomplete.
    expect(modelReasoningProblem('glm-5.4', { levels: ['low', 'max'] }, at)).toBeNull();
  });
});
