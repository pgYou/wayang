import { describe, it, expect } from 'vitest';
import {
  effectiveLevels,
  formatReasoningMap,
  parseReasoningMapText,
  reasoningFormProblem,
  reasoningFromForm,
  reasoningMapPlaceholder,
  recommendedLevels,
  syncReasoningMapText,
  toggleLevel,
} from '../reasoning-form';

/**
 * 模型表单「高级配置」的纯函数：推理档位 / 参数映射的表单值怎么读、怎么校验、怎么互相同步。
 * 表单值是稀疏的——没手写就是沿用内置推荐。
 */

describe('levels: recommended, effective, toggled', () => {
  it('recommended levels come from the built-in table; an unknown ID has none', () => {
    expect(recommendedLevels('hy3')).toEqual(['none', 'low', 'high']);
    expect(recommendedLevels('qwen-plus')).toEqual(['disabled', 'enabled']);
    expect(recommendedLevels('my-model')).toBeUndefined();
  });

  it('effective levels are the hand-picked ones, else the recommendation', () => {
    expect(effectiveLevels('hy3', undefined)).toEqual(['none', 'low', 'high']);
    expect(effectiveLevels('hy3', ['high'])).toEqual(['high']);
    expect(effectiveLevels('my-model', undefined)).toEqual([]);
  });

  it('toggling starts from the effective set — the first touch turns the recommendation into a manual choice, lowest first', () => {
    expect(toggleLevel('hy3', undefined, 'max', true)).toEqual(['none', 'low', 'high', 'max']);
    expect(toggleLevel('hy3', undefined, 'none', false)).toEqual(['low', 'high']);
    expect(toggleLevel('my-model', undefined, 'enabled', true)).toEqual(['enabled']);
    expect(toggleLevel('my-model', ['enabled'], 'disabled', true)).toEqual(['disabled', 'enabled']);
    expect(toggleLevel('hy3', ['none', 'high'], 'none', false)).toEqual(['high']);
  });
});

describe('the reasoning map textarea', () => {
  it('placeholder: the recommended map, else the pass-through written out for the current levels', () => {
    expect(JSON.parse(reasoningMapPlaceholder('qwen-plus', undefined))).toEqual({ disabled: { enable_thinking: false }, enabled: { enable_thinking: true } });
    expect(JSON.parse(reasoningMapPlaceholder('my-model', ['none', 'high']))).toEqual({ none: { reasoning_effort: 'none' }, high: { reasoning_effort: 'high' } });
    expect(reasoningMapPlaceholder('my-model', undefined)).toBe('{}');
  });

  it('formatting puts the lowest level first, two-space indented', () => {
    expect(formatReasoningMap({ high: { reasoning_effort: 'high' }, none: { reasoning_effort: 'no_think' } })).toBe(
      '{\n  "none": {\n    "reasoning_effort": "no_think"\n  },\n  "high": {\n    "reasoning_effort": "high"\n  }\n}',
    );
  });

  it('parsing: blank is「沿用」, an object passes, everything else is a problem', () => {
    expect(parseReasoningMapText('  \n')).toEqual({ unset: true });
    expect(parseReasoningMapText('{"low":{"reasoning_effort":"low"}}')).toEqual({ map: { low: { reasoning_effort: 'low' } } });
    expect(parseReasoningMapText('{low: 1}')).toEqual({ problem: '推理参数映射不是合法的 JSON' });
    expect(parseReasoningMapText('[1]')).toEqual({ problem: '推理参数映射必须是一个 JSON 对象，例如 {"low": {"reasoning_effort": "low"}}' });
  });

  it('toggling a level keeps a written map in step — adds the pass-through for a new level, drops a removed one; a blank or broken map is left alone', () => {
    expect(JSON.parse(syncReasoningMapText('{"none":{"thinking":{"type":"disabled"}},"low":{"reasoning_effort":"low"}}', 'high', true))).toEqual({
      none: { thinking: { type: 'disabled' } },
      low: { reasoning_effort: 'low' },
      high: { reasoning_effort: 'high' },
    });
    expect(JSON.parse(syncReasoningMapText('{"none":{"reasoning_effort":"none"}}', 'none', false))).toEqual({});
    expect(syncReasoningMapText('', 'high', true)).toBe('');
    expect(syncReasoningMapText('{oops', 'high', true)).toBe('{oops');
  });
});

describe('reasoningFromForm: the entry\'s `reasoning`', () => {
  it('is absent while nothing is hand-written; either half alone is enough to write it', () => {
    expect(reasoningFromForm('hy3', undefined, '')).toBeUndefined();
    expect(reasoningFromForm('hy3', ['none', 'high'], '')).toEqual({ levels: ['none', 'high'] });
    expect(reasoningFromForm('hy3', undefined, '{"none":{"thinking":{"type":"disabled"}},"low":{"reasoning_effort":"low"},"high":{"reasoning_effort":"high"}}')).toEqual({
      map: { none: { thinking: { type: 'disabled' } }, low: { reasoning_effort: 'low' }, high: { reasoning_effort: 'high' } },
    });
    expect(reasoningFromForm('glm-5.4', [], '')).toEqual({ levels: [] });
  });
});

describe('reasoningFormProblem: what the dialog says, and when', () => {
  const map = (levels: string[], field = 'reasoning_effort'): string => JSON.stringify(Object.fromEntries(levels.map((level) => [level, { [field]: level }])));

  it('accepts an untouched form, a complete hand-written one, and a narrowed set of recommended levels', () => {
    expect(reasoningFormProblem('hy3', undefined, '')).toBeNull();
    expect(reasoningFormProblem('my-model', undefined, '')).toBeNull();
    expect(reasoningFormProblem('my-model', ['none', 'high'], map(['none', 'high']))).toBeNull();
    expect(reasoningFormProblem('hy3', ['none', 'high'], '')).toBeNull();
    expect(reasoningFormProblem('glm-5.4', ['low'], '')).toBeNull();
    expect(reasoningFormProblem('glm-5.4', [], '')).toBeNull();
  });

  it('refuses what cannot be sent, naming the level or the key', () => {
    expect(reasoningFormProblem('my-model', undefined, '')).toBeNull();
    expect(reasoningFormProblem('my-model', undefined, '{}')).toMatch(/没有可选档位/);
    expect(reasoningFormProblem('my-model', ['none', 'high'], map(['none']))).toBe('档位「high」在映射里没有对应项，补一个，或去掉这个档位');
    expect(reasoningFormProblem('my-model', ['none'], map(['none', 'low']))).toMatch(/映射里的「low」不在档位里/);
    expect(reasoningFormProblem('my-model', ['none'], '{"off":{"reasoning_effort":"none"}}')).toBe('映射里的「off」不是档位名，只能是：none / minimal / low / medium / high / xhigh / max / disabled / enabled');
    expect(reasoningFormProblem('my-model', ['none'], '{"none":{"stream":true}}')).toBe('档位「none」不能写 "stream"：这是 Wayang 自己要发的请求结构字段');
    expect(reasoningFormProblem('my-model', ['none'], '{"none":"x"}')).toBe('档位「none」的值必须是 JSON 对象');
    // The recommendation's map does not know a level the entry added.
    expect(reasoningFormProblem('hy3', ['none', 'low', 'high', 'max'], '')).toBe('档位「max」在内置映射里没有对应项：在推理参数映射里补上，或去掉这个档位');
  });
});
