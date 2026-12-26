// issue #153 — the wire-level check for role-level reasoning effort.
// base-agent.test.ts mocks `streamText`, which cannot catch a mis-spelled
// provider-options key; here BaseAgent runs against the REAL
// `createModel` (@ai-sdk/openai-compatible) and a fake OpenAI-compatible HTTP
// endpoint, so the assertion is on the request body the SDK actually puts on
// the wire.

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { BaseAgent, type StreamLoopOptions } from '@/services/agents/base-agent';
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

let provider: FakeProvider;

beforeAll(async () => {
  provider = await startFakeProvider(Array.from({ length: 3 }, () => ({ match: () => true, text: 'ok.' })));
});

afterAll(async () => {
  await provider.close();
});

describe('BaseAgent → openai-compatible wire: reasoning_effort (issue #153)', () => {
  it.each(['high', 'none'] as const)('sends the literal effort %s on the wire', async (reasoningEffort) => {
    const agent = new WireAgent({ ...mockModel, baseURL: provider.baseURL, reasoningEffort });
    const before = provider.requests.length;
    await drain(agent.run(opts));

    const body = provider.requests[before]!;
    expect(body.reasoning_effort).toBe(reasoningEffort);
  });

  it('leaves `reasoning_effort` out of the body when the role sets no effort', async () => {
    const agent = new WireAgent({ ...mockModel, baseURL: provider.baseURL });
    const before = provider.requests.length;
    await drain(agent.run(opts));

    const body = provider.requests[before]!;
    expect('reasoning_effort' in body).toBe(false);
  });
});
