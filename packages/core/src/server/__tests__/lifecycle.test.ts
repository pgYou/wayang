import { describe, it, expect, afterEach, vi } from 'vitest';
import { PassThrough } from 'node:stream';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createStreamTransport } from '@wayang-ai/protocol/rpc/transport';
import { RpcClient } from '@wayang-ai/protocol/rpc/rpc-client';
import { ServerConnection } from '@wayang-ai/protocol/rpc/server-connection';
import { METHOD, NOTIFY, type HelloResult } from '@wayang-ai/protocol/rpc/protocol';
import { WayangServer, type WayangServerOptions } from '../wayang-server';
import { conversationFileOf } from '../../infra/persistence/file-persistence-manager';
import { serverMain } from '../main';

const roots: string[] = [];
const servers: WayangServer[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) await server.stop().catch(() => {});
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function options(): WayangServerOptions {
  const root = mkdtempSync(join(tmpdir(), 'wayang-stages-'));
  roots.push(root);
  return {
    dataDir: root, workspaceDir: root, session: { mode: 'new' }, logLevel: 'silent',
    config: {
      providers: { fake: { baseURL: 'http://localhost:1', apiKey: 'k' } },
      models: { fake: { provider: 'fake', name: 'm' } },
      controller: { model: 'fake' }, worker: { model: 'fake', maxConcurrency: 1 },
      skillsDirs: [join(root, 'extra')],
    },
  };
}

function attach(server: WayangServer) {
  const a = new PassThrough();
  const b = new PassThrough();
  server.attach(createStreamTransport(a, b));
  return createStreamTransport(b, a);
}

function create(opts: WayangServerOptions, schedule?: () => Promise<void>, stopped?: () => void) {
  const server = new WayangServer('test', () => opts, stopped, schedule);
  servers.push(server);
  return server;
}

describe('staged server', () => {
  it('serves each stage, shares one skill catalog, and accepts late connections without another boot', async () => {
    const opts = options();
    const skill = (dir: string, name: string, description: string) => {
      const folder = join(opts.dataDir, dir, name);
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, 'SKILL.md'), `---\nname: ${name}\ndescription: ${description}\n---\nbody`);
    };
    skill('skills', 'z', 'global');
    skill('.wayang/skills', 'z', 'project');
    skill('extra', 'a', 'custom');
    const gates: Array<() => void> = [];
    const server = create(opts, () => new Promise(resolve => gates.push(resolve)));
    const client = new RpcClient(attach(server));
    const stages: unknown[] = [];
    client.on(NOTIFY.READY, p => stages.push(p.stage));
    const boot = server.start();
    const hello = await client.request<HelloResult>(METHOD.HELLO);
    expect(hello.stage).toBe('initiated');
    expect(hello.capabilities.sort()).toEqual(Object.values(METHOD).sort());
    for (const method of [METHOD.LIST_SKILLS, METHOD.UPDATE_WORKER_SETTINGS, METHOD.SUBMIT_INPUT]) {
      await expect(client.request(method)).rejects.toMatchObject({ error: { code: -32003 } });
    }
    gates.shift()!();
    await Promise.resolve();
    const catalog = [{ name: 'a', description: 'custom' }, { name: 'z', description: 'project' }];
    expect(await client.request(METHOD.LIST_SKILLS)).toEqual(catalog);
    await client.request(METHOD.UPDATE_WORKER_SETTINGS, { patch: { maxConcurrency: 3 } });
    expect(opts.config.worker.maxConcurrency).toBe(3);
    await expect(client.request(METHOD.SUBMIT_INPUT, { text: 'early' })).rejects.toMatchObject({
      error: { data: { reason: 'rejected', currentStage: 'configLoaded', requiredStage: 'sessionStarted' } },
    });
    skill('extra', 'b', 'next boot');
    await boot;
    expect(await client.request(METHOD.LIST_SESSIONS)).toEqual([]);
    await client.request(METHOD.ACTIVATE_SESSION, { mode: 'new' });
    expect(stages).toEqual(['configLoaded', 'sessionStarted']);
    const late = new ServerConnection(attach(server), { serverId: 'test', timeoutMs: 2000 });
    const session = await late.ready;
    expect(late.hello?.instanceId).toBe(hello.instanceId);
    expect(await late.listSkills()).toEqual(catalog);
    await late.rpc.request(METHOD.SUBSCRIBE, { target: 'controllerAgent', path: 'dynamicState.busy' });
    late.close();
    expect(await client.request(METHOD.GET_STATUS)).toMatchObject({ sessionId: session.sessionId, pending: 0 });
  });

  it.each([0, 1])('cancels startup at boundary %i before further progress', async boundary => {
    const stopped = vi.fn();
    const gates: Array<() => void> = [];
    const server = create(options(), () => new Promise(resolve => gates.push(resolve)), stopped);
    const rpc = new RpcClient(attach(server));
    const ready = vi.fn();
    rpc.on(NOTIFY.READY, ready);
    const boot = server.start();
    if (boundary) {
      gates.shift()!();
      await Promise.resolve();
    }
    await rpc.request(METHOD.SHUTDOWN);
    gates.shift()?.();
    await boot;
    await server.stop();
    expect(ready).toHaveBeenCalledTimes(boundary);
    expect(stopped).toHaveBeenCalledOnce();
  });

  it('reads bounded previews over RPC before activating a session', async () => {
    const opts = options();
    const dir = join(opts.dataDir, 'sessions', 's1');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'meta.json'), JSON.stringify({
      sessionId: 's1', workspace: opts.workspaceDir, firstInput: 'intro', createdAt: 1, lastActiveAt: 2,
    }));
    const messages = ['old', 'one', 'two', 'x'.repeat(240)].map(content =>
      JSON.stringify({ type: 'user', message: { content } }));
    writeFileSync(conversationFileOf(dir), messages.join('\n'));
    const server = create(opts);
    const rpc = new RpcClient(attach(server));
    await server.start();
    expect(await rpc.request(METHOD.LIST_SESSIONS)).toMatchObject([
      { sessionId: 's1', title: 'intro', preview: ['one', 'two', 'x'.repeat(160)].map(text => ({ role: 'user', text })) },
    ]);
    expect(await rpc.request(METHOD.GET_LATEST_SESSION)).toBe('s1');
    expect(await rpc.request(METHOD.HELLO)).toMatchObject({ stage: 'configLoaded' });
  });

  it('reports config failure over the already attached channel', async () => {
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const client = new RpcClient(createStreamTransport(stdout, stdin));
    const failure = vi.fn();
    client.on(NOTIFY.FAILED, failure);
    await expect(serverMain({ ...options(), config: null as never, session: 'new', injectPreviousTasks: false },
      { stdin, stdout })).rejects.toMatchObject({ code: 'CONFIG_MISSING' });
    expect(failure).toHaveBeenCalledWith(expect.objectContaining({ phase: 'config', code: 'CONFIG_MISSING' }));
  });

  it('reports a real lock conflict, releases the owner and resumes the same session', async () => {
    const opts = options();
    const owner = create(opts);
    const client = new RpcClient(attach(owner));
    await owner.start();
    await client.request(METHOD.ACTIVATE_SESSION, { mode: 'new' });
    const { sessionId } = await client.request<{ sessionId: string }>(METHOD.GET_STATUS);
    const resume = { ...opts, session: { mode: 'resume' as const, sessionId } };
    const blocked = create(resume);
    const other = new RpcClient(attach(blocked));
    await blocked.start();
    await expect(other.request(METHOD.ACTIVATE_SESSION, resume.session)).rejects.toThrow();
    await owner.stop();
    expect(await other.request(METHOD.ACTIVATE_SESSION, resume.session)).toMatchObject({ sessionId });
    const next = await other.request<{ sessionId: string }>(METHOD.ACTIVATE_SESSION, { mode: 'new' });
    expect(next.sessionId).not.toBe(sessionId);
    expect(await other.request(METHOD.ACTIVATE_SESSION, resume.session)).toMatchObject({ sessionId });
  });
});
