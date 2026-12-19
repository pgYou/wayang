import { describe, it, expect, vi } from 'vitest';
import { createElement as h, type ReactElement } from 'react';
import { render } from 'ink';
import type { StateEvent } from '@wayang-ai/protocol';
import type { Subscribable } from '@wayang-ai/protocol/types/subscribable';
import { EEntryType, type ConversationEntry, type ListPage } from '@wayang-ai/protocol';
import { useConversationStream, CONVERSATION_TAIL_LIMIT } from '../use-conversation-stream';
import type { ConversationStream } from '@wayang-ai/shared/conversation-stream';

const entry = (uuid: string, content = uuid): ConversationEntry => ({
  type: EEntryType.User,
  uuid,
  parentUuid: null,
  sessionId: 's',
  timestamp: '2026-01-01T00:00:00.000Z',
  message: { role: 'user', content },
});

const tail = (count: number): ListPage => ({
  entries: Array.from({ length: count }, (_, i) => entry(`u${i + 1}`)),
  pending: null,
  before: 'before:u1',
  after: null,
  found: true,
});

/** A remote-like source: the opening page and later events arrive asynchronously, as an RPC delivers them. */
function fakeSource(opening: ListPage) {
  const listeners = new Set<(event: StateEvent) => void>();
  const options: unknown[] = [];
  const unsubscribe = vi.fn((callback: (event: StateEvent) => void) => listeners.delete(callback));
  const source: Subscribable = {
    subscribe: vi.fn((_path: string, callback: (event: StateEvent) => void, opts?: { limit?: number }) => {
      options.push(opts);
      listeners.add(callback);
      setTimeout(() => callback({ type: 'set', path: 'conversation', data: opening, prev: undefined }), 0);
      return () => unsubscribe(callback);
    }),
    getSnapshot: <T,>() => undefined as T,
  };
  const emit = (data: unknown): void => {
    for (const listener of listeners) listener({ type: 'append', path: 'conversation', data, prev: undefined });
  };
  return { source, emit, options, unsubscribe };
}

/** Minimal fake stdout for Ink's debug renderer (same shape the other TUI tests use). */
const fakeStdout = () => {
  const stdout = {
    columns: 100,
    rows: 200,
    write: () => true,
    on() { return stdout; },
    off() { return stdout; },
    removeListener() { return stdout; },
  };
  return stdout as unknown as NodeJS.WriteStream;
};

/** Mount the hook once; `current()` reads its latest value. */
function mountHook(source: Subscribable) {
  const box: { stream?: ConversationStream } = {};
  function Probe(): null {
    box.stream = useConversationStream(source);
    return null;
  }
  const app = render(h(Probe) as ReactElement, { stdout: fakeStdout(), debug: true, patchConsole: false });
  return {
    current: () => box.stream as ConversationStream,
    unmount: () => app.unmount(),
  };
}

/** Poll until React has re-rendered the hook with a state that satisfies `check`. */
async function until(check: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if (check()) return;
    await new Promise<void>((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`Timed out waiting for: ${what}`);
}

describe('useConversationStream (TUI)', () => {
  it('asks for a bounded tail and shows only that tail, never the whole history', async () => {
    const remote = fakeSource(tail(CONVERSATION_TAIL_LIMIT));
    const hooked = mountHook(remote.source);
    try {
      await until(() => hooked.current().entries.length === CONVERSATION_TAIL_LIMIT, 'opening tail page');
      expect(remote.options[0]).toEqual({ limit: 200 });
      expect(hooked.current().before).toBe('before:u1');
    } finally {
      hooked.unmount();
    }
  });

  it('applies deltas after the opening page: pending, committed, appended', async () => {
    const remote = fakeSource(tail(2));
    const hooked = mountHook(remote.source);
    try {
      await until(() => hooked.current().entries.length === 2, 'opening tail page');

      remote.emit({ pending: entry('s1', 'hel') });
      await until(() => hooked.current().pending?.uuid === 's1', 'pending row');
      expect((hooked.current().pending as { message: { content: string } }).message.content).toBe('hel');
      expect(hooked.current().entries).toHaveLength(2);

      remote.emit({ committed: entry('s1', 'hello') });
      await until(() => hooked.current().pending === null, 'commit');
      // The row turns into a committed one in place: it never disappears and is not duplicated.
      expect(hooked.current().entries.map((e: ConversationEntry) => e.uuid)).toEqual(['u1', 'u2', 's1']);

      remote.emit({ appended: [entry('u3')] });
      await until(() => hooked.current().entries.length === 4, 'appended entry');
    } finally {
      hooked.unmount();
    }
  });

  it('unsubscribes when the component goes away', async () => {
    const remote = fakeSource(tail(1));
    const hooked = mountHook(remote.source);
    await until(() => hooked.current().entries.length === 1, 'opening tail page');
    hooked.unmount();
    // React runs effect cleanups asynchronously after unmount.
    await until(() => remote.unsubscribe.mock.calls.length === 1, 'unsubscribe');
  });
});
