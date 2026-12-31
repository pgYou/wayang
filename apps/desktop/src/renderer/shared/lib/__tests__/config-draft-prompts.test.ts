import { describe, expect, it } from 'vitest';
import type { WayangConfig } from '@wayang-ai/protocol';
import { agentPrompt, setAgentPrompt } from '../config-draft';
import { PROMPT_MAX_BYTES, promptBytesProblem } from '@/renderer/main-window/components/settings';

/**
 * `setAgentPrompt` / `agentPrompt`（issue 120，提示词注入）：设置页的提示词行只改
 * `controller.prompt` 或 `worker.prompt`（puppet）——同一节里的别的字段不碰，空了就删
 * 这个键。配置对象不原地修改（config-draft.ts 的约定）。
 */

const base: WayangConfig = { providers: {}, models: {}, controller: { model: 'c' }, worker: { model: 'w', maxConcurrency: 3 } };

describe('setAgentPrompt / agentPrompt', () => {
  it('writes the text verbatim into controller.prompt — leading/trailing whitespace and newlines stay (issue #161) — and leaves the rest of the section alone', () => {
    const next = setAgentPrompt(base, 'controller', '  汇报先给结论。  ');
    expect(next.controller).toEqual({ model: 'c', prompt: '  汇报先给结论。  ' });
    expect(agentPrompt(next, 'controller')).toBe('  汇报先给结论。  ');
    // 末尾的空行留得住（core 注入时自己 trim，模型收到的不变）。
    expect(setAgentPrompt(base, 'controller', 'x\n').controller.prompt).toBe('x\n');
    expect(setAgentPrompt(base, 'puppet', 'x\n\n').worker.prompt).toBe('x\n\n');
    // 输入的配置对象没有被改动。
    expect(base.controller).toEqual({ model: 'c' });
  });

  it("the puppet's prompt is worker.prompt; the controller section is not touched", () => {
    const next = setAgentPrompt(base, 'puppet', '改完跑一遍测试。');
    expect(next.worker).toEqual({ model: 'w', maxConcurrency: 3, prompt: '改完跑一遍测试。' });
    expect(agentPrompt(next, 'puppet')).toBe('改完跑一遍测试。');
    expect(next.controller).toEqual(base.controller);
  });

  it('blank text — spaces only or newlines mixed in — removes the key', () => {
    const withPrompt = setAgentPrompt(base, 'puppet', 'x');
    const cleared = setAgentPrompt(withPrompt, 'puppet', '   ');
    expect('prompt' in cleared.worker).toBe(false);
    expect(cleared).toEqual(base);
    // 空白里带换行也算空：等于清空，恢复默认。
    expect(setAgentPrompt(withPrompt, 'puppet', '  \n  ')).toEqual(base);
    const withBoth = setAgentPrompt(withPrompt, 'controller', 'x\n');
    expect(setAgentPrompt(withBoth, 'controller', '\n')).toEqual(withPrompt);
  });

  it('reads an absent prompt as an empty string', () => {
    expect(agentPrompt(base, 'controller')).toBe('');
    expect(agentPrompt(base, 'puppet')).toBe('');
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
