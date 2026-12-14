import { describe, expect, it } from 'vitest';
import type { WayangConfig } from '@wayang-ai/protocol';
import { setPromptAppend } from '../config-draft';
import { PROMPT_MAX_BYTES, promptBytesProblem } from '@/renderer/main-window/components/settings';

/**
 * `setPromptAppend`（issue 120，提示词注入）：设置页的提示词行只改
 * `prompts.<role>.append`——别的字段不碰，空了就删，整节空了连节一起删。
 * 配置对象不原地修改（config-draft.ts 的约定）。
 */

const base: WayangConfig = { providers: {}, models: {}, controller: {}, worker: { maxConcurrency: 3 } };

const persisted = (config: WayangConfig): unknown => JSON.parse(JSON.stringify(config));

describe('setPromptAppend', () => {
  it('writes the trimmed text as append, creating the prompts section when there was none', () => {
    const next = setPromptAppend(base, 'controller', '  汇报先给结论。  ');
    expect(next.prompts).toEqual({ controller: { append: '汇报先给结论。' } });
    expect(base.prompts).toBeUndefined();
    expect(base).toEqual({ providers: {}, models: {}, controller: {}, worker: { maxConcurrency: 3 } });
  });

  it('leaves the other roles and the other fields of the same role alone', () => {
    const tuned: WayangConfig = {
      ...base,
      prompts: { puppet: { append: 'P' }, controller: { override: 'O', prepend: 'PRE', append: 'old' } },
    };
    const next = setPromptAppend(tuned, 'controller', 'new');
    expect(next.prompts).toEqual({ puppet: { append: 'P' }, controller: { override: 'O', prepend: 'PRE', append: 'new' } });
    // 输入的配置对象没有被改动。
    expect(tuned.prompts?.controller?.append).toBe('old');
  });

  it('blank text removes append; the role goes with it when nothing else is set, and so does an empty section', () => {
    const withAppend = setPromptAppend(base, 'puppet', 'x');
    const cleared = setPromptAppend(withAppend, 'puppet', '   ');
    expect(cleared.prompts).toBeUndefined();
    expect('prompts' in cleared).toBe(false);
    expect(persisted(cleared)).toEqual(persisted(base));
  });

  it('blank text removes only append when the role still has a hand-written override or prepend', () => {
    const tuned: WayangConfig = { ...base, prompts: { controller: { override: 'O', append: 'a' } } };
    expect(setPromptAppend(tuned, 'controller', '').prompts).toEqual({ controller: { override: 'O' } });
  });

  it('the byte check counts UTF-8 bytes: exactly at the limit passes, one byte over does not; blank is fine', () => {
    const cjk = '字'.repeat(PROMPT_MAX_BYTES / 3); // 2730 个汉字，正好 8192 字节
    expect(promptBytesProblem(cjk)).toBeNull();
    // 再加一个汉字（3 字节）：8193 字节，越线一个字节。
    expect(promptBytesProblem(`${cjk}字`)).toBe(`提示词 ${PROMPT_MAX_BYTES + 1} 字节，超过 ${PROMPT_MAX_BYTES} 字节的上限`);
    // 一个 ASCII 字符一个字节：多一个就越线。
    expect(promptBytesProblem('a'.repeat(PROMPT_MAX_BYTES + 1))).toBe(`提示词 ${PROMPT_MAX_BYTES + 1} 字节，超过 ${PROMPT_MAX_BYTES} 字节的上限`);
    expect(promptBytesProblem('   ')).toBeNull();
  });
});
