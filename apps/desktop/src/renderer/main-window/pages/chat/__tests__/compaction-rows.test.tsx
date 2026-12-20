// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import type { ConversationEntry, UserEntry } from '@wayang-ai/protocol';
import { EEntryType, ESignalSubtype, ESystemSubtype, type SignalEntry, type SystemEntry } from '@wayang-ai/protocol/types/conversation';
import { wayangStore } from '@/renderer/shared/lib/store';
import { allByTestId, byTestId, queryByTestId } from '@/renderer/shared/lib/__tests__/anchors';
import { ChatArea } from '@/renderer/main-window/pages/chat/chat-area';

/**
 * 压缩在时间线上的样子：标记自己占一行，摘要挂在它身上（悬停看），不作为用户消息出现，
 * 也不算一轮提问；标记两侧的背景行各成一组。
 */

const page = (entries: ConversationEntry[]): unknown => ({ entries, pending: null, before: null, after: null, found: true });

const base = { parentUuid: null, sessionId: 's-1', timestamp: '2026-01-01T00:00:00.000Z' };
const typed = (n: number): UserEntry => ({ ...base, type: EEntryType.User, uuid: `u-${n}`, message: { role: 'user', content: `user message ${n}` } }) as UserEntry;
const signal = (n: number): SignalEntry =>
  ({ ...base, type: EEntryType.Signal, uuid: `s-${n}`, subtype: ESignalSubtype.WorkerProgress, workerId: 'w1', workerType: 'puppet', emoji: '🧸', taskId: 't1', taskTitle: '清理日志库', content: '' }) as SignalEntry;
const marker: SystemEntry = {
  ...base,
  type: EEntryType.System,
  uuid: 'c-1',
  subtype: ESystemSubtype.Compact,
  content: '[Context compacted] The entries above are the retained recent history. A summary of everything before them follows as the next user message.',
  compactMeta: { summarizedTokenCount: 41358, createdAt: base.timestamp, summaryEntryUuid: 'u-sum' },
};
/** 0.9.9 – 1.0.1 把摘要存成紧跟标记的一条 user 记录。 */
const summary: UserEntry = {
  ...base,
  type: EEntryType.User,
  uuid: 'u-sum',
  actor: { kind: 'system', id: 'compaction' },
  message: { role: 'user', content: '[Conversation Summary]\n# Summary\n\n- did A\n- saw B' },
} as UserEntry;
/** 现在的格式：摘要就是标记的正文，只有一条记录。 */
const ownMarker: SystemEntry = {
  ...marker,
  uuid: 'c-2',
  content: '# Summary\n\n- did A\n- saw B',
  compactMeta: { summarizedTokenCount: 41358, createdAt: base.timestamp },
};

describe('ChatArea: a compaction in the list', () => {
  let root: Root;
  let container: HTMLElement;

  beforeAll(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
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

  beforeEach(() => {
    wayangStore.resetSlices();
  });
  afterEach(() => {
    act(() => {
      wayangStore.applyState({ target: 'controllerAgent', path: 'conversation', data: page([]) });
    });
    vi.useRealTimers();
  });

  const setConversation = (entries: ConversationEntry[]): void => {
    act(() => {
      wayangStore.applyState({ target: 'controllerAgent', path: 'conversation', data: page(entries) });
    });
  };

  it('the summary is neither a message row nor a turn; the marker is a short label', () => {
    setConversation([typed(1), signal(2), marker, summary, signal(5), typed(6)]);

    expect(container.querySelector('[data-turn-uuid="u-sum"]')).toBeNull();
    expect(Array.from(container.querySelectorAll('[data-turn-uuid]')).map((el) => el.getAttribute('data-turn-uuid'))).toEqual(['u-1', 'u-6']);
    expect(container.textContent).not.toContain('[Conversation Summary]');
    expect(container.textContent).not.toContain('did A');
    // The marker's own text is a note for the model; the reader sees a label.
    expect(container.textContent).not.toContain('[Context compacted]');
    expect(byTestId('compact-marker', container).textContent).toBe('上下文已压缩 · 40.4k tokens');
  });

  it('the marker keeps its own row: the background before it and after it form separate groups', () => {
    // 摘要不再单独占行之后，把两侧背景隔开的就是标记这一行。
    setConversation([typed(1), signal(2), signal(3), marker, summary, signal(5), signal(6), typed(7)]);
    const groups = allByTestId('signal-group', container);
    expect(groups).toHaveLength(2);
    const markerRow = byTestId('compact-marker', container).closest('.wayang-system-row');
    expect(markerRow).not.toBeNull();
    expect(markerRow?.closest('[data-testid="signal-group"]')).toBeNull();
    const position = (a: Element, b: Element): number => a.compareDocumentPosition(b);
    expect(position(groups[0], markerRow as Element) & 4).toBe(4);
    expect(position(markerRow as Element, groups[1]) & 4).toBe(4);
  });

  it('without a compaction in the list nothing is labelled as one', () => {
    setConversation([typed(1), signal(2), signal(3), typed(4)]);
    expect(queryByTestId('compact-marker', container)).toBeNull();
    // Nothing splits the two signals: one group, as before.
    expect(allByTestId('signal-group', container)).toHaveLength(1);
  });

  it('the current format — the summary is the marker itself — renders the same label and never a message row', () => {
    setConversation([typed(1), ownMarker, typed(3)]);

    expect(Array.from(container.querySelectorAll('[data-turn-uuid]')).map((el) => el.getAttribute('data-turn-uuid'))).toEqual(['u-1', 'u-3']);
    // The page never shows the summary text as a message.
    expect(container.textContent).not.toContain('did A');
    expect(byTestId('compact-marker', container).textContent).toBe('上下文已压缩 · 40.4k tokens');
  });

  it('hovering the marker in the list opens the summary it carries', () => {
    vi.useFakeTimers();
    setConversation([typed(1), marker, summary, typed(3)]);
    expect(queryByTestId('compact-summary')).toBeNull();
    act(() => {
      byTestId('compact-marker', container).dispatchEvent(new Event('pointerover', { bubbles: true }));
    });
    act(() => {
      vi.advanceTimersByTime(400);
    });
    const panel = byTestId('compact-summary');
    expect(panel.textContent).toContain('上下文已压缩');
    expect(panel.textContent).toContain('did A');
    expect(panel.textContent).not.toContain('[Conversation Summary]');
  });

  it('hovering a marker of the current format opens its own text as the summary', () => {
    vi.useFakeTimers();
    setConversation([typed(1), ownMarker, typed(3)]);
    act(() => {
      byTestId('compact-marker', container).dispatchEvent(new Event('pointerover', { bubbles: true }));
    });
    act(() => {
      vi.advanceTimersByTime(400);
    });
    const panel = byTestId('compact-summary');
    expect(panel.textContent).toContain('did A');
    expect(panel.textContent).toContain('saw B');
  });
});
