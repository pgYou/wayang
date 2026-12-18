/**
 * `@skill 名字`——消息文本里一个 skill 引用写成的样子（issue 128）。composer 发送时按它
 * 生成，用户气泡按它切回引用块。写法只在这里定义一次，两边不会漂移。
 *
 * 写全 `@skill`，不只用一个符号：对话里 `$HOME`、`/usr/bin` 这类文本很常见，单个符号会和
 * 它们撞，模型得靠提示词去猜；`@skill` 一眼能懂。气泡也只在名字认识时才画成块。
 */

/** 引用的前缀，含结尾的空格。 */
export const SKILL_TOKEN_PREFIX = '@skill ';

/** 文本里的一个 skill 引用；`start`、`end` 是它在整段文本里的下标。 */
export interface SkillToken {
  name: string;
  start: number;
  end: number;
}

/**
 * `@skill ` 后面到空白或标点为止的名字。名字只收 ASCII 的字母、数字和 `._-`（skill 的目录名
 * 惯例是 kebab-case）：中文句子不打空格，「@skill release-check。检查」里的句号、
 * 「@skill release-check检查」里紧挨着的汉字都不能被并进名字。
 * 前面不能紧挨着英文字母、数字或 `@`（`foo@skill x` 是普通文字）；汉字可以紧挨着，
 * 中文里「先跑@skill release-check」是自然的写法。
 */
const TOKEN_PATTERN = /(?<![A-Za-z0-9_@])@skill ([A-Za-z0-9][A-Za-z0-9._-]*)/g;

/** 一个 skill 在消息文本里的写法。 */
export function formatSkillToken(name: string): string {
  return `${SKILL_TOKEN_PREFIX}${name}`;
}

/** 文本里全部 `@skill 名字` 的位置与名字。 */
export function findSkillTokens(text: string): SkillToken[] {
  const tokens: SkillToken[] = [];
  for (const match of text.matchAll(TOKEN_PATTERN)) {
    if (match.index === undefined) continue;
    tokens.push({ name: match[1], start: match.index, end: match.index + match[0].length });
  }
  return tokens;
}

/** 用户气泡按它显示的一段：普通文字，或一个认识的名字对应的引用块。 */
export type BubblePart = { type: 'text'; text: string } | { type: 'skill'; name: string };

/**
 * 把消息文本切成气泡显示用的段：名字在 `isKnown` 里的引用单独成一段，其余原样保留。
 * 不认识的名字（用户随手写的 `@skill xxx`）留在文字里，不画成块。
 */
export function splitForBubble(text: string, isKnown: (name: string) => boolean): BubblePart[] {
  const parts: BubblePart[] = [];
  let cursor = 0;
  for (const token of findSkillTokens(text)) {
    if (!isKnown(token.name)) continue;
    if (token.start > cursor) parts.push({ type: 'text', text: text.slice(cursor, token.start) });
    parts.push({ type: 'skill', name: token.name });
    cursor = token.end;
  }
  if (cursor < text.length) parts.push({ type: 'text', text: text.slice(cursor) });
  return parts;
}
