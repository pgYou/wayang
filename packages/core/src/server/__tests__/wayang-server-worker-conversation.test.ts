import { describe, it, expect, beforeAll, afterAll, vi, beforeEach } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import type { WayangConfig, WorkerConversationPage } from '@wayang-ai/protocol';
import { FilePersistenceManager } from '@/infra/persistence/file-persistence-manager';
import { MemoryAppendOnlyList } from '@/__tests__/helpers/memory-persistence';
import type { AppendOnlyList } from '@/infra/persistence/append-only-list';

/**
 * Handler-layer tests for the read-only `worker_conversation` RPC (the desktop
 * worker view's data path). The Supervisor is mocked so the responses depend
 * only on the handler: live lookup first, the on-disk transcript once the
 * worker is no longer tracked, offset paging and the compaction `head` marker.
 */

const supervisorStub = {
  controllerAgent: { subscribe: () => () => {}, getSnapshot: () => undefined, readConversation: () => [] },
  signalQueue: { subscribe: () => () => {}, getSnapshot: () => [] },
  engine: {
    subscribe: () => () => {},
    getSnapshot: () => [],
    /** The one lookup the handler makes (issue #124): a worker's conversation list, live or not. */
    resolveWorkerConversation: vi.fn(),
    list: vi.fn(),
  },
  ctx: { hooks: new LifecycleHooks(), sessionId: 'sess-rpc', sessionDir: '', workspaceDir: '/tmp/ws' },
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
import { LifecycleHooks } from '@/services/lifecycle-hooks';
import { RpcClient } from '@wayang-ai/protocol/rpc/rpc-client';
import { createStreamTransport } from '@wayang-ai/protocol/rpc/transport';
import { METHOD, RPC_ERROR } from '@wayang-ai/protocol/rpc/protocol';
import type { AssistantEntry, ConversationEntry, UserEntry } from '@wayang-ai/protocol/types/conversation';
import { EEntryType } from '@wayang-ai/protocol/types/conversation';

// --- Fixtures ---

const ts = (ms: number) => new Date(1_700_000_000_000 + ms).toISOString();

const entry = (n: number): ConversationEntry =>
  n % 2 === 0
    ? ({ type: EEntryType.User, uuid: `w${n}`, parentUuid: null, sessionId: 's', timestamp: ts(n), message: { role: 'user', content: `step ${n}` } } as UserEntry)
    : ({
        type: EEntryType.Assistant,
        uuid: `w${n}`,
        parentUuid: null,
        sessionId: 's',
        timestamp: ts(n),
        message: { role: 'assistant', content: `done ${n}` },
      } as AssistantEntry);

const LIVE: ConversationEntry[] = [entry(0), entry(1), entry(2), entry(3)];

const config: WayangConfig = {
  providers: { fake: { baseURL: 'http://localhost:9/v1', apiKey: 'test-key' } },
  models: { fake: { provider: 'fake', name: 'fake-model' } },
  controller: { model: 'fake' },
  worker: { model: 'fake', maxConcurrency: 1 },
};

// --- Boot ---

let tempRoot: string;
let transcriptDir: string;
let exitSpy: ReturnType<typeof vi.spyOn>;

beforeAll(() => {
  tempRoot = mkdtempSync(join(tmpdir(), 'wayang-worker-conv-'));
  transcriptDir = join(tempRoot, 'session');
  supervisorStub.ctx.sessionDir = transcriptDir;
  exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
});

afterAll(() => {
  exitSpy.mockRestore();
  rmSync(tempRoot, { recursive: true, force: true });
});

async function bootServer(): Promise<{ client: RpcClient; dispose: () => Promise<void> }> {
  const serverIn = new PassThrough();
  const serverOut = new PassThrough();
  const client = new RpcClient(createStreamTransport(serverOut, serverIn));
  const ready = new Promise<void>((resolve) => client.on('ready', () => resolve()));
  void runWayangServer(
    { config, dataDir: join(tempRoot, 'home'), workspaceDir: join(tempRoot, 'workspace'), session: { mode: 'new' }, logLevel: 'silent' },
    { stdin: serverIn, stdout: serverOut },
  );
  await Promise.race([ready, new Promise<never>((_, reject) => setTimeout(() => reject(new Error('server not ready')), 5_000))]);
  return {
    client,
    dispose: async () => {
      await client.request(METHOD.SHUTDOWN).catch(() => { /* best effort */ });
      await new Promise((r) => setTimeout(r, 50));
      client.close();
    },
  };
}

function liveList(entries: ConversationEntry[]): AppendOnlyList<ConversationEntry> {
  const list = new MemoryAppendOnlyList<ConversationEntry>('conversation', (e) => e.uuid);
  list.appendAll(entries);
  return list;
}

/** The conversation list of a worker whose records are already on disk. */
function filedList(workerId: string): AppendOnlyList<ConversationEntry> {
  return new FilePersistenceManager(transcriptDir).addWorker(workerId).conversation;
}

/** Write a worker's transcript where the session files it: `<sessionDir>/workers/<id>/conversation.jsonl`. */
function writeTranscript(workerId: string, entries: ConversationEntry[]): void {
  const dir = join(transcriptDir, 'workers', workerId);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'conversation.jsonl'), entries.map((e) => JSON.stringify(e)).join('\n') + '\n');
}

beforeEach(() => {
  supervisorStub.engine.resolveWorkerConversation.mockReset().mockReturnValue(undefined);
  supervisorStub.engine.list.mockReset().mockReturnValue([]);
});

describe('worker_conversation RPC (mocked supervisor)', () => {
  it('serves a tracked worker from its live conversation', async () => {
    supervisorStub.engine.resolveWorkerConversation.mockReturnValue(liveList(LIVE));
    const { client, dispose } = await bootServer();
    try {
      const page = await client.request<WorkerConversationPage>(METHOD.WORKER_CONVERSATION, { workerId: 'w-1' });
      expect(page).toEqual({ entries: LIVE, total: 4, head: 'w0', found: true });
    } finally {
      await dispose();
    }
  });

  it('pages from the offset a poll would send — usually nothing new', async () => {
    supervisorStub.engine.resolveWorkerConversation.mockReturnValue(liveList(LIVE));
    const { client, dispose } = await bootServer();
    try {
      const page = await client.request<WorkerConversationPage>(METHOD.WORKER_CONVERSATION, { workerId: 'w-1', offset: 3 });
      expect(page.entries).toEqual([LIVE[3]]);
      expect(page).toMatchObject({ total: 4, head: 'w0', found: true });
      const tail = await client.request<WorkerConversationPage>(METHOD.WORKER_CONVERSATION, { workerId: 'w-1', offset: 4 });
      expect(tail.entries).toEqual([]);
    } finally {
      await dispose();
    }
  });

  it("reads the conversation filed under the task's workerTranscriptId once the worker is gone", async () => {
    writeTranscript('agent-abc', LIVE.slice(0, 2));
    supervisorStub.engine.resolveWorkerConversation.mockImplementation((_workerId: string, taskId?: string) =>
      taskId === 'task-1' ? filedList('agent-abc') : undefined);
    const { client, dispose } = await bootServer();
    try {
      const page = await client.request<WorkerConversationPage>(METHOD.WORKER_CONVERSATION, { workerId: 'w-1', taskId: 'task-1' });
      expect(page.entries.map((e) => e.uuid)).toEqual(['w0', 'w1']);
      expect(page).toMatchObject({ total: 2, head: 'w0', found: true });
    } finally {
      await dispose();
    }
  });

  it('reports found=false instead of pretending when there is neither a live worker nor a transcript', async () => {
    writeTranscript('w-known', LIVE.slice(0, 1));
    supervisorStub.engine.resolveWorkerConversation.mockImplementation((workerId: string) =>
      workerId === 'w-known' ? filedList('w-known') : undefined);
    const { client, dispose } = await bootServer();
    try {
      // Untracked id used as the transcript id directly.
      const known = await client.request<WorkerConversationPage>(METHOD.WORKER_CONVERSATION, { workerId: 'w-known' });
      expect(known).toMatchObject({ total: 1, found: true });
      const missing = await client.request<WorkerConversationPage>(METHOD.WORKER_CONVERSATION, { workerId: 'w-nope' });
      expect(missing).toEqual({ entries: [], total: 0, head: null, found: false });
      // Path traversal never reaches the filesystem: refused by the id guard.
      const traversal = await client.request<WorkerConversationPage>(METHOD.WORKER_CONVERSATION, { workerId: '../w-known' });
      expect(traversal.found).toBe(false);
    } finally {
      await dispose();
    }
  });

  it('rejects a missing workerId and a non-integer offset', async () => {
    const { client, dispose } = await bootServer();
    try {
      await expect(client.request(METHOD.WORKER_CONVERSATION, { offset: 0 })).rejects.toMatchObject({ error: { code: RPC_ERROR.INVALID_PARAMS } });
      await expect(client.request(METHOD.WORKER_CONVERSATION, { workerId: 'w-1', offset: 1.5 })).rejects.toMatchObject({
        error: { code: RPC_ERROR.INVALID_PARAMS },
      });
      await expect(client.request(METHOD.WORKER_CONVERSATION, { workerId: 'w-1', offset: -1 })).rejects.toMatchObject({
        error: { code: RPC_ERROR.INVALID_PARAMS },
      });
    } finally {
      await dispose();
    }
  });
});
