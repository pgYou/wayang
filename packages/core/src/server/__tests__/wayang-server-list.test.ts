import { describe, it, expect, beforeAll, afterAll, vi, beforeEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import type { WayangConfig } from '@wayang-ai/protocol';
import { EEntryType, type AssistantEntry, type ConversationEntry, type ListChange, type ListPage, type UserEntry } from '@wayang-ai/protocol';
import { encodeCursor } from '@/infra/persistence/append-only-list';
import { LifecycleHooks } from '@/services/lifecycle-hooks';
import { ControllerAgentState } from '@/services/agents/controller-state';
import { WorkerState } from '@/services/agents/worker-state';
import { createMockCtx } from '@/__tests__/helpers';
import { MemoryPersistenceManager } from '@/__tests__/helpers/memory-persistence';
import type { StateEvent } from '@/infra/state/base-state';

/**
 * Handler-layer tests for conversations as lists over RPC (issue #124):
 * `list_read` / `list_locate`, subscribing to a conversation (a tail page
 * first, deltas after), the `worker` target, and what happens when the engine
 * drops a worker. The Supervisor is stubbed around two real agent states, so
 * the responses depend only on the handler + state semantics.
 */

const controllerState = new ControllerAgentState(createMockCtx({ persistence: new MemoryPersistenceManager() } as never));
const workerCtx = createMockCtx({ persistence: new MemoryPersistenceManager() } as never);
const workerState = new WorkerState(workerCtx, workerCtx.persistence.addWorker('w-1'));
const hooks = new LifecycleHooks();
const workerUnsubscribed = vi.fn();

type Event = { subscriptionId: string; target: string; path: string; data: unknown };

/** What the server needs of a live worker instance: its state's subscription surface. */
function liveWorker() {
  return {
    subscribe: (path: string, cb: (event: StateEvent) => void, options?: { limit?: number }) => {
      const off = workerState.on(path, cb, options);
      return () => {
        workerUnsubscribed();
        off();
      };
    },
    getSnapshot: (path: string) => workerState.get(path),
  };
}

const supervisorStub = {
  controllerAgent: {
    subscribe: (path: string, cb: (event: StateEvent) => void, options?: { limit?: number }) => controllerState.on(path, cb, options),
    getSnapshot: (path: string) => controllerState.get(path),
    conversationList: controllerState.conversation,
    pendingEntry: () => controllerState.pendingEntry(),
  },
  signalQueue: { subscribe: () => () => {}, getSnapshot: () => [] },
  engine: {
    subscribe: () => () => {},
    getSnapshot: () => [],
    list: () => [] as unknown[],
    resolveWorkerConversation: vi.fn(),
    getWorkerState: vi.fn(),
    getWorkerAgentState: vi.fn(),
  },
  ctx: { hooks, sessionId: 'sess-list', sessionDir: '/tmp/sess-list', workspaceDir: '/tmp/ws' },
  restore: vi.fn(async () => {}),
  start: vi.fn(async () => {}),
  shutdown: vi.fn(async () => {}),
};

vi.mock('@/services/supervisor', () => ({
  Supervisor: class MockSupervisor {
    constructor() {
      Object.assign(this, supervisorStub);
    }
  },
}));

import { runWayangServer } from '../wayang-server';
import { RpcClient } from '@wayang-ai/protocol/rpc/rpc-client';
import { createStreamTransport } from '@wayang-ai/protocol/rpc/transport';
import { METHOD, NOTIFY, RPC_ERROR } from '@wayang-ai/protocol/rpc/protocol';

const config: WayangConfig = {
  providers: { fake: { baseURL: 'http://localhost:9/v1', apiKey: 'test-key' } },
  models: { fake: { provider: 'fake', name: 'fake-model' } },
  controller: { model: 'fake' },
  worker: { model: 'fake', maxConcurrency: 1 },
};

// --- Fixtures ---

const ts = (n: number) => new Date(1_700_000_000_000 + n).toISOString();
let seq = 0;

/** A user entry with a unique uuid (the states are shared across tests). */
const user = (content: string): UserEntry => {
  seq += 1;
  return {
    type: EEntryType.User,
    uuid: `u-${seq}`,
    parentUuid: null,
    sessionId: 'sess-list',
    timestamp: ts(seq),
    message: { role: 'user', content },
  };
};

const streaming = (): AssistantEntry => ({
  type: EEntryType.Assistant,
  uuid: `s-${++seq}`,
  parentUuid: null,
  sessionId: 'sess-list',
  timestamp: ts(seq),
  message: { role: 'assistant', content: '', reasoning: '' },
});

const uuids = (page: ListPage): string[] => page.entries.map((e) => e.uuid);

// --- Boot ---

let tempRoot: string;
let exitSpy: ReturnType<typeof vi.spyOn>;

beforeAll(() => {
  tempRoot = mkdtempSync(join(tmpdir(), 'wayang-list-rpc-'));
  exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
});
afterAll(() => {
  exitSpy.mockRestore();
  rmSync(tempRoot, { recursive: true, force: true });
});

interface Session {
  client: RpcClient;
  events: Event[];
  dispose: () => Promise<void>;
}

async function boot(): Promise<Session> {
  const serverIn = new PassThrough();
  const serverOut = new PassThrough();
  const client = new RpcClient(createStreamTransport(serverOut, serverIn));
  client.on('ready', p => { if (p.stage === 'configLoaded') void client.request('activate_session', { mode: 'new' }); });
  const events: Event[] = [];
  client.on(NOTIFY.STATE_EVENT, (params) => events.push(params as never));
  const ready = new Promise<void>((resolve) => client.on('ready', (p) => p.stage === 'sessionStarted' && resolve()));
  void runWayangServer(
    { config, dataDir: tempRoot, workspaceDir: tempRoot, session: { mode: 'new' }, logLevel: 'silent' },
    { stdin: serverIn, stdout: serverOut },
  );
  await Promise.race([ready, new Promise<never>((_, reject) => setTimeout(() => reject(new Error('server not ready')), 5_000))]);
  return {
    client,
    events,
    dispose: async () => {
      await client.request(METHOD.SHUTDOWN).catch(() => { /* best effort */ });
      await new Promise((r) => setTimeout(r, 20));
      client.close();
    },
  };
}

const INVALID_PARAMS = { error: { code: RPC_ERROR.INVALID_PARAMS } };

/** The worker exists and is live: its list resolves and it can be subscribed to. */
function liveWorkerIsTracked(): void {
  supervisorStub.engine.resolveWorkerConversation.mockImplementation(() => workerState.conversation);
  supervisorStub.engine.getWorkerState.mockImplementation(() => liveWorker());
  supervisorStub.engine.getWorkerAgentState.mockImplementation(() => workerState);
}

/** The engine dropped the worker: no live instance; the conversation list stays. */
function workerIsGone(): void {
  supervisorStub.engine.getWorkerState.mockReturnValue(null);
  supervisorStub.engine.getWorkerAgentState.mockReturnValue(null);
}

beforeEach(() => {
  supervisorStub.engine.resolveWorkerConversation.mockReset();
  supervisorStub.engine.getWorkerState.mockReset();
  supervisorStub.engine.getWorkerAgentState.mockReset();
  workerUnsubscribed.mockClear();
});

// --- Tests ---

describe('list_read (controller)', () => {
  it('rejects a malformed request with INVALID_PARAMS', async () => {
    const { client, dispose } = await boot();
    try {
      await expect(client.request(METHOD.LIST_READ, {})).rejects.toMatchObject(INVALID_PARAMS);
      await expect(client.request(METHOD.LIST_READ, { list: 'nope' })).rejects.toMatchObject(INVALID_PARAMS);
      await expect(client.request(METHOD.LIST_READ, { list: { worker: '' } })).rejects.toMatchObject(INVALID_PARAMS);
      await expect(client.request(METHOD.LIST_READ, { list: 'controller', limit: 0 })).rejects.toMatchObject(INVALID_PARAMS);
      await expect(client.request(METHOD.LIST_READ, { list: 'controller', limit: 1001 })).rejects.toMatchObject(INVALID_PARAMS);
      await expect(client.request(METHOD.LIST_READ, { list: 'controller', before: 7 })).rejects.toMatchObject(INVALID_PARAMS);
      // `before` and `from` are alternatives, not a pair.
      const cursor = controllerState.conversation.cursorAt(1) ?? encodeCursor(1, 'x');
      await expect(client.request(METHOD.LIST_READ, { list: 'controller', before: cursor, from: cursor })).rejects.toMatchObject(INVALID_PARAMS);
    } finally {
      await dispose();
    }
  });

  it('rejects a malformed cursor and a cursor from another list: the client re-reads the tail', async () => {
    const { client, dispose } = await boot();
    try {
      await expect(client.request(METHOD.LIST_READ, { list: 'controller', before: 'not-a-cursor' })).rejects.toMatchObject(INVALID_PARAMS);
      // A cursor minted by the previous session's list: same shape, an id this list does not have there.
      const first = controllerState.conversation.first();
      if (first !== null) {
        const foreign = encodeCursor(1, 'previous-session-entry');
        await expect(client.request(METHOD.LIST_READ, { list: 'controller', before: foreign })).rejects.toMatchObject(INVALID_PARAMS);
      }
      await expect(client.request(METHOD.LIST_READ, { list: 'controller', before: encodeCursor(999_999_999, 'x') })).rejects.toMatchObject(
        INVALID_PARAMS,
      );
    } finally {
      await dispose();
    }
  });

  it('reads the tail, then pages backwards and forwards with the cursors the pages hand out', async () => {
    const a = user('a');
    const b = user('b');
    const c = user('c');
    controllerState.appendEntries([a, b, c]);
    const { client, dispose } = await boot();
    try {
      const tail = await client.request<ListPage>(METHOD.LIST_READ, { list: 'controller', limit: 2 });
      expect(tail.entries.slice(-2).map((e) => e.uuid)).toEqual([b.uuid, c.uuid]);
      expect(tail.after).toBeNull(); // the page reaches the end
      expect(tail.pending).toBeNull();
      expect(tail.found).toBe(true);

      const earlier = await client.request<ListPage>(METHOD.LIST_READ, { list: 'controller', before: tail.before, limit: 2 });
      expect(earlier.entries.map((e) => e.uuid)).toContain(a.uuid);
      expect(earlier.entries.map((e) => e.uuid)).not.toContain(b.uuid);
      // Reading forward from the tail page's start gives back the same tail.
      const forward = await client.request<ListPage>(METHOD.LIST_READ, { list: 'controller', from: tail.before, limit: 2 });
      expect(forward.entries.map((e) => e.uuid)).toEqual([b.uuid, c.uuid]);
    } finally {
      await dispose();
    }
  });

  it('narrows a page by type without moving the page window', async () => {
    const step: ConversationEntry = { ...streaming(), message: { role: 'assistant', content: 'reply' } };
    controllerState.appendEntry(step);
    const { client, dispose } = await boot();
    try {
      const page = await client.request<ListPage>(METHOD.LIST_READ, { list: 'controller', type: 'assistant', limit: 2 });
      expect(page.entries.every((e) => e.type === 'assistant')).toBe(true);
      expect(uuids(page)).toEqual([step.uuid]);
      // The window was decided before the filter: it is a 2-entry window, so
      // there are entries before it (unless the whole list fits in 2).
      expect(page.after).toBeNull();
    } finally {
      await dispose();
    }
  });

  it('reports found=false — not an error — for a worker that never wrote anything', async () => {
    supervisorStub.engine.resolveWorkerConversation.mockReturnValue(undefined);
    const { client, dispose } = await boot();
    try {
      await expect(client.request(METHOD.LIST_READ, { list: { worker: 'w-never' } })).resolves.toEqual({
        entries: [],
        pending: null,
        before: null,
        after: null,
        found: false,
      });
      await expect(client.request(METHOD.LIST_LOCATE, { list: { worker: 'w-never' }, id: 'x' })).resolves.toEqual({
        cursor: null,
        found: false,
      });
    } finally {
      await dispose();
    }
  });
});

describe('list_locate (controller)', () => {
  it('gives the cursor of an entry by id, and of a turn by its first entry', async () => {
    controllerState.beginTurn({ turnId: 'turn-locate' });
    const turnEntry = user('in the turn');
    controllerState.appendEntry(turnEntry);
    controllerState.beginTurn({ turnId: 'turn-after' });
    controllerState.appendEntry(user('after the turn'));

    const { client, dispose } = await boot();
    try {
      const byId = await client.request<{ cursor: string | null; found: boolean }>(METHOD.LIST_LOCATE, { list: 'controller', id: turnEntry.uuid });
      expect(byId.found).toBe(true);
      // Reading forward from that cursor starts exactly at the entry.
      const page = await client.request<ListPage>(METHOD.LIST_READ, { list: 'controller', from: byId.cursor!, limit: 1 });
      expect(uuids(page)).toEqual([turnEntry.uuid]);

      const byTurn = await client.request<{ cursor: string | null; found: boolean }>(METHOD.LIST_LOCATE, {
        list: 'controller',
        turnId: 'turn-locate',
      });
      expect(byTurn).toEqual(byId);

      const missing = await client.request<{ cursor: string | null; found: boolean }>(METHOD.LIST_LOCATE, {
        list: 'controller',
        id: 'no-such-entry',
      });
      expect(missing).toEqual({ cursor: null, found: true });
      await expect(client.request(METHOD.LIST_LOCATE, { list: 'controller' })).rejects.toMatchObject(INVALID_PARAMS);
    } finally {
      await dispose();
    }
  });
});

describe('subscribing to the controller conversation', () => {
  it('the opening tail page is the subscribe response; only deltas are pushed afterwards', async () => {
    const first = user('sub-1');
    controllerState.appendEntry(first);
    const { client, events, dispose } = await boot();
    try {
      const subscribed = await client.request<{ subscriptionId: string; data: ListPage }>(METHOD.SUBSCRIBE, {
        target: 'controllerAgent',
        path: 'conversation',
        limit: 1,
      });
      expect(uuids(subscribed.data)).toEqual([first.uuid]);
      expect(subscribed.data.pending).toBeNull();
      expect(events).toHaveLength(0); // the opening page is the response, not an event

      const appended = user('sub-2');
      controllerState.appendEntry(appended);
      const step = controllerState.beginStep(streaming());
      step.patch((draft) => {
        draft.message.content = 'hel';
      });
      step.commit();
      expect(events.map((e) => e.data)).toEqual([
        { appended: [expect.objectContaining({ uuid: appended.uuid })] },
        { pending: expect.objectContaining({ uuid: step.uuid, message: expect.objectContaining({ content: 'hel' }) }) },
        { committed: expect.objectContaining({ uuid: step.uuid }) },
      ]);
      expect(events.every((e) => !Array.isArray(e.data))).toBe(true);
    } finally {
      await dispose();
    }
  });

  it('a step that never showed as pending lands as a plain append — one event', async () => {
    const { client, events, dispose } = await boot();
    try {
      await client.request(METHOD.SUBSCRIBE, { target: 'controllerAgent', path: 'conversation' });
      events.length = 0;
      const step = controllerState.beginStep(streaming());
      step.commit();
      expect(events).toHaveLength(1);
      expect(events[0].data).toEqual({ appended: [expect.objectContaining({ uuid: step.uuid })] });
    } finally {
      await dispose();
    }
  });

  it('snapshot fields are unchanged: the whole value on subscribe and on every change', async () => {
    const { client, events, dispose } = await boot();
    try {
      const subscribed = await client.request<{ subscriptionId: string; data: unknown }>(METHOD.SUBSCRIBE, {
        target: 'controllerAgent',
        path: 'dynamicState.busy',
      });
      expect(subscribed.data).toBe(false);
      events.length = 0;
      controllerState.set('dynamicState.busy', true);
      controllerState.set('dynamicState.busy', false);
      expect(events.map((e) => e.data)).toEqual([true, false]);
      // get_snapshot on a list path answers the tail page; on anything else the value.
      const snapshot = await client.request<{ data: ListPage }>(METHOD.GET_SNAPSHOT, { target: 'controllerAgent', path: 'conversation' });
      expect(Array.isArray(snapshot.data.entries)).toBe(true);
      const busy = await client.request<{ data: unknown }>(METHOD.GET_SNAPSHOT, { target: 'controllerAgent', path: 'dynamicState.busy' });
      expect(busy.data).toBe(false);
    } finally {
      await dispose();
    }
  });
});

describe('a worker conversation over RPC', () => {
  it('subscribes to a live worker by id: the opening page is the response, then deltas', async () => {
    liveWorkerIsTracked();
    const first = user('wk-1');
    workerState.appendEntry(first);
    const { client, events, dispose } = await boot();
    try {
      const subscribed = await client.request<{ subscriptionId: string; data: ListPage }>(METHOD.SUBSCRIBE, {
        target: 'worker',
        workerId: 'w-1',
        path: 'conversation',
      });
      expect(uuids(subscribed.data)).toEqual([first.uuid]);
      expect(events).toHaveLength(0);

      const next = user('wk-2');
      workerState.appendEntry(next);
      expect(events.map((e) => e.data)).toEqual([{ appended: [expect.objectContaining({ uuid: next.uuid })] }]);
      const change = events[0].data as ListChange;
      expect(change.appended?.[0]?.uuid).toBe(next.uuid);
    } finally {
      await dispose();
    }
  });

  it('an unknown worker target is INVALID_PARAMS, and nothing is subscribed', async () => {
    workerIsGone();
    const { client, events, dispose } = await boot();
    try {
      await expect(
        client.request(METHOD.SUBSCRIBE, { target: 'worker', workerId: 'w-nope', path: 'conversation' }),
      ).rejects.toMatchObject(INVALID_PARAMS);
      expect(events).toHaveLength(0);
    } finally {
      await dispose();
    }
  });

  it('get_snapshot of a worker conversation reads that worker’s list, not the controller’s', async () => {
    liveWorkerIsTracked();
    const own = user('wk-1');
    workerState.appendEntry(own);
    const { client, dispose } = await boot();
    try {
      const snapshot = await client.request<{ data: ListPage }>(METHOD.GET_SNAPSHOT, {
        target: 'worker',
        workerId: 'w-1',
        path: 'conversation',
      });
      // Both lists are shared with the tests above and a page is only a window into them; what matters
      // is that each page holds its own list's entries (the controller's are "u-*", the worker's "wk-*").
      const workerUuids = uuids(snapshot.data);
      expect(workerUuids).toContain(own.uuid);
      expect(workerUuids).not.toContain('u-1');
      const controller = await client.request<{ data: ListPage }>(METHOD.GET_SNAPSHOT, { target: 'controllerAgent', path: 'conversation' });
      expect(uuids(controller.data)).toContain('u-1');
      expect(uuids(controller.data)).not.toContain(own.uuid);
    } finally {
      await dispose();
    }
  });

  it('get_snapshot of an unknown worker’s conversation is INVALID_PARAMS', async () => {
    workerIsGone();
    const { client, dispose } = await boot();
    try {
      await expect(
        client.request(METHOD.GET_SNAPSHOT, { target: 'worker', workerId: 'w-nope', path: 'conversation' }),
      ).rejects.toMatchObject(INVALID_PARAMS);
    } finally {
      await dispose();
    }
  });

  it('reads the same records before and after the worker is gone', async () => {
    liveWorkerIsTracked();
    const entry = user('wk-old');
    workerState.appendEntry(entry);
    const { client, dispose } = await boot();
    try {
      const before = await client.request<ListPage>(METHOD.LIST_READ, { list: { worker: 'w-1' } });
      hooks.emit('worker:removed', { workerId: 'w-1' });
      workerIsGone();
      const after = await client.request<ListPage>(METHOD.LIST_READ, { list: { worker: 'w-1' } });
      expect(after.entries).toEqual(before.entries);
      expect(after.found).toBe(true);
      expect(uuids(after)).toContain(entry.uuid);
    } finally {
      await dispose();
    }
  });

  it('when the worker is removed: one closing tail page is pushed, then the subscription ends', async () => {
    liveWorkerIsTracked();
    const c1 = user('wk-c1');
    workerState.appendEntry(c1);
    const { client, events, dispose } = await boot();
    try {
      const subscribed = await client.request<{ subscriptionId: string; data: ListPage }>(METHOD.SUBSCRIBE, {
        target: 'worker',
        workerId: 'w-1',
        path: 'conversation',
      });
      const id = subscribed.subscriptionId;

      // Its last entries arrive as deltas while it lives.
      const c2 = user('wk-c2');
      workerState.appendEntry(c2);
      expect(events.map((e) => e.data)).toEqual([{ appended: [expect.objectContaining({ uuid: c2.uuid })] }]);

      // The engine drops the worker.
      hooks.emit('worker:removed', { workerId: 'w-1' });
      workerIsGone();

      const closing = events.filter((e) => e.subscriptionId === id && (e.data as ListPage).closed === true);
      expect(closing).toHaveLength(1);
      const page = closing[0].data as ListPage;
      expect(page).toMatchObject({ closed: true, pending: null, found: true });
      expect(uuids(page).slice(-2)).toEqual([c1.uuid, c2.uuid]);
      // Nothing else was pushed for that subscription.
      expect(events.filter((e) => e.subscriptionId === id)).toHaveLength(2);
      // The server ended the subscription.
      expect(workerUnsubscribed).toHaveBeenCalledTimes(1);
    } finally {
      await dispose();
    }
  });
});
