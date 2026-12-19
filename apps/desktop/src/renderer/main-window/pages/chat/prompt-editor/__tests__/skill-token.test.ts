import { describe, expect, it } from 'vitest';
import { formatSkillToken, findSkillTokens, splitForBubble, SKILL_TOKEN_PREFIX } from '../skill-token';

/**
 * `@skill 名字` 的写法（issue 128）：composer 发送和用户气泡解析共用这一份规则。
 */
describe('skill token', () => {
  it('writes a name as "@skill 名字"', () => {
    expect(SKILL_TOKEN_PREFIX).toBe('@skill ');
    expect(formatSkillToken('release-check')).toBe('@skill release-check');
  });

  it('finds every reference with its position', () => {
    const text = '按 @skill release-check 检查，再 @skill daily-report';
    expect(findSkillTokens(text)).toEqual([
      { name: 'release-check', start: 2, end: 22 },
      { name: 'daily-report', start: 28, end: 47 },
    ]);
    expect(text.slice(2, 22)).toBe('@skill release-check');
    expect(text.slice(28, 47)).toBe('@skill daily-report');
  });

  it('stops the name at punctuation — a Chinese sentence has no spaces after the name', () => {
    expect(findSkillTokens('先跑@skill release-check。然后汇报')).toEqual([{ name: 'release-check', start: 2, end: 22 }]);
    expect(findSkillTokens('(@skill release-check)')).toEqual([{ name: 'release-check', start: 1, end: 21 }]);
    // 紧挨着的汉字不算名字的一部分。
    expect(findSkillTokens('@skill release-check检查')).toEqual([{ name: 'release-check', start: 0, end: 20 }]);
  });

  it('does not match a bare @, an email, a decorator, or @skill glued to a word', () => {
    expect(findSkillTokens('联系 a@b.com')).toEqual([]);
    expect(findSkillTokens('@Component 装饰器')).toEqual([]);
    expect(findSkillTokens('看 @skillx 和 foo@skill a')).toEqual([]);
    expect(findSkillTokens('@skill')).toEqual([]);
  });
});

describe('splitForBubble', () => {
  const known = (name: string): boolean => name === 'release-check';

  it('cuts a known name into its own part and keeps the rest as text, in order', () => {
    expect(splitForBubble('按 @skill release-check 检查', known)).toEqual([
      { type: 'text', text: '按 ' },
      { type: 'skill', name: 'release-check' },
      { type: 'text', text: ' 检查' },
    ]);
  });

  it('leaves an unknown name inside the text — it is not drawn as a chip', () => {
    expect(splitForBubble('按 @skill no-such-skill 检查', known)).toEqual([{ type: 'text', text: '按 @skill no-such-skill 检查' }]);
  });

  it('returns nothing for empty text and one text part when there is no reference', () => {
    expect(splitForBubble('', known)).toEqual([]);
    expect(splitForBubble('普通消息', known)).toEqual([{ type: 'text', text: '普通消息' }]);
  });
});
