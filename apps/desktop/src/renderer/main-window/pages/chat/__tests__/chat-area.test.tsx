// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import type { ConversationEntry, UserEntry } from '@wayang-ai/protocol';
import { EEntryType } from '@wayang-ai/protocol/types/conversation';
import { wayangStore } from '@/renderer/shared/lib/store';
import { ChatArea } from '@/renderer/main-window/pages/chat/chat-area';

/**
 * TurnNav 的跳转落点由锚点自己声明：提问行（data-turn-uuid）带 scroll-margin-top，
 * `scrollIntoView({ block: 'start' })` 才不会把行贴到 header 底下（header 下沿
 * 还有 24px 的渐隐遮罩）。happy-dom 没有布局，这里钉住的是锚点上的留白声明
 * （Tailwind `scroll-mt-12` = 48px）。
 */

const userEntry = (n: number): UserEntry => ({
  type: EEntryType.User,
  uuid: `u-${n}`,
  parentUuid: null,
  sessionId: 's-1',
  timestamp: '2026-01-01T00:00:00.000Z',
  message: { role: 'user', content: `user message ${n}` },
});

const setConversation = (entries: ConversationEntry[]): void => {
  wayangStore.applyState({ target: 'controllerAgent', path: 'conversation', data: entries });
};

describe('ChatArea turn anchors', () => {
  let root: Root;
  let container: HTMLElement;

  beforeAll(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    // happy-dom has no layout: stub the auto-scroll entry point.
    (Element.prototype as unknown as { scrollIntoView: () => void }).scrollIntoView = vi.fn();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root.render(<ChatArea busy={false} />);
    });
  });

  afterAll(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it('every user turn anchor declares the 48px jump margin', () => {
    act(() => {
      setConversation([userEntry(1), userEntry(2)]);
    });
    const anchors = [...container.querySelectorAll<HTMLElement>('[data-turn-uuid]')];
    expect(anchors.map((anchor) => anchor.dataset.turnUuid)).toEqual(['u-1', 'u-2']);
    for (const anchor of anchors) {
      expect(anchor.classList.contains('scroll-mt-12')).toBe(true);
    }
  });
});
