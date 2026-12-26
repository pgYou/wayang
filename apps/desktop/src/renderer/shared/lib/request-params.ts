/**
 * 内置 agent 的「额外请求参数」（`controller.requestParams` / `worker.requestParams`）：
 * 一段 JSON 对象，core 原样并入发给厂商的请求体。它是没登记进思考强度型号表的
 * 模型的兜底（自己写 `enable_thinking`、`reasoning_effort` 之类），和思考强度一样挂在
 * role 上。这里只管「配置里怎么读写」与「文本框里的 JSON 怎么解析」，不管持久化。
 */

import { REQUEST_PARAMS_RESERVED_KEYS, requestParamsProblem } from '@wayang-ai/protocol';
import type { RequestParams, WayangConfig } from '@wayang-ai/protocol';
import type { PromptAgent } from './config-draft';

/** 某个 role 的额外请求参数；空对象按未设置算。 */
export function roleRequestParams(config: WayangConfig, role: PromptAgent): RequestParams | undefined {
  const params = role === 'puppet' ? config.worker.requestParams : config.controller.requestParams;
  return params !== undefined && Object.keys(params).length > 0 ? params : undefined;
}

/**
 * 写某个 role 的额外请求参数。空对象等于清空（删键）；否则原样写入。只动这一个键，
 * 同一节里的其他字段原样保留；配置对象不原地修改。
 */
export function setRequestParams(config: WayangConfig, role: PromptAgent, params: RequestParams | undefined): WayangConfig {
  const value = params !== undefined && Object.keys(params).length > 0 ? params : undefined;
  if (role === 'puppet') {
    const worker = { ...config.worker };
    if (value === undefined) delete worker.requestParams;
    else worker.requestParams = value;
    return { ...config, worker };
  }
  const controller = { ...config.controller };
  if (value === undefined) delete controller.requestParams;
  else controller.requestParams = value;
  return { ...config, controller };
}

/** 文本框里的已提交值：对象格式化成两空格缩进的 JSON，没设置是空串。 */
export function requestParamsText(params: RequestParams | undefined): string {
  return params === undefined ? '' : JSON.stringify(params, null, 2);
}

/**
 * 解析文本框：空白等于清空（空对象）；否则必须是一个 JSON 对象。返回对象，或者一句
 * 给用户看的问题（不是合法 JSON、不是对象、想覆盖 Wayang 自己要发的请求结构字段）。
 */
export function parseRequestParamsText(text: string): { params: RequestParams } | { problem: string } {
  if (text.trim().length === 0) return { params: {} };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { problem: '不是合法的 JSON' };
  }
  const problem = requestParamsProblem(parsed, 'requestParams');
  if (problem === null) return { params: parsed as RequestParams };
  const reserved = REQUEST_PARAMS_RESERVED_KEYS.find((key) => problem.includes(`"${key}"`));
  return {
    problem: reserved !== undefined ? `不能写 "${reserved}"：这是 Wayang 自己要发的请求结构字段` : '必须是一个 JSON 对象，例如 {"enable_thinking": false}',
  };
}

/**
 * 这份额外请求参数会盖掉的 Wayang 自己的字段（同名时以额外请求参数为准）。
 * 返回中文名，给表单显示「将覆盖：…」。
 */
export function requestParamsOverrides(params: RequestParams | undefined): string[] {
  if (params === undefined) return [];
  const has = (key: string): boolean => Object.hasOwn(params, key);
  const out: string[] = [];
  if (has('reasoning_effort')) out.push('思考强度');
  if (has('temperature')) out.push('温度');
  if (has('max_tokens') || has('max_completion_tokens')) out.push('最大输出');
  return out;
}
