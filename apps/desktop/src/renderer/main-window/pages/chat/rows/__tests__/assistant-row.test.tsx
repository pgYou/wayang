// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { EEntryType } from '@wayang-ai/protocol/types/conversation';
import { entryToDisplayItem, type DisplayItem } from '@/renderer/shared/lib/display';
import { byTestId, queryByTestId } from '@/renderer/shared/lib/__tests__/anchors';
import { AssistantRow } from '@/renderer/main-window/pages/chat/rows/assistant-row';

/**
 * 被中断的 assistant 步骤（用户在流式输出中途点「停止」）：已经输出到界面上的都留在记录里
 * 并标「已被中断」——正文和思考一视同仁。只有思考、还没来得及写正文的一步，不能因为它
 * 没有正文就整条消失。
 */
describe('AssistantRow — interrupted steps', () => {
  let root: Root;
  let container: HTMLElement;

  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  const interrupted = (message: { content: string; reasoning?: string }): DisplayItem =>
    entryToDisplayItem({
      type: EEntryType.Assistant,
      uuid: 'a-interrupted',
      parentUuid: null,
      sessionId: 's-1',
      timestamp: '2026-01-01T00:00:00.000Z',
      message: { role: 'assistant', ...message },
      interrupted: true,
    })!;

  it('a step cut off while it was still thinking: the thinking block, collapsed, and the badge', () => {
    act(() => {
      root.render(<AssistantRow item={interrupted({ content: '', reasoning: '先权衡一下几种做法' })} />);
    });
    const thinking = container.querySelector<HTMLElement>('.wayang-thinking')!;
    expect(thinking).not.toBeNull();
    // Done (interrupted) thinking starts folded, like any finished step.
    expect(thinking.querySelector('.wayang-thinking-header')?.getAttribute('aria-expanded')).toBe('false');
    expect(thinking.textContent).toContain('先权衡一下几种做法');
    expect(byTestId('interrupted-badge', container).textContent).toBe('已被中断');
    // No text was produced, so there is no prose body.
    expect(container.querySelector('.x-markdown-tiny')).toBeNull();
  });

  it('a step cut off mid-text: the text it managed, its thinking, and the badge', () => {
    act(() => {
      root.render(<AssistantRow item={interrupted({ content: '皮影戏发源于', reasoning: '从汉代说起' })} />);
    });
    expect(container.querySelector('.x-markdown-tiny')?.textContent).toContain('皮影戏发源于');
    expect(container.querySelector('.wayang-thinking')?.textContent).toContain('从汉代说起');
    expect(byTestId('interrupted-badge', container).textContent).toBe('已被中断');
  });

  it('a finished step carries no interrupted badge', () => {
    const item = interrupted({ content: '完整回答' });
    act(() => {
      root.render(<AssistantRow item={{ ...item, interrupted: undefined }} />);
    });
    expect(queryByTestId('interrupted-badge', container)).toBeNull();
  });
});

/**
 * 工具行行头与时间线其他行头共用 line-parts 的 LINE_BUTTON_CLASS：hover 只把字色转成前景色、
 * 不铺底色；行内文字不自带灰色（继承行色，hover 才跟着变）；失败的行整行红，hover 仍是红。
 */
describe('AssistantRow — tool line header', () => {
  let root: Root;
  let container: HTMLElement;

  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  const item = (sections: DisplayItem['sections']): DisplayItem => ({ id: 'a-tools', timestamp: 0, read: true, role: 'assistant', content: '', sections });
  const toolHead = (): HTMLElement => container.querySelector<HTMLElement>('.wayang-toolcall-item > button')!;

  it('hover turns the text to the foreground colour with no background; the preview and chevron inherit the line colour', () => {
    act(() => {
      root.render(
        <AssistantRow
          item={item([
            { kind: 'tool_call', id: 't1', toolName: 'list_tasks', text: '{"status":"running"}' },
            { kind: 'tool_result', id: 't1', text: '[]' },
          ])}
        />,
      );
    });
    const head = toolHead();
    expect(head.className).toContain('h-6');
    expect(head.className).toContain('text-muted-foreground');
    expect(head.className).toContain('hover:text-foreground');
    expect(head.className).not.toContain('hover:bg-muted');
    // The padding / negative-margin geometry stays: the click target keeps its capsule without moving the alignment.
    expect(head.className).toContain('-mx-2');
    expect(head.className).toContain('px-2');
    const [name, preview] = head.querySelectorAll('span');
    expect(name.textContent).toBe('list_tasks');
    expect(name.className).toContain('text-foreground');
    // The argument preview used to pin its own grey; now it follows the line so the hover reaches it.
    expect(preview.textContent).toBe('{"status":"running"}');
    expect(preview.className).not.toContain('text-muted-foreground');
    const chevron = head.lastElementChild!;
    expect(chevron.getAttribute('class')).toContain('lucide-chevron-right');
    expect(chevron.getAttribute('class')).not.toContain('text-muted-foreground');
  });

  it('a failed call is red as a whole and stays red on hover', () => {
    act(() => {
      root.render(
        <AssistantRow
          item={item([
            { kind: 'tool_call', id: 't1', toolName: 'run_shell', text: '{"command":"ls"}' },
            { kind: 'tool_result', id: 't1', text: 'boom', isError: true },
          ])}
        />,
      );
    });
    const head = toolHead();
    expect(head.className).toContain('text-destructive');
    expect(head.className).toContain('hover:text-destructive');
    // tailwind-merge: the error colour replaces the line's grey, its hover replaces the hover foreground.
    expect(head.className).not.toContain('text-muted-foreground');
    expect(head.className).not.toContain('hover:text-foreground');
  });
});
