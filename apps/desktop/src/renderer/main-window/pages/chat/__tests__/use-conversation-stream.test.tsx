// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import type { AssistantEntry, ConversationEntry, ListPage, UserEntry } from '@wayang-ai/protocol';
import { EEntryType } from '@wayang-ai/protocol/types/conversation';
import { SLICE } from '@/shared/ipc-contract';
import type { ConversationStream } from '@wayang-ai/shared/conversation-stream';
import { wayangStore } from '@/renderer/shared/lib/store';

const { readList } = vi.hoisted(() => ({ readList: vi.fn() }));

vi.mock('@/renderer/shared/lib/wayang-api', () => ({
  wayang: { readList },
}));

import { useConversationStream } from '../use-conversation-stream';

/**
 * controller 的对话在页面侧的状态（issue 124）：尾部一页先到，之后是增量；往上翻按游标取上一页。
 * 三条应用规则本身在 @wayang-ai/shared/conversation-stream 里测，这里测接线和「往上翻」。
 */

const user = (uuid: string): UserEntry => ({
  type: EEntryType.User,
  uuid,
  parentUuid: null,
  sessionId: 's-1',
  timestamp: '2026-01-01T00:00:00.000Z',
  message: { role: 'user', content: `message ${uuid}` },
});

const live = (uuid: string, content: string): AssistantEntry => ({
  type: EEntryType.Assistant,
  uuid,
  parentUuid: null,
  sessionId: 's-1',
  timestamp: '2026-01-01T00:00:01.000Z',
  message: { role: 'assistant', content },
});

const page = (entries: ConversationEntry[], extra: Partial<ListPage> = {}): ListPage => ({
  entries,
  pending: null,
  before: null,
  after: null,
  found: true,
  ...extra,
});

describe('useConversationStream (controller page)', () => {
  let root: Root;
  let container: HTMLElement;
  let latest: ReturnType<typeof useConversationStream> | null = null;

  const push = (data: unknown): void => {
    act(() => {
      wayangStore.applyState({ target: 'controllerAgent', path: 'conversation', data });
    });
  };

  beforeAll(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterAll(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  beforeEach(() => {
    wayangStore.resetSlices();
    readList.mockReset();
    act(() => {
      root.render(
        <Probe
          onValue={(value) => {
            latest = value;
          }}
        />,
      );
    });
  });

  function Probe({ onValue }: { onValue: (value: ReturnType<typeof useConversationStream>) => void }) {
    onValue(useConversationStream());
    return null;
  }

  const current = (): ConversationStream => latest?.stream ?? { entries: [], pending: null, before: null, closed: false };

  it('starts empty and shows the tail page once it arrives; nothing earlier until the page says so', () => {
    expect(current().entries).toEqual([]);
    expect(latest?.hasEarlier).toBe(false);

    push(page([user('u1'), user('u2')], { before: 'cursor-u1' }));

    expect(current().entries.map((e) => e.uuid)).toEqual(['u1', 'u2']);
    expect(latest?.hasEarlier).toBe(true);
    // No read was made just to show the opening tail.
    expect(readList).not.toHaveBeenCalled();
  });

  it('applies deltas: pending shows the row, committed turns it over in place, appended lands at the end', () => {
    push(page([user('u1')]));
    push({ pending: live('s1', 'hel') });
    expect(current().pending).toEqual(live('s1', 'hel'));
    expect(current().entries).toHaveLength(1);

    push({ committed: live('s1', 'hello') });
    expect(current().pending).toBeNull();
    expect(current().entries.map((e) => e.uuid)).toEqual(['u1', 's1']);

    push({ appended: [user('u2')] });
    expect(current().entries.map((e) => e.uuid)).toEqual(['u1', 's1', 'u2']);
  });

  it('loading earlier reads the page before the cursor and puts it in front, oldest first', async () => {
    push(page([user('u3'), user('u4')], { before: 'cursor-u3' }));
    readList.mockResolvedValue(page([user('u1'), user('u2')], { before: null, after: 'cursor-u3' }));

    await act(async () => {
      latest?.loadEarlier();
    });

    expect(readList).toHaveBeenCalledTimes(1);
    expect(readList).toHaveBeenCalledWith({ list: 'controller', before: 'cursor-u3', limit: 200 });
    expect(current().entries.map((e) => e.uuid)).toEqual(['u1', 'u2', 'u3', 'u4']);
    // The cursor moved back with the page: entry 1 is loaded, nothing earlier is left.
    expect(latest?.hasEarlier).toBe(false);
    expect(latest?.loadingEarlier).toBe(false);
  });

  it('does not read when there is nothing earlier, and only one page is in flight at a time', async () => {
    push(page([user('u1')]));
    latest?.loadEarlier();
    expect(readList).not.toHaveBeenCalled();

    push(page([user('u1'), user('u2')], { before: 'cursor-u1' }));
    let release: (page: ListPage) => void = () => undefined;
    readList.mockImplementation(() => new Promise<ListPage>((resolve) => { release = resolve; }));
    act(() => {
      latest?.loadEarlier();
      latest?.loadEarlier();
    });
    expect(readList).toHaveBeenCalledTimes(1);
    expect(latest?.loadingEarlier).toBe(true);

    await act(async () => {
      release(page([user('u0')]));
    });
    expect(current().entries.map((e) => e.uuid)).toEqual(['u0', 'u1', 'u2']);
    expect(latest?.loadingEarlier).toBe(false);
  });

  it('a stale cursor (session switched under the page) is dropped: nothing is prepended', async () => {
    push(page([user('u1')], { before: 'cursor-old' }));
    readList.mockRejectedValue(new Error('RPC -32002: Cursor does not match'));

    await act(async () => {
      latest?.loadEarlier();
    });

    expect(current().entries.map((e) => e.uuid)).toEqual(['u1']);
  });

  it('a lazy new session resets the list; the next tail page starts it over', () => {
    push(page([user('u1'), user('u2')], { before: 'cursor-u1' }));
    expect(current().entries).toHaveLength(2);

    // 懒新会话：主进程把切片清掉，界面立刻呈现空态。
    act(() => {
      wayangStore.resetSlices();
    });
    expect(current().entries).toEqual([]);
    expect(latest?.hasEarlier).toBe(false);

    push(page([user('n1')]));
    expect(current().entries.map((e) => e.uuid)).toEqual(['n1']);
  });
});
