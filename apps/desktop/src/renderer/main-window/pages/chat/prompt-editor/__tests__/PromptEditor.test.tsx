// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { $createTextNode, type LexicalEditor } from 'lexical';
import { $createSkillMentionNode } from '../SkillMentionNode';
import {
  KEY,
  chips,
  contentEditable,
  insert,
  latest,
  mountEditor,
  press,
  resetHarness,
  sendText,
  setDraft,
  type,
} from './editor-harness';

/**
 * 编辑器组件（issue 128 2.8、2.9）：输入、Enter / Shift+Enter / Esc 的去向、忙碌时的行为、
 * 草稿的恢复与清空、退格删引用块。原 sender.test.tsx 里「忙碌时的 Enter 与 Esc」四条迁到这里。
 */

describe('PromptEditor', () => {
  let mounted: ReturnType<typeof mountEditor>;
  const onSubmit = vi.fn();
  const onCancel = vi.fn();

  beforeEach(() => {
    resetHarness();
    onSubmit.mockClear();
    onCancel.mockClear();
  });

  afterEach(() => {
    mounted?.unmount();
  });

  const mount = (props: Partial<Parameters<typeof mountEditor>[0]> = {}): LexicalEditor => {
    mounted = mountEditor({ onSubmit, onCancel, ...props });
    return mounted.editor;
  };

  it('mounts editable with the placeholder; typing publishes the draft and hides the placeholder', () => {
    const editor = mount();
    expect(contentEditable(mounted.container).getAttribute('contenteditable')).toBe('true');
    expect(contentEditable(mounted.container).getAttribute('aria-placeholder')).toBe('输入任务');
    expect(mounted.container.querySelector('.wayang-prompt-editor-placeholder')?.textContent).toBe('输入任务');

    type(editor, '帮我跑一下测试');
    expect(sendText(editor)).toBe('帮我跑一下测试');
    expect(latest.text).toBe('帮我跑一下测试');
    expect(latest.state).toContain('"text"');
    expect(mounted.container.querySelector('.wayang-prompt-editor-placeholder')).toBeNull();
  });

  it('Enter submits the trimmed text; Shift+Enter makes a newline instead', async () => {
    const editor = mount();
    type(editor, '  帮我跑测试  ');
    await press(editor, KEY.enter);
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith('帮我跑测试');

    await press(editor, KEY.shiftEnter);
    type(editor, '第二行');
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(sendText(editor)).toBe('  帮我跑测试  \n第二行');
  });

  it('while busy, Enter is swallowed by default and submits only with submitWhileLoading', async () => {
    const strict = mount({ busy: true, submitWhileLoading: false });
    type(strict, '排队？');
    await press(strict, KEY.enter);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(sendText(strict)).toBe('排队？');

    const queueing = mount({ busy: true, submitWhileLoading: true });
    type(queueing, '排在后面');
    await press(queueing, KEY.enter);
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith('排在后面');
  });

  it('an empty editor never submits, and Enter does not insert a blank line', async () => {
    const editor = mount();
    await press(editor, KEY.enter);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(sendText(editor)).toBe('');
  });

  it('Escape stops the controller only while busy; an idle editor leaves Esc alone', async () => {
    const idle = mount();
    await press(idle, KEY.escape);
    expect(onCancel).not.toHaveBeenCalled();

    const busy = mount({ busy: true });
    await press(busy, KEY.escape);
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('Enter during IME composition does nothing', async () => {
    const editor = mount();
    type(editor, '中文');
    await press(editor, { key: 'Enter', code: 'Enter', isComposing: true });
    expect(onSubmit).not.toHaveBeenCalled();
    expect(sendText(editor)).toBe('中文');
  });

  it('is not editable while disabled', () => {
    mount({ disabled: true });
    expect(contentEditable(mounted.container).getAttribute('contenteditable')).toBe('false');
  });

  it('the draft restores from editor state — a chip comes back as a chip', () => {
    const editor = mount();
    type(editor, '按 ');
    insert(editor, () => [$createSkillMentionNode('release-check', '发布前检查')]);
    expect(sendText(editor)).toBe('按 @skill release-check');
    const saved = latest;
    expect(saved.text).toBe('按 @skill release-check');
    expect(saved.state).toContain('"skill-mention"');

    // 卸载重挂载，带上存下来的草稿。
    mounted.unmount();
    const restored = mount({ initialValue: saved });
    expect(sendText(restored)).toBe('按 @skill release-check');
    expect(chips(mounted.container)).toEqual(['release-check']);
  });

  it('a draft cleared from outside empties the editor, chips included', () => {
    const editor = mount();
    type(editor, '按 ');
    insert(editor, () => [$createSkillMentionNode('release-check')]);
    act(() => setDraft?.({ text: '', state: null }));
    expect(sendText(editor)).toBe('');
    expect(chips(mounted.container)).toEqual([]);
  });

  it('a plain-text draft written from outside shows up in the editor', () => {
    const editor = mount();
    act(() => setDraft?.({ text: '外部写进来的', state: null }));
    expect(sendText(editor)).toBe('外部写进来的');
  });

  it('backspace right after a chip deletes its trailing space and the chip together', async () => {
    const editor = mount();
    insert(editor, () => [$createSkillMentionNode('release-check'), $createTextNode(' ')]);
    expect(sendText(editor)).toBe('@skill release-check ');
    expect(chips(mounted.container)).toEqual(['release-check']);

    await press(editor, KEY.backspace);
    expect(sendText(editor)).toBe('');
    expect(chips(mounted.container)).toEqual([]);
    // 段落还在，光标有地方落：接着输入不会报错。
    type(editor, '继续');
    expect(sendText(editor)).toBe('继续');
  });

  it('backspace after ordinary text leaves a chip further back alone', async () => {
    // 普通字符的删除由 Lexical 的默认行为做，要靠浏览器原生选区量字符边界，happy-dom 里量不了，
    // 所以这里只钉一件事：光标不在「块 + 空格」后面时，我们的处理器不接管、块不丢。
    const editor = mount();
    insert(editor, () => [$createSkillMentionNode('release-check'), $createTextNode(' x')]);
    await press(editor, KEY.backspace);
    expect(chips(mounted.container)).toEqual(['release-check']);
    expect(sendText(editor).startsWith('@skill release-check')).toBe(true);
  });
});
