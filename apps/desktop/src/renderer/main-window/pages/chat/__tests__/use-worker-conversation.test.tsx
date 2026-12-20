// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import type { ConversationEntry, ListPage, UserEntry } from '@wayang-ai/protocol';
import { EEntryType } from '@wayang-ai/protocol/types/conversation';
import { workerConversationTarget } from '@/shared/ipc-contract';
import { wayangStore } from '@/renderer/shared/lib/store';

const { readList, subscribeWorkerConversation, unsubscribeWorkerConversation } = vi.hoisted(() => ({
  readList: vi.fn(),
  subscribeWorkerConversation: vi.fn(),
  unsubscribeWorkerConversation: vi.fn(),
}));

vi.mock('@/renderer/shared/lib/wayang-api', () => ({
  wayang: { readList, subscribeWorkerConversation, unsubscribeWorkerConversation },
}));

import { useWorkerConversation, type WorkerConversationState } from '../use-conversation-stream';

/**
 * 一个 worker 的对话（侧边页的数据源，issue 124）：worker 结束时 server 推一次收尾的尾部快照，
 * 订阅随之结束——但对话还在，长任务里收尾页之前的记录照样要能往上翻。这里钉的就是这一条。
 */

const user = (uuid: string): UserEntry => ({
  type: EEntryType.User,
  uuid,
  parentUuid: null,
  sessionId: 's-1',
  timestamp: '2026-01-01T00:00:00.000Z',
  message: { role: 'user', content: `message ${uuid}` },
});

const page = (entries: ConversationEntry[], extra: Partial<ListPage> = {}): ListPage => ({
  entries,
  pending: null,
  before: null,
  after: null,
  found: true,
  ...extra,
});

const tail = page([user('u3'), user('u4')], { before: 'cursor-u3' });

describe('useWorkerConversation (worker side page)', () => {
  let root: Root;
  let container: HTMLElement;
  let latest: WorkerConversationState | null = null;

  const push = (data: unknown): void => {
    act(() => {
      wayangStore.applyState({ target: workerConversationTarget('w-1'), path: 'conversation', data });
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
    subscribeWorkerConversation.mockReset();
    unsubscribeWorkerConversation.mockReset();
    unsubscribeWorkerConversation.mockResolvedValue(undefined);
    subscribeWorkerConversation.mockResolvedValue({ page: tail, found: true });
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

  function Probe({ onValue }: { onValue: (value: WorkerConversationState) => void }) {
    onValue(useWorkerConversation('w-1'));
    return null;
  }

  it('after the closing page the earlier entries can still be loaded: the conversation outlives the worker', async () => {
    // The opening tail page lands; the worker then ends and the server sends the closing page.
    await act(async () => {
      await Promise.resolve();
    });
    push({ ...tail, closed: true });

    expect(latest?.stream.closed).toBe(true);
    // The closing page is a tail page: entry 1 is not loaded, so there is more to fetch.
    expect(latest?.hasEarlier).toBe(true);

    readList.mockResolvedValue(page([user('u1'), user('u2')], { before: null, after: 'cursor-u3' }));
    await act(async () => {
      latest?.loadEarlier();
    });

    expect(readList).toHaveBeenCalledTimes(1);
    expect(readList).toHaveBeenCalledWith({ list: { worker: 'w-1' }, before: 'cursor-u3', limit: 200 });
    expect(latest?.stream.entries.map((e) => e.uuid)).toEqual(['u1', 'u2', 'u3', 'u4']);
    expect(latest?.hasEarlier).toBe(false);
  });

  it('a closing page that already reaches entry 1 offers nothing to load', async () => {
    await act(async () => {
      await Promise.resolve();
    });
    push(page([user('u1')], { closed: true, before: null }));

    expect(latest?.stream.closed).toBe(true);
    expect(latest?.hasEarlier).toBe(false);
    latest?.loadEarlier();
    expect(readList).not.toHaveBeenCalled();
  });
});
