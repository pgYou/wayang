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
