/**
 * 候选面板的触发（issue 128）：光标所在处是不是一个「触发符 + 过滤词」。
 * 纯函数，面板插件和测试都用它。
 */

/** 触发符。 */
export const TRIGGER = '/';

/** 光标所在的那个触发词；`start`、`end` 是它在所在文本节点里的下标。 */
export interface ActiveTrigger {
  query: string;
  start: number;
  end: number;
}

/**
 * 触发符要在文本的开头或空白之后，过滤词到光标为止，里面不能有空白和 `/`：
 * `src/index.ts`、`http://x` 里的斜杠不触发。
 */
const ACTIVE_TRIGGER_PATTERN = /(^|\s)\/([^\s/]*)$/;

/** 光标前的文本如果以「触发符 + 过滤词」结尾，返回它；否则返回 null。 */
export function findActiveTrigger(textBeforeCaret: string): ActiveTrigger | null {
  const match = ACTIVE_TRIGGER_PATTERN.exec(textBeforeCaret);
  if (!match) return null;
  const query = match[2];
  return { query, start: textBeforeCaret.length - query.length - TRIGGER.length, end: textBeforeCaret.length };
}

/**
 * 面板的类目：一组同类候选，在面板顶部各占一个 tab。现在只有 skill 一类；以后还有要靠
 * `/` 引出来的别的东西，各成一类加进来，← → 在类目间切，↑ ↓ 在当前类目内切。
 */
export interface TriggerCategory<Item> {
  id: string;
  label: string;
  items: readonly Item[];
}

/**
 * 相邻类目的下标，到头绕回。不足两个类目时没有可切的，返回 null：← → 不接管，交还给编辑器。
 */
export function stepCategory(index: number, count: number, delta: -1 | 1): number | null {
  if (count < 2) return null;
  return (index + delta + count) % count;
}

/**
 * 面板的候选：按名字、描述做不区分大小写的子串匹配。名字命中的排在前面，两组各自保持
 * 传入的顺序；没有过滤词时全列。
 */
export function filterSkills<T extends { name: string; description: string }>(
  skills: readonly T[],
  query: string,
): T[] {
  const needle = query.trim().toLowerCase();
  const hits = skills.map((skill) => ({
    skill,
    byName: skill.name.toLowerCase().includes(needle),
    byDescription: skill.description.toLowerCase().includes(needle),
  }));
  const matched = hits.filter((hit) => needle.length === 0 || hit.byName || hit.byDescription);
  return [...matched.filter((hit) => hit.byName), ...matched.filter((hit) => !hit.byName)].map(
    (hit) => hit.skill,
  );
}
