import { PassThrough } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { METHOD, NOTIFY, type RpcMessage } from '../protocol';
import { ServerConnection } from '../server-connection';
import { createStreamTransport, LineCodec } from '../transport';

const hello = {
  serverId: 'local', instanceId: 'one', protocolVersion: 1, serverVersion: '1',
  capabilities: Object.values(METHOD), stage: 'initiated',
};
const config = { instanceId: 'one', stage: 'configLoaded' };
const session = { ...config, stage: 'sessionStarted', sessionId: 's1', sessionDir: '/s1', workspaceDir: '/w' };
const progress = (params: Record<string, unknown>) => ({ method: NOTIFY.READY, params });
function connect(bind = false, timeoutMs = 1000) {
  const input = new PassThrough();
  const output = new PassThrough();
  const requests: RpcMessage[] = [];
  const values: unknown[] = [];
  output.on('data', chunk => requests.push(JSON.parse(chunk.toString())));
  const connection = new ServerConnection(createStreamTransport(input, output), {
    serverId: 'local', resume: 's1', timeoutMs,
    bind: bind ? store => { store.subscribe('engine', 'tasks', event => values.push(event.data)); } : undefined,
  });
  const send = (...frames: RpcMessage[]) => input.write(frames.map(f => LineCodec.encode(f)).join(''));
  return { connection, requests, values, send };
}

describe('ServerConnection', () => {
  it.each([0, 1, 2])('merges hello at offset %i without regression or duplicate binding', async offset => {
    const { connection, requests, send, values } = connect(true);
    const frames: RpcMessage[] = [progress(config), progress(session), progress(session)];
    frames.splice(offset, 0, { id: 1, result: hello });
    send(...frames);
    await vi.waitFor(() => expect(requests).toHaveLength(2));
    send({ id: 2, result: { subscriptionId: 'sub-1', data: 'snapshot' } },
      { method: NOTIFY.STATE_EVENT, params: { subscriptionId: 'sub-1', data: 'first' } });
    expect(await connection.ready).toMatchObject({ sessionId: 's1' });
    expect(values).toEqual(['snapshot', 'first']);
    expect(requests).toHaveLength(2);
    connection.close();
  });

  it('isolates identical request, subscription and session IDs without shutting down either process', async () => {
    const a = connect(true);
    const b = connect(true);
    for (const peer of [a, b]) {
      peer.send({ id: 1, result: { ...hello, ...session } });
      await vi.waitFor(() => expect(peer.requests).toHaveLength(2));
      peer.send({ id: 2, result: { subscriptionId: 'sub-1', data: null } });
      await peer.connection.ready;
    }
    const first = a.connection.listSkills();
    const second = b.connection.listSkills();
    await Promise.resolve();
    b.connection.close();
    await expect(second).rejects.toThrow(/closed/);
    const delta = { method: NOTIFY.STATE_EVENT, params: { subscriptionId: 'sub-1', data: 'delta' } };
    b.send(delta, { id: 3, result: ['wrong'] });
    a.send(delta, { id: 3, result: [] });
    expect(await first).toEqual([]);
    expect(a.values).toEqual(['delta']);
    expect(b.values).toEqual([]);
    expect(b.requests).toHaveLength(3);
    a.connection.close();
  });

  it('opens config requests before session startup and refuses a different restored identity', async () => {
    const { send, connection, requests } = connect();
    const skills = connection.listSkills();
    send(progress(config), { id: 1, result: hello });
    await vi.waitFor(() => expect(requests[1]).toMatchObject({ method: METHOD.LIST_SKILLS }));
    send({ id: 2, result: [] });
    expect(await skills).toEqual([]);
    send(progress({ ...session, sessionId: 's2' }));
    await expect(connection.ready).rejects.toThrow(/identity/);
  });

  it('does not publish ready after a mandatory subscription failed', async () => {
    const { send, connection, requests } = connect(true);
    send({ id: 1, result: { ...hello, ...session } });
    await vi.waitFor(() => expect(requests).toHaveLength(2));
    send({ id: 2, error: { code: -32000, message: 'cannot subscribe' } });
    await expect(connection.ready).rejects.toThrow(/cannot subscribe/);
  });

  it('never revives an expired generation', async () => {
    const { send, connection, requests } = connect(true, 10);
    send({ id: 1, result: { ...hello, ...config } });
    await expect(connection.ready).rejects.toThrow(/configLoaded/);
    send(progress(session));
    expect(requests).toHaveLength(1);
  });

  it.each([{ protocolVersion: 2 }, { serverId: 'other' }, { capabilities: [] }, { instanceId: 'two' }])(
    'rejects an incompatible hello %o', async patch => {
      const { connection, send } = connect();
      send(progress(config), { id: 1, result: { ...hello, ...patch } });
      await expect(connection.ready).rejects.toThrow(/Incompatible/);
    });
});
