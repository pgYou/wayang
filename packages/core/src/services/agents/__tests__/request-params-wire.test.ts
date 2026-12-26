// #153 follow-up — the wire-level check for a role's extra request-body
// fields (`requestParams`). Same harness as reasoning-effort-wire.test.ts:
// BaseAgent runs against the REAL `createModel` (@ai-sdk/openai-compatible)
// and a fake OpenAI-compatible HTTP endpoint, so the assertions are on the
// request body the SDK actually puts on the wire.

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { generateText } from 'ai';
import { BaseAgent, type StreamLoopOptions } from '@/services/agents/base-agent';
import { createModel } from '@/services/agents/model-factory';
import type { ResolvedModel } from '@/services/config/model-resolution';
import { startFakeProvider, type FakeProvider } from '@/__tests__/fake-openai-provider';
import { mockModel } from '@/__tests__/helpers';

class WireAgent extends BaseAgent {
  readonly state = { append: () => undefined, get: () => [] };
  /** Expose the protected streaming loop for direct testing. */
  run(opts: StreamLoopOptions) {
    return this.streamLoop(opts);
  }
}

async function drain(gen: AsyncGenerator<unknown, unknown>): Promise<void> {
  while (true) {
    const { done } = await gen.next();
    if (done) break;
  }
}

/** The real SDK refuses an empty prompt — send one user message. */
const opts = { system: 'sys', messages: [{ role: 'user', content: 'hi' }], tools: {} } as unknown as StreamLoopOptions;

type Body = Record<string, unknown>;

let provider: FakeProvider;

beforeAll(async () => {
  provider = await startFakeProvider(Array.from({ length: 10 }, () => ({ match: () => true, text: 'ok.' })));
});

afterAll(async () => {
  await provider.close();
});

/** Run one agent turn and return the request body it put on the wire. */
async function bodyOf(roleFields: Partial<ResolvedModel>): Promise<Body> {
  const agent = new WireAgent({ ...mockModel, ...roleFields, baseURL: provider.baseURL });
  const before = provider.requests.length;
  await drain(agent.run(opts));
  return provider.requests[before] as Body;
}

describe('BaseAgent → openai-compatible wire: requestParams', () => {
  it('adds non-standard fields the SDK would never send by itself', async () => {
    const body = await bodyOf({ requestParams: { enable_thinking: false, thinking: { type: 'enabled' } } });
    expect(body.enable_thinking).toBe(false);
    expect(body.thinking).toEqual({ type: 'enabled' });
  });

  it('wins over the role\'s own reasoning effort on a name clash', async () => {
    const body = await bodyOf({ reasoningEffort: 'high', requestParams: { reasoning_effort: 'low' } });
    expect(body.reasoning_effort).toBe('low');
  });

  it('wins over the model entry\'s temperature and max output on a name clash', async () => {
    const body = await bodyOf({ temperature: 0.3, maxOutputTokens: 999, requestParams: { temperature: 0.9, max_tokens: 77 } });
    expect(body.temperature).toBe(0.9);
    expect(body.max_tokens).toBe(77);
  });

  it('rides alongside the role\'s effort when the names do not clash', async () => {
    const body = await bodyOf({ reasoningEffort: 'high', requestParams: { thinking: { type: 'enabled' } } });
    expect(body.reasoning_effort).toBe('high');
    expect(body.thinking).toEqual({ type: 'enabled' });
  });

  it('leaves the body untouched when the role sets none, and when the object is empty', async () => {
    const plain = await bodyOf({});
    const empty = await bodyOf({ requestParams: {} });
    expect(Object.keys(empty).sort()).toEqual(Object.keys(plain).sort());
    expect('enable_thinking' in plain).toBe(false);
  });

  it('is carried by any call that uses the model instance, not only the main loop', async () => {
    // Compaction / tool-call repair / the task title send with the agent's own
    // model instance through generateText — they get the fields the same way.
    const model = createModel({ ...mockModel, baseURL: provider.baseURL, requestParams: { enable_thinking: false } });
    const before = provider.requests.length;
    await generateText({ model, prompt: 'summarize' });
    const body = provider.requests[before] as Body;
    expect(body.enable_thinking).toBe(false);
  });
});
