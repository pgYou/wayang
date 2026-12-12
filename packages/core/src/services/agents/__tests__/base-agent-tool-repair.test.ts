/**
 * Issue #133 — end-to-end pass-through of the repair hook: BaseAgent's
 * streamLoop forwards `repairToolCall` to streamText's
 * `experimental_repairToolCall`, so an add_task call with a missing title is
 * repaired and EXECUTED instead of landing as an invalid tool-error.
 *
 * Uses the REAL streamText against `ai/test`'s MockLanguageModelV3 (the
 * existing base-agent.test.ts mocks 'ai' wholesale, so this file is separate);
 * only the model factory is mocked so BaseAgent constructs the mock model.
 */

import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { MockLanguageModelV3 } from 'ai/test';
import { BaseAgent, type StreamLoopOptions, type StreamLoopResult } from '@/services/agents/base-agent';
import { defineTool } from '@/services/tools/common';
import { mockModel } from '@/__tests__/helpers';

/** Provider chunks the mock model will stream; set per test before runLoop. */
const modelState: { chunks: unknown[] } = { chunks: [] };

vi.mock('../model-factory.js', async () => {
  const { MockLanguageModelV3, simulateReadableStream } = await import('ai/test');
  return {
    createModel: () =>
      new MockLanguageModelV3({
        // The chunk literals are loosely typed (validated by the assertions
        // below); the SDK's stream-result type is asserted via the cast.
        doStream: (async () => ({ stream: simulateReadableStream({ chunks: modelState.chunks }) })) as unknown as MockLanguageModelV3['doStream'],
      }),
  };
});

class TestAgent extends BaseAgent {
  /** Expose the protected streaming loop for direct testing. */
  runLoop(opts: StreamLoopOptions) {
    return this.streamLoop(opts);
  }
}

/** Drain a runLoop generator to completion, returning the final result. */
async function drain(gen: AsyncGenerator<unknown, unknown>): Promise<StreamLoopResult | undefined> {
  let result: StreamLoopResult | undefined;
  while (true) {
    const { done, value } = await gen.next();
    if (done) { result = value as StreamLoopResult | undefined; break; }
  }
  return result;
}

const toolCallChunks = (): unknown[] => [
  { type: 'tool-call', toolCallId: 'call-1', toolName: 'add_task', input: JSON.stringify({ description: 'desc text' }) },
  { type: 'finish', finishReason: 'tool-calls', usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 } },
];

describe('BaseAgent streamLoop repairToolCall pass-through (issue #133)', () => {
  it('repairs the invalid add_task call and executes it (hook invoked, result present)', async () => {
    const execute = vi.fn(async (args: Record<string, unknown>) => 'TASK-OK');
    const tools = {
      add_task: defineTool({
        description: 'test add_task',
        parameters: z.object({ title: z.string().max(50), description: z.string() }),
        execute,
      }),
    };
    const onStep = vi.fn();
    const repair = vi.fn(async ({ toolCall }: { toolCall: { toolCallId: string; toolName: string; input: string } }) => ({
      ...toolCall,
      input: JSON.stringify({ title: 'Repaired title', description: 'desc text' }),
    }));

    modelState.chunks = toolCallChunks();
    const agent = new TestAgent(mockModel);
    const result = await drain(agent.runLoop({
      system: 'sys',
      messages: [{ role: 'user', content: 'go' }],
      tools,
      maxSteps: 1,
      repairToolCall: repair as unknown as StreamLoopOptions['repairToolCall'],
      onStep,
    }));

    expect(repair).toHaveBeenCalledTimes(1);
    expect(repair.mock.calls[0][0].toolCall.toolName).toBe('add_task');
    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute.mock.calls[0][0]).toMatchObject({ title: 'Repaired title', description: 'desc text' });
    // The repaired call produced a normal tool-result entry for call-1.
    expect(result?.toolResults).toHaveLength(1);
    expect(result?.toolResults?.[0]?.toolCallId).toBe('call-1');
    // No tool-error part: the repaired call never became invalid.
    const content = (onStep.mock.calls[0]?.[0] as { content?: Array<{ type: string }> })?.content ?? [];
    expect(content.some((p) => p.type === 'tool-error')).toBe(false);
    expect(content.some((p) => p.type === 'tool-call')).toBe(true);
  });

  it('keeps the invalid tool-error when the hook returns null', async () => {
    const execute = vi.fn(async (args: Record<string, unknown>) => 'TASK-OK');
    const tools = {
      add_task: defineTool({
        description: 'test add_task',
        parameters: z.object({ title: z.string().max(50), description: z.string() }),
        execute,
      }),
    };
    const onStep = vi.fn();
    const repair = vi.fn(async () => null);

    modelState.chunks = toolCallChunks();
    const agent = new TestAgent(mockModel);
    await drain(agent.runLoop({
      system: 'sys',
      messages: [{ role: 'user', content: 'go' }],
      tools,
      maxSteps: 1,
      repairToolCall: repair as unknown as StreamLoopOptions['repairToolCall'],
      onStep,
    }));

    expect(repair).toHaveBeenCalledTimes(1);
    expect(execute).not.toHaveBeenCalled();
    const content = (onStep.mock.calls[0]?.[0] as { content?: Array<{ type: string }> })?.content ?? [];
    expect(content.some((p) => p.type === 'tool-error')).toBe(true);
  });

  it('without the option the hook is never invoked — the invalid call surfaces as tool-error', async () => {
    const execute = vi.fn(async (args: Record<string, unknown>) => 'TASK-OK');
    const tools = {
      add_task: defineTool({
        description: 'test add_task',
        parameters: z.object({ title: z.string().max(50), description: z.string() }),
        execute,
      }),
    };
    const onStep = vi.fn();
    const repair = vi.fn(async () => null);

    modelState.chunks = toolCallChunks();
    const agent = new TestAgent(mockModel);
    await drain(agent.runLoop({ system: 'sys', messages: [{ role: 'user', content: 'go' }], tools, maxSteps: 1, onStep }));

    expect(repair).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
    const content = (onStep.mock.calls[0]?.[0] as { content?: Array<{ type: string }> })?.content ?? [];
    expect(content.some((p) => p.type === 'tool-error')).toBe(true);
  });
});
