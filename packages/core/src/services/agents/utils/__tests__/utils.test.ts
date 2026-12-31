import { describe, it, expect } from 'vitest';
import type { ModelMessage } from 'ai';
import { conversationToSdkMessages, ensureUserTurn, COMPACTION_CONTINUATION } from '@/services/agents/utils/conversation-to-sdk-messages';
import { compactSummaryMessage } from '@/services/agents/utils/compaction-summary';
import { buildAssistantEntry } from '@/services/agents/utils/build-assistant-entry';
import { generateId } from '@/utils/id';
import { EEntryType, ESignalSubtype } from '@wayang-ai/protocol';

// --- generateId ---

describe('generateId', () => {
  it('should generate id with correct prefix', () => {
    const id = generateId('t');
    expect(id).toMatch(/^t-\d+-\w+$/);
  });

  it('should generate unique ids', () => {
    const id1 = generateId('w');
    const id2 = generateId('w');
    expect(id1).not.toBe(id2);
  });
});

// --- conversationToSdkMessages ---

describe('conversationToSdkMessages', () => {
  it('should convert user entry', () => {
    const entries = [{
      type: EEntryType.User,
      uuid: 'u1',
      parentUuid: null,
      sessionId: 's1',
      timestamp: new Date().toISOString(),
      message: { role: 'user', content: 'Hello' },
    }];

    const msgs = conversationToSdkMessages(entries as any);
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toEqual({ role: 'user', content: 'Hello' });
  });

  it('should convert assistant text-only entry', () => {
    const entries = [{
      type: EEntryType.Assistant,
      uuid: 'a1',
      parentUuid: null,
      sessionId: 's1',
      timestamp: new Date().toISOString(),
      message: { role: 'assistant', content: 'Hi there' },
    }];

    const msgs = conversationToSdkMessages(entries as any);
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toEqual({ role: 'assistant', content: 'Hi there' });
  });

  it('should convert assistant entry with tool calls', () => {
    const entries = [{
      type: EEntryType.Assistant,
      uuid: 'a1',
      parentUuid: null,
      sessionId: 's1',
      timestamp: new Date().toISOString(),
      message: { role: 'assistant', content: '' },
      toolCalls: [{
        toolCallId: 'tc1',
        toolName: 'bash',
        arguments: '{"command":"ls"}',
      }],
      toolResults: [{
        toolCallId: 'tc1',
        toolName: 'bash',
        output: { type: 'text', value: 'file.txt' },
      }],
    }];

    const msgs = conversationToSdkMessages(entries as any);
    // assistant message + tool result message
    expect(msgs).toHaveLength(2);
    // Assistant has tool-call parts
    expect(msgs[0].role).toBe('assistant');
    // Tool result
    expect(msgs[1].role).toBe('tool');
  });

  it('should synthesize placeholder results for orphan tool calls', () => {
    const entries = [{
      type: EEntryType.Assistant,
      uuid: 'a1',
      parentUuid: null,
      sessionId: 's1',
      timestamp: new Date().toISOString(),
      message: { role: 'assistant', content: '' },
      toolCalls: [{
        toolCallId: 'tc1',
        toolName: 'bash',
        arguments: '{"command":"ls"}',
      }],
      // No toolResults — simulates aborted step
    }];

    const msgs = conversationToSdkMessages(entries as any);
    expect(msgs).toHaveLength(2);
    const toolMsg = msgs[1] as any;
    expect(toolMsg.role).toBe('tool');
    expect(toolMsg.content[0].output.value).toContain('interrupted');
  });

  it('should skip SystemEntry entries', () => {
    const entries = [{
      type: EEntryType.System,
      uuid: 's1',
      parentUuid: null,
      sessionId: 's1',
      timestamp: new Date().toISOString(),
      subtype: 'compact',
      content: 'Summary...',
    }];

    const msgs = conversationToSdkMessages(entries as any);
    expect(msgs).toHaveLength(0);
  });

  it('should replay interrupted markers as an explicit [USER INTERRUPT] system message', () => {
    const ts = new Date().toISOString();
    const entries = [
      {
        type: EEntryType.User,
        uuid: 'u-abort-1',
        parentUuid: null,
        sessionId: 's1',
        timestamp: ts,
        message: { role: 'user', content: 'long question' },
      },
      {
        type: EEntryType.Assistant,
        uuid: 'a-abort-1',
        parentUuid: null,
        sessionId: 's1',
        timestamp: ts,
        message: { role: 'assistant', content: 'partial answer so fa' },
        interrupted: true,
      },
      {
        type: EEntryType.System,
        uuid: 's-abort-1',
        parentUuid: null,
        sessionId: 's1',
        timestamp: ts,
        subtype: 'interrupted',
        content: 'Response interrupted by user.',
      },
    ];

    const msgs = conversationToSdkMessages(entries as any);
    // user + truncated assistant + interrupt marker
    expect(msgs).toHaveLength(3);
    expect(msgs[0]).toEqual({ role: 'user', content: 'long question' });
    expect(msgs[1]).toEqual({ role: 'assistant', content: 'partial answer so fa' });
    expect(msgs[2].role).toBe('system');
    expect((msgs[2] as any).content).toContain('[USER INTERRUPT]');
    expect((msgs[2] as any).content).toContain('truncated partial');
  });

  it('should keep the marker as the only interrupt artifact for zero-output aborts', () => {
    const ts = new Date().toISOString();
    const entries = [
      {
        type: EEntryType.User,
        uuid: 'u-abort-2',
        parentUuid: null,
        sessionId: 's1',
        timestamp: ts,
        message: { role: 'user', content: 'question' },
      },
      // Zero-token abort: no assistant entry at all — only the marker.
      {
        type: EEntryType.System,
        uuid: 's-abort-2',
        parentUuid: null,
        sessionId: 's1',
        timestamp: ts,
        subtype: 'interrupted',
        content: 'Response interrupted by user.',
      },
    ];

    const msgs = conversationToSdkMessages(entries as any);
    expect(msgs).toHaveLength(2);
    expect(msgs[1].role).toBe('system');
    expect((msgs[1] as any).content).toContain('[USER INTERRUPT]');
  });

  it('should replay an interrupted entry that only got to think as a placeholder, without its reasoning', () => {
    const ts = new Date().toISOString();
    const entries = [
      {
        type: EEntryType.User,
        uuid: 'u-abort-3',
        parentUuid: null,
        sessionId: 's1',
        timestamp: ts,
        message: { role: 'user', content: 'question' },
      },
      // Stopped while thinking: the text never started and the reasoning is
      // half-finished. Kept on the record, but not something to feed back.
      {
        type: EEntryType.Assistant,
        uuid: 'a-abort-3',
        parentUuid: null,
        sessionId: 's1',
        timestamp: ts,
        message: { role: 'assistant', content: '', reasoning: 'let me consider the' },
        interrupted: true,
      },
      {
        type: EEntryType.System,
        uuid: 's-abort-3',
        parentUuid: null,
        sessionId: 's1',
        timestamp: ts,
        subtype: 'interrupted',
        content: 'Response interrupted by user.',
      },
    ];

    const msgs = conversationToSdkMessages(entries as any);
    expect(msgs).toHaveLength(3);
    const assistant = msgs[1] as any;
    // Thinking endpoints need reasoning_content on every assistant message: the
    // blank placeholder stands in, never the partial thought.
    expect(assistant.content[0]).toEqual({ type: 'reasoning', text: ' ' });
    expect(assistant.content[1].type).toBe('text');
    expect(assistant.content[1].text).toContain('[GENERATION INTERRUPTED]');
    expect(JSON.stringify(assistant)).not.toContain('let me consider');
    expect((msgs[2] as any).content).toContain('[USER INTERRUPT]');
  });

  it('should replay an interrupted entry with text as that text only — its reasoning stays out', () => {
    const ts = new Date().toISOString();
    const entries = [{
      type: EEntryType.Assistant,
      uuid: 'a-abort-4',
      parentUuid: null,
      sessionId: 's1',
      timestamp: ts,
      message: { role: 'assistant', content: 'partial answer so fa', reasoning: 'half a thought' },
      interrupted: true,
    }];

    const msgs = conversationToSdkMessages(entries as any);
    expect(msgs).toEqual([{
      role: 'assistant',
      content: [{ type: 'reasoning', text: ' ' }, { type: 'text', text: 'partial answer so fa' }],
    }]);
  });

  it('should still skip error system entries (only interrupted ones replay)', () => {
    const entries = [{
      type: EEntryType.System,
      uuid: 's-err-1',
      parentUuid: null,
      sessionId: 's1',
      timestamp: new Date().toISOString(),
      subtype: 'error',
      content: 'LLM error',
    }];

    const msgs = conversationToSdkMessages(entries as any);
    expect(msgs).toHaveLength(0);
  });

  it('should convert SignalEntry to system message', () => {
    const entries = [{
      type: EEntryType.Signal,
      uuid: 'sig1',
      parentUuid: null,
      sessionId: 's1',
      timestamp: new Date().toISOString(),
      subtype: ESignalSubtype.WorkerProgress,
      content: 'Working on it',
      taskId: 't1',
    }];

    const msgs = conversationToSdkMessages(entries as any);
    expect(msgs).toHaveLength(1);
    expect(msgs[0].role).toBe('system');
    expect((msgs[0] as any).content).toContain('PROGRESS SIGNAL');
  });

  // --- Signal header identity segments (issue #30) ---
  // Header template: [WORKER PROGRESS SIGNAL: TYPE task=TASK_ID worker=WORKER_ID]
  // Each segment appears only when the corresponding id is known.

  it('should render signal header with both task and worker segments', () => {
    const entries = [{
      type: EEntryType.Signal,
      uuid: 'sig-hw-1',
      parentUuid: null,
      sessionId: 's1',
      timestamp: new Date().toISOString(),
      subtype: ESignalSubtype.WorkerProgress,
      content: 'Working on it',
      taskId: 't-101',
      workerId: 'w-201',
    }];

    const msgs = conversationToSdkMessages(entries as any);
    expect(msgs).toHaveLength(1);
    expect((msgs[0] as any).content).toBe(
      '[WORKER PROGRESS SIGNAL: PROGRESS task=t-101 worker=w-201] Working on it',
    );
  });

  it('should render signal header with worker segment only (no task id)', () => {
    const entries = [{
      type: EEntryType.Signal,
      uuid: 'sig-hw-2',
      parentUuid: null,
      sessionId: 's1',
      timestamp: new Date().toISOString(),
      subtype: ESignalSubtype.MessageUndelivered,
      content: '[MESSAGES NOT DELIVERED] The worker was disposed (idle) before reading your message(s):',
      workerId: 'w-202',
    }];

    const msgs = conversationToSdkMessages(entries as any);
    expect((msgs[0] as any).content).toBe(
      '[WORKER PROGRESS SIGNAL: MESSAGE_UNDELIVERED worker=w-202] [MESSAGES NOT DELIVERED] The worker was disposed (idle) before reading your message(s):',
    );
  });

  it('should render signal header with neither task nor worker segment', () => {
    const entries = [{
      type: EEntryType.Signal,
      uuid: 'sig-hw-3',
      parentUuid: null,
      sessionId: 's1',
      timestamp: new Date().toISOString(),
      subtype: ESignalSubtype.Heartbeat,
      taskTitle: 'heartbeat',
      content: '[HEARTBEAT] periodic check-in',
    }];

    const msgs = conversationToSdkMessages(entries as any);
    expect((msgs[0] as any).content).toBe(
      '[WORKER PROGRESS SIGNAL: HEARTBEAT] [HEARTBEAT] periodic check-in',
    );
  });

  it('should render the new lifecycle signal headers (task_queued / worker_started)', () => {
    const entries = [
      {
        type: EEntryType.Signal,
        uuid: 'sig-lc-1',
        parentUuid: null,
        sessionId: 's1',
        timestamp: new Date().toISOString(),
        subtype: ESignalSubtype.TaskQueued,
        taskId: 't-301',
        taskTitle: 'Task t-301',
        content: '[TASK QUEUED] All concurrency slots are busy — the task is queued and will start automatically when a slot frees.',
      },
      {
        type: EEntryType.Signal,
        uuid: 'sig-lc-2',
        parentUuid: null,
        sessionId: 's1',
        timestamp: new Date().toISOString(),
        subtype: ESignalSubtype.WorkerStarted,
        taskId: 't-301',
        workerId: 'w-302',
        taskTitle: 'Task t-301',
        content: '[WORKER STARTED] Worker spawned and started the task.',
      },
    ];

    const msgs = conversationToSdkMessages(entries as any);
    expect((msgs[0] as any).content).toBe(
      '[WORKER PROGRESS SIGNAL: TASK_QUEUED task=t-301] [TASK QUEUED] All concurrency slots are busy — the task is queued and will start automatically when a slot frees.',
    );
    expect((msgs[1] as any).content).toBe(
      '[WORKER PROGRESS SIGNAL: STARTED task=t-301 worker=w-302] [WORKER STARTED] Worker spawned and started the task.',
    );
  });

  it('replays only the business call and its paired result on a silent finish', () => {
    const entries = [{
      type: EEntryType.Assistant,
      message: { role: 'assistant', content: '' },
      toolCalls: ['finish_turn', 'update_task'].map(toolName => ({ toolName, toolCallId: toolName, arguments: '{}' })),
      toolResults: ['update_task', 'finish_turn'].map(toolName => ({
        toolName, toolCallId: toolName, output: { type: 'text', value: 'ok' },
      })),
    }];
    expect(conversationToSdkMessages(entries as any)).toEqual([
      { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'update_task', toolName: 'update_task', input: {} }] },
      { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'update_task', toolName: 'update_task', output: { type: 'text', value: 'ok' } }] },
    ]);
  });

  it('should keep content alongside the skip_reply tool call', () => {
    const entries = [{
      type: EEntryType.Assistant,
      uuid: 'a1',
      parentUuid: null,
      sessionId: 's1',
      timestamp: new Date().toISOString(),
      message: { role: 'assistant', content: 'Acknowledged' },
      toolCalls: [{
        toolCallId: 'tc1',
        toolName: 'skip_reply',
        arguments: '{}',
      }],
    }];

    const msgs = conversationToSdkMessages(entries as any);
    expect(msgs).toEqual([{ role: 'assistant', content: 'Acknowledged' }]);
  });

  it('should still emit no text part for a pure skip_reply step (no content)', () => {
    const entries = [{
      type: EEntryType.Assistant,
      uuid: 'a2',
      parentUuid: null,
      sessionId: 's1',
      timestamp: new Date().toISOString(),
      message: { role: 'assistant', content: '' },
      toolCalls: [{
        toolCallId: 'tc2',
        toolName: 'skip_reply',
        arguments: '{}',
      }],
    }];

    const msgs = conversationToSdkMessages(entries as any);
    expect(msgs).toEqual([]);
  });

  it('should emit reasoning part before text and tool calls', () => {
    const entries = [{
      type: EEntryType.Assistant,
      uuid: 'a1',
      parentUuid: null,
      sessionId: 's1',
      timestamp: new Date().toISOString(),
      message: { role: 'assistant', content: 'Let me look.', reasoning: 'thinking about it' },
      toolCalls: [{
        toolCallId: 'tc1',
        toolName: 'bash',
        arguments: '{"command":"ls"}',
      }],
    }];

    const msgs = conversationToSdkMessages(entries as any);
    const assistant = msgs[0] as any;
    expect(Array.isArray(assistant.content)).toBe(true);
    expect(assistant.content[0]).toEqual({ type: 'reasoning', text: 'thinking about it' });
    expect(assistant.content[1]).toEqual({ type: 'text', text: 'Let me look.' });
    expect(assistant.content[2]).toEqual(expect.objectContaining({ type: 'tool-call', toolName: 'bash' }));
  });

  it('should emit reasoning part for text-only entries', () => {
    const entries = [{
      type: EEntryType.Assistant,
      uuid: 'a1',
      parentUuid: null,
      sessionId: 's1',
      timestamp: new Date().toISOString(),
      message: { role: 'assistant', content: 'Done.', reasoning: 'hmm' },
    }];

    const msgs = conversationToSdkMessages(entries as any);
    const assistant = msgs[0] as any;
    expect(Array.isArray(assistant.content)).toBe(true);
    expect(assistant.content).toEqual([
      { type: 'reasoning', text: 'hmm' },
      { type: 'text', text: 'Done.' },
    ]);
  });

  it('should backfill a placeholder reasoning part for entries without reasoning in a thinking conversation', () => {
    // Regression: the model sometimes skips thinking on a step; replaying that
    // assistant message without reasoning_content makes thinking endpoints
    // (DeepSeek) reject the whole request.
    const entries = [
      {
        type: EEntryType.Assistant,
        uuid: 'a1',
        parentUuid: null,
        sessionId: 's1',
        timestamp: new Date().toISOString(),
        message: { role: 'assistant', content: '', reasoning: 'thought hard' },
        toolCalls: [{
          toolCallId: 'tc1',
          toolName: 'bash',
          arguments: '{"command":"ls"}',
        }],
      },
      {
        type: EEntryType.Assistant,
        uuid: 'a2',
        parentUuid: null,
        sessionId: 's1',
        timestamp: new Date().toISOString(),
        message: { role: 'assistant', content: '好的，稍等。' }, // no reasoning — model skipped thinking
      },
    ];

    const msgs = conversationToSdkMessages(entries as any);
    const noReasoning = msgs.filter((m: any) => m.role === 'assistant')[1] as any;
    expect(noReasoning.content[0]).toEqual({ type: 'reasoning', text: ' ' });
    expect(noReasoning.content[1]).toEqual({ type: 'text', text: '好的，稍等。' });
  });

  it('should NOT backfill reasoning when the conversation has no thinking evidence', () => {
    const entries = [{
      type: EEntryType.Assistant,
      uuid: 'a1',
      parentUuid: null,
      sessionId: 's1',
      timestamp: new Date().toISOString(),
      message: { role: 'assistant', content: 'Hi there' },
    }];

    const msgs = conversationToSdkMessages(entries as any);
    expect(msgs[0]).toEqual({ role: 'assistant', content: 'Hi there' });
  });
});

// --- ensureUserTurn ---

describe('ensureUserTurn', () => {
  it('prepends the seed when the message list is empty', () => {
    const messages = ensureUserTurn([]);
    expect(messages).toEqual([{ role: 'user', content: COMPACTION_CONTINUATION }]);
  });

  it('prepends the seed when only assistant and tool messages remain (issue #95)', () => {
    const messages = ensureUserTurn([
      { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'tc1', toolName: 'skip_reply', input: {} }] },
      { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'tc1', toolName: 'skip_reply', output: { type: 'text', value: '(skipped)' } }] },
    ]);
    expect(messages).toHaveLength(3);
    expect(messages[0]).toEqual({ role: 'user', content: COMPACTION_CONTINUATION });
  });

  it('prepends the seed when only a system signal remains', () => {
    const messages = ensureUserTurn([{ role: 'system', content: '[WORKER PROGRESS SIGNAL: PROGRESS] tick' }]);
    expect(messages).toHaveLength(2);
    expect(messages[0]).toMatchObject({ role: 'user' });
  });

  it('returns the same array untouched when a user message already leads the list', () => {
    const messages: ModelMessage[] = [
      { role: 'user', content: 'hello' },
      { role: 'assistant', content: 'hi' },
    ];
    expect(ensureUserTurn(messages)).toBe(messages);
  });

  it('returns the same array untouched when the user message sits later — the gateway only needs one', () => {
    // The GLM MaaS gateway rejects a request without a single `user` message;
    // where it sits does not matter (measured, issue #124 ch. 6).
    const messages: ModelMessage[] = [
      { role: 'system', content: '[WORKER PROGRESS SIGNAL: PROGRESS] tick' },
      { role: 'assistant', content: 'working' },
      { role: 'user', content: 'hello' },
    ];
    expect(ensureUserTurn(messages)).toBe(messages);
  });

  it('a compacted conversation opens with the summary, so no seed is added', () => {
    // Entry-level view: a retained assistant step, then the compact marker
    // whose content is the summary.
    const ts = new Date().toISOString();
    const entries = [
      {
        type: EEntryType.Assistant,
        uuid: 'a-kept',
        parentUuid: null,
        sessionId: 's1',
        timestamp: ts,
        message: { role: 'assistant', content: 'working' },
        toolCalls: [{ toolCallId: 'tc-kept', toolName: 'bash', arguments: '{"command":"ls"}' }],
      },
      {
        type: EEntryType.System,
        uuid: 'compact-1',
        parentUuid: null,
        sessionId: 's1',
        timestamp: ts,
        subtype: 'compact',
        content: 'older work',
        compactMeta: { summarizedTokenCount: 100 },
      },
    ];
    const messages = ensureUserTurn(conversationToSdkMessages(entries as any));
    expect(messages[0]!.role).toBe('user');
    expect(String(messages[0]!.content)).toContain('[Conversation Summary]');
    expect(messages.some((message) => message.content === COMPACTION_CONTINUATION)).toBe(false);
  });

  it('uses the supplied seed text and never mutates the input', () => {
    const input: ModelMessage[] = [{ role: 'assistant', content: 'partial' }];
    const messages = ensureUserTurn(input, 'custom seed');
    expect(messages[0]).toEqual({ role: 'user', content: 'custom seed' });
    expect(input).toHaveLength(1);
  });
});

// --- compaction summary in the request ---

describe('conversationToSdkMessages: compaction summary', () => {
  const ts = new Date().toISOString();
  const base = { parentUuid: null, sessionId: 's1', timestamp: ts };
  const user = (uuid: string, content: string) => ({ ...base, type: EEntryType.User, uuid, message: { role: 'user', content } });
  const marker = (uuid: string, content: string, compactMeta: Record<string, unknown> = {}) => ({
    ...base,
    type: EEntryType.System,
    uuid,
    subtype: 'compact',
    content,
    compactMeta: { summarizedTokenCount: 100, ...compactMeta },
  });
  const signal = (uuid: string, content: string) => ({ ...base, type: EEntryType.Signal, uuid, subtype: 'worker_progress', content });
  /** 0.9.9 – 1.0.1: the summary stored as a user entry of its own. */
  const summaryEntry = (uuid: string, summary: string) => ({
    ...user(uuid, `[Conversation Summary]\n${summary}`),
    actor: { kind: 'system', id: 'compaction' },
  });
  const texts = (messages: ModelMessage[]) => messages.map((message) => message.content);

  it('puts the summary first as a user message that says what it is; the marker itself is not a message', () => {
    const msgs = conversationToSdkMessages([
      user('u-old', 'what was asked before') as any,
      marker('compact-1', 'what happened before') as any,
      signal('sig-1', 'still working') as any,
    ]);

    expect(msgs).toHaveLength(3);
    expect(msgs[0]).toEqual({ role: 'user', content: compactSummaryMessage('what happened before') });
    expect(msgs[1]).toEqual({ role: 'user', content: 'what was asked before' });
    expect(msgs[2]).toMatchObject({ role: 'system', content: '[WORKER PROGRESS SIGNAL: PROGRESS] still working' });
  });

  it('reads the 0.9.9 – 1.0.1 pair: the linked entry supplies the summary and is not replayed', () => {
    const msgs = conversationToSdkMessages([
      marker('compact-1', '[Context compacted] The entries above are the retained recent history.', { summaryEntryUuid: 'sum-1' }) as any,
      summaryEntry('sum-1', 'older work') as any,
      user('u-new', 'and then') as any,
    ]);

    expect(msgs[0]).toEqual({ role: 'user', content: compactSummaryMessage('older work') });
    expect(texts(msgs.slice(1))).toEqual(['and then']);
  });

  it('only the last marker counts: an earlier marker and its pair are covered by the newer summary', () => {
    const msgs = conversationToSdkMessages([
      marker('compact-1', 'first summary', { summaryEntryUuid: 'sum-1' }) as any,
      summaryEntry('sum-1', 'first summary') as any,
      user('u-mid', 'between compactions') as any,
      marker('compact-2', 'second summary, already including the first') as any,
      signal('sig-2', 'latest signal') as any,
    ]);

    expect(msgs).toHaveLength(3);
    expect(msgs[0]).toEqual({ role: 'user', content: compactSummaryMessage('second summary, already including the first') });
    expect(msgs[1]).toEqual({ role: 'user', content: 'between compactions' });
    expect(msgs[2]).toMatchObject({ role: 'system', content: '[WORKER PROGRESS SIGNAL: PROGRESS] latest signal' });
  });

  it('replays a stored pair the old way when its linked entry is outside the range', () => {
    // A half-truncation can start the zone between a 0.9.9 marker and its
    // summary entry: the marker is gone, the summary entry is still a record.
    const msgs = conversationToSdkMessages([
      summaryEntry('sum-1', 'older work') as any,
      user('u-new', 'and then') as any,
    ]);

    expect(msgs).toEqual([
      { role: 'user', content: '[Conversation Summary]\nolder work' },
      { role: 'user', content: 'and then' },
    ]);
  });

  it('skips a marker whose linked entry is missing, without inventing a summary', () => {
    const msgs = conversationToSdkMessages([
      marker('compact-1', '[Context compacted] …', { summaryEntryUuid: 'sum-missing' }) as any,
      user('u-new', 'and then') as any,
    ]);

    expect(msgs).toEqual([{ role: 'user', content: 'and then' }]);
  });
});

// --- buildAssistantEntry ---

describe('buildAssistantEntry', () => {
  it('should build entry from text-only event', () => {
    const event = {
      text: 'Hello world',
      reasoningText: undefined,
      toolCalls: [],
      toolResults: [],
      usage: { inputTokens: 10, outputTokens: 20 },
      finishReason: 'stop',
    };

    const entry = buildAssistantEntry(event as any, 's1');
    expect(entry.type).toBe(EEntryType.Assistant);
    expect(entry.message.content).toBe('Hello world');
    expect(entry.message.usage).toEqual({ inputTokens: 10, outputTokens: 20 });
    expect(entry.toolCalls).toBeUndefined();
    expect(entry.toolResults).toBeUndefined();
    expect(entry.sessionId).toBe('s1');
  });

  it('should build entry with tool calls and results', () => {
    const event = {
      text: '',
      toolCalls: [{
        toolCallId: 'tc1',
        toolName: 'bash',
        args: { command: 'ls' },
      }],
      toolResults: [{
        toolCallId: 'tc1',
        toolName: 'bash',
        output: 'file.txt',
      }],
      usage: { inputTokens: 50, outputTokens: 30 },
      finishReason: 'tool-calls',
    };

    const entry = buildAssistantEntry(event as any, 's1');
    expect(entry.toolCalls).toHaveLength(1);
    expect(entry.toolCalls![0].toolName).toBe('bash');
    expect(entry.toolResults).toHaveLength(1);
    expect(entry.toolResults![0].output).toEqual({ type: 'text', value: 'file.txt' });
  });

  it('should use provided uuid', () => {
    const event = { text: 'x', usage: undefined, finishReason: 'stop' };
    const entry = buildAssistantEntry(event as any, 's1', 'custom-uuid');
    expect(entry.uuid).toBe('custom-uuid');
  });

  it('should capture reasoningText when present', () => {
    const event = {
      text: 'ok',
      reasoningText: 'step-by-step thought',
      toolCalls: [],
      toolResults: [],
      usage: undefined,
      finishReason: 'stop',
    };

    const entry = buildAssistantEntry(event as any, 's1');
    expect(entry.message.reasoning).toBe('step-by-step thought');
  });

  it('should fall back to joining reasoning parts when reasoningText is empty', () => {
    const event = {
      text: 'ok',
      reasoningText: undefined,
      reasoning: [{ type: 'reasoning', text: 'part one' }, { type: 'reasoning', text: 'part two' }],
      toolCalls: [],
      toolResults: [],
      usage: undefined,
      finishReason: 'stop',
    };

    const entry = buildAssistantEntry(event as any, 's1');
    expect(entry.message.reasoning).toBe('part one\npart two');
  });

  it('should generate uuid when not provided', () => {
    const event = { text: 'x', usage: undefined, finishReason: 'stop' };
    const entry = buildAssistantEntry(event as any, 's1');
    expect(entry.uuid).toMatch(/^step-/);
  });

  it('should handle tool-error content parts', () => {
    const event = {
      text: '',
      toolCalls: [{
        toolCallId: 'tc1',
        toolName: 'bad_tool',
        args: {},
      }],
      toolResults: [],
      content: [{
        type: 'tool-error',
        toolCallId: 'tc1',
        toolName: 'bad_tool',
        error: { message: 'Schema validation failed' },
      }],
      usage: undefined,
      finishReason: 'tool-calls',
    };

    const entry = buildAssistantEntry(event as any, 's1');
    expect(entry.toolResults).toHaveLength(1);
    expect(entry.toolResults![0].isError).toBe(true);
    expect(entry.toolResults![0].output.value).toContain('Schema validation failed');
  });

  // --- SDK metadata fields (model / usage detail / requestId / stepIndex / timing) ---

  it('should fill model, usage extensions, requestId, stepIndex and timing from SDK fields', () => {
    // Field shapes verified against ai SDK StepResult:
    // model: { provider, modelId }; usage: { inputTokens, outputTokens, totalTokens,
    // inputTokenDetails.cacheReadTokens, outputTokenDetails.reasoningTokens };
    // response: { id, timestamp }; stepNumber (zero-based).
    const event = {
      text: 'ok',
      reasoningText: undefined,
      toolCalls: [],
      toolResults: [],
      content: [],
      usage: {
        inputTokens: 100,
        outputTokens: 40,
        totalTokens: 140,
        inputTokenDetails: { cacheReadTokens: 60 },
        outputTokenDetails: { reasoningTokens: 12 },
      },
      finishReason: 'stop',
      stepNumber: 2,
      model: { provider: 'anthropic', modelId: 'claude-sonnet-4' },
      response: { id: 'resp_abc123', timestamp: new Date('2026-10-30T10:00:00Z') },
    };

    const entry = buildAssistantEntry(event as any, 's1');
    expect(entry.model).toEqual({ provider: 'anthropic', model: 'claude-sonnet-4' });
    expect(entry.message.usage).toEqual({
      inputTokens: 100,
      outputTokens: 40,
      cachedInputTokens: 60,
      reasoningTokens: 12,
      totalTokens: 140,
    });
    expect(entry.requestId).toBe('resp_abc123');
    expect(entry.stepIndex).toBe(2);
    expect(entry.timing?.startedAt).toBe('2026-10-30T10:00:00.000Z');
    expect(entry.timing?.durationMs).toBeGreaterThanOrEqual(0);
    // Trace ids must never be fabricated when the caller has no context.
    expect(entry.traceId).toBeUndefined();
    expect(entry.spanId).toBeUndefined();
  });

  it('should map deprecated top-level usage fields when token details are absent', () => {
    const event = {
      text: 'ok',
      usage: { inputTokens: 10, outputTokens: 5, cachedInputTokens: 4, reasoningTokens: 2 },
      finishReason: 'stop',
    };

    const entry = buildAssistantEntry(event as any, 's1');
    expect(entry.message.usage).toEqual({
      inputTokens: 10,
      outputTokens: 5,
      cachedInputTokens: 4,
      reasoningTokens: 2,
    });
  });

  it('should omit metadata fields when the SDK event does not provide them', () => {
    const event = {
      text: 'hi',
      usage: { inputTokens: 5, outputTokens: 6 },
      finishReason: 'stop',
    };

    const entry = buildAssistantEntry(event as any, 's1');
    expect(entry.message.usage).toEqual({ inputTokens: 5, outputTokens: 6 });
    expect(entry.model).toBeUndefined();
    expect(entry.requestId).toBeUndefined();
    expect(entry.stepIndex).toBeUndefined();
    expect(entry.timing?.startedAt).toBeUndefined();
    expect(entry.traceId).toBeUndefined();
    expect(entry.spanId).toBeUndefined();
  });

  it('should accept caller-provided timing and trace ids via optional extras', () => {
    const event = {
      text: 'hi',
      usage: { inputTokens: 5, outputTokens: 6 },
      finishReason: 'stop',
    };

    const entry = buildAssistantEntry(event as any, 's1', 'step-uuid-1', {
      startedAt: '2026-10-30T10:00:00.000Z',
      endedAt: '2026-10-30T10:00:05.000Z',
      firstTokenAt: '2026-10-30T10:00:01.000Z',
      traceId: 'trace-42',
      spanId: 'span-42',
    });
    expect(entry.uuid).toBe('step-uuid-1');
    expect(entry.timing).toEqual({
      startedAt: '2026-10-30T10:00:00.000Z',
      firstTokenAt: '2026-10-30T10:00:01.000Z',
      endedAt: '2026-10-30T10:00:05.000Z',
      durationMs: 5000,
    });
    expect(entry.traceId).toBe('trace-42');
    expect(entry.spanId).toBe('span-42');
  });

  it('should backfill temperature/maxOutputTokens from extras into the model section', () => {
    const event = {
      text: 'hi',
      usage: { inputTokens: 5, outputTokens: 6 },
      finishReason: 'stop',
      model: { provider: 'openai-compatible', modelId: 'fake-model' },
    };

    const entry = buildAssistantEntry(event as any, 's1', undefined, {
      temperature: 0.2,
      maxOutputTokens: 4096,
    });
    expect(entry.model).toEqual({
      provider: 'openai-compatible',
      model: 'fake-model',
      temperature: 0.2,
      maxOutputTokens: 4096,
    });
  });

  it('should create the model section from config extras alone when the SDK event has none', () => {
    const event = { text: 'hi', usage: { inputTokens: 5, outputTokens: 6 }, finishReason: 'stop' };
    const entry = buildAssistantEntry(event as any, 's1', undefined, { temperature: 0.7 });
    expect(entry.model).toEqual({ temperature: 0.7 });
  });

  it('should omit temperature/maxOutputTokens entirely when neither source provides them', () => {
    const event = {
      text: 'hi',
      usage: { inputTokens: 5, outputTokens: 6 },
      finishReason: 'stop',
      model: { provider: 'anthropic', modelId: 'claude-sonnet-4' },
    };
    const entry = buildAssistantEntry(event as any, 's1');
    expect(entry.model).toEqual({ provider: 'anthropic', model: 'claude-sonnet-4' });
  });

  it('should prefer the SDK response.timestamp over the caller-provided startedAt', () => {
    const event = {
      text: 'hi',
      usage: { inputTokens: 5, outputTokens: 6 },
      finishReason: 'stop',
      response: { id: 'resp_ts', timestamp: new Date('2026-10-30T09:00:00Z') },
    };
    const entry = buildAssistantEntry(event as any, 's1', undefined, {
      startedAt: '2026-10-30T10:00:00.000Z',
    });
    expect(entry.timing?.startedAt).toBe('2026-10-30T09:00:00.000Z');
  });

  it('should still work with the pre-extras call signatures', () => {
    const event = { text: 'legacy', usage: { inputTokens: 1, outputTokens: 1 }, finishReason: 'stop' };
    // Two-arg form
    const twoArg = buildAssistantEntry(event as any, 's1');
    expect(twoArg.type).toBe(EEntryType.Assistant);
    expect(twoArg.sessionId).toBe('s1');
    // Three-arg form (uuid, no extras)
    const threeArg = buildAssistantEntry(event as any, 's1', 'fixed-uuid');
    expect(threeArg.uuid).toBe('fixed-uuid');
    expect(threeArg.timing).toEqual({ endedAt: expect.any(String) });
  });
});

// --- buildAssistantEntry: recorded tool execution metadata ---

describe('buildAssistantEntry: recorded tool calls', () => {
  it('merges recorder data (taskId / status / timing) into tool calls and results', async () => {
    const { ToolCallRecorder } = await import('@/services/agents/utils/tool-call-recorder');
    const rec = new ToolCallRecorder();
    rec.start('tc1', 'add_task');
    rec.finish('tc1', 'succeeded');
    rec.attachTask('tc1', 't-42');

    const event = {
      text: '',
      toolCalls: [{ toolCallId: 'tc1', toolName: 'add_task', args: { title: 'T' } }],
      toolResults: [{ toolCallId: 'tc1', toolName: 'add_task', output: 'Task t-42 added' }],
      usage: undefined,
      finishReason: 'tool-calls',
    };

    const entry = buildAssistantEntry(event as any, 's1', undefined, {
      recordedToolCalls: (id) => rec.lookup(id),
    });
    // Async dispatch semantics: the call stays 'running' with the task id.
    expect(entry.toolCalls![0]).toMatchObject({
      toolCallId: 'tc1', taskId: 't-42', status: 'running',
    });
    expect(entry.toolCalls![0].startedAt).toBeTruthy();
    expect(entry.toolCalls![0].endedAt).toBeTruthy();
    expect(entry.toolResults![0]).toMatchObject({ toolCallId: 'tc1', status: 'running' });
    expect(entry.toolResults![0].startedAt).toBeTruthy();
  });

  it('marks SDK tool-error parts as failed with an error type', () => {
    const event = {
      text: '',
      toolCalls: [{ toolCallId: 'tc1', toolName: 'bad_tool', args: {} }],
      toolResults: [],
      content: [{ type: 'tool-error', toolCallId: 'tc1', toolName: 'bad_tool', error: { message: 'nope' } }],
      usage: undefined,
      finishReason: 'tool-calls',
    };
    const entry = buildAssistantEntry(event as any, 's1');
    expect(entry.toolResults![0].status).toBe('failed');
    expect(entry.toolResults![0].errorType).toBe('ToolInputValidationError');
  });
});
