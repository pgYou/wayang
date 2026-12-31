import { describe, expect, it, vi } from 'vitest';
import { streamText, stepCountIs, type ToolSet } from 'ai';
import { MockLanguageModelV3, simulateReadableStream } from 'ai/test';
import type { ControllerSignal } from '@wayang-ai/protocol';
import { TurnFinish } from '../controller-agent/turn-finish';
import { finishTurnTool } from '../../tools/finish-turn';
import { respondPermissionTool } from '../../tools/respond-permission';
import { respondInquiryTool } from '../../tools/respond-inquiry';
import { chatWorkerTool } from '../../tools/chat-worker';
import { updateTaskTool } from '../../tools/update-task';
import { controllerExecute, success } from '../../tools/controller-result';
import { recordToolCalls, ToolCallRecorder } from '../utils/tool-call-recorder';
import { createMockCtx, createMockLogger, mockModel } from '@/__tests__/helpers';
import { ControllerAgent } from '../controller-agent';
import { ControllerAgentState } from '../controller-state';
import { MemoryPersistenceManager } from '@/__tests__/helpers/memory-persistence';
import { SkillRegistry } from '../../skills/registry';

const factory = vi.hoisted(() => vi.fn());
vi.mock('../model-factory.js', () => ({ createModel: factory }));

const end = { toolName: 'finish_turn', input: {} };
const approval = (requestId: string) => ({ toolName: 'respond_permission', input: { requestId, approved: false } });
const request = (requestId: string) => ({ type: 'permission_request', payload: { requestId } } as ControllerSignal);
type Call = { toolName: string; input: object };

async function replay(signals: ControllerSignal[], steps: Call[][], extra: ToolSet = {}) {
  const finish = new TurnFinish(signals);
  const respond = vi.fn(() => 'resolved' as const);
  const recorder = new ToolCallRecorder(createMockLogger());
  const tools = recordToolCalls({
    finish_turn: finishTurnTool(),
    respond_permission: respondPermissionTool({ respondPermission: respond }),
    ...extra,
  }, recorder);
  const prompts: string[] = [];
  const model = new MockLanguageModelV3({
    doStream: async ({ prompt }) => {
      const calls = steps[prompts.length] ?? [];
      prompts.push(JSON.stringify(prompt));
      return {
        stream: simulateReadableStream({
          chunks: [
            ...calls.map((call, i) => ({
              type: 'tool-call' as const, toolCallId: String(i), toolName: call.toolName, input: JSON.stringify(call.input),
            })),
            { type: 'finish' as const, finishReason: { unified: 'tool-calls' as const, raw: 'tool_calls' },
              usage: { inputTokens: { total: 100, noCache: 100, cacheRead: 0, cacheWrite: 0 },
                outputTokens: { total: 5, text: 5, reasoning: 0 } } },
          ],
        }),
      };
    },
  });
  const result = streamText({
    model, system: 'controller rules', prompt: 'go',
    tools: finish.track(tools),
    prepareStep: finish.prepareStep('controller rules'),
    onStepFinish: step => finish.completeStep(step),
    stopWhen: [stepCountIs(4), () => finish.accepted],
  });
  await result.consumeStream();
  finish.assertComplete();
  expect(finish.accepted).toBe(true);
  return { prompts, respond, recorder, usage: await result.totalUsage };
}

describe('finish_turn with the real SDK stream loop', () => {
  it('stops the production controller after one silent mixed step and commits both results', async () => {
    const model = new MockLanguageModelV3({
      doStream: async () => ({
        stream: simulateReadableStream({
          chunks: [
            { type: 'tool-call', toolCallId: 'chat', toolName: 'chat_worker', input: '{"workerId":"w","message":"wait"}' },
            { type: 'tool-call', toolCallId: 'end', toolName: 'finish_turn', input: '{}' },
            { type: 'finish', finishReason: { unified: 'tool-calls', raw: 'tool_calls' },
              usage: { inputTokens: { total: 100, noCache: 100, cacheRead: 0, cacheWrite: 0 },
                outputTokens: { total: 5, text: 5, reasoning: 0 } } },
          ],
        }),
      }),
    });
    factory.mockReturnValue(model);
    const ctx = createMockCtx({ persistence: new MemoryPersistenceManager() });
    const state = new ControllerAgentState(ctx);
    const send = vi.fn(() => 'queued' as const);
    const agent = new ControllerAgent(ctx, state, mockModel, {
      chat_worker: chatWorkerTool({ sendMessageToWorker: send }),
      finish_turn: finishTurnTool(),
    }, new SkillRegistry([]));
    const response = await agent.run([{
      id: 'user', source: 'user', type: 'input', payload: { text: 'tell worker w to wait' },
      timestamp: Date.now(), status: 'unread',
    }]);
    expect(response.text).toBe('');
    expect(model.doStreamCalls).toHaveLength(1);
    expect(send).toHaveBeenCalledTimes(1);
    expect(state.conversation.readAll().at(-1)).toMatchObject({
      toolResults: expect.arrayContaining([
        expect.objectContaining({ toolCallId: 'chat', status: 'succeeded' }),
        expect.objectContaining({ toolCallId: 'end', status: 'succeeded' }),
      ]),
    });
  });

  it.each([1, 3])('saves one model request for %i approvals, regardless of marker position', async count => {
    const ids = Array.from({ length: count }, (_, i) => String(i));
    const calls = ids.map(approval);
    const separate = await replay(ids.map(request), [calls, [end]]);
    const combined = await replay(ids.map(request), [[end, ...calls]]);
    expect(separate.prompts).toHaveLength(2);
    expect(combined.prompts).toHaveLength(1);
    expect(combined.respond).toHaveBeenCalledTimes(count);
    expect(combined.usage.inputTokens).toBe(100);
    expect(separate.usage.inputTokens).toBe(200);
  });

  it('does not accept a finish alongside an invalid business call', async () => {
    const { prompts, respond } = await replay([], [[end, { toolName: 'respond_permission', input: {} }], [end]]);
    expect(prompts[1]).toContain('Inspect results for: respond_permission');
    expect(respond).not.toHaveBeenCalled();
  });

  it('reports an incomplete exit if the SDK cannot advance after missing results', () => {
    const turn = new TurnFinish([]);
    turn.completeStep({
      toolCalls: [{ ...end, type: 'tool-call', toolCallId: 'end' }],
      toolResults: [],
    });
    expect(turn.accepted).toBe(false);
    expect(() => turn.assertComplete()).toThrow('finish_turn was not accepted');
  });

  it('accepts queued messages even on user input', async () => {
    const { prompts } = await replay([{ type: 'input' } as ControllerSignal], [
      [{ toolName: 'chat_worker', input: { workerId: 'w', message: 'wait' } }, end],
    ], { chat_worker: chatWorkerTool({ sendMessageToWorker: () => 'queued' }) });
    expect(prompts).toHaveLength(1);
  });

  it('tracks unanswered inquiries across steps without repeating approvals', async () => {
    const { prompts, respond } = await replay([
      request('a'), { type: 'worker_inquiry', payload: { inquiryId: 'b' } } as ControllerSignal,
    ], [[approval('a'), end], [end, { toolName: 'respond_inquiry', input: { inquiryId: 'b', answer: 'ok' } }]],
    { respond_inquiry: respondInquiryTool({ respondInquiry: () => 'answered' }) });
    expect(prompts[1]).toContain('Still waiting: inquiry:b');
    expect(prompts[1]).toContain('controller rules');
    expect(respond).toHaveBeenCalledTimes(1);
  });

  it('does not retry an expired approval or leave it permanently pending', async () => {
    const { prompts } = await replay([request('a')], [[approval('a'), end], [end]], {
      respond_permission: respondPermissionTool({ respondPermission: () => 'expired' }),
    });
    expect(prompts[1]).toContain('Inspect results for: respond_permission');
    expect(prompts[1]).not.toContain('Still waiting');
  });

  it('vetoes plain text business failures without parsing the model text', async () => {
    const { prompts, recorder } = await replay([], [
      [end, { toolName: 'update_task', input: { taskId: 'missing', priority: 'high' } }], [end],
    ], { update_task: updateTaskTool({ updateTask: () => false }) });
    expect(prompts[1]).toContain('Inspect results for: update_task');
    expect(recorder.lookup('1')?.status).toBe('failed');
  });

  it.each([
    ['missing outcome', async () => 'ok'],
    ['explicit veto', controllerExecute('probe', async () => success('ok', false))],
    ['thrown error', controllerExecute('probe', async () => { throw new Error('oops'); })],
  ] as const)('continues after %s', async (_, execute) => {
    const { prompts } = await replay([], [[end, { toolName: 'probe', input: {} }], [end]], {
      probe: { ...finishTurnTool(), execute },
    });
    expect(prompts[1]).toContain('Inspect results for: probe');
  });
});
