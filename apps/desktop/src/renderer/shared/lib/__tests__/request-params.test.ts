import { describe, it, expect } from 'vitest';
import type { WayangConfig } from '@wayang-ai/protocol';
import { planModelChange, renameModel, setControllerModel, setReasoningEffort, setWorkerModel } from '../config-draft';
import {
  memoryModelKey,
  readRoleModelMemory,
  recallRoleSettings,
  rememberRoleSettings,
  roleLabel,
  writeRoleModelMemory,
  type KeyValueStorage,
  type RoleModelMemory,
} from '../role-model-memory';
import { parseRequestParamsText, requestParamsOverrides, requestParamsText, roleRequestParams, setRequestParams } from '../request-params';

/**
 * 角色级「额外请求参数」与按型号记忆的纯函数部分：配置怎么读写、文本框里的 JSON 怎么
 * 解析、记忆怎么落盘、角色换型号时设置怎么换。行组件与热更计划各有自己的测试。
 */

const config: WayangConfig = {
  providers: { hub: { type: 'openai-compatible', baseURL: 'https://hub.example/v1', apiKey: 'sk-1' } },
  models: {
    a: { provider: 'hub', name: 'glm-5.4' },
    b: { provider: 'hub', name: 'qwen-plus' },
    // 与 a 同一个型号，只差大小写。
    c: { provider: 'hub', name: 'GLM-5.4' },
  },
  controller: { model: 'a', reasoningEffort: 'high', requestParams: { enable_thinking: false } },
  worker: { model: 'a', maxConcurrency: 1 },
};

describe('requestParams: read / write / text', () => {
  it('reads the section\'s object; an empty object counts as unset', () => {
    expect(roleRequestParams(config, 'controller')).toEqual({ enable_thinking: false });
    expect(roleRequestParams(config, 'puppet')).toBeUndefined();
    expect(roleRequestParams({ ...config, worker: { ...config.worker, requestParams: {} } }, 'puppet')).toBeUndefined();
  });

  it('setRequestParams writes controller / worker independently; {} and undefined delete the key', () => {
    const both = setRequestParams(setRequestParams(config, 'controller', { top_k: 5 }), 'puppet', { thinking: { type: 'disabled' } });
    expect(both.controller.requestParams).toEqual({ top_k: 5 });
    expect(both.worker.requestParams).toEqual({ thinking: { type: 'disabled' } });
    // 同一节里的其他字段不动，入参不改。
    expect(both.controller.reasoningEffort).toBe('high');
    expect(both.worker.maxConcurrency).toBe(1);
    expect(config.controller.requestParams).toEqual({ enable_thinking: false });

    const cleared = setRequestParams(both, 'controller', {});
    expect('requestParams' in cleared.controller).toBe(false);
    expect(cleared.worker.requestParams).toEqual({ thinking: { type: 'disabled' } });
    expect('requestParams' in setRequestParams(cleared, 'puppet', undefined).worker).toBe(false);
  });

  it('parses the textarea: blank clears, an object passes, everything else is a problem for the user', () => {
    expect(parseRequestParamsText('')).toEqual({ params: {} });
    expect(parseRequestParamsText('  \n ')).toEqual({ params: {} });
    expect(parseRequestParamsText('{"enable_thinking": false, "thinking": {"type": "disabled"}}')).toEqual({
      params: { enable_thinking: false, thinking: { type: 'disabled' } },
    });
    expect(parseRequestParamsText('{enable_thinking: false}')).toEqual({ problem: '不是合法的 JSON' });
    for (const bad of ['[1, 2]', '7', '"x"', 'null', 'true']) {
      expect(parseRequestParamsText(bad)).toEqual({ problem: '必须是一个 JSON 对象，例如 {"enable_thinking": false}' });
    }
  });

  it('refuses the request-structure fields Wayang sends itself, naming the key', () => {
    expect(parseRequestParamsText('{"messages": []}')).toEqual({ problem: '不能写 "messages"：这是 Wayang 自己要发的请求结构字段' });
    expect(parseRequestParamsText('{"stream": true}')).toEqual({ problem: '不能写 "stream"：这是 Wayang 自己要发的请求结构字段' });
  });

  it('formats the committed value as two-space-indented JSON; unset is blank', () => {
    expect(requestParamsText(undefined)).toBe('');
    expect(requestParamsText({ enable_thinking: false })).toBe('{\n  "enable_thinking": false\n}');
  });

  it('names the Wayang fields a set of params overrides', () => {
    expect(requestParamsOverrides(undefined)).toEqual([]);
    expect(requestParamsOverrides({ enable_thinking: false })).toEqual([]);
    expect(requestParamsOverrides({ reasoning_effort: 'low', temperature: 0.2, max_completion_tokens: 9 })).toEqual(['思考强度', '温度', '最大输出']);
    expect(requestParamsOverrides({ max_tokens: 9 })).toEqual(['最大输出']);
  });
});

describe('role-model-memory: remember / recall / storage', () => {
  function fakeStorage(initial: Record<string, string> = {}): KeyValueStorage & { data: Record<string, string> } {
    const data = { ...initial };
    return {
      data,
      getItem: (key) => (key in data ? data[key] : null),
      setItem: (key, value) => {
        data[key] = value;
      },
      removeItem: (key) => {
        delete data[key];
      },
    };
  }

  it('keys a model by its ID ignoring case and whitespace; remembers per role; empty settings drop the entry', () => {
    expect(memoryModelKey('  GLM-5.4 ')).toBe('glm-5.4');
    expect(roleLabel('controller')).toBe('Controller');
    expect(roleLabel('puppet')).toBe('Puppet');

    let memory: RoleModelMemory = {};
    memory = rememberRoleSettings(memory, 'controller', 'GLM-5.4', { reasoningEffort: 'high' });
    memory = rememberRoleSettings(memory, 'puppet', 'glm-5.4', { requestParams: { enable_thinking: false } });
    expect(recallRoleSettings(memory, 'controller', 'glm-5.4')).toEqual({ reasoningEffort: 'high' });
    expect(recallRoleSettings(memory, 'controller', 'qwen-plus')).toBeUndefined();
    expect(recallRoleSettings(memory, 'puppet', 'GLM-5.4 ')).toEqual({ requestParams: { enable_thinking: false } });

    const dropped = rememberRoleSettings(memory, 'puppet', 'glm-5.4', {});
    expect(recallRoleSettings(dropped, 'puppet', 'glm-5.4')).toBeUndefined();
    // 不改入参。
    expect(recallRoleSettings(memory, 'puppet', 'glm-5.4')).toBeDefined();
  });

  it('round-trips through a key-value storage and removes the key once empty', () => {
    const storage = fakeStorage();
    let memory = rememberRoleSettings({}, 'controller', 'glm-5.4', { reasoningEffort: 'high', requestParams: { enable_thinking: false } });
    writeRoleModelMemory(memory, storage);
    expect(readRoleModelMemory(storage)).toEqual({ controller: { 'glm-5.4': { reasoningEffort: 'high', requestParams: { enable_thinking: false } } } });

    memory = rememberRoleSettings(memory, 'controller', 'glm-5.4', {});
    writeRoleModelMemory(memory, storage);
    expect(storage.data).toEqual({});
    expect(readRoleModelMemory(storage)).toEqual({});
  });

  it('a missing, corrupt or foreign-shaped stored value never throws — unusable entries are dropped', () => {
    expect(readRoleModelMemory(fakeStorage())).toEqual({});
    expect(readRoleModelMemory(fakeStorage({ 'wayang.roleModelMemory.v1': '{not json' }))).toEqual({});
    const foreign = JSON.stringify({
      controller: { 'glm-5.4': { reasoningEffort: 'constructor' }, 'qwen-plus': { reasoningEffort: 'low' }, 'x': { requestParams: [1] } },
      puppet: 'nope',
      worker: { 'glm-5.4': { reasoningEffort: 'max' } },
    });
    expect(readRoleModelMemory(fakeStorage({ 'wayang.roleModelMemory.v1': foreign }))).toEqual({ controller: { 'qwen-plus': { reasoningEffort: 'low' } } });
  });

  it('works without a storage, and a storage that throws only costs the persistence', () => {
    expect(readRoleModelMemory(undefined)).toEqual({});
    expect(() => writeRoleModelMemory({ controller: { a: { reasoningEffort: 'low' } } }, undefined)).not.toThrow();
    const broken: KeyValueStorage = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('quota');
      },
      removeItem: () => {
        throw new Error('denied');
      },
    };
    expect(readRoleModelMemory(broken)).toEqual({});
    expect(() => writeRoleModelMemory({}, broken)).not.toThrow();
  });
});

describe('planModelChange: switching the model swaps the role\'s settings per model', () => {
  it('A → B with nothing remembered clears both settings, remembers A, and B → A restores', () => {
    const toB = planModelChange(config, setControllerModel(config, 'b'), {});
    expect(toB.config.controller).toEqual({ model: 'b' });
    expect(toB.changedRoles).toEqual(['controller']);
    expect(toB.memory).toEqual({ controller: { 'glm-5.4': { reasoningEffort: 'high', requestParams: { enable_thinking: false } } } });

    const back = planModelChange(toB.config, setControllerModel(toB.config, 'a'), toB.memory);
    expect(back.config.controller).toEqual(config.controller);
    expect(back.memory).toEqual(toB.memory);
    expect(back.changedRoles).toEqual(['controller']);
  });

  it('each model keeps its own: set something on B, go back to A, return to B', () => {
    const toB = planModelChange(config, setControllerModel(config, 'b'), {});
    const onB = setReasoningEffort(setRequestParams(toB.config, 'controller', { enable_thinking: false }), 'controller', 'low');
    const backToA = planModelChange(onB, setControllerModel(onB, 'a'), toB.memory);
    expect(backToA.config.controller).toEqual(config.controller);
    expect(recallRoleSettings(backToA.memory, 'controller', 'qwen-plus')).toEqual({ reasoningEffort: 'low', requestParams: { enable_thinking: false } });

    const toBAgain = planModelChange(backToA.config, setControllerModel(backToA.config, 'b'), backToA.memory);
    expect(toBAgain.config.controller).toEqual({ model: 'b', reasoningEffort: 'low', requestParams: { enable_thinking: false } });
  });

  it('unbinding clears, rebinding restores', () => {
    const unbound = planModelChange(config, setControllerModel(config, undefined), {});
    expect(unbound.config.controller).toEqual({});
    const rebound = planModelChange(unbound.config, setControllerModel(unbound.config, 'a'), unbound.memory);
    expect(rebound.config.controller).toEqual(config.controller);
  });

  it('roles are independent: the worker on the same entry is untouched, and a bare switch writes no memory', () => {
    const plan = planModelChange(config, setWorkerModel(config, 'b'), {});
    expect(plan.config.worker.model).toBe('b');
    expect(plan.config.worker.reasoningEffort).toBeUndefined();
    expect(plan.config.controller).toEqual(config.controller);
    expect(plan.changedRoles).toEqual([]);
    expect(plan.memory).toEqual({});
  });

  it('clearing the settings before leaving a model forgets what was remembered for it', () => {
    const toB = planModelChange(config, setControllerModel(config, 'b'), {});
    // 在 B 上设了 low 再回 A：B 记着 low。
    const onB = setReasoningEffort(toB.config, 'controller', 'low');
    const backToA = planModelChange(onB, setControllerModel(onB, 'a'), toB.memory);
    expect(recallRoleSettings(backToA.memory, 'controller', 'qwen-plus')).toEqual({ reasoningEffort: 'low' });
    // 再去 B（还原成 low），清空后回 A：B 名下的记忆随之删掉。
    const toBAgain = planModelChange(backToA.config, setControllerModel(backToA.config, 'b'), backToA.memory);
    expect(toBAgain.config.controller.reasoningEffort).toBe('low');
    const cleared = setReasoningEffort(toBAgain.config, 'controller', undefined);
    const backAgain = planModelChange(cleared, setControllerModel(cleared, 'a'), toBAgain.memory);
    expect(backAgain.config.controller).toEqual(config.controller);
    expect(recallRoleSettings(backAgain.memory, 'controller', 'qwen-plus')).toBeUndefined();
  });

  it('the same model ID through another entry, or differing only by case, is not a switch', () => {
    const plan = planModelChange(config, setControllerModel(config, 'c'), {});
    expect(plan.config.controller).toEqual({ ...config.controller, model: 'c' });
    expect(plan.changedRoles).toEqual([]);
    expect(plan.memory).toEqual({});
  });

  it('renaming a model entry to a new ID is a switch for every role bound to it', () => {
    const before = setReasoningEffort(config, 'puppet', 'low');
    const renamed = renameModel(before, 'a', 'z');
    renamed.models!.z = { ...renamed.models!.z, name: 'kimi-k3' };
    const plan = planModelChange(before, renamed, {});
    expect(plan.config.controller).toEqual({ model: 'z' });
    expect(plan.config.worker).toEqual({ model: 'z', maxConcurrency: 1 });
    expect(plan.changedRoles).toEqual(['controller', 'puppet']);
    expect(plan.memory).toEqual({
      controller: { 'glm-5.4': { reasoningEffort: 'high', requestParams: { enable_thinking: false } } },
      puppet: { 'glm-5.4': { reasoningEffort: 'low' } },
    });
  });

  it('is pure: the inputs are never mutated', () => {
    const snapshot = JSON.stringify(config);
    const memory = rememberRoleSettings({}, 'controller', 'qwen-plus', { reasoningEffort: 'max' });
    const snapshotMemory = JSON.stringify(memory);
    const next = setControllerModel(config, 'b');
    const snapshotNext = JSON.stringify(next);
    planModelChange(config, next, memory);
    expect(JSON.stringify(config)).toBe(snapshot);
    expect(JSON.stringify(next)).toBe(snapshotNext);
    expect(JSON.stringify(memory)).toBe(snapshotMemory);
  });

  it('restores what the new model remembers, including when the role had nothing', () => {
    const memory = rememberRoleSettings({}, 'puppet', 'qwen-plus', { requestParams: { enable_thinking: false } });
    const plan = planModelChange(config, setWorkerModel(config, 'b'), memory);
    expect(plan.config.worker).toEqual({ model: 'b', maxConcurrency: 1, requestParams: { enable_thinking: false } });
    expect(plan.changedRoles).toEqual(['puppet']);
  });
});
