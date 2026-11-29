// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import type { ControllerSignal, ConversationEntry, UserEntry } from '@wayang-ai/protocol';
import { EEntryType } from '@wayang-ai/protocol/types/conversation';
import { wayangStore } from '@/renderer/shared/lib/store';
import { byTestId, allByTestId, queryByTestId } from '@/renderer/shared/lib/__tests__/anchors';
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

/**
 * 待处理段（对齐 TUI 的 pending block）：controller 还没消费的 signal 排在分界线之下、
 * 整体置灰；「思考中…」是当前这一轮的实时行，留在分界线之上。
 */
describe('ChatArea pending block', () => {
  let root: Root;
  let container: HTMLElement;

  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    (Element.prototype as unknown as { scrollIntoView: () => void }).scrollIntoView = vi.fn();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    setSignals([]);
  });

  const signal = (id: string, type: string, status: string, payload: unknown): ControllerSignal =>
    ({ id, source: type === 'input' ? 'user' : 'worker', type, payload, timestamp: 0, status }) as unknown as ControllerSignal;

  const setSignals = (signals: ControllerSignal[]): void => {
    wayangStore.applyState({ target: 'signalQueue', path: 'signals', data: signals });
  };

  const workerDone = (id: string, status: string): ControllerSignal =>
    signal(id, 'worker_completed', status, { workerId: 'w1', taskId: 't1', taskTitle: '清理日志库', summary: 'done' });

  /** Document order, as a list: a before b ⇔ a.compareDocumentPosition(b) has the FOLLOWING bit. */
  const precedes = (a: Element, b: Element): boolean => (a.compareDocumentPosition(b) & 4) === 4;

  it('unread signals sit below a divider, dimmed, after the conversation and the live indicator', () => {
    act(() => {
      root.render(<ChatArea busy />);
    });
    act(() => {
      setConversation([userEntry(1)]);
      setSignals([workerDone('sig-1', 'unread'), signal('sig-2', 'input', 'unread', { text: '帮我把测试也跑了' })]);
    });

    const divider = byTestId('pending-divider', container);
    expect(divider.textContent).toBe('待处理 · 2');
    const pending = allByTestId('pending-item', container);
    expect(pending.map((el) => el.textContent)).toEqual([expect.stringContaining('清理日志库'), expect.stringContaining('帮我把测试也跑了')]);
    for (const el of pending) expect(el.className).toContain('opacity-60');

    // Conversation row → live indicator → divider → pending rows.
    const live = byTestId('busy-indicator', container);
    // The busy indicator is the Thinking component's dots, with no caption.
    expect(live.querySelector('.wayang-loading-dots')).not.toBeNull();
    expect(live.querySelector('[class*="animate-"]')).not.toBeNull();
    expect(live.textContent).toBe('');
    expect(precedes(container.querySelector('[data-turn-uuid]')!, live)).toBe(true);
    expect(precedes(live, divider)).toBe(true);
    expect(precedes(divider, pending[0])).toBe(true);
    expect(precedes(pending[0], pending[1])).toBe(true);
  });

  it('a single pending item shows the divider without a count', () => {
    act(() => {
      root.render(<ChatArea busy={false} />);
    });
    act(() => {
      setSignals([signal('sig-1', 'input', 'unread', { text: '稍后跑测试' })]);
    });
    expect(byTestId('pending-divider', container).textContent).toBe('待处理');
  });

  it('only unread signals are pending: read ones never enter the block', () => {
    act(() => {
      root.render(<ChatArea busy={false} />);
    });
    act(() => {
      setSignals([workerDone('sig-1', 'read')]);
    });
    expect(queryByTestId('pending-divider', container)).toBeNull();
    expect(allByTestId('pending-item', container)).toHaveLength(0);
  });

  it('once consumed the divider and the dimming are gone', () => {
    act(() => {
      root.render(<ChatArea busy />);
    });
    act(() => {
      setSignals([signal('sig-1', 'input', 'unread', { text: '帮我把测试也跑了' })]);
    });
    expect(byTestId('pending-divider', container)).toBeDefined();
    // The controller picked it up: the signal is read and its message now lives in the conversation.
    act(() => {
      setSignals([signal('sig-1', 'input', 'read', { text: '帮我把测试也跑了' })]);
      setConversation([userEntry(1), { ...userEntry(2), message: { role: 'user', content: '帮我把测试也跑了' } }]);
    });
    expect(queryByTestId('pending-divider', container)).toBeNull();
    expect(allByTestId('pending-item', container)).toHaveLength(0);
    expect(container.textContent).toContain('帮我把测试也跑了');
  });
});
