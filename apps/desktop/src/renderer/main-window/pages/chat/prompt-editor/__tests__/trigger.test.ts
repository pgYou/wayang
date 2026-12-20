import { describe, expect, it } from 'vitest';
import { filterSkills, findActiveTrigger, stepCategory } from '../trigger';

/** 候选面板的触发规则（issue 128）。 */
describe('findActiveTrigger', () => {
  const skills = [
    { name: 'release-check', description: '发布前检查' },
    { name: 'deploy', description: 'Deploy the release' },
    { name: 'review', description: 'Code review' },
  ];

  it('triggers at the very start, with and without a query', () => {
    expect(findActiveTrigger('/')).toEqual({ query: '', start: 0, end: 1 });
    expect(findActiveTrigger('/rel')).toEqual({ query: 'rel', start: 0, end: 4 });
  });

  it('triggers after whitespace, and reports where the trigger word begins', () => {
    expect(findActiveTrigger('先检查 /DEP')).toEqual({ query: 'DEP', start: 4, end: 8 });
    expect(findActiveTrigger('第一行\n/review x')).toBeNull();
    expect(findActiveTrigger('第一行\n/review')).toEqual({ query: 'review', start: 4, end: 11 });
  });

  it('does not trigger inside a path, a URL, or right after a word', () => {
    expect(findActiveTrigger('src/index.ts')).toBeNull();
    expect(findActiveTrigger('看 http://x.com/a')).toBeNull();
    expect(findActiveTrigger('a/b')).toBeNull();
  });

  it('closes once the query contains a slash or the caret moved out of it', () => {
    expect(findActiveTrigger('/a/b')).toBeNull();
    expect(findActiveTrigger('/review 后面')).toBeNull();
  });

  it('filterSkills: name hits first, then description hits, each group in the given order', () => {
    expect(filterSkills(skills, '').map((s) => s.name)).toEqual(['release-check', 'deploy', 'review']);
    // `re` 命中两个名字、一个描述：名字命中的在前，描述命中的在后。
    expect(filterSkills(skills, 'RE').map((s) => s.name)).toEqual(['release-check', 'review', 'deploy']);
    expect(filterSkills(skills, '发布').map((s) => s.name)).toEqual(['release-check']);
    expect(filterSkills(skills, 'nothing')).toEqual([]);
  });
});

describe('stepCategory', () => {
  it('moves to the neighbour and wraps around at both ends', () => {
    expect(stepCategory(0, 3, 1)).toBe(1);
    expect(stepCategory(2, 3, 1)).toBe(0);
    expect(stepCategory(0, 3, -1)).toBe(2);
    expect(stepCategory(1, 3, -1)).toBe(0);
  });

  it('has nothing to step to with fewer than two categories', () => {
    expect(stepCategory(0, 1, 1)).toBeNull();
    expect(stepCategory(0, 1, -1)).toBeNull();
    expect(stepCategory(0, 0, 1)).toBeNull();
  });
});
