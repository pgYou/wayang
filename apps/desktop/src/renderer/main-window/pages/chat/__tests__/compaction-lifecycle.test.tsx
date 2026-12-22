// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import type { ConversationEntry, SystemEntry, UserEntry } from '@wayang-ai/protocol';
import { EEntryType, ESystemSubtype } from '@wayang-ai/protocol/types/conversation';
import { wayangStore } from '@/renderer/shared/lib/store';
import { byTestId, queryByTestId } from '@/renderer/shared/lib/__tests__/anchors';
import { ChatArea } from '@/renderer/main-window/pages/chat/chat-area';

/**
 * 压缩生命周期行（ephemeral 层）：等待压缩 → 压缩中（走表）→ 标记行落位即退场；
 * 排队中被 abort 则行自然消失。衔接时序按 core 的实际顺序锁定：标记先落位，compacting
 * 之后才翻 false，排队标记最后清（compaction-queue-mid-turn §8）。
 */

const page = (entries: ConversationEntry[]): unknown => ({ entries, pending: null, before: null, after: null, found: true });

const base = { parentUuid: null, sessionId: 's-1', timestamp: '2026-01-01T00:00:00.000Z' };
const typed = (n: number): UserEntry => ({ ...base, type: EEntryType.User, uuid: `u-${n}`, message: { role: 'user', content: `user message ${n}` } }) as UserEntry;
const marker: SystemEntry = {
  ...base,
  type: EEntryType.System,
  uuid: 'c-1',
  subtype: ESystemSubtype.Compact,
  content: '# Summary\n\n- did A',
  compactMeta: { summarizedTokenCount: 41358, createdAt: base.timestamp },
};

describe('ChatArea: the compaction lifecycle row', () => {
  let root: Root;
  let container: HTMLElement;

  beforeAll(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    (Element.prototype as unknown as { scrollIntoView: () => void }).scrollIntoView = vi.fn();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root.render(<ChatArea busy={false} compacting={false} />);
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
    act(() => {
      wayangStore.applyState({ target: 'controllerAgent', path: 'conversation', data: page([typed(1), typed(2)]) });
    });
  });
  afterEach(() => {
    act(() => {
      wayangStore.applyState({ target: 'controllerAgent', path: 'dynamicState.compacting', data: false });
      wayangStore.applyState({ target: 'controllerAgent', path: 'dynamicState.compactionQueued', data: false });
      wayangStore.applyState({ target: 'controllerAgent', path: 'conversation', data: page([]) });
    });
    vi.useRealTimers();
  });

  const setSlice = (path: 'dynamicState.compacting' | 'dynamicState.compactionQueued', data: boolean): void => {
    act(() => {
      wayangStore.applyState({ target: 'controllerAgent', path, data });
    });
  };
  const setConversation = (entries: ConversationEntry[]): void => {
    act(() => {
      wayangStore.applyState({ target: 'controllerAgent', path: 'conversation', data: page(entries) });
    });
  };
  const row = (): HTMLElement | null => queryByTestId('compaction-lifecycle', container);

  it('queued: the row says the compaction waits for the turn, with no clock', () => {
    expect(row()).toBeNull();
    setSlice('dynamicState.compactionQueued', true);
    expect(row()?.dataset.phase).toBe('queued');
    expect(row()?.textContent).toBe('等待压缩 · 本轮结束后执行');
    expect(queryByTestId('compaction-elapsed', container)).toBeNull();
    // Nothing persisted: the list itself did not grow.
    expect(container.querySelectorAll('[data-turn-uuid]')).toHaveLength(2);
  });

  it('compacting: the same row turns into 压缩中… with a live clock', () => {
    vi.useFakeTimers();
    setSlice('dynamicState.compactionQueued', true);
    const before = row();
    setSlice('dynamicState.compacting', true);
    // Same DOM node: the row changes in place, it is not remounted.
    expect(row()).toBe(before);
    expect(row()?.dataset.phase).toBe('compacting');
    expect(row()?.textContent).toContain('压缩中…');
    expect(byTestId('compaction-elapsed', container).textContent).toBe('· 0 秒');
    act(() => {
      vi.advanceTimersByTime(1500);
    });
    expect(byTestId('compaction-elapsed', container).textContent).toBe('· 1 秒');
    act(() => {
      vi.advanceTimersByTime(60000);
    });
    expect(byTestId('compaction-elapsed', container).textContent).toBe('· 1 分 1 秒');
  });

  it('compacting: the busy dots step aside — the row is the one indicator', () => {
    setSlice('dynamicState.compacting', true);
    expect(row()).not.toBeNull();
    expect(queryByTestId('busy-indicator', container)).toBeNull();
  });

  it('done: the marker lands while compacting is still true — the row leaves in the same commit, no overlap', () => {
    setSlice('dynamicState.compactionQueued', true);
    setSlice('dynamicState.compacting', true);
    expect(row()).not.toBeNull();
    // core: appendEntries(marker) inside compactContext, compacting=false only in the finally after it.
    setConversation([typed(1), typed(2), marker]);
    expect(byTestId('compact-marker', container).textContent).toBe('已压缩上下文 · 40.4k tokens');
    expect(row()).toBeNull();
    // Then compacting flips false while the queue flag is still up (settleQueuedCompaction runs after):
    // the row must not come back as 等待压缩 for that beat.
    setSlice('dynamicState.compacting', false);
    expect(row()).toBeNull();
    expect(byTestId('compact-marker', container)).not.toBeNull();
    setSlice('dynamicState.compactionQueued', false);
    expect(row()).toBeNull();
  });

  it('done (automatic compaction, nothing queued): marker lands → row leaves; compacting false afterwards changes nothing', () => {
    setSlice('dynamicState.compacting', true);
    expect(row()?.dataset.phase).toBe('compacting');
    setConversation([typed(1), typed(2), marker]);
    expect(row()).toBeNull();
    setSlice('dynamicState.compacting', false);
    expect(row()).toBeNull();
    expect(byTestId('compact-marker', container)).not.toBeNull();
  });

  it('done, reversed order: if compacting flipped false before the marker arrived the row still leaves first', () => {
    setSlice('dynamicState.compacting', true);
    setSlice('dynamicState.compacting', false);
    expect(row()).toBeNull();
    expect(queryByTestId('compact-marker', container)).toBeNull();
    setConversation([typed(1), typed(2), marker]);
    expect(row()).toBeNull();
    expect(byTestId('compact-marker', container)).not.toBeNull();
  });

  it('a marker already at the tail before the compaction is not a landing: the row stays until this compaction writes its own', () => {
    setConversation([typed(1), marker]);
    setSlice('dynamicState.compacting', true);
    expect(row()?.dataset.phase).toBe('compacting');
    const next: SystemEntry = { ...marker, uuid: 'c-2' };
    setConversation([typed(1), marker, next]);
    expect(row()).toBeNull();
  });

  it('skipped / failed: no marker, compacting flips false, the row just leaves', () => {
    setSlice('dynamicState.compacting', true);
    expect(row()).not.toBeNull();
    setSlice('dynamicState.compacting', false);
    expect(row()).toBeNull();
  });

  it('aborted while queued (session switch / restart): the slices drop, the row goes with them', () => {
    setSlice('dynamicState.compactionQueued', true);
    expect(row()).not.toBeNull();
    act(() => {
      wayangStore.resetSlices();
    });
    expect(row()).toBeNull();
    // And a fresh queue afterwards shows the row again.
    act(() => {
      wayangStore.applyState({ target: 'controllerAgent', path: 'conversation', data: page([typed(1)]) });
    });
    setSlice('dynamicState.compactionQueued', true);
    expect(row()?.dataset.phase).toBe('queued');
  });
});
