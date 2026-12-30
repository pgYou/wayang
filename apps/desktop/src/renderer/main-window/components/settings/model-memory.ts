import { isReasoningEffort } from '@wayang-ai/protocol';
import type { ModelFormValues } from './model-form';

type Profile = Pick<ModelFormValues, 'reasoningLevels' | 'reasoningMap'>;
const storageKey = (key: string) => 'wayang.modelProfiles.v1:' + key;

function profiles(key: string): Map<string, Profile> {
  try {
    const entries = JSON.parse(localStorage.getItem(storageKey(key)) ?? '[]');
    return new Map(entries);
  } catch {
    return new Map();
  }
}

export function profile(value: ModelFormValues): Profile {
  return { reasoningLevels: value.reasoningLevels, reasoningMap: value.reasoningMap };
}

export function rememberedProfile(key: string, name: string): Profile | undefined {
  const saved = profiles(key).get(name);
  if (!saved || (saved.reasoningMap !== undefined && typeof saved.reasoningMap !== 'string')) return;
  if (saved.reasoningLevels !== undefined && (!Array.isArray(saved.reasoningLevels)
    || !saved.reasoningLevels.every(isReasoningEffort))) return;
  return saved;
}

// 只在配置保存成功后移动历史记录。当前型号始终以配置文件为准。
export function saveProfiles(before: ModelFormValues, after?: ModelFormValues) {
  try {
    const history = profiles(before.key);
    if (after) {
      if (before.name !== after.name.trim()) history.set(before.name, profile(before));
      history.delete(after.name.trim());
      localStorage.setItem(storageKey(after.key.trim()), JSON.stringify([...history]));
    }
    if (!after || before.key !== after.key.trim()) localStorage.removeItem(storageKey(before.key));
  } catch {
    // 本地存储不可用时，仍可在弹窗内切回原稿。
  }
}
