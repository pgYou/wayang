import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { join } from 'node:path';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { WorkerAgent } from '@/services/agents/worker-agent';
import { SkillRegistry } from '@/services/skills/registry';
import { mockModel, createMockCtx, workerPersistence } from '@/__tests__/helpers';
import { MAX_PROGRESS_CHARS, PROGRESS_FALLBACK_MS } from '@/services/agents/progress-fallback';
import { EEntryType, type ToolChoice } from '@wayang-ai/protocol';
import type { ModelMessage } from 'ai';

// Empty registry shared across tests — workers need it for prompt building.
const skills = new SkillRegistry([]);

// Mock model-factory to avoid real SDK calls
vi.mock('../model-factory.js', () => ({
  createModel: () => ({}),
}));

// Mock streamText
vi.mock('ai', () => ({
  streamText: vi.fn(),
  stepCountIs: vi.fn((n: number) => n),
  hasToolCall: vi.fn((name: string) => name),
  tool: vi.fn((def: any) => def),
}));

import { streamText } from 'ai';
import { asParts } from './stream-parts';

import type { ResolvedModel } from '@/services/config/model-resolution';
import type { SystemContext } from '@/infra/system-context';
function mockStreamResponse(text: string, toolResults?: any[], stepsCount?: number) {
  vi.mocked(streamText).mockReturnValue({
    fullStream: asParts((async function* () { yield text; })()),
    text: Promise.resolve(text),
    toolResults: Promise.resolve(toolResults ?? []),
    usage: Promise.resolve({ inputTokens: 10, outputTokens: 5 }),
    ...(stepsCount !== undefined && { steps: Array.from({ length: stepsCount }) }),
  } as any);
}

/** Build a puppet worker the way the engine does: its persistence group comes from its own ctx. */
function makeWorker(
  model: ResolvedModel,
  ctx: SystemContext,
  registry: SkillRegistry,
  toolChoice?: ToolChoice,
  workspaceDir?: string,
): WorkerAgent {
  return new WorkerAgent(model, ctx, registry, workerPersistence(ctx), toolChoice, workspaceDir);
}

describe('WorkerAgent', () => {
  beforeEach(() => {
    vi.mocked(streamText).mockReset();
  });

  it('builds its system prompt for the workspace it executes in, not the process workspace', () => {
    const procDir = mkdtempSync(join(tmpdir(), 'wayang-worker-proc-'));
    const taskDir = mkdtempSync(join(tmpdir(), 'wayang-worker-task-'));
    const sessionDir = mkdtempSync(join(tmpdir(), 'wayang-worker-session-'));
    try {
      writeFileSync(join(procDir, 'AGENTS.md'), 'Rules of the PROCESS workspace.');
      writeFileSync(join(taskDir, 'AGENTS.md'), 'Rules of the TASK workspace.');

      // (provider, ctx, skills, toolChoice, workspaceDir) — the engine passes
      // the task's workspace here.
      const worker = makeWorker(
        mockModel,
        createMockCtx({ workspaceDir: procDir, sessionDir }),
        skills,
        undefined,
        taskDir,
      );

      expect(worker.workspaceDir).toBe(taskDir);
      const prompt = (worker as any).contextManager.getSystemPrompt() as string;
      expect(prompt).toContain(`- WorkspaceDir: ${taskDir}`);
      expect(prompt).not.toContain(`- WorkspaceDir: ${procDir}`);
      expect(prompt).toContain('Rules of the TASK workspace.');
      expect(prompt).not.toContain('Rules of the PROCESS workspace.');
    } finally {
      rmSync(procDir, { recursive: true, force: true });
      rmSync(taskDir, { recursive: true, force: true });
      rmSync(sessionDir, { recursive: true, force: true });
    }
  });

  it('should create worker with unique id', () => {
    const w1 = makeWorker(mockModel, createMockCtx(), skills);
    const w2 = makeWorker(mockModel, createMockCtx(), skills);
    expect(w1.id).not.toBe(w2.id);
  });

  it('should return completed result via complete() callback', () => {
    const worker = makeWorker(mockModel, createMockCtx(), skills);
    worker.complete('All done successfully');
    expect(worker['_terminalResult']).toEqual({ status: 'completed', summary: 'All done successfully' });
  });

  it('should return failed result via fail() callback', () => {
    const worker = makeWorker(mockModel, createMockCtx(), skills);
    worker.fail('Something went wrong');
    expect(worker['_terminalResult']).toEqual({ status: 'failed', error: 'Something went wrong' });
  });

  it('fails (never completed) when the loop ends without done/fail', async () => {
    mockStreamResponse('some text without calling done');

    const worker = makeWorker(mockModel, createMockCtx(), skills);
    const result = await worker.run(
      { id: 't-5', title: 'test', description: 'test', workerId: 'w-5', priority: 'normal', status: 'running', createdAt: Date.now() },
      {},
    );

    // v0.9.7: the worker never declared success, so this is a failure — the
    // leftover text is no longer promoted to a completed summary.
    expect(result.status).toBe('failed');
    expect(result.error).toContain('without done/fail');
  });

  // issue #131: the loop's natural ending is classified instead of always
  // failing. C1-C5 (worker-agent.ts): no done/fail, finishReason 'stop', no
  // tool calls on the final step, cap not hit, final text ≥ 8 after trim.
  describe('natural-finish classification (issue #131)', () => {
    beforeEach(() => {
      vi.mocked(streamText).mockReset();
    });

    const task = (id: string) => ({
      id, title: `Task ${id}`, description: 'do the work', workerId: `w-${id}`,
      priority: 'normal' as const, status: 'running' as const, createdAt: Date.now(),
    });

    /**
     * Drive a run whose steps fire onStepFinish with the given events; the
     * loop-level aggregate mirrors the SDK's whole-run semantics (text is the
     * steps' text concatenated, toolResults span the run, steps is a count).
     */
    function mockSteps(
      steps: Array<{ text: string; finishReason?: string; toolCalls?: unknown[]; toolResults?: unknown[] }>,
      aggregate?: { text?: string; stepsCount?: number },
    ) {
      const allText = steps.map((s) => s.text).join('');
      vi.mocked(streamText).mockImplementation(((opts: any) => {
        for (const s of steps) {
          opts.onStepFinish?.({
            text: s.text,
            usage: { inputTokens: 10, outputTokens: 5 },
            ...(s.finishReason !== undefined && { finishReason: s.finishReason }),
            ...(s.toolCalls && { toolCalls: s.toolCalls }),
            ...(s.toolResults && { toolResults: s.toolResults }),
          });
        }
        return {
          fullStream: asParts((async function* () { yield allText; })()),
          text: Promise.resolve(aggregate?.text ?? allText),
          toolResults: Promise.resolve([]),
          usage: Promise.resolve({ inputTokens: 10, outputTokens: 5 }),
          ...(aggregate?.stepsCount !== undefined && { steps: Array.from({ length: aggregate.stepsCount }) }),
        } as any;
      }) as any);
    }

    it('T1: natural stop, valid final text, no tools, uncapped → completed with the verbatim text and the annotation', async () => {
      const finalText = 'All files audited and the final report is ready.';
      mockSteps([{ text: finalText, finishReason: 'stop' }]);
      const worker = makeWorker(mockModel, createMockCtx(), skills);
      const result = await worker.run(task('nf-1'), {});
      expect(result).toEqual({
        status: 'completed',
        // Verbatim — no trim, no prefix, nothing mixed in.
        summary: finalText,
        completionSource: 'natural',
        finishReason: 'stop',
        finalTextChars: finalText.length,
      });
    });

    it('T2: multi-step run → summary is ONLY the last step text, never the whole-run concatenation', async () => {
      const step1Text = 'Reading the repository layout before deciding.';
      const step2Text = 'The audit finished: every entry was verified against the spec.';
      mockSteps(
        [
          {
            text: step1Text,
            finishReason: 'tool-calls',
            toolCalls: [{ toolCallId: 'tc-1', toolName: 'read_file', args: '{}' }],
            toolResults: [{ toolCallId: 'tc-1', toolName: 'read_file', result: 'ok' }],
          },
          { text: step2Text, finishReason: 'stop' },
        ],
        // The SDK's loop-level text is every step's text concatenated — the
        // classified summary must NOT be that (issue: 1,818 vs 2,742).
        { text: step1Text + step2Text, stepsCount: 2 },
      );
      const worker = makeWorker(mockModel, createMockCtx(), skills);
      const result = await worker.run(task('nf-2'), {});
      expect(result.status).toBe('completed');
      expect(result.summary).toBe(step2Text);
      expect(result.summary).not.toBe(step1Text + step2Text);
      expect(result.steps).toBe(2);
      expect(result.finalTextChars).toBe(step2Text.length);
    });

    it('T3: exactly 8 chars after trim passes; 7 or less fails', async () => {
      mockSteps([{ text: '12345678', finishReason: 'stop' }]);
      const at = await makeWorker(mockModel, createMockCtx(), skills).run(task('nf-3a'), {});
      expect(at.status).toBe('completed');
      expect(at.summary).toBe('12345678');

      mockSteps([{ text: '1234567', finishReason: 'stop' }]);
      const below = await makeWorker(mockModel, createMockCtx(), skills).run(task('nf-3b'), {});
      expect(below.status).toBe('failed');
      expect(below.error).toContain('without done/fail');
    });

    it('T3: empty or whitespace-only final text fails (the trim bar is on content, not raw length)', async () => {
      for (const text of ['', '        ']) {
        mockSteps([{ text, finishReason: 'stop' }]);
        const result = await makeWorker(mockModel, createMockCtx(), skills).run(task('nf-3c'), {});
        expect(result.status).toBe('failed');
        expect(result.error).toContain('without done/fail');
      }
    });

    it('T3: punctuation-only text counts by length — 8 marks pass (conservative, per issue #131 definition)', async () => {
      mockSteps([{ text: '!!!!!!!!', finishReason: 'stop' }]);
      const result = await makeWorker(mockModel, createMockCtx(), skills).run(task('nf-3d'), {});
      expect(result.status).toBe('completed');
      expect(result.summary).toBe('!!!!!!!!');
    });

    it('T4: a final step WITH tool calls stays failed', async () => {
      mockSteps([
        {
          text: 'the text is long enough to pass the bar',
          finishReason: 'stop',
          // finishReason 'stop' with a tool call in the same step: C3 must
          // fail on the tool-call count, not trust the reason alone.
          toolCalls: [{ toolCallId: 'tc-1', toolName: 'update_progress', args: '{}' }],
          toolResults: [{ toolCallId: 'tc-1', toolName: 'update_progress', result: 'ok' }],
        },
      ]);
      const result = await makeWorker(mockModel, createMockCtx(), skills).run(task('nf-4a'), {});
      expect(result.status).toBe('failed');
      expect(result.error).toContain('without done/fail');
    });

    it('T4: an external abort after a classifiable step still returns "Aborted" (abort sits above the classification)', async () => {
      const finalText = 'a valid final report that would classify as completed';
      vi.mocked(streamText).mockImplementation(((opts: any) => {
        opts.onStepFinish?.({ text: finalText, usage: { inputTokens: 10, outputTokens: 5 }, finishReason: 'stop' });
        return {
          fullStream: asParts((async function* () { yield finalText; })()),
          text: Promise.resolve(finalText),
          toolResults: Promise.resolve([]),
          usage: Promise.resolve({ inputTokens: 10, outputTokens: 5 }),
        } as any;
      }) as any);
      const worker = makeWorker(mockModel, createMockCtx(), skills);
      const runPromise = worker.run(task('nf-4b'), {});
      // Abort lands between the step and the loop's resolution — the same
      // instant the real external cancel would.
      worker.abort();
      const result = await runPromise;
      expect(result.status).toBe('failed');
      expect(result.error).toBe('Aborted');
    });

    it('T5: finishReason other than stop fails — length, other, unknown, missing', async () => {
      for (const finishReason of ['length', 'other', 'unknown', undefined]) {
        mockSteps([{ text: 'text long enough for the bar', ...(finishReason !== undefined && { finishReason }) }]);
        const result = await makeWorker(mockModel, createMockCtx(), skills).run(task('nf-5'), {});
        expect(result.status).toBe('failed');
        expect(result.error).toContain('without done/fail');
        expect(result.completionSource).toBeUndefined();
      }
    });

    it('T6: hitting the step cap fails even with a valid stop and text — message unchanged', async () => {
      mockSteps([{ text: 'the full report was delivered right at the cap', finishReason: 'stop' }], { stepsCount: 2 });
      const worker = makeWorker(
        mockModel,
        createMockCtx({ config: { providers: {}, controller: {}, worker: { maxTurns: 2 } } as any }),
        skills,
      );
      const result = await worker.run(task('nf-6'), {});
      expect(result.status).toBe('failed');
      expect(result.error).toContain('Reached step limit 2 without done/fail (finishReason=');
    });

    it('T7: explicit done/fail results are unchanged and carry no annotation', async () => {
      // done: the tool callback writes the terminal result mid-run; the run
      // must return exactly what it wrote — nothing about the classification.
      const doneWorker = makeWorker(mockModel, createMockCtx(), skills);
      vi.mocked(streamText).mockImplementation(((_opts: any) => {
        doneWorker.complete('Task finished');
        return {
          fullStream: asParts((async function* () { yield 'partial text'; })()),
          text: Promise.resolve('partial text'),
          toolResults: Promise.resolve([]),
          usage: Promise.resolve({ inputTokens: 10, outputTokens: 5 }),
        } as any;
      }) as any);
      const doneResult = await doneWorker.run(task('nf-7a'), {});
      expect(doneResult).toEqual({ status: 'completed', summary: 'Task finished' });

      const failWorker = makeWorker(mockModel, createMockCtx(), skills);
      vi.mocked(streamText).mockImplementation(((_opts: any) => {
        failWorker.fail('Something went wrong');
        return {
          fullStream: asParts((async function* () { yield ''; })()),
          text: Promise.resolve(''),
          toolResults: Promise.resolve([]),
          usage: Promise.resolve({ inputTokens: 10, outputTokens: 5 }),
        } as any;
      }) as any);
      const failResult = await failWorker.run(task('nf-7b'), {});
      expect(failResult).toEqual({ status: 'failed', error: 'Something went wrong' });
    });

    it('T8: no step ever completed (_lastStep null, steps undefined) → failed even with loop-level text', async () => {
      // mockStreamResponse fires NO onStepFinish — the loop's aggregate has
      // text, but no sealed step exists to classify.
      mockStreamResponse('a long enough text that would pass the bar');
      const result = await makeWorker(mockModel, createMockCtx(), skills).run(task('nf-8'), {});
      expect(result.status).toBe('failed');
      expect(result.error).toContain('without done/fail');
    });
  });


  it('arms no step condition when maxTurns is unset, and passes a configured cap through (Infinity is not truncated)', async () => {
    // Unset → unlimited → collectLoop receives maxSteps: undefined (no
    // stepCountIs condition is armed at all — resolveMaxTurns folded
    // Infinity away before it could reach the SDK).
    const uncapped = makeWorker(mockModel, createMockCtx(), skills);
    const uncappedSpy = vi
      .spyOn(uncapped as any, 'collectLoop')
      .mockResolvedValue({ text: 'x', steps: 1 } as any);
    await uncapped.run(
      { id: 't-mt1', title: 'test', description: 'test', workerId: 'w-mt1', priority: 'normal', status: 'running', createdAt: Date.now() },
      {},
    );
    expect((uncappedSpy.mock.calls[0][0] as { maxSteps?: number }).maxSteps).toBeUndefined();

    // A valid positive integer reaches the loop as-is.
    const capped = makeWorker(
      mockModel,
      createMockCtx({ config: { providers: {}, controller: {}, worker: { maxTurns: 4 } } as any }),
      skills,
    );
    const cappedSpy = vi
      .spyOn(capped as any, 'collectLoop')
      .mockResolvedValue({ text: 'x', steps: 1 } as any);
    await capped.run(
      { id: 't-mt2', title: 'test', description: 'test', workerId: 'w-mt2', priority: 'normal', status: 'running', createdAt: Date.now() },
      {},
    );
    expect((cappedSpy.mock.calls[0][0] as { maxSteps?: number }).maxSteps).toBe(4);
  });

  it('reports failure with the step limit when a small configured cap is exhausted', async () => {
    mockStreamResponse('ran out of budget', [], 2);

    const worker = makeWorker(
      mockModel,
      createMockCtx({ config: { providers: {}, controller: {}, worker: { maxTurns: 2 } } as any }),
      skills,
    );
    const result = await worker.run(
      { id: 't-mt3', title: 'test', description: 'test', workerId: 'w-mt3', priority: 'normal', status: 'running', createdAt: Date.now() },
      {},
    );

    expect(result.status).not.toBe('completed');
    expect(result.status).toBe('failed');
    expect(result.error).toContain('Reached step limit 2');
  });

  it('should default toolChoice to auto when not configured', async () => {
    mockStreamResponse('some text');

    const worker = makeWorker(mockModel, createMockCtx(), skills);
    await worker.run(
      { id: 't-tc1', title: 'test', description: 'test', workerId: 'w-tc1', priority: 'normal', status: 'running', createdAt: Date.now() },
      {},
    );

    // 'required' is rejected by thinking endpoints (DeepSeek/GLM) with HTTP 400,
    // so the safe default lets the model decide; done/fail is prompt-enforced
    expect(vi.mocked(streamText).mock.calls[0][0]).toMatchObject({ toolChoice: 'auto' });
  });

  it('should pass configured toolChoice through to the LLM call', async () => {
    mockStreamResponse('some text');

    const worker = makeWorker(mockModel, createMockCtx(), skills, 'auto');
    await worker.run(
      { id: 't-tc2', title: 'test', description: 'test', workerId: 'w-tc2', priority: 'normal', status: 'running', createdAt: Date.now() },
      {},
    );

    expect(vi.mocked(streamText).mock.calls[0][0]).toMatchObject({ toolChoice: 'auto' });
  });

  it('should return failed when abort signal is already set before run', async () => {
    mockStreamResponse('');

    const worker = makeWorker(mockModel, createMockCtx(), skills);
    worker.abort();

    const result = await worker.run(
      { id: 't-6', title: 'test', description: 'test', workerId: 'w-6', priority: 'normal', status: 'running', createdAt: Date.now() },
      {},
    );

    expect(result.status).toBe('failed');
    expect(result.error).toBe('Aborted');
  });

  it('should return terminal result when complete() called via done tool', async () => {
    const worker = makeWorker(mockModel, createMockCtx(), skills);

    // Simulate: LLM calls done tool → complete() is invoked during stream
    vi.mocked(streamText).mockImplementation(((_opts: any) => {
      // Simulate the done tool callback being triggered during streaming
      worker.complete('Task finished');
      return {
        fullStream: asParts((async function* () {
          yield 'partial text';
        })()),
        text: Promise.resolve('partial text'),
        toolResults: Promise.resolve([]),
        usage: Promise.resolve({ inputTokens: 10, outputTokens: 5 }),
      };
    }) as any);

    const result = await worker.run(
      { id: 't-7', title: 'test', description: 'test', workerId: 'w-7', priority: 'normal', status: 'running', createdAt: Date.now() },
      {},
    );

    expect(result.status).toBe('completed');
    expect(result.summary).toBe('Task finished');
  });

  it('stamps workspaceSlug from the task workspace on every conversation entry', async () => {
    // Drive a step so a real assistant entry lands alongside the task prompt.
    vi.mocked(streamText).mockImplementation(((opts: any) => {
      opts.onStepFinish?.({
        text: 'step text',
        usage: { inputTokens: 1, outputTokens: 1 },
        finishReason: 'stop',
      });
      return {
        fullStream: asParts((async function* () { yield 'final'; })()),
        text: Promise.resolve('final'),
        toolResults: Promise.resolve([]),
        usage: Promise.resolve({ inputTokens: 10, outputTokens: 5 }),
      };
    }) as any);

    const tempDir = mkdtempSync(join(tmpdir(), 'wayang-wa-ws-'));
    try {
      const ctx = createMockCtx({ sessionDir: tempDir });
      const worker = makeWorker(mockModel, ctx, skills, undefined, tempDir);
      await worker.run(
        {
          id: 't-ws', title: 'test', description: 'workspace stamp',
          workerId: 'w-ws', priority: 'normal', status: 'running', createdAt: Date.now(),
          // The task carries its own registry identity (as add_task stamps it).
          workspace: { path: tempDir, slug: 'task-workspace-slug' },
        },
        {},
      );

      const conversation = worker.getConversationList().readAll();
      expect(conversation.length).toBeGreaterThanOrEqual(2);
      for (const entry of conversation) {
        expect(entry.workspaceSlug).toBe('task-workspace-slug');
      }
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('should write the session id (not the worker id) on conversation entries', async () => {
    // Fire onStepFinish so an assistant entry lands in the conversation
    vi.mocked(streamText).mockImplementation(((opts: any) => {
      opts.onStepFinish?.({
        text: 'step text',
        usage: { inputTokens: 1, outputTokens: 1 },
        finishReason: 'stop',
      });
      return {
        fullStream: asParts((async function* () { yield 'final text'; })()),
        text: Promise.resolve('final text'),
        toolResults: Promise.resolve([]),
        usage: Promise.resolve({ inputTokens: 10, outputTokens: 5 }),
      };
    }) as any);

    const tempDir = mkdtempSync(join(tmpdir(), 'wayang-wa-sid-'));
    try {
      // Mock ctx sessionId is 'test-session' — every entry must carry it
      const ctx = createMockCtx({ sessionDir: tempDir });
      const worker = makeWorker(mockModel, ctx, skills);
      await worker.run(
        { id: 't-sid', title: 'test', description: 'test session id', workerId: 'w-sid', priority: 'normal', status: 'running', createdAt: Date.now() },
        {},
      );

      const conversation = worker.getConversationList().readAll();
      expect(conversation.length).toBeGreaterThanOrEqual(2);
      const types = new Set(conversation.map((e) => e.type));
      expect(types.has(EEntryType.User)).toBe(true);
      expect(types.has(EEntryType.Assistant)).toBe(true);
      for (const entry of conversation) {
        expect(entry.sessionId).toBe('test-session');
        expect(entry.sessionId).not.toBe(worker.id);
      }
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

/**
 * Controller-message injection through the real wiring (worker + prepareStep),
 * driven by a streamText fake that mirrors the SDK step loop:
 * step k's prepareStep sees [initialMessages, ...responseMessages of steps
 * 0..k-1] and an override applies to THAT request only — the loop re-derives
 * the base each step and never absorbs the override.
 */
describe('WorkerAgent controller-message injection', () => {
  beforeEach(() => {
    vi.mocked(streamText).mockReset();
  });

  /**
   * Install the fake step loop. `deliver(run, step)` runs right before the
   * given step's prepareStep — the message-arrival point. Records every
   * step's request messages plus each run's initial messages.
   */
  function mockStepLoop(opts: {
    replies: string[];
    deliver?: (run: number, step: number) => void;
  }) {
    const captured: {
      /** Initial messages of each streamText call (one per worker run). */
      initials: ModelMessage[][];
      /** Request messages of every step across runs, in order. */
      requests: ModelMessage[][];
      /** Whether prepareStep returned an override for each step. */
      overridden: boolean[];
    } = { initials: [], requests: [], overridden: [] };

    vi.mocked(streamText).mockImplementation(((streamOpts: any) => {
      captured.initials.push(streamOpts.messages);
      const responseMessages: ModelMessage[] = [];
      for (let step = 0; step < opts.replies.length; step++) {
        opts.deliver?.(captured.initials.length - 1, step);
        const stepInputMessages: ModelMessage[] = [...streamOpts.messages, ...responseMessages];
        const prepareResult = streamOpts.prepareStep?.({
          messages: stepInputMessages,
          steps: [],
          stepNumber: step,
          model: {},
          experimental_context: undefined,
        });
        captured.requests.push(prepareResult === undefined ? stepInputMessages : prepareResult.messages);
        captured.overridden.push(prepareResult !== undefined);
        // The step's reply lands in the conversation (like a real step) and
        // becomes a response message for the steps that follow.
        streamOpts.onStepFinish?.({
          text: opts.replies[step],
          usage: { inputTokens: 10, outputTokens: 5 },
          finishReason: 'stop',
        });
        responseMessages.push({ role: 'assistant', content: opts.replies[step] });
      }
      const last = opts.replies[opts.replies.length - 1] ?? '';
      return {
        fullStream: asParts((async function* () { yield last; })()),
        text: Promise.resolve(last),
        toolResults: Promise.resolve([]),
        usage: Promise.resolve({ inputTokens: 10, outputTokens: 5 }),
      } as any;
    }) as any);

    return captured;
  }

  const task = (id: string, description: string) => ({
    id, title: `Task ${id}`, description, workerId: `w-${id}`,
    priority: 'normal' as const, status: 'running' as const, createdAt: Date.now(),
  });

  const user = (text: string): ModelMessage => ({ role: 'user', content: text });
  const assistant = (text: string): ModelMessage => ({ role: 'assistant', content: text });

  /** User entries in the conversation that carry the given controller text. */
  function controllerEntries(worker: WorkerAgent, rawContent: string) {
    const text = `[Controller message] ${rawContent}`;
    return worker.getConversationList().readAll().filter(
      (e) => e.type === EEntryType.User && (e as any).message?.content === text,
    );
  }

  it('delivers a mid-run message once, before the reply of the step it arrived in (entry written once)', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'wayang-inj-'));
    try {
      const ctx = createMockCtx({ sessionDir: tempDir });
      // Holder: the deliver callback must reference the worker before the
      // test can construct it.
      const w: { current?: WorkerAgent } = {};
      const captured = mockStepLoop({
        replies: ['r0', 'r1', 'r2', 'r3'],
        deliver: (run, step) => {
          if (run === 0 && step === 2) w.current!.acceptMessage('switch to plan B');
        },
      });

      w.current = makeWorker(mockModel, ctx, skills);
      await w.current.run(task('inj-1', 'do the thing'), {});
      const worker = w.current;

      const ctrl = user('[Controller message] switch to plan B');
      // Step 2 (arrival): tail of the conversation the model replies to.
      // Step 3: exactly once, before r2 — the reply of the arrival step.
      expect(captured.requests).toEqual([
        [user('do the thing')],
        [user('do the thing'), assistant('r0')],
        [user('do the thing'), assistant('r0'), assistant('r1'), ctrl],
        [user('do the thing'), assistant('r0'), assistant('r1'), ctrl, assistant('r2')],
      ]);
      expect(captured.overridden).toEqual([false, false, true, true]);

      // The conversation entry is written exactly once — re-merging the
      // message into later steps' requests never duplicates it.
      const entries = controllerEntries(worker, 'switch to plan B');
      expect(entries).toHaveLength(1);
      // And its position mirrors the prompt: between r1 and r2.
      const conversation = worker.getConversationList().readAll();
      const contents = conversation.map((e) => (e as any).message.content as string);
      expect(contents).toEqual(['do the thing', 'r0', 'r1', '[Controller message] switch to plan B', 'r2', 'r3']);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('rebuilds the message from the conversation on the next stage — present once, not re-injected', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'wayang-inj-2-'));
    try {
      const ctx = createMockCtx({ sessionDir: tempDir });
      const w: { current?: WorkerAgent } = {};
      const captured = mockStepLoop({
        replies: ['s0', 's1', 's2'],
        deliver: (run, step) => {
          if (run === 0 && step === 1) w.current!.acceptMessage('remember the constraint');
        },
      });

      w.current = makeWorker(mockModel, ctx, skills);
      await w.current.run(task('inj-2a', 'first stage'), {});
      // Second stage on the same worker (assignToExistingWorker path): the
      // conversation carries forward, the inbox is empty.
      await w.current.run(task('inj-2b', 'second stage'), {});

      const ctrl = user('[Controller message] remember the constraint');
      // Run 2 initial messages: rebuilt from the conversation — the message
      // is there exactly once, in its conversation position (after s0, the
      // reply it preceded in run 1), plus the new stage prompt.
      expect(captured.initials[1]).toEqual([
        user('first stage'),
        assistant('s0'),
        ctrl,
        assistant('s1'),
        assistant('s2'),
        user('second stage'),
      ]);

      // Run 2 steps: fast path — the injection hook never re-adds the message
      // (it lives in the initial messages now, not the inbox).
      const run2Requests = captured.requests.slice(3);
      expect(run2Requests[0]).toEqual([
        user('first stage'), assistant('s0'), ctrl, assistant('s1'), assistant('s2'), user('second stage'),
      ]);
      expect(run2Requests[1]).toEqual([
        user('first stage'), assistant('s0'), ctrl, assistant('s1'), assistant('s2'), user('second stage'), assistant('s0'),
      ]);
      expect(captured.overridden.slice(3)).toEqual([false, false, false]);

      // Still exactly one conversation entry for the message.
      expect(controllerEntries(w.current!, 'remember the constraint')).toHaveLength(1);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('sends byte-identical messages when no controller message ever arrives', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'wayang-inj-3-'));
    try {
      const ctx = createMockCtx({ sessionDir: tempDir });
      const captured = mockStepLoop({ replies: ['r0', 'r1', 'r2'] });

      const worker = makeWorker(mockModel, ctx, skills);
      await worker.run(task('inj-3', 'quiet task'), {});

      expect(captured.requests).toEqual([
        [user('quiet task')],
        [user('quiet task'), assistant('r0')],
        [user('quiet task'), assistant('r0'), assistant('r1')],
      ]);
      expect(captured.overridden).toEqual([false, false, false]);
      expect(controllerEntries(worker, 'irrelevant')).toHaveLength(0);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

describe('WorkerAgent progress fallback (the shared 3-minute idle rule)', () => {
  beforeEach(() => {
    vi.mocked(streamText).mockReset();
    vi.useFakeTimers();
    vi.setSystemTime(0);
  });
  afterEach(() => { vi.useRealTimers(); });

  const TASK = { id: 't-pf', title: 'progress', description: 'test', workerId: 'w-pf', priority: 'normal', status: 'running', createdAt: 0 } as const;

  /**
   * A run that finishes ONE step with `text` (onStepFinish → the text is
   * sealed as the fallback candidate) and then parks mid-stream until
   * released — the model is "thinking" about its next step, so the run stays
   * in flight. Advancing stays under the 5-minute LLM watchdog on purpose.
   */
  function parkedStep(text: string): () => void {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    vi.mocked(streamText).mockImplementation(((opts: any) => {
      const stream = (async function* () {
        yield text;
        opts.onStepFinish?.({ text, usage: { inputTokens: 1, outputTokens: 1 }, finishReason: 'stop' });
        await gate;
      })();
      return {
        fullStream: asParts(stream),
        text: Promise.resolve(text),
        toolResults: Promise.resolve([]),
        usage: Promise.resolve({ inputTokens: 10, outputTokens: 5 }),
      };
    }) as any);
    return release;
  }

  /** Let the mocked stream deliver its chunks and the step finish. */
  const flush = async () => { for (let i = 0; i < 4; i++) await vi.advanceTimersByTimeAsync(0); };

  it('no per-step forwarding: the step text is reported once after 3 minutes, clipped to 200 characters (JS .length)', async () => {
    const release = parkedStep('𝄞'.repeat(MAX_PROGRESS_CHARS / 2 + 50));
    const worker = makeWorker(mockModel, createMockCtx(), skills);
    const onProgress = vi.fn();
    const runPromise = worker.run({ ...TASK }, {}, onProgress);
    await flush();

    // The step finished with text — nothing is forwarded any more.
    expect(onProgress).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(PROGRESS_FALLBACK_MS - 1);
    expect(onProgress).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(onProgress).toHaveBeenCalledTimes(1);
    expect(onProgress).toHaveBeenCalledWith('𝄞'.repeat(MAX_PROGRESS_CHARS / 2));

    // The fallback restarted the window: nothing new sealed → nothing more.
    await vi.advanceTimersByTimeAsync(119_000);
    expect(onProgress).toHaveBeenCalledTimes(1);

    release();
    await runPromise;
  });

  it('an explicit update_progress reports at once, covers the earlier text and resets the silence window', async () => {
    const release = parkedStep('text sealed before the call');
    const worker = makeWorker(mockModel, createMockCtx(), skills);
    const onProgress = vi.fn();
    const runPromise = worker.run({ ...TASK }, {}, onProgress);
    await flush();

    await vi.advanceTimersByTimeAsync(PROGRESS_FALLBACK_MS - 30_000);
    expect(worker.reportProgress('explicit progress')).toBe(true);
    expect(onProgress).toHaveBeenCalledTimes(1);
    expect(onProgress).toHaveBeenCalledWith('explicit progress');

    // The ORIGINAL window would have expired here — the explicit call moved it.
    await vi.advanceTimersByTimeAsync(30_000);
    expect(onProgress).toHaveBeenCalledTimes(1);
    // Nothing new is sealed, and the covered text is never replayed.
    await vi.advanceTimersByTimeAsync(100_000);
    expect(onProgress).toHaveBeenCalledTimes(1);

    release();
    await runPromise;
  });

  it('reportProgress declines outside a run and after abort (the engine then emits directly)', async () => {
    expect(makeWorker(mockModel, createMockCtx(), skills).reportProgress('no run')).toBe(false);

    const release = parkedStep('some text');
    const worker = makeWorker(mockModel, createMockCtx(), skills);
    const onProgress = vi.fn();
    const runPromise = worker.run({ ...TASK }, {}, onProgress);
    await flush();
    worker.abort();
    expect(worker.reportProgress('too late')).toBe(false);
    expect(onProgress).not.toHaveBeenCalled();
    release();
    await runPromise;
  });

  it('nothing is reported once the run has ended', async () => {
    vi.mocked(streamText).mockImplementation(((opts: any) => {
      opts.onStepFinish?.({ text: 'final words', usage: { inputTokens: 1, outputTokens: 1 }, finishReason: 'stop' });
      return {
        fullStream: asParts((async function* () { yield 'final words'; })()),
        text: Promise.resolve('final words'),
        toolResults: Promise.resolve([]),
        usage: Promise.resolve({ inputTokens: 10, outputTokens: 5 }),
      };
    }) as any);
    const worker = makeWorker(mockModel, createMockCtx(), skills);
    const onProgress = vi.fn();
    await worker.run({ ...TASK }, {}, onProgress); // ends without done/fail
    await vi.advanceTimersByTimeAsync(PROGRESS_FALLBACK_MS);
    expect(onProgress).not.toHaveBeenCalled();
  });
});
