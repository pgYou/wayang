/**
 * 按型号记忆：每个角色（Controller / Puppet）在某个型号上用过的思考强度与额外请求参数。
 * 角色换绑模型时这些设置不带到新型号（它们是给原型号用的），换成新型号记住的那一份、
 * 没有就清空；离开的型号记住这个角色当时的设置，切回来还原（见 config-draft 的
 * `planModelChange`）。
 *
 * 它只是设置页的一份前端缓存：配置里始终只有当前型号的那一份，发送只看配置。
 * 存在 renderer 的 localStorage 里，重启后还在；读不出来或写不进去时退回内存，
 * 行为等同只在本次运行内有效。
 */

import { isReasoningEffort } from '@wayang-ai/protocol';
import type { ReasoningEffort, RequestParams } from '@wayang-ai/protocol';
import type { PromptAgent } from './config-draft';

/** 一个角色在一个型号上的两项设置；都没设时不会有条目。 */
export interface RememberedRoleSettings {
  reasoningEffort?: ReasoningEffort;
  requestParams?: RequestParams;
}

/** 角色 → 型号 ID（小写）→ 这个角色上次在该型号上的设置。 */
export type RoleModelMemory = Partial<Record<PromptAgent, Record<string, RememberedRoleSettings>>>;

const STORAGE_KEY = 'wayang.roleModelMemory.v1';
const ROLES: readonly PromptAgent[] = ['controller', 'puppet'];

/** 这段代码用到的 storage 面；测试传一个普通对象即可。 */
export type KeyValueStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** 型号 ID 的记忆键：忽略首尾空白与大小写。 */
export function memoryModelKey(modelId: string): string {
  return modelId.trim().toLowerCase();
}

/** 角色的展示名。 */
export function roleLabel(role: PromptAgent): string {
  return role === 'controller' ? 'Controller' : 'Puppet';
}

/** 取一个角色在某个型号上记住的设置；没记过是 `undefined`。 */
export function recallRoleSettings(memory: RoleModelMemory, role: PromptAgent, modelId: string): RememberedRoleSettings | undefined {
  return memory[role]?.[memoryModelKey(modelId)];
}

/**
 * 把一个角色在某个型号上的设置记下来；两项都空就不留条目（这个角色名下空了连角色
 * 键也不留）。返回新的记忆对象，不改入参。
 */
export function rememberRoleSettings(
  memory: RoleModelMemory,
  role: PromptAgent,
  modelId: string,
  settings: RememberedRoleSettings,
): RoleModelMemory {
  const key = memoryModelKey(modelId);
  const forRole = { ...(memory[role] ?? {}) };
  if (settings.reasoningEffort === undefined && settings.requestParams === undefined) delete forRole[key];
  else forRole[key] = settings;
  const next = { ...memory };
  if (Object.keys(forRole).length === 0) delete next[role];
  else next[role] = forRole;
  return next;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 只认得出形状的条目：角色名、型号、档位枚举、对象形状，认不出的条目丢掉。 */
function sanitizeMemory(value: unknown): RoleModelMemory {
  const memory: RoleModelMemory = {};
  if (!isPlainObject(value)) return memory;
  for (const role of ROLES) {
    const entries = value[role];
    if (!isPlainObject(entries)) continue;
    const kept: Record<string, RememberedRoleSettings> = {};
    for (const [modelId, settings] of Object.entries(entries)) {
      if (!isPlainObject(settings)) continue;
      const effort = isReasoningEffort(settings.reasoningEffort) ? settings.reasoningEffort : undefined;
      const params = isPlainObject(settings.requestParams) ? (settings.requestParams as RequestParams) : undefined;
      if (effort !== undefined || params !== undefined) kept[modelId] = { reasoningEffort: effort, requestParams: params };
    }
    if (Object.keys(kept).length > 0) memory[role] = kept;
  }
  return memory;
}

function browserStorage(): KeyValueStorage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

/** 从 storage 读出记忆；没有、坏了、读不了都按空处理。 */
export function readRoleModelMemory(storage: KeyValueStorage | undefined): RoleModelMemory {
  if (storage === undefined) return {};
  let raw: string | null;
  try {
    raw = storage.getItem(STORAGE_KEY);
  } catch {
    return {};
  }
  if (raw === null) return {};
  try {
    return sanitizeMemory(JSON.parse(raw));
  } catch {
    return {};
  }
}

/** 把记忆写回 storage；空了就删键。写不进去不抛错——内存里的那一份照常生效。 */
export function writeRoleModelMemory(memory: RoleModelMemory, storage: KeyValueStorage | undefined): void {
  if (storage === undefined) return;
  try {
    if (ROLES.every((role) => Object.keys(memory[role] ?? {}).length === 0)) storage.removeItem(STORAGE_KEY);
    else storage.setItem(STORAGE_KEY, JSON.stringify(memory));
  } catch {
    // 配额满、隐私模式之类：只是重启后忘了，不影响本次运行。
  }
}

let loaded: RoleModelMemory | undefined;

/** 当前的记忆。首次调用时从 localStorage 读，之后读写都走内存。 */
export function roleModelMemory(): RoleModelMemory {
  loaded ??= readRoleModelMemory(browserStorage());
  return loaded;
}

/** 记忆有更新：换掉内存里的那一份并落盘。 */
export function saveRoleModelMemory(memory: RoleModelMemory): void {
  loaded = memory;
  writeRoleModelMemory(memory, browserStorage());
}
