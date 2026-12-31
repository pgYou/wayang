import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { join } from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { ClaudeCodeWorker } from '@/services/agents/claude-code-worker';
import type { WorkerConfig, TaskDetail } from '@wayang-ai/protocol';
import type { ConversationEntry } from '@wayang-ai/protocol/types/conversation';
import { SkillRegistry } from '@/services/skills/registry';
import { summarizeTranscript } from '@/services/worker-transcript';
import { readJsonlLines } from '@/infra/persistence/jsonl-append-only-list';
import { createMockCtx, workerPersistence } from '@/__tests__/helpers';
import { MAX_PROGRESS_CHARS, PROGRESS_FALLBACK_MS, buildProgressEmptyError, buildProgressTooLongError } from '@/services/agents/progress-fallback';

// Empty registry — worker needs it for prompt building.
const skills = new SkillRegistry([]);

// Mock the Claude Agent SDK. createSdkMcpServer hands the server definition
// back unchanged so the tests can drive the injected tool handlers.
vi.mock('@anthropic-ai/claude-agent-sdk', () => ({
  query: vi.fn(),
  createSdkMcpServer: vi.fn((def: unknown) => def),
}));

// cliPath resolution + the --version probe touch the real filesystem / spawn a
// process; stub both so the suite stays hermetic (covered in claude-code-cli.test.ts).
vi.mock('@/services/agents/claude-code-worker/worker-cli', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/agents/claude-code-worker/worker-cli')>()),
  resolveClaudeCli: vi.fn(() => '/fake/claude'),
  probeCliVersion: vi.fn(async () => undefined),
}));

import { query } from '@anthropic-ai/claude-agent-sdk';

const mockQuery = vi.mocked(query);

import type { ResolvedModel } from '@/services/config/model-resolution';
// --- Helpers ---

const config: WorkerConfig = {
  type: 'claude-code',
  description: 'Test worker',
  maxTurns: 5,
};

import type { SystemContext } from '@/infra/system-context';
const makeTask = (overrides?: Partial<TaskDetail>): TaskDetail & { workerId: string } => ({
  id: 't-1',
  title: 'Test',
  description: 'Write a hello world function',
  priority: 'normal',
  status: 'pending',
  createdAt: Date.now(),
  workerId: 'cw-test',
  ...overrides,
});

async function* asyncYield<T>(items: T[]): AsyncGenerator<T> {
  for (const item of items) yield item;
}

// SDK message helpers
function makeAssistantMessage(text: string) {
  return {
    type: 'assistant' as const,
    message: {
      role: 'assistant' as const,
      content: [{ type: 'text' as const, text }],
      usage: { input_tokens: 100, output_tokens: 50 },
    },
  };
}

/** Assistant message with text and/or tool_use blocks (content-block array). */
function makeToolUseMessage(opts: {
  text?: string;
  calls: Array<{ id: string; name: string; input?: unknown }>;
}) {
  const content: Array<Record<string, unknown>> = [];
  if (opts.text !== undefined) content.push({ type: 'text', text: opts.text });
  for (const call of opts.calls) {
    content.push({ type: 'tool_use', id: call.id, name: call.name, input: call.input ?? {} });
  }
  return {
    type: 'assistant' as const,
    message: {
      role: 'assistant' as const,
      content,
      usage: { input_tokens: 100, output_tokens: 50 },
    },
  };
}

/** SDK user message carrying tool_result blocks for earlier tool_use ids. */
function makeToolResultUserMessage(
  results: Array<{ toolUseId: string; content?: string | Array<unknown>; isError?: boolean }>,
) {
  return {
    type: 'user' as const,
    message: {
      role: 'user' as const,
      content: results.map((r) => ({
        type: 'tool_result' as const,
        tool_use_id: r.toolUseId,
        ...(r.content !== undefined && { content: r.content }),
        ...(r.isError !== undefined && { is_error: r.isError }),
      })),
    },
    parent_tool_use_id: null,
  };
}

function makeSuccessResult(result: string) {
  return {
    type: 'result' as const,
    subtype: 'success' as const,
    result,
    usage: { input_tokens: 200, output_tokens: 100 },
    total_cost_usd: 0.05,
    num_turns: 2,
    duration_ms: 3000,
    errors: [],
  };
}

function makeErrorResult(error: string) {
  return {
    type: 'result' as const,
    subtype: 'error' as const,
    result: '',
    usage: { input_tokens: 100, output_tokens: 20 },
    total_cost_usd: 0.01,
    num_turns: 1,
    duration_ms: 1000,
    errors: [error],
  };
}

// --- Tests ---

/** Build a claude-code worker the way the engine does: its persistence group comes from its own ctx. */
function makeClaudeWorker(
  config: WorkerConfig,
  sessionDir: string,
  workspaceDir: string,
  ctx: SystemContext,
  registry: SkillRegistry,
  model?: ResolvedModel,
): ClaudeCodeWorker {
  return new ClaudeCodeWorker(config, sessionDir, workspaceDir, ctx, registry, workerPersistence(ctx), model);
}

describe('ClaudeCodeWorker', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'wayang-ccw-test-'));
    mockQuery.mockReset();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    rmSync(tempDir, { recursive: true, force: true });
  });

  function createWorker(cfg: WorkerConfig = config) {
    return makeClaudeWorker(cfg, tempDir, tempDir, createMockCtx({ sessionDir: tempDir, workspaceDir: tempDir } as any), skills);
  }

  it('should have a valid id', () => {
    const worker = createWorker();
    // The instance takes the id of its persistence group (issue #124).
    expect(worker.id).toMatch(/^w-test-\d+$/);
  });

  it('should return state from getState', () => {
    const worker = createWorker();
    expect(worker.getState()).toBeDefined();
  });

  it('should return completed result on success', async () => {
    const messages = [
      makeAssistantMessage('Working on it...'),
      makeSuccessResult('Done! Created hello.py'),
    ];
    mockQuery.mockReturnValue(asyncYield(messages) as any);

    const worker = createWorker();
    const result = await worker.run(makeTask(), {});

    expect(result.status).toBe('completed');
    expect(result.summary).toBe('Done! Created hello.py');
  });

  it('stamps workspaceSlug from the task workspace on conversation entries', async () => {
    mockQuery.mockReturnValue(asyncYield([makeSuccessResult('done')]) as any);

    const worker = createWorker();
    await worker.run(makeTask({ workspace: { path: tempDir, slug: 'cc-task-ws' } }), {});

    const conversation = worker.getConversationList().readAll();
    expect(conversation.length).toBeGreaterThan(0);
    for (const entry of conversation) {
      expect(entry.workspaceSlug).toBe('cc-task-ws');
    }
  });

  it('should return failed result on error result', async () => {
    const messages = [makeErrorResult('Command not found')];
    mockQuery.mockReturnValue(asyncYield(messages) as any);

    const worker = createWorker();
    const result = await worker.run(makeTask(), {});

    expect(result.status).toBe('failed');
    expect(result.error).toContain('Command not found');
  });

  it('should return failed when no result received', async () => {
    mockQuery.mockReturnValue(asyncYield([]) as any);

    const worker = createWorker();
    const result = await worker.run(makeTask(), {});

    expect(result.status).toBe('failed');
    expect(result.error).toContain('No result received');
  });

  it('should return failed on query error', async () => {
    mockQuery.mockImplementation(() => {
      throw new Error('SDK connection failed');
    });

    const worker = createWorker();
    const result = await worker.run(makeTask(), {});

    expect(result.status).toBe('failed');
    expect(result.error).toContain('SDK connection failed');
  });

  it('a result cancels the pending fallback: the last assistant text (a duplicate of the result) is never reported', async () => {
    const onProgress = vi.fn();
    const messages = [
      makeAssistantMessage('Working...'),
      makeSuccessResult('Done'),
    ];
    mockQuery.mockReturnValue(asyncYield(messages) as any);

    const worker = createWorker();
    const result = await worker.run(makeTask(), {}, onProgress);

    // Long after the 3-minute window: nothing was reported.
    await vi.advanceTimersByTimeAsync(PROGRESS_FALLBACK_MS * 2);
    expect(onProgress).not.toHaveBeenCalled();
    expect(result.status).toBe('completed');
  });

  it('idle fallback: no per-message delivery; after 3 minutes the latest assistant text is reported once, clipped to 200 characters (JS .length)', async () => {
    const onProgress = vi.fn();
    let releaseStream!: () => void;
    const streamClosed = new Promise<void>((resolve) => { releaseStream = resolve; });
    async function* parkedStream() {
      yield makeAssistantMessage('first message');
      yield makeAssistantMessage('𝄞'.repeat(MAX_PROGRESS_CHARS / 2 + 50));
      await streamClosed;
    }
    mockQuery.mockReturnValue(parkedStream() as any);

    const worker = createWorker();
    const runPromise = worker.run(makeTask(), {}, onProgress);
    for (let i = 0; i < 4; i++) await vi.advanceTimersByTimeAsync(0);

    // Messages sealed — but nothing is forwarded per message any more.
    expect(onProgress).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(PROGRESS_FALLBACK_MS - 1);
    expect(onProgress).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(onProgress).toHaveBeenCalledTimes(1);
    expect(onProgress).toHaveBeenCalledWith('𝄞'.repeat(MAX_PROGRESS_CHARS / 2));

    // The fallback restarts the window: with nothing new sealed, nothing more.
    await vi.advanceTimersByTimeAsync(PROGRESS_FALLBACK_MS);
    expect(onProgress).toHaveBeenCalledTimes(1);

    releaseStream();
    await runPromise;
  });

  it('the injected update_progress MCP tool reports via onProgress and resets the idle window', async () => {
    const onProgress = vi.fn();
    let releaseStream!: () => void;
    const streamClosed = new Promise<void>((resolve) => { releaseStream = resolve; });
    async function* parkedStream() {
      yield makeAssistantMessage('sealed before the explicit call');
      await streamClosed;
    }
    mockQuery.mockReturnValue(parkedStream() as any);

    const worker = createWorker();
    const runPromise = worker.run(makeTask(), {}, onProgress);
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(0);

    // Drive the MCP tool handler directly — the mock SDK never calls it.
    const server = (mockQuery.mock.calls[0][0] as any).options.mcpServers.wayang;
    const tool = server.tools.find((t: { name: string }) => t.name === 'update_progress');
    expect(tool).toBeDefined();
    // Message-only surface: no percent anywhere.
    expect(Object.keys(tool.inputSchema.shape ?? tool.inputSchema)).toEqual(['message']);
    expect(tool.description).not.toContain('%');

    await vi.advanceTimersByTimeAsync(PROGRESS_FALLBACK_MS - 60_000);
    const out = await tool.handler({ message: 'explicit progress' });
    expect(out.isError).toBeUndefined();
    expect(out.content[0].text).toBe('Progress reported: explicit progress');
    expect(onProgress).toHaveBeenCalledTimes(1);
    expect(onProgress).toHaveBeenCalledWith('explicit progress');

    // The text sealed before the call is covered (never replayed), and the
    // window restarted AT the call: the original one would have expired 60s in.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(onProgress).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(PROGRESS_FALLBACK_MS);
    expect(onProgress).toHaveBeenCalledTimes(1);

    releaseStream();
    await runPromise;
  });

  it('the injected update_progress rejects a message over 200 characters (JS .length) with isError and reports nothing', async () => {
    const onProgress = vi.fn();
    let releaseStream!: () => void;
    const streamClosed = new Promise<void>((resolve) => { releaseStream = resolve; });
    async function* parkedStream() {
      // Park (no text at all) until released, then finish the turn.
      await streamClosed;
      yield makeSuccessResult('done');
    }
    mockQuery.mockReturnValue(parkedStream() as any);

    const worker = createWorker();
    const runPromise = worker.run(makeTask(), {}, onProgress);
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(0);

    const server = (mockQuery.mock.calls[0][0] as any).options.mcpServers.wayang;
    const tool = server.tools.find((t: { name: string }) => t.name === 'update_progress');
    const long = '字'.repeat(MAX_PROGRESS_CHARS + 1);
    const rejected = await tool.handler({ message: long });
    expect(rejected.isError).toBe(true);
    expect(rejected.content[0].text).toBe(buildProgressTooLongError(long));
    expect(rejected.content[0].text).toContain('201');
    expect(rejected.content[0].text).toContain('详细内容请在结束时使用 done/fail 工具上报');
    expect(onProgress).not.toHaveBeenCalled();

    // Exactly 200 passes.
    const accepted = await tool.handler({ message: '字'.repeat(MAX_PROGRESS_CHARS) });
    expect(accepted.isError).toBeUndefined();
    expect(onProgress).toHaveBeenCalledWith('字'.repeat(MAX_PROGRESS_CHARS));

    releaseStream();
    await runPromise;
  });

  it('the injected update_progress rejects an empty message with isError and reports nothing (shared rule)', async () => {
    const onProgress = vi.fn();
    let releaseStream!: () => void;
    const streamClosed = new Promise<void>((resolve) => { releaseStream = resolve; });
    async function* parkedStream() {
      await streamClosed;
      yield makeSuccessResult('done');
    }
    mockQuery.mockReturnValue(parkedStream() as any);

    const worker = createWorker();
    const runPromise = worker.run(makeTask(), {}, onProgress);
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(0);

    const server = (mockQuery.mock.calls[0][0] as any).options.mcpServers.wayang;
    const tool = server.tools.find((t: { name: string }) => t.name === 'update_progress');
    for (const bad of ['', undefined, 42]) {
      const rejected = await tool.handler({ message: bad });
      expect(rejected.isError).toBe(true);
      expect(rejected.content[0].text).toBe(buildProgressEmptyError());
    }
    expect(onProgress).not.toHaveBeenCalled();

    releaseStream();
    await runPromise;
  });

  // --- Multi-turn harness ---

  /**
   * Scripts query() the way the real SDK (0.2.x) runs a multi-turn session:
   * streamInput pulls the first prompt, then eagerly pulls the next one — which
   * parks inside the worker's iterator while its queue is empty — and the CLI
   * answers EVERY prompt with one turn, draining pulled prompts strictly
   * between turns. The controller message queued during turn 1 is handed over
   * at the parked pull, so the CLI runs it as turn 2 right after turn 1's
   * result — the path a real multi-turn run takes (a message racing in after
   * the result enters the same turn-2 state through the iterator's other
   * branch). Turn 2 texts are sealed on demand (sealText); release() ends
   * turn 2 with its own result.
   */
  function scriptTwoTurnRun() {
    const prompts: string[] = [];
    const pendingTexts: string[] = [];
    let textSealed: (() => void) | null = null;
    let markTurn1Text!: () => void;
    let markTurn2Open!: () => void;
    let released = false;
    const turn1Text = new Promise<void>((resolve) => { markTurn1Text = resolve; });
    const turn2Open = new Promise<void>((resolve) => { markTurn2Open = resolve; });
    const wake = () => { textSealed?.(); textSealed = null; };
    const sealText = (text: string) => { pendingTexts.push(text); wake(); };
    const release = () => { released = true; wake(); };

    mockQuery.mockImplementation(((args: any) => {
      const iterator = (args.prompt as AsyncIterable<{ message: { content: string } }>)[Symbol.asyncIterator]();
      async function* sdkStream() {
        const initial = await iterator.next();
        prompts.push(initial.value.message.content);
        let pull = iterator.next(); // streamInput's eager pull — parks while the queue is empty
        yield makeAssistantMessage('turn one text');
        markTurn1Text();
        const queued = await pull; // the controller message queued during turn 1
        prompts.push(queued.value.message.content);
        pull = iterator.next(); // parks again; turn 1's result wakes it → done (nothing queued)
        yield makeSuccessResult('turn one done');
        markTurn2Open(); // the CLI runs the parked prompt as turn 2
        for (;;) {
          if (pendingTexts.length > 0) { yield makeAssistantMessage(pendingTexts.shift()!); continue; }
          if (released) break;
          await new Promise<void>((resolve) => { textSealed = resolve; });
        }
        yield makeSuccessResult('turn two done');
        // Input closed after turn 1's result (nothing queued): the parked pull saw done.
        if (!(await pull).done) throw new Error('unexpected extra prompt');
      }
      return sdkStream();
    }) as any);

    return { prompts, turn1Text, turn2Open, sealText, release };
  }

  describe('multi-turn run: the progress fallback is reset per turn', () => {
    it('a queued message opens turn 2: the net is re-armed, turn 1 text is never replayed, turn 2 text fires once after 3 minutes', async () => {
      const onProgress = vi.fn();
      const cli = scriptTwoTurnRun();
      const worker = createWorker();
      const runPromise = worker.run(makeTask(), {}, onProgress);

      await vi.advanceTimersByTimeAsync(0);
      await cli.turn1Text; // turn 1 is running
      expect(worker.acceptMessage('also cover the error paths')).toBe(true);
      await cli.turn2Open; // turn 1's result landed; the CLI picked the parked prompt up
      expect(cli.prompts[1]).toBe('[Controller message] also cover the error paths');

      // Turn 2 is undecided: the gate is open and exactly one idle window is armed.
      expect((worker as any).progressGuardsOpen()).toBe(true);
      expect(vi.getTimerCount()).toBe(1);

      // Turn 1's text (a duplicate of its result) is not a turn-2 candidate:
      // a turn 2 that stays silent for a whole window reports nothing.
      await vi.advanceTimersByTimeAsync(PROGRESS_FALLBACK_MS);
      expect(onProgress).not.toHaveBeenCalled();

      const turn2Text = 'turn two: ' + '𝄞'.repeat(MAX_PROGRESS_CHARS);
      cli.sealText(turn2Text);
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(PROGRESS_FALLBACK_MS - 1);
      expect(onProgress).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(onProgress).toHaveBeenCalledTimes(1);
      // 'turn two: ' is 10 units + 200 astral chars (400 units) → clipped to 200 units = 95 astral chars.
      expect(onProgress).toHaveBeenCalledWith('turn two: ' + '𝄞'.repeat((MAX_PROGRESS_CHARS - 10) / 2));

      // The fire restarted the window: nothing new sealed → nothing more.
      await vi.advanceTimersByTimeAsync(PROGRESS_FALLBACK_MS);
      expect(onProgress).toHaveBeenCalledTimes(1);

      // The LAST result stays the result of record.
      cli.release();
      expect(await runPromise).toMatchObject({ status: 'completed', summary: 'turn two done' });
    });

    it('an explicit update_progress in turn 2 reports at once and restarts the silence window', async () => {
      const onProgress = vi.fn();
      const cli = scriptTwoTurnRun();
      const worker = createWorker();
      const runPromise = worker.run(makeTask(), {}, onProgress);
      await vi.advanceTimersByTimeAsync(0);
      await cli.turn1Text;
      worker.acceptMessage('also check the edge cases');
      await cli.turn2Open;
      cli.sealText('turn two draft');
      await vi.advanceTimersByTimeAsync(0);

      const server = (mockQuery.mock.calls[0][0] as any).options.mcpServers.wayang;
      const tool = server.tools.find((t: { name: string }) => t.name === 'update_progress');

      // Two minutes into turn 2's window an explicit report lands ...
      await vi.advanceTimersByTimeAsync(PROGRESS_FALLBACK_MS - 60_000);
      const out = await tool.handler({ message: 'turn two explicit progress' });
      expect(out.isError).toBeUndefined();
      expect(onProgress).toHaveBeenCalledTimes(1);
      expect(onProgress).toHaveBeenCalledWith('turn two explicit progress');

      // ... and restarts the window: the original one would have expired 60 s later.
      await vi.advanceTimersByTimeAsync(60_000);
      expect(onProgress).toHaveBeenCalledTimes(1);

      // Text sealed after the report is the next candidate, due a full window
      // after the report (the draft sealed before it stays covered).
      cli.sealText('turn two later text');
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(PROGRESS_FALLBACK_MS - 60_000 - 1);
      expect(onProgress).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(onProgress).toHaveBeenCalledTimes(2);
      expect(onProgress).toHaveBeenLastCalledWith('turn two later text');

      cli.release();
      await runPromise;
    });
  });

  it('injects update_progress whenever onProgress exists, ask_question only with inquiry support, nothing without either', async () => {
    mockQuery.mockReturnValue(asyncYield([makeSuccessResult('done')]) as any);
    const names = () => ((mockQuery.mock.calls.at(-1)![0] as any).options.mcpServers?.wayang.tools ?? []).map((t: { name: string }) => t.name);

    await createWorker().run(makeTask(), {});                       // no sink, no inquiry
    expect(names()).toEqual([]);

    mockQuery.mockReturnValue(asyncYield([makeSuccessResult('done')]) as any);
    await createWorker().run(makeTask(), {}, vi.fn());               // progress sink only
    expect(names()).toEqual(['update_progress']);

    mockQuery.mockReturnValue(asyncYield([makeSuccessResult('done')]) as any);
    const withInquiry = createWorker();
    withInquiry.setInquirySupport(async () => '[Controller] yes');
    await withInquiry.run(makeTask(), {}, vi.fn());
    expect(names()).toEqual(['update_progress', 'ask_question']);
  });

  it('should return aborted result when aborted', async () => {
    // Create an async generator that yields slowly
    async function* slowStream() {
      yield makeAssistantMessage('Starting...');
      // Never yields result — simulates long-running
    }
    mockQuery.mockReturnValue(slowStream() as any);

    const worker = createWorker();
    const runPromise = worker.run(makeTask(), {});

    // Abort mid-stream
    worker.abort();
    const result = await runPromise;

    expect(result.status).toBe('failed');
    expect(result.error).toContain('Aborted');
  });

  it('should not emit a deferred progress after abort', async () => {
    const onProgress = vi.fn();
    let releaseStream!: () => void;
    const streamClosed = new Promise<void>((resolve) => { releaseStream = resolve; });
    async function* parkedStream() {
      yield makeAssistantMessage('Working...');
      // Park until the test aborts — the SDK stream does not end on its own.
      await streamClosed;
    }
    mockQuery.mockReturnValue(parkedStream() as any);

    const worker = createWorker();
    const runPromise = worker.run(makeTask(), {}, onProgress);

    // Let the message land: it is sealed as the fallback candidate and the
    // 3-minute idle window is armed.
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(0);

    worker.abort();
    releaseStream();
    const result = await runPromise;

    // The window would have expired by now — the abort must have dropped it.
    await vi.advanceTimersByTimeAsync(PROGRESS_FALLBACK_MS * 2);

    expect(onProgress).not.toHaveBeenCalled();
    expect(result.status).toBe('failed');
    expect(result.error).toContain('Aborted');
  });

  it('should record usage in state on result', async () => {
    const messages = [makeSuccessResult('Done')];
    mockQuery.mockReturnValue(asyncYield(messages) as any);

    const worker = createWorker();
    await worker.run(makeTask(), {});

    const state = worker.getState();
    const runtime = state.get<any>('runtimeState');
    expect(runtime.usage).toBeDefined();
    expect(runtime.usage.costUsd).toBe(0.05);
    expect(runtime.usage.turns).toBe(2);
  });

  it('should write conversation entries', async () => {
    const messages = [
      makeAssistantMessage('Working...'),
      makeSuccessResult('Done'),
    ];
    mockQuery.mockReturnValue(asyncYield(messages) as any);

    const worker = createWorker();
    await worker.run(makeTask(), {});

    const conversation = worker.getConversationList().readAll();
    // user entry + assistant entry + system result entry
    expect(conversation.length).toBeGreaterThanOrEqual(2);
  });

  it('should write the session id (not the worker id) on all conversation entries', async () => {
    const messages = [
      makeAssistantMessage('Working...'),
      makeSuccessResult('Done'),
    ];
    mockQuery.mockReturnValue(asyncYield(messages) as any);

    const worker = createWorker();
    await worker.run(makeTask(), {});

    const conversation = worker.getConversationList().readAll();
    // user entry + assistant entry + system result entry
    expect(conversation.length).toBeGreaterThanOrEqual(3);
    const types = new Set(conversation.map((e: any) => e.type));
    expect(types.has('user')).toBe(true);
    expect(types.has('assistant')).toBe(true);
    expect(types.has('system')).toBe(true);
    // Mock ctx sessionId is 'test-session' — every entry must carry it
    for (const entry of conversation) {
      expect(entry.sessionId).toBe('test-session');
      expect(entry.sessionId).not.toBe(worker.id);
    }
  });

  it('should record the terminal result with task_result/error subtype, never compact', async () => {
    // Success → task_result
    mockQuery.mockReturnValue(asyncYield([
      makeAssistantMessage('Working...'),
      makeSuccessResult('All done'),
    ]) as any);
    const okWorker = createWorker();
    await okWorker.run(makeTask(), {});
    const okConversation = okWorker.getConversationList().readAll();
    const okRecord = okConversation.find((e: any) => e.type === 'system') as any;
    expect(okRecord.subtype).toBe('task_result');
    expect(okRecord.content).toBe('All done');
    expect(okRecord.compactMeta).toBeUndefined();

    // Failure → error
    mockQuery.mockReturnValue(asyncYield([makeErrorResult('Boom')]) as any);
    const failWorker = createWorker();
    await failWorker.run(makeTask(), {});
    const failConversation = failWorker.getConversationList().readAll();
    const failRecord = failConversation.find((e: any) => e.type === 'system') as any;
    expect(failRecord.subtype).toBe('error');
    expect(failRecord.content).toBe('Boom');
  });

  // --- issue #15: hang after result with an AsyncIterable prompt ---

  /** Reject if `promise` does not settle within `ms` (real timers). */
  async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    });
    try {
      return await Promise.race([promise, timeout]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  it('resolves after result even when the SDK stream stays open until prompt done (issue #15)', async () => {
    // The interlock only shows up on real time — the hang is an unresolved promise.
    vi.useRealTimers();

    let pendingPromptNext: Promise<IteratorResult<unknown>> | null = null;

    mockQuery.mockImplementation(((args: any) => {
      const prompt = args.prompt as AsyncIterable<unknown>;
      const iterator = prompt[Symbol.asyncIterator]();

      // Models the real CLI/SDK: the stream yields the turn's messages, then
      // (isSingleUserTurn=false) keeps waiting on stdin for another user
      // message. stdin closes only once the prompt iterable reports done.
      async function* sdkStream() {
        const initial = await iterator.next();
        expect(initial.done).toBe(false);
        // Pull the next user message concurrently, as streamInput does — this
        // parks inside the worker's prompt iterator while the queue is empty.
        pendingPromptNext = iterator.next();
        yield makeAssistantMessage('Working...');
        yield makeSuccessResult('Done! Created hello.ts');
        // Only reachable if the loop consumes past the result message.
        const next = await (pendingPromptNext as Promise<IteratorResult<unknown>>);
        if (!next.done) {
          throw new Error('unexpected extra prompt message');
        }
      }

      return sdkStream();
    }) as any);

    const worker = createWorker();
    const result = await withTimeout(worker.run(makeTask(), {}), 2000, 'run()');

    expect(result.status).toBe('completed');
    expect(result.summary).toBe('Done! Created hello.ts');

    const conversation = worker.getConversationList().readAll();
    const resultEntry = conversation.find(
      (e: any) => e.type === 'system' && e.subtype === 'task_result',
    ) as any;
    expect(resultEntry).toBeDefined();
    expect(resultEntry.content).toBe('Done! Created hello.ts');

    // The parked pull must also have been woken and report done — this is what
    // lets the SDK end input and close the child's stdin.
    const settled = await withTimeout(
      pendingPromptNext as unknown as Promise<IteratorResult<unknown>>,
      1000,
      'parked prompt next()',
    );
    expect(settled.done).toBe(true);
  });

  it('delivers a message that raced in before the result was processed, then ends input once nothing is queued', async () => {
    const worker = createWorker();
    const iterator = (worker as any)
      .buildPromptIterable('do the thing')[Symbol.asyncIterator]();

    const first = await iterator.next();
    expect(first.done).toBe(false);
    expect(first.value.message.content).toContain('do the thing');

    // A controller message is still pending when a result lands — the race
    // window just before input closes. It must still get its own turn
    // (issue #15 only forbids parking AFTER the result with nothing queued).
    (worker as any)._messageQueue.push('raced controller message');
    (worker as any)._terminalResult = { status: 'completed', summary: 'done' };

    const second = await withTimeout<IteratorResult<unknown>>(
      iterator.next() as Promise<IteratorResult<unknown>>,
      1000,
      'prompt iterator next()',
    );
    expect(second.done).toBe(false);
    expect(second.value.message.content).toBe('[Controller message] raced controller message');

    // Next pull: result still stands, queue empty → done (closes the stream,
    // issue #15).
    const third = await withTimeout<IteratorResult<unknown>>(
      iterator.next() as Promise<IteratorResult<unknown>>,
      1000,
      'prompt iterator next() after delivery',
    );
    expect(third.done).toBe(true);
  });

  it('handleResultMessage wakes a prompt iterator parked on the message queue', async () => {
    const worker = createWorker();
    const iterator = (worker as any)
      .buildPromptIterable('go')[Symbol.asyncIterator]();

    await iterator.next(); // initial prompt
    const parked = iterator.next(); // queue empty → parks in _messageResolve

    (worker as any).handleResultMessage(makeSuccessResult('finished'));

    const settled = await withTimeout<IteratorResult<unknown>>(
      parked as Promise<IteratorResult<unknown>>,
      1000,
      'parked prompt next()',
    );
    expect(settled.done).toBe(true);
  });

  it('wires SDK stderr into the logger for diagnostics', async () => {
    let capturedOptions: Record<string, any> | undefined;
    mockQuery.mockImplementation(((args: any) => {
      capturedOptions = args.options;
      return asyncYield([makeSuccessResult('ok')]);
    }) as any);

    const ctx = createMockCtx({ sessionDir: tempDir, workspaceDir: tempDir } as any);
    const worker = makeClaudeWorker(config, tempDir, tempDir, ctx, skills);
    await worker.run(makeTask(), {});

    expect(typeof capturedOptions?.stderr).toBe('function');

    const debug = vi.mocked((ctx.logger as any).debug);
    debug.mockClear();

    capturedOptions!.stderr('  cli exploded \n');
    expect(debug).toHaveBeenCalledTimes(1);
    expect(String(debug.mock.calls[0][1])).toContain('[claude stderr]');
    expect(String(debug.mock.calls[0][1])).toContain('cli exploded');

    // Blank chunks are dropped so the log cannot be flooded.
    capturedOptions!.stderr('   \n');
    expect(debug).toHaveBeenCalledTimes(1);
  });

  it('resolves maxTurns like the puppet worker: unset = no SDK cap, valid = value, invalid = unlimited + one warn', async () => {
    const capture = (): { options: Record<string, any> | undefined; ctx: ReturnType<typeof createMockCtx> } => {
      const holder: { options: Record<string, any> | undefined; ctx: ReturnType<typeof createMockCtx> } = {
        options: undefined,
        ctx: createMockCtx({ sessionDir: tempDir, workspaceDir: tempDir } as any),
      };
      mockQuery.mockImplementation(((args: any) => {
        holder.options = args.options;
        return asyncYield([makeSuccessResult('ok')]);
      }) as any);
      return holder;
    };

    // Unset → the SDK option is omitted entirely (the old `?? 1000`
    // fallback is gone — unlimited means no cap is armed).
    const unset = capture();
    await makeClaudeWorker({ type: 'claude-code', description: 'x' }, tempDir, tempDir, unset.ctx, skills).run(makeTask(), {});
    expect(unset.options?.maxTurns).toBeUndefined();

    // Valid positive integer → passed through as-is.
    const valid = capture();
    await makeClaudeWorker({ type: 'claude-code', description: 'x', maxTurns: 5 }, tempDir, tempDir, valid.ctx, skills).run(makeTask(), {});
    expect(valid.options?.maxTurns).toBe(5);

    // Invalid (0) → unlimited (option omitted) with exactly one warn.
    const invalid = capture();
    await makeClaudeWorker({ type: 'claude-code', description: 'x', maxTurns: 0 }, tempDir, tempDir, invalid.ctx, skills).run(makeTask(), {});
    expect(invalid.options?.maxTurns).toBeUndefined();
    expect(vi.mocked(invalid.ctx.logger.warn)).toHaveBeenCalledTimes(1);
    expect(String(vi.mocked(invalid.ctx.logger.warn).mock.calls[0][1])).toContain('Invalid maxTurns');
  });

  it('passes workers.<id>.model to the SDK options.model when the engine resolved one (issue #88)', async () => {
    let capturedOptions: Record<string, any> | undefined;
    mockQuery.mockImplementation(((args: any) => {
      capturedOptions = args.options;
      return asyncYield([makeSuccessResult('ok')]);
    }) as any);

    const ctx = createMockCtx({ sessionDir: tempDir, workspaceDir: tempDir } as any);
    const worker = makeClaudeWorker(config, tempDir, tempDir, ctx, skills, {
      providerKey: 'openai',
      modelName: 'claude-sonnet-4-6',
      baseURL: 'https://api.openai.com/v1',
      apiKey: 'sk-x',
      source: 'models',
    });
    await worker.run(makeTask(), {});

    expect(capturedOptions?.model).toBe('claude-sonnet-4-6');
  });

  it('leaves SDK options.model unset when the worker row has no model (CLI default)', async () => {
    let capturedOptions: Record<string, any> | undefined;
    mockQuery.mockImplementation(((args: any) => {
      capturedOptions = args.options;
      return asyncYield([makeSuccessResult('ok')]);
    }) as any);

    const ctx = createMockCtx({ sessionDir: tempDir, workspaceDir: tempDir } as any);
    await makeClaudeWorker(config, tempDir, tempDir, ctx, skills).run(makeTask(), {});

    expect(capturedOptions?.model).toBeUndefined();
  });

  // --- tool call / result recording into the worker conversation ---

  describe('tool call and result recording', () => {
    /** Read the worker conversation from state. */
    function conversationOf(worker: ClaudeCodeWorker): any[] {
      return worker.getConversationList().readAll();
    }

    it('reports the single Write receipt without retaining file contents in its operation', async () => {
      mockQuery.mockReturnValue(asyncYield([
        makeToolUseMessage({ calls: [{ id: 'w', name: 'Write', input: { file_path: 'a.ts' } }] }),
        { ...makeToolResultUserMessage([{ toolUseId: 'w', content: 'ok' }]),
          tool_use_result: { type: 'create', filePath: 'a.ts', content: 'body' } },
        makeSuccessResult('Done'),
      ]) as ReturnType<typeof mockQuery>);
      const worker = createWorker();
      const onTool = vi.fn();
      worker.getState().reportTool = onTool;
      await worker.run(makeTask(), {});
      expect(onTool).toHaveBeenCalledTimes(2);
      expect(onTool.mock.calls[1][0].fileOperations).toEqual([{ path: 'a.ts', operation: 'create' }]);
      expect(conversationOf(worker).find(e => e.toolResults?.length).toolResults[0].fileOperations)
        .toEqual([{ path: 'a.ts', operation: 'create' }]);
    });

    it('records text and the tool call (with its result) on a single entry', async () => {
      mockQuery.mockReturnValue(asyncYield([
        makeToolUseMessage({
          text: 'Running the build',
          calls: [{ id: 'toolu_1', name: 'Bash', input: { command: 'npm test' } }],
        }),
        makeToolResultUserMessage([{ toolUseId: 'toolu_1', content: 'all tests passed' }]),
        makeAssistantMessage('Done'),
        makeSuccessResult('Done'),
      ]) as any);

      const worker = createWorker();
      await worker.run(makeTask(), {});

      const conversation = conversationOf(worker);
      const step = conversation.find((e: any) => e.type === 'assistant' && e.toolCalls?.length);
      expect(step).toBeDefined();
      // Text block → message.content (unchanged behavior)
      expect(step.message.content).toBe('Running the build');
      // tool_use block → toolCalls, puppet-shaped
      expect(step.toolCalls).toHaveLength(1);
      expect(step.toolCalls[0].toolCallId).toBe('toolu_1');
      expect(step.toolCalls[0].toolName).toBe('Bash');
      expect(step.toolCalls[0].arguments).toBe('{"command":"npm test"}');
      expect(step.toolCalls[0].status).toBe('succeeded');
      // tool_result block → toolResults on the SAME entry, matched by id
      expect(step.toolResults).toHaveLength(1);
      expect(step.toolResults[0].toolCallId).toBe('toolu_1');
      expect(step.toolResults[0].toolName).toBe('Bash');
      expect(step.toolResults[0].output).toEqual({ type: 'text', value: 'all tests passed' });
      expect(step.toolResults[0].isError).toBeUndefined();
      expect(step.toolResults[0].status).toBe('succeeded');
      // Exactly one entry carries this call — no duplicate step entries.
      expect(conversation.filter(
        (e: any) => e.toolCalls?.some((tc: any) => tc.toolCallId === 'toolu_1'),
      )).toHaveLength(1);
      expect(conversation.filter(
        (e: any) => e.toolResults?.some((tr: any) => tr.toolCallId === 'toolu_1'),
      )).toHaveLength(1);
    });

    it('records every tool call of a multi-tool message, in order, results matched by id', async () => {
      mockQuery.mockReturnValue(asyncYield([
        makeToolUseMessage({
          calls: [
            { id: 't1', name: 'Read', input: { file_path: '/a.txt' } },
            { id: 't2', name: 'Bash', input: { command: 'ls' } },
            { id: 't3', name: 'Grep', input: { pattern: 'foo' } },
          ],
        }),
        // Results arrive in a different order — matching must be by id, not position.
        makeToolResultUserMessage([
          { toolUseId: 't3', content: 'a.txt:1:foo' },
          { toolUseId: 't1', content: 'file body' },
          { toolUseId: 't2', content: 'a.txt' },
        ]),
        makeSuccessResult('Done'),
      ]) as any);

      const worker = createWorker();
      await worker.run(makeTask(), {});

      const step = conversationOf(worker).find((e: any) => e.type === 'assistant' && e.toolCalls?.length);
      expect(step.toolCalls.map((tc: any) => tc.toolCallId)).toEqual(['t1', 't2', 't3']);
      expect(step.toolCalls.map((tc: any) => tc.toolName)).toEqual(['Read', 'Bash', 'Grep']);
      // Results keep their arrival order but attach to the right call ids.
      expect(step.toolResults.map((tr: any) => tr.toolCallId)).toEqual(['t3', 't1', 't2']);
      expect(step.toolResults.find((tr: any) => tr.toolCallId === 't1').output.value).toBe('file body');
      expect(step.toolResults.find((tr: any) => tr.toolCallId === 't2').toolName).toBe('Bash');
      expect(step.toolCalls.every((tc: any) => tc.status === 'succeeded')).toBe(true);
    });

    it('preserves the error flag on failed tool results', async () => {
      mockQuery.mockReturnValue(asyncYield([
        makeToolUseMessage({ calls: [{ id: 't1', name: 'Bash', input: { command: 'npm test' } }] }),
        makeToolResultUserMessage([{ toolUseId: 't1', content: 'npm ERR! missing script', isError: true }]),
        makeSuccessResult('Recovered'),
      ]) as any);

      const worker = createWorker();
      await worker.run(makeTask(), {});

      const step = conversationOf(worker).find((e: any) => e.type === 'assistant' && e.toolCalls?.length);
      expect(step.toolResults).toHaveLength(1);
      expect(step.toolResults[0].isError).toBe(true);
      expect(step.toolResults[0].status).toBe('failed');
      expect(step.toolResults[0].errorType).toBe('ToolError');
      expect(step.toolResults[0].output.value).toBe('npm ERR! missing script');
      // The call record is closed as failed too.
      expect(step.toolCalls[0].status).toBe('failed');
    });

    it('truncates oversized tool results and inputs with an explicit size marker', async () => {
      const longOutput = 'A'.repeat(5000);
      const longInputJson = JSON.stringify({ command: 'x'.repeat(9000) });
      mockQuery.mockReturnValue(asyncYield([
        makeToolUseMessage({ calls: [{ id: 't1', name: 'Bash', input: { command: 'x'.repeat(9000) } }] }),
        makeToolResultUserMessage([{ toolUseId: 't1', content: longOutput }]),
        makeSuccessResult('Done'),
      ]) as any);

      const worker = createWorker();
      await worker.run(makeTask(), {});

      const step = conversationOf(worker).find((e: any) => e.type === 'assistant' && e.toolCalls?.length);
      // Result: 2000-char head + marker with the original total.
      expect(step.toolResults[0].output.value).toBe(
        'A'.repeat(2000) + '... [truncated, 5000 chars]',
      );
      // Input: kept complete when short, truncated at the larger input cap.
      expect(step.toolCalls[0].arguments).toBe(
        longInputJson.slice(0, 8000) + `... [truncated, ${longInputJson.length} chars]`,
      );
    });

    it('records a pure tool_use message (no text) instead of dropping it', async () => {
      mockQuery.mockReturnValue(asyncYield([
        makeToolUseMessage({ calls: [{ id: 't1', name: 'Read', input: { file_path: '/a' } }] }),
        makeToolResultUserMessage([{ toolUseId: 't1', content: 'body' }]),
        makeSuccessResult('Done'),
      ]) as any);

      const worker = createWorker();
      await worker.run(makeTask(), {});

      // Regression: a text-less assistant message used to be dropped entirely.
      const step = conversationOf(worker).find((e: any) => e.type === 'assistant' && e.toolCalls?.length);
      expect(step).toBeDefined();
      expect(step.message.content).toBe('');
      expect(step.toolCalls).toHaveLength(1);
      expect(step.toolResults).toHaveLength(1);
    });

    it('still flushes a buffered tool step when the stream ends without results, marking calls cancelled', async () => {
      // No user tool_result message — the stream just ends after the result.
      mockQuery.mockReturnValue(asyncYield([
        makeToolUseMessage({ text: 'starting', calls: [{ id: 't1', name: 'Bash', input: { command: 'sleep 100' } }] }),
        makeSuccessResult('interrupted'),
      ]) as any);

      const worker = createWorker();
      await worker.run(makeTask(), {});

      const step = conversationOf(worker).find((e: any) => e.type === 'assistant' && e.toolCalls?.length);
      expect(step).toBeDefined();
      expect(step.message.content).toBe('starting');
      expect(step.toolCalls[0].status).toBe('cancelled');
      expect(step.toolResults).toBeUndefined();
    });

    it('flattens tool_result content delivered as a block array', async () => {
      mockQuery.mockReturnValue(asyncYield([
        makeToolUseMessage({ calls: [{ id: 't1', name: 'Read', input: { file_path: '/a' } }] }),
        makeToolResultUserMessage([{
          toolUseId: 't1',
          content: [
            { type: 'text', text: 'first 10 lines' },
            { type: 'image', source: { type: 'base64' } },
            { type: 'text', text: 'trailing note' },
          ],
        }]),
        makeSuccessResult('Done'),
      ]) as any);

      const worker = createWorker();
      await worker.run(makeTask(), {});

      const step = conversationOf(worker).find((e: any) => e.type === 'assistant' && e.toolCalls?.length);
      expect(step.toolResults[0].output.value).toBe('first 10 lines\n[image block]\ntrailing note');
    });

    it('makes the current tool visible to transcript readers (issue #16)', async () => {
      mockQuery.mockReturnValue(asyncYield([
        makeToolUseMessage({ text: 'checking', calls: [{ id: 'toolu_1', name: 'Bash', input: { command: 'npm test' } }] }),
        makeToolResultUserMessage([{ toolUseId: 'toolu_1', content: 'ok' }]),
        makeAssistantMessage('All checks passed'),
        makeSuccessResult('Done'),
      ]) as any);

      const worker = createWorker();
      await worker.run(makeTask(), {});

      // Read the real on-disk transcript (what the controller's tools see).
      const transcript = readJsonlLines<ConversationEntry>(join(tempDir, 'workers', worker.id, 'conversation.jsonl'));
      expect(transcript).not.toBeNull();
      const summary = summarizeTranscript(transcript!);
      expect(summary.currentTool).toBe('Bash');
      expect(summary.hasTerminalEntry).toBe(true);
    });
  });
});
