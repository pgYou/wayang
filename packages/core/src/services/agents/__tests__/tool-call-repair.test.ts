/**
 * Issue #133 layer 1 — the add_task title repair hook
 * (`createAddTaskTitleRepair`). `generateText` is stubbed (the small-model
 * call); InvalidToolInputError is the real class and the schema used for
 * pre-validation is a real zod object mirroring add_task's shape.
 */

import { describe, expect, it, vi, beforeEach } from 'vitest';
import { InvalidToolInputError, generateText } from 'ai';
import { z } from 'zod';
import {
  cleanTitle,
  createAddTaskTitleRepair,
  deriveTitleFromDescription,
  TitleRepairTracker,
} from '@/services/agents/controller-agent/tool-call-repair';
import { createMockLogger } from '@/__tests__/helpers';

vi.mock('ai', async (importOriginal) => {
  const actual = await importOriginal<typeof import('ai')>();
  return { ...actual, generateText: vi.fn() };
});

const schema = z.object({
  title: z.string().max(50),
  description: z.string(),
  priority: z.enum(['normal', 'high']).default('normal'),
});
const toolSet = { add_task: { inputSchema: schema, execute: async () => 'ok' } };

const validationError = (toolName = 'add_task'): InvalidToolInputError =>
  new InvalidToolInputError({
    toolName,
    toolInput: '{"description":"d"}',
    cause: new Error('Type validation failed'),
  });

type HookArgs = {
  toolCall: { type: 'tool-call'; toolCallId: string; toolName: string; input: string };
  tools: typeof toolSet;
  error: unknown;
};

let tracker: TitleRepairTracker;
let logger: ReturnType<typeof createMockLogger>;
let signal: AbortSignal;

const hook = (overrides?: { abortSignal?: AbortSignal; tracker?: TitleRepairTracker }) =>
  createAddTaskTitleRepair({
    tools: toolSet,
    tracker: overrides?.tracker ?? tracker,
    model: {} as never,
    logger,
    abortSignal: overrides?.abortSignal ?? signal,
    timeoutMs: 30,
  });

const call = (toolCallId: string, toolName: string, input: unknown, error: unknown) =>
  hook()({
    toolCall: { type: 'tool-call', toolCallId, toolName, input: input as string },
    tools: toolSet,
    error,
  } as unknown as HookArgs as never);

beforeEach(() => {
  vi.mocked(generateText).mockReset();
  tracker = new TitleRepairTracker();
  logger = createMockLogger();
  signal = new AbortController().signal;
});

describe('createAddTaskTitleRepair', () => {
  it('repairs a missing title via the small model: valid output, title first, marker + warn', async () => {
    vi.mocked(generateText).mockResolvedValue({ text: '  A clean title  ' } as never);
    const repaired = await call('call-1', 'add_task', JSON.stringify({ description: 'Do the thing', priority: 'normal' }), validationError());

    expect(repaired).not.toBeNull();
    const parsed = JSON.parse((repaired as { input: string }).input) as Record<string, unknown>;
    expect(Object.keys(parsed)[0]).toBe('title');
    expect(parsed.title).toBe('A clean title');
    expect(parsed.description).toBe('Do the thing');
    expect(schema.safeParse(parsed).success).toBe(true);
    expect(tracker.isTitleAutoCompleted('call-1')).toBe(true); // registered
    expect(tracker.isTitleAutoCompleted('call-1')).toBe(false); // query-and-delete
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(vi.mocked(logger.warn).mock.calls[0][0]).toMatchObject({ source: 'llm', toolCallId: 'call-1', title: 'A clean title' });
  });

  it('returns null when the call already has a title (other validation errors stay as-is)', async () => {
    const repaired = await call('call-2', 'add_task', JSON.stringify({ title: 'x', description: '' }), validationError());
    expect(repaired).toBeNull();
    expect(vi.mocked(generateText)).not.toHaveBeenCalled();
    expect(tracker.isTitleAutoCompleted('call-2')).toBe(false);
  });

  it('returns null for non-add_task tools and non-validation errors', async () => {
    expect(await call('call-3', 'edit_file', '{"description":"d"}', validationError('edit_file'))).toBeNull();
    expect(await call('call-4', 'add_task', '{"description":"d"}', new Error('boom'))).toBeNull();
    expect(vi.mocked(generateText)).not.toHaveBeenCalled();
  });

  it('returns null when the description is missing — no title source', async () => {
    const repaired = await call('call-5', 'add_task', JSON.stringify({ priority: 'normal' }), validationError());
    expect(repaired).toBeNull();
    expect(vi.mocked(generateText)).not.toHaveBeenCalled();
  });

  it('returns null when the repaired args still fail the schema (bad priority)', async () => {
    vi.mocked(generateText).mockResolvedValue({ text: 't' } as never);
    const repaired = await call('call-6', 'add_task', JSON.stringify({ description: 'd', priority: 'bogus' }), validationError());
    expect(repaired).toBeNull();
    expect(tracker.isTitleAutoCompleted('call-6')).toBe(false);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('degrades to the heuristic first line when the LLM fails', async () => {
    vi.mocked(generateText).mockRejectedValue(new Error('llm down') as never);
    const repaired = await call('call-7', 'add_task', JSON.stringify({ description: 'First line is the title\nsecond line' }), validationError());
    expect(repaired).not.toBeNull();
    expect(JSON.parse((repaired as { input: string }).input).title).toBe('First line is the title');
    expect(vi.mocked(logger.warn).mock.calls[0][0]).toMatchObject({ source: 'heuristic' });
    expect(logger.debug).toHaveBeenCalledWith(expect.objectContaining({ reason: 'llm_error' }), expect.any(String));
  });

  it('degrades to the heuristic when the LLM returns an empty title', async () => {
    vi.mocked(generateText).mockResolvedValue({ text: '   ' } as never);
    const repaired = await call('call-8', 'add_task', JSON.stringify({ description: 'Useful first line' }), validationError());
    expect(repaired).not.toBeNull();
    expect(JSON.parse((repaired as { input: string }).input).title).toBe('Useful first line');
    expect(logger.debug).toHaveBeenCalledWith(expect.objectContaining({ reason: 'llm_empty' }), expect.any(String));
  });

  it('times the small-model call out (injected budget) and degrades to the heuristic', async () => {
    // generateText hangs until the merged signal aborts, then rejects.
    vi.mocked(generateText).mockImplementation((async ({ abortSignal }: { abortSignal?: AbortSignal }) => {
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, 500);
        abortSignal?.addEventListener('abort', () => { clearTimeout(t); resolve(); }, { once: true });
      });
      throw new Error('aborted');
    }) as never);
    const startedAt = Date.now();
    const repaired = await hook()({
      toolCall: { type: 'tool-call', toolCallId: 'call-9', toolName: 'add_task', input: '{"description":"Fallback line"}' },
      tools: toolSet,
      error: validationError(),
    } as unknown as HookArgs as never);
    expect(Date.now() - startedAt).toBeLessThan(1000); // 30ms injected budget, not 8s
    expect(repaired).not.toBeNull();
    expect(JSON.parse((repaired as { input: string }).input).title).toBe('Fallback line');
    expect(logger.debug).toHaveBeenCalledWith(expect.objectContaining({ reason: 'llm_timeout' }), expect.any(String));
  });

  it('returns null (never throws) when an internal error escapes', async () => {
    vi.mocked(generateText).mockResolvedValue({ text: 't' } as never);
    const broken = new TitleRepairTracker();
    vi.spyOn(broken, 'register').mockImplementation(() => { throw new Error('tracker boom'); });
    await expect(hook({ tracker: broken })({
      toolCall: { type: 'tool-call', toolCallId: 'call-10', toolName: 'add_task', input: '{"description":"d"}' },
      tools: toolSet,
      error: validationError(),
    } as unknown as HookArgs as never)).resolves.toBeNull();
  });

  it('returns null for unparseable / non-object input', async () => {
    expect(await call('call-11', 'add_task', 'not json {', validationError())).toBeNull();
    expect(await call('call-12', 'add_task', '[1,2]', validationError())).toBeNull();
    expect(await call('call-13', 'add_task', '"plain string"', validationError())).toBeNull();
    expect(await call('call-14', 'add_task', 'null', validationError())).toBeNull();
    expect(vi.mocked(generateText)).not.toHaveBeenCalled();
  });

  it('returns null when no usable first line exists (blank / fences only)', async () => {
    vi.mocked(generateText).mockRejectedValue(new Error('llm down') as never);
    expect(await call('call-15', 'add_task', JSON.stringify({ description: '  \n\n```\n```\n' }), validationError())).toBeNull();
    expect(await call('call-16', 'add_task', JSON.stringify({ description: '' }), validationError())).toBeNull();
    expect(tracker.isTitleAutoCompleted('call-15')).toBe(false);
  });

  it('returns null when the turn is already aborted (no LLM call, no repair)', async () => {
    const aborted = new AbortController();
    aborted.abort();
    const repaired = await hook({ abortSignal: aborted.signal })({
      toolCall: { type: 'tool-call', toolCallId: 'call-17', toolName: 'add_task', input: '{"description":"d"}' },
      tools: toolSet,
      error: validationError(),
    } as unknown as HookArgs as never);
    expect(repaired).toBeNull();
    expect(vi.mocked(generateText)).not.toHaveBeenCalled();
  });
});

describe('cleanTitle', () => {
  it('strips quotes, backticks, hashes and asterisks and collapses whitespace', () => {
    expect(cleanTitle('"quoted title"')).toBe('quoted title');
    expect(cleanTitle('`backticked`')).toBe('backticked');
    expect(cleanTitle('## heading')).toBe('heading');
    expect(cleanTitle('**bold**')).toBe('bold');
    expect(cleanTitle('  spaced    out  ')).toBe('spaced out');
    expect(cleanTitle('')).toBe('');
  });
});

describe('deriveTitleFromDescription', () => {
  it('skips blank and fence lines, strips Markdown prefixes and emphasis', () => {
    expect(deriveTitleFromDescription('\n\n```\n```\n### **Real title here**\nbody')).toBe('Real title here');
    expect(deriveTitleFromDescription('- item one\nrest')).toBe('item one');
    expect(deriveTitleFromDescription('> quoted first\nrest')).toBe('quoted first');
    expect(deriveTitleFromDescription('1. numbered start\nrest')).toBe('numbered start');
    expect(deriveTitleFromDescription('## Closed heading ##\nrest')).toBe('Closed heading');
    expect(deriveTitleFromDescription('_em_\nrest')).toBe('em');
  });

  it('truncates to 50 UTF-16 units without splitting surrogate pairs', () => {
    const emoji = '😀'.repeat(60); // 60 code points, 120 UTF-16 units
    const title = deriveTitleFromDescription(emoji);
    expect(title.length).toBeLessThanOrEqual(50);
    expect(Array.from(title)).toHaveLength(25); // whole emoji only
    const bmp = '\uD840\uDC00'.repeat(60); // 60 code points (U+20000), 120 units
    const bmpTitle = deriveTitleFromDescription(bmp);
    expect(bmpTitle.length).toBeLessThanOrEqual(50);
    expect(Array.from(bmpTitle)).toHaveLength(25);
  });
});
