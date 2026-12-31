/**
 * 模型表单里「高级配置」的纯函数：推理档位 / 参数映射的表单值与 models 条目的 `reasoning`
 * 怎么互转、怎么校验、勾选档位时映射怎么跟着变。不管持久化。
 *
 * 表单值是稀疏的：`reasoningLevels` 没勾过是 `undefined`（沿用内置推荐），映射文本框留空
 * 也是沿用推荐（没有推荐映射时默认发 `reasoning_effort = 档位`）。所以打开一个条目什么都不改
 * 直接保存，不会把手写的值写进去。
 */

import {
  isReasoningEffort,
  modelReasoningProblem,
  passthroughReasoningEffort,
  reasoningEffortRank,
  reasoningEffortsFor,
  reasoningMapFor,
  type ModelReasoning,
  type ReasoningEffort,
  type ReasoningLevelMap,
} from '@wayang-ai/protocol';
import { requestParamsProblem } from '@wayang-ai/protocol';

/** 内置推荐里这个模型 ID 的档位；没登记是 `undefined`。 */
export function recommendedLevels(modelId: string): readonly ReasoningEffort[] | undefined {
  return reasoningEffortsFor(modelId);
}

/** 表单当前生效的档位：手动勾选的，否则推荐。 */
export function effectiveLevels(modelId: string, picked: readonly ReasoningEffort[] | undefined): ReasoningEffort[] {
  return [...(picked ?? recommendedLevels(modelId) ?? [])];
}

/**
 * 勾 / 取消一个档位。从当前生效的档位出发，所以第一次操作会把推荐值一并带进来，变成手动
 * 设置；新增档位追加到末尾。
 */
export function toggleLevel(
  modelId: string,
  picked: readonly ReasoningEffort[] | undefined,
  level: ReasoningEffort,
  on: boolean,
): ReasoningEffort[] {
  const current = new Set(effectiveLevels(modelId, picked));
  if (on) current.add(level);
  else current.delete(level);
  return [...current];
}

function byRank(levels: ReasoningLevelMap): ReasoningLevelMap {
  return Object.fromEntries(
    (Object.entries(levels) as [ReasoningEffort, unknown][]).sort((a, b) => reasoningEffortRank(a[0]) - reasoningEffortRank(b[0])),
  ) as ReasoningLevelMap;
}

/** 映射的展示写法：两空格缩进，键按档位从低到高。 */
export function formatReasoningMap(map: ReasoningLevelMap): string {
  return JSON.stringify(byRank(map), null, 2);
}

/**
 * 映射文本框的占位符：内置推荐映射；没有推荐映射时，是按当前生效档位生成的透传写法——
 * 让人看得到「留空」会发什么。
 */
export function reasoningMapPlaceholder(modelId: string, picked: readonly ReasoningEffort[] | undefined): string {
  const levels = effectiveLevels(modelId, picked);
  const preset = reasoningMapFor(modelId);
  const shown = Object.fromEntries(levels.map(level => [level, preset?.[level] ?? passthroughReasoningEffort(level)]));
  return formatReasoningMap(shown);
}

export type ParsedReasoningMap = { map: ReasoningLevelMap } | { problem: string } | { unset: true };

/** 解析映射文本框：留空是「沿用」，否则必须是一个 JSON 对象。 */
export function parseReasoningMapText(text: string): ParsedReasoningMap {
  if (text.trim().length === 0) return { unset: true };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { problem: '推理参数映射不是合法的 JSON' };
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { problem: '推理参数映射必须是一个 JSON 对象，例如 {"low": {"reasoning_effort": "low"}}' };
  }
  return { map: parsed as ReasoningLevelMap };
}

/** 勾选档位时让已写的映射跟着变：补上新档位的透传写法 / 去掉取消的那个。留空或写坏了就不动。 */
export function syncReasoningMapText(mapText: string, level: ReasoningEffort, on: boolean, previous?: string): string {
  const parsed = parseReasoningMapText(mapText);
  const old = parseReasoningMapText(previous ?? '');
  const restored = 'map' in old ? old.map[level] : undefined;
  if ('problem' in parsed || ('unset' in parsed && !(on && restored))) return mapText;
  const next = 'map' in parsed ? { ...parsed.map } : {};
  if (on) next[level] = restored ?? passthroughReasoningEffort(level);
  else delete next[level];
  return Object.keys(next).length ? formatReasoningMap(next) : '';
}

/** 表单值 → 条目的 `reasoning`；两项都没手写时是 `undefined`（条目里不出现这个键）。 */
export function reasoningFromForm(modelId: string, picked: readonly ReasoningEffort[] | undefined, mapText: string): ModelReasoning | undefined {
  const parsed = parseReasoningMapText(mapText);
  if (picked === undefined && !('map' in parsed)) return undefined;
  const reasoning: ModelReasoning = {};
  if (picked !== undefined) reasoning.levels = [...picked];
  if ('map' in parsed) reasoning.map = parsed.map;
  return reasoning;
}

/**
 * 表单校验，返回给用户看的一句话（null 表示没问题）。常见的问题在这里用中文说清楚；
 * protocol 的校验在最后兜底，防止两边口径走样。
 */
export function reasoningFormProblem(modelId: string, picked: readonly ReasoningEffort[] | undefined, mapText: string): string | null {
  const parsed = parseReasoningMapText(mapText);
  if ('problem' in parsed) return parsed.problem;
  const levels = effectiveLevels(modelId, picked);
  if ('map' in parsed) {
    if (levels.length === 0) return '没有可选档位：先添加档位，推理参数映射才有意义';
    for (const key of Object.keys(parsed.map)) {
      if (!isReasoningEffort(key)) return `映射里的「${key}」不是档位名，请检查名称`;
      if (!levels.includes(key)) return `映射里的「${key}」不在档位里`;
    }
    for (const level of levels) {
      const value = parsed.map[level];
      if (value === undefined) return `档位「${level}」在映射里没有对应项，补一个，或去掉这个档位`;
      const problem = value === undefined ? null : requestParamsProblem(value, 'value');
      if (problem === null) continue;
      const reserved = /must not override "([^"]+)"/.exec(problem);
      return reserved ? `档位「${level}」不能写 "${reserved[1]}"：这是 Wayang 自己要发的请求结构字段` : `档位「${level}」的值必须是 JSON 对象`;
    }
  } else if (picked !== undefined) {
    // 只改了档位、沿用推荐映射：新增的档位也得被推荐映射覆盖，否则会悄悄发成透传。
    const recommended = reasoningMapFor(modelId);
    if (recommended) {
      for (const level of levels) {
        if (recommended[level] === undefined) return `档位「${level}」在内置映射里没有对应项：在推理参数映射里补上，或去掉这个档位`;
      }
    }
  }
  const fallback = modelReasoningProblem(modelId, reasoningFromForm(modelId, picked, mapText), 'reasoning');
  return fallback === null ? null : `推理设置：${fallback}`;
}
