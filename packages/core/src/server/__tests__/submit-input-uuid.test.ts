import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { runWayangServer } from '../wayang-server';
import { RpcClient } from '@wayang-ai/protocol/rpc/rpc-client';
import { createStreamTransport } from '@wayang-ai/protocol/rpc/transport';
import { METHOD, NOTIFY, RPC_ERROR, type SubmitInputResult } from '@wayang-ai/protocol/rpc/protocol';
import { startFakeProvider, type FakeProvider } from '@/__tests__/fake-openai-provider';
import { isMessageUuid, type ConversationEntry, type ListChange, type WayangConfig } from '@wayang-ai/protocol';

/**
 * issue #158 §2/§5: `submit_input` with a message UUID through a real
 * Supervisor — dedup table, response shape, formal row reuse, legacy path.
 */
const U1 = '3f2b8c1e-9d4a-4f6b-8a2c-1e3d5b7a9c0f';
const U2 = '3f2b8c1e-9d4a-4f6b-8a2c-1e3d5b7a9c10';

let provider: FakeProvider;
let root: string;
let config: WayangConfig;
let exitSpy: ReturnType<typeof vi.spyOn>;

beforeAll(async () => {
  provider = await startFakeProvider();
  root = mkdtempSync(join(tmpdir(), 'wayang-submit-uuid-'));
  config = {
    providers: { fake: { baseURL: provider.baseURL, apiKey: 'test-key' } },
    models: { fake: { provider: 'fake', name: 'fake-model' } },
    controller: { model: 'fake' },
    worker: { model: 'fake', maxConcurrency: 1 },
  };
  exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
});
afterAll(async () => {
  exitSpy.mockRestore();
  await provider.close();
  rmSync(root, { recursive: true, force: true });
});

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function waitFor(predicate: () => boolean, what: string, timeoutMs = 8000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error(`Timed out waiting for: ${what}`);
    await sleep(10);
  }
}

describe('SUBMIT_INPUT with message UUID (issue #158)', () => {
  it('accepts once, reuses on duplicate, commits under the same UUID, rejects conflicts and malformed ids', async () => {
    const serverIn = new PassThrough();
    const serverOut = new PassThrough();
    const client = new RpcClient(createStreamTransport(serverOut, serverIn));
    client.on('ready', p => { if (p.stage === 'configLoaded') void client.request('activate_session', { mode: 'new' }); });
    const appended: ConversationEntry[] = [];
    const ready = new Promise<string>((resolve) => client.on(NOTIFY.READY, (p) => p.stage === 'sessionStarted' && resolve(String(p.sessionId))));
    void runWayangServer(
      { config, dataDir: join(root, 'home'), workspaceDir: join(root, 'ws'), session: { mode: 'new' }, logLevel: 'silent' },
      { stdin: serverIn, stdout: serverOut },
    );
    const sessionId = await Promise.race([ready, sleep(8000).then(() => { throw new Error('server ready timeout'); })]);
    await client.request(METHOD.SUBSCRIBE, { target: 'controllerAgent', path: 'conversation', limit: 200 });
    client.on(NOTIFY.STATE_EVENT, (params) => {
      const change = params?.data as ListChange | undefined;
      if (params?.target === 'controllerAgent' && change?.appended) appended.push(...(change.appended as ConversationEntry[]));
    });

    // Legacy call: unchanged `{}` response.
    const legacy = (await client.request(METHOD.SUBMIT_INPUT, { text: 'legacy' })) as SubmitInputResult;
    expect(legacy).toEqual({});

    // Malformed and conflicting ids are explicit refusals with a structured reason.
    const malformed = await client.request(METHOD.SUBMIT_INPUT, { text: 'x', uuid: 'not-a-uuid' }).catch((e: unknown) => e) as { error: { code: number; data: { reason: string } } };
    expect(malformed.error.code).toBe(RPC_ERROR.INVALID_PARAMS);
    expect(malformed.error.data).toEqual({ uuid: 'not-a-uuid', reason: 'rejected' });

    const first = (await client.request(METHOD.SUBMIT_INPUT, { text: 'hello uuid', uuid: U1 })) as SubmitInputResult;
    expect(first).toEqual({ uuid: U1, status: 'accepted' });
    // Whether the duplicate lands before or after the row is appended, it is
    // reused — never a second signal, never a refusal.
    const dup = (await client.request(METHOD.SUBMIT_INPUT, { text: 'hello uuid', uuid: U1 })) as SubmitInputResult;
    expect(dup.uuid).toBe(U1);
    expect(['accepted', 'committed']).toContain(dup.status);
    const conflict = await client.request(METHOD.SUBMIT_INPUT, { text: 'different', uuid: U1 }).catch((e: unknown) => e) as { error: { code: number; data: { reason: string } } };
    expect(conflict.error.code).toBe(RPC_ERROR.INVALID_PARAMS);
    expect(conflict.error.data).toEqual({ uuid: U1, reason: 'conflict' });
    // A second deliberate send of the same text gets its own UUID.
    const second = (await client.request(METHOD.SUBMIT_INPUT, { text: 'hello uuid', uuid: U2 })) as SubmitInputResult;
    expect(second).toEqual({ uuid: U2, status: 'accepted' });

    await waitFor(() => appended.filter((e) => e.type === 'user' && [U1, U2].includes(e.uuid)).length === 2, 'both user rows committed');
    const rows = appended.filter((e) => e.type === 'user' && [U1, U2].includes(e.uuid));
    expect(rows.map((e) => e.uuid)).toEqual([U1, U2]);
    expect(rows.every((e) => e.type === 'user' && e.message.content === 'hello uuid' && e.sessionId === sessionId)).toBe(true);
    // Legacy input still got a generated id and its row.
    expect(appended.some((e) => e.type === 'user' && e.message.content === 'legacy' && !isMessageUuid(e.uuid))).toBe(true);

    // Once committed, resubmitting the same uuid+text answers `committed`, never a third row.
    const committed = (await client.request(METHOD.SUBMIT_INPUT, { text: 'hello uuid', uuid: U1 })) as SubmitInputResult;
    expect(committed).toEqual({ uuid: U1, status: 'committed' });
    const lateConflict = await client.request(METHOD.SUBMIT_INPUT, { text: 'other', uuid: U1 }).catch((e: unknown) => e) as { error: { data: { reason: string } } };
    expect(lateConflict.error.data.reason).toBe('conflict');
    await sleep(50);
    expect(appended.filter((e) => e.type === 'user' && e.uuid === U1)).toHaveLength(1);
    await client.request(METHOD.SHUTDOWN).catch(() => { /* best effort */ });
    await sleep(100);
  }, 20000);
});
