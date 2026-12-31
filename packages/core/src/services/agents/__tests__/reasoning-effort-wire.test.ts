// issue #153 — the wire-level check for role-level reasoning effort.
// base-agent.test.ts mocks `streamText`, which cannot see the request body;
// here BaseAgent runs against the REAL `createModel` (@ai-sdk/openai-compatible)
// and a fake OpenAI-compatible HTTP endpoint, so the assertion is on the
// request body the SDK actually puts on the wire.
//
// What a level sends is the model's reasoning map: `reasoning_effort` for a
// pass-through model, a switch (`enable_thinking`, a literal `no_think`) for
// the others. `base-agent` no longer passes the level as an SDK option.

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { generateText } from 'ai';
import { BaseAgent, type StreamLoopOptions } from '@/services/agents/base-agent';
import { createModel } from '@/services/agents/model-factory';
import type { ResolvedModel } from '@/services/config/model-resolution';
import { resolveReasoning } from '@wayang-ai/protocol/types/reasoning-effort';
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
  provider = await startFakeProvider(Array.from({ length: 40 }, () => ({ match: () => true, text: 'ok.' })));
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

describe('BaseAgent → openai-compatible wire: the reasoning map (issue #153)', () => {
  it.each(['high', 'none'] as const)('a level with no map behind it is sent as the literal `reasoning_effort` %s', async (reasoningEffort) => {
    const body = await bodyOf({ reasoningEffort });
    expect(body.reasoning_effort).toBe(reasoningEffort);
  });

  it('leaves `reasoning_effort` out of the body when the role sets no effort', async () => {
    const body = await bodyOf({});
    expect('reasoning_effort' in body).toBe(false);
  });

  it('a registered pass-through model sends exactly what it sent before the maps existed', async () => {
    const body = await bodyOf({ reasoningEffort: 'low', reasoning: resolveReasoning('glm-5.4', undefined) });
    expect(body.reasoning_effort).toBe('low');
  });

  it.each(['low', 'high', 'max'])('sends GLM-5.3-Flash effort %s without a thinking toggle', async reasoningEffort => {
    const body = await bodyOf({ reasoningEffort, reasoning: resolveReasoning('GLM-5.3-Flash', undefined) });
    expect(body.reasoning_effort).toBe(reasoningEffort);
    expect(body).not.toHaveProperty('thinking');
    expect(body).not.toHaveProperty('enable_thinking');
  });

  it('a switch-only model sends its switch and no `reasoning_effort` at all', async () => {
    const on = await bodyOf({ reasoningEffort: 'enabled', reasoning: resolveReasoning('qwen-plus', undefined) });
    expect(on.enable_thinking).toBe(true);
    expect('reasoning_effort' in on).toBe(false);

    const off = await bodyOf({ reasoningEffort: 'disabled', reasoning: resolveReasoning('minimax-m3', undefined) });
    expect(off.thinking).toEqual({ type: 'disabled' });
    expect('reasoning_effort' in off).toBe(false);
  });

  it('a model whose "off" is spelled differently sends that spelling', async () => {
    const body = await bodyOf({ reasoningEffort: 'none', reasoning: resolveReasoning('hy3', undefined) });
    expect(body.reasoning_effort).toBe('no_think');
  });

  it('a level the map does not know falls back to the pass-through', async () => {
    const body = await bodyOf({ reasoningEffort: 'max', reasoning: resolveReasoning('hy3', undefined) });
    expect(body.reasoning_effort).toBe('max');
  });

  it('the role\'s requestParams still wins a clash, and nested objects merge leaf by leaf', async () => {
    const body = await bodyOf({
      reasoningEffort: 'enabled',
      reasoning: resolveReasoning('my-model', {
        levels: ['disabled', 'enabled'],
        map: { disabled: { thinking: { type: 'disabled' } }, enabled: { thinking: { type: 'enabled' }, enable_thinking: true } },
      }),
      requestParams: { enable_thinking: false, thinking: { budget: 1024 } },
    });
    expect(body.enable_thinking).toBe(false);
    expect(body.thinking).toEqual({ type: 'enabled', budget: 1024 });
  });

  it('reaches every call made with the model instance, not only the agent loop', async () => {
    // Compaction / tool-call repair / the task title send with generateText.
    const model = createModel({ ...mockModel, baseURL: provider.baseURL, reasoningEffort: 'high', reasoning: resolveReasoning('glm-5.4', undefined) });
    const before = provider.requests.length;
    await generateText({ model, prompt: 'summarize' });
    expect((provider.requests[before] as Body).reasoning_effort).toBe('high');
  });
});
