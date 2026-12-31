import { describe, it, expect } from 'vitest';
import { compactionSummaryText, entriesToDisplayItems, entryToDisplayItem, isCompactionSummary, signalToDisplayItem } from '../display';
import { EEntryType, ESignalSubtype, ESystemSubtype } from '@wayang-ai/protocol/types/conversation';
import type { UserEntry, AssistantEntry, SignalEntry, SystemEntry } from '@wayang-ai/protocol/types/conversation';
import type { ControllerSignal } from '@wayang-ai/protocol/types/signal';

// --- entryToDisplayItem ---

describe('entryToDisplayItem', () => {
  const makeUserEntry = (content: string): UserEntry => ({
    type: EEntryType.User,
    uuid: 'u-1',
    parentUuid: null,
    sessionId: 'controller',
    timestamp: new Date().toISOString(),
    message: { role: 'user', content },
  });

  const makeAssistantEntry = (content: string, overrides?: Partial<AssistantEntry>): AssistantEntry => ({
    type: EEntryType.Assistant,
    uuid: 'a-1',
    parentUuid: null,
    sessionId: 'controller',
    timestamp: new Date().toISOString(),
    message: { role: 'assistant', content },
    ...overrides,
  });

  const makeSignalEntry = (overrides?: Partial<SignalEntry>): SignalEntry => ({
    type: EEntryType.Signal,
    uuid: 'sig-1',
    parentUuid: null,
    sessionId: 'controller',
    timestamp: new Date().toISOString(),
    subtype: ESignalSubtype.WorkerProgress,
    workerId: 'w-001',
    workerType: 'puppet',
    emoji: '\u{1F9F8}',
    taskId: 't-001',
    taskTitle: 'Build module',
    content: 'Compiling...',
    ...overrides,
  });

  const makeSystemEntry = (overrides?: Partial<SystemEntry>): SystemEntry => ({
    type: EEntryType.System,
    uuid: 'sys-1',
    parentUuid: null,
    sessionId: 'controller',
    timestamp: new Date().toISOString(),
    subtype: ESystemSubtype.Error,
    content: 'something happened',
    ...overrides,
  });

  it('should convert user entry', () => {
    const item = entryToDisplayItem(makeUserEntry('hello'));
    expect(item).toMatchObject({ role: 'user', content: 'hello' });
  });

  it('should convert assistant entry with sections', () => {
    const entry = makeAssistantEntry('response text', {
      toolCalls: [{ toolCallId: 'tc-1', toolName: 'add_task', arguments: '{}' }],
      toolResults: [{ toolCallId: 'tc-1', toolName: 'add_task', output: { type: 'text', value: 'ok' } }],
    });
    const item = entryToDisplayItem(entry)!;
    expect(item.role).toBe('assistant');
    expect(item.sections).toHaveLength(3); // content + tool_call + tool_result
  });

  it('should pass the interrupted flag through for truncated assistant entries', () => {
    const item = entryToDisplayItem(makeAssistantEntry('partial answer', { interrupted: true }))!;
    expect(item.role).toBe('assistant');
    expect(item.interrupted).toBe(true);
    // Absent on normal entries — not fabricated.
    expect(entryToDisplayItem(makeAssistantEntry('full answer'))!.interrupted).toBeUndefined();
  });

  it('should keep a step interrupted while it was still thinking: reasoning section, no content, the flag', () => {
    // No text was ever produced; the thinking the user watched is on the record.
    const item = entryToDisplayItem(makeAssistantEntry('', {
      interrupted: true,
      message: { role: 'assistant', content: '', reasoning: 'weighing the options' },
    }))!;
    expect(item.role).toBe('assistant');
    expect(item.interrupted).toBe(true);
    expect(item.sections).toEqual([{ kind: 'reasoning', id: 'reasoning', text: 'weighing the options' }]);
  });

  it('hides only the finish marker in a silent business step', () => {
    const entry = makeAssistantEntry('', {
      toolCalls: ['finish_turn', 'update_task'].map(toolName => ({ toolName, toolCallId: toolName, arguments: '{}' })),
      toolResults: ['update_task', 'finish_turn'].map(toolName => ({
        toolName, toolCallId: toolName, output: { type: 'text', value: 'ok' },
      })),
    });
    expect(entryToDisplayItem(entry)?.sections?.map(s => s.toolName)).toEqual(['update_task', 'update_task']);
  });

  it('should return null for skip_reply entries with no text', () => {
    const entry = makeAssistantEntry('', {
      toolCalls: [{ toolCallId: 'tc-1', toolName: 'skip_reply', arguments: '{}' }],
    });
    expect(entryToDisplayItem(entry)).toBeNull();
  });

  // issue #96: a mixed step (text + skip_reply) keeps its text; only the
  // skip_reply tool sections are filtered out.
  it('should render a mixed entry (text + skip_reply) with its text and no skip_reply sections', () => {
    const entry = makeAssistantEntry('第 2 轮成功：PR 已建，正在回读校验。', {
      toolCalls: [{ toolCallId: 'tc-skip', toolName: 'skip_reply', arguments: '{}' }],
      toolResults: [{ toolCallId: 'tc-skip', toolName: 'skip_reply', output: { type: 'text', value: '(skipped)' } }],
    });
    const item = entryToDisplayItem(entry)!;
    expect(item).not.toBeNull();
    expect(item.role).toBe('assistant');
    expect(item.content).toBe('第 2 轮成功：PR 已建，正在回读校验。');
    const kinds = item.sections!.map(s => s.kind);
    expect(kinds).toContain('content');
    expect(kinds).not.toContain('tool_call');
    expect(kinds).not.toContain('tool_result');
    expect(item.sections!.every(s => s.toolName !== 'skip_reply')).toBe(true);
  });

  it('should return null for a reasoning-only skip_reply entry', () => {
    const entry = makeAssistantEntry('', {
      message: { role: 'assistant', content: '', reasoning: 'nothing to say' },
      toolCalls: [{ toolCallId: 'tc-1', toolName: 'skip_reply', arguments: '{}' }],
    });
    expect(entryToDisplayItem(entry)).toBeNull();
  });

  it('should return null for a skip_reply entry with whitespace-only text', () => {
    const entry = makeAssistantEntry('   \n ', {
      toolCalls: [{ toolCallId: 'tc-1', toolName: 'skip_reply', arguments: '{}' }],
    });
    expect(entryToDisplayItem(entry)).toBeNull();
  });

  it('should extract workerType, emoji, taskTitle from signal entry', () => {
    const item = entryToDisplayItem(makeSignalEntry());
    expect(item).toMatchObject({
      role: 'signal',
      subtype: 'worker_progress',
      content: 'Compiling...',
      workerType: 'puppet',
      emoji: '\u{1F9F8}',
      taskId: 't-001',
      taskTitle: 'Build module',
      workerId: 'w-001',
    });
  });

  it('should handle completed signal entry with all fields', () => {
    const item = entryToDisplayItem(makeSignalEntry({
      subtype: ESignalSubtype.WorkerCompleted,
      content: 'Done successfully',
      workerType: 'claude-code',
      emoji: '\u{1F9E0}',
      taskTitle: 'Refactor code',
    }));
    expect(item).toMatchObject({
      subtype: 'worker_completed',
      content: 'Done successfully',
      workerType: 'claude-code',
      emoji: '\u{1F9E0}',
      taskTitle: 'Refactor code',
    });
  });

  it('should handle signal entry with optional fields missing', () => {
    const item = entryToDisplayItem(makeSignalEntry({
      workerType: undefined,
      emoji: undefined,
      taskId: undefined,
    }));
    expect(item!.workerType).toBeUndefined();
    expect(item!.emoji).toBeUndefined();
    expect(item!.taskId).toBeUndefined();
    expect(item!.taskTitle).toBe('Build module'); // still present from makeSignalEntry
  });

  it('should pass permissionMeta through for permission_request signal entries', () => {
    const item = entryToDisplayItem(makeSignalEntry({
      subtype: ESignalSubtype.PermissionRequest,
      content: '[PERMISSION REQUEST] Worker w-001 wants to run bash.',
      permissionMeta: {
        requestId: 'perm-1-abcd',
        toolName: 'bash',
        toolArgs: { command: 'rm -rf /tmp' },
        description: 'Execute shell command: rm -rf /tmp',
      },
    }));
    expect(item).toMatchObject({
      role: 'signal',
      subtype: 'permission_request',
      content: '[PERMISSION REQUEST] Worker w-001 wants to run bash.',
      permissionMeta: {
        requestId: 'perm-1-abcd',
        toolName: 'bash',
        toolArgs: { command: 'rm -rf /tmp' },
        description: 'Execute shell command: rm -rf /tmp',
      },
    });
  });

  it('should leave permissionMeta undefined for legacy permission_request entries', () => {
    const item = entryToDisplayItem(makeSignalEntry({
      subtype: ESignalSubtype.PermissionRequest,
      content: '[PERMISSION REQUEST] legacy flattened text',
    }));
    expect(item!.permissionMeta).toBeUndefined();
    expect(item!.subtype).toBe('permission_request');
    expect(item!.content).toBe('[PERMISSION REQUEST] legacy flattened text');
  });

  it('should pass compactMeta through for system entries', () => {
    const item = entryToDisplayItem(makeSystemEntry({
      subtype: ESystemSubtype.Compact,
      content: 'compaction summary',
      compactMeta: { summarizedTokenCount: 42 },
    }));
    expect(item).toMatchObject({
      role: 'system',
      subtype: 'compact',
      content: 'compaction summary',
      compactMeta: { summarizedTokenCount: 42 },
    });
  });

  it('should leave compactMeta undefined for entries without it', () => {
    // Legacy subtype=compact record without compactMeta
    const legacy = entryToDisplayItem(makeSystemEntry({
      subtype: ESystemSubtype.Compact,
      content: 'legacy worker success record',
    }));
    expect(legacy!.compactMeta).toBeUndefined();

    // New-style task_result record
    const taskResult = entryToDisplayItem(makeSystemEntry({
      subtype: ESystemSubtype.TaskResult,
      content: 'task finished successfully',
    }));
    expect(taskResult).toMatchObject({
      role: 'system',
      subtype: 'task_result',
      content: 'task finished successfully',
    });
    expect(taskResult!.compactMeta).toBeUndefined();
  });
});

describe('entryToDisplayItem: whitespace-only sections', () => {
  const base = {
    type: EEntryType.Assistant,
    uuid: 'a-ws',
    parentUuid: null,
    sessionId: 'controller',
    timestamp: new Date().toISOString(),
  } as const;

  it('skips whitespace-only reasoning and content (no empty thinking row)', () => {
    const item = entryToDisplayItem({
      ...base,
      message: { role: 'assistant', content: '  \n', reasoning: ' \n ' },
      toolCalls: [{ toolCallId: 'tc-1', toolName: 'respond_permission', arguments: '{}' }],
    } as AssistantEntry);
    const kinds = item!.sections!.map(s => s.kind);
    expect(kinds).not.toContain('reasoning');
    expect(kinds).not.toContain('content');
    expect(kinds).toContain('tool_call');
  });

  it('keeps non-empty reasoning, trimmed', () => {
    const item = entryToDisplayItem({
      ...base,
      message: { role: 'assistant', content: '', reasoning: '\n Approve it.\n' },
    } as AssistantEntry);
    expect(item!.sections!.find(s => s.kind === 'reasoning')?.text).toBe('Approve it.');
  });

  it('hides a step with nothing to show: whitespace-only text and no tool sections', () => {
    expect(
      entryToDisplayItem({ ...base, message: { role: 'assistant', content: '\n\n', reasoning: ' ' } } as AssistantEntry),
    ).toBeNull();
  });

  it('hides the live entry right after a whitespace-only first chunk', () => {
    // Core publishes the live entry on the first chunk; no visible text yet.
    expect(
      entryToDisplayItem({ ...base, message: { role: 'assistant', content: '', reasoning: '\n' } } as AssistantEntry),
    ).toBeNull();
  });

  it('keeps a step whose only section is a tool call', () => {
    const item = entryToDisplayItem({
      ...base,
      message: { role: 'assistant', content: ' \n', reasoning: '' },
      toolCalls: [{ toolCallId: 'tc-1', toolName: 'add_task', arguments: '{}' }],
    } as AssistantEntry);
    expect(item!.sections!.map(s => s.kind)).toEqual(['tool_call']);
  });

  it('keeps an interrupted step that has no sections: its badge still needs a row', () => {
    const item = entryToDisplayItem({
      ...base,
      interrupted: true,
      message: { role: 'assistant', content: '  ', reasoning: '' },
    } as AssistantEntry);
    expect(item?.interrupted).toBe(true);
    expect(item?.sections).toEqual([]);
  });
});

// --- signalToDisplayItem ---

describe('signalToDisplayItem', () => {
  it('should convert input signal to user display item', () => {
    const signal: ControllerSignal = {
      id: 'sig-in',
      source: 'user',
      type: 'input',
      payload: { text: 'hello world' },
      timestamp: Date.now(),
      status: 'unread',
    };

    const item = signalToDisplayItem(signal);
    expect(item).toMatchObject({
      role: 'user',
      content: 'hello world',
      read: false,
    });
  });

  it('should convert completed signal with all metadata', () => {
    const signal: ControllerSignal = {
      id: 'sig-comp',
      source: 'worker',
      type: 'completed',
      payload: {
        taskId: 't-1',
        workerId: 'w-1',
        workerType: 'claude-code',
        emoji: '\u{1F9E0}',
        taskTitle: 'Write tests',
        summary: 'Tests written',
      },
      timestamp: Date.now(),
      status: 'unread',
    };

    const item = signalToDisplayItem(signal);
    expect(item).toMatchObject({
      role: 'signal',
      subtype: 'worker_completed',
      content: 'Tests written',
      taskId: 't-1',
      workerId: 'w-1',
      workerType: 'claude-code',
      emoji: '\u{1F9E0}',
      taskTitle: 'Write tests',
      read: false,
    });
  });

  it('should convert failed signal with error content', () => {
    const signal: ControllerSignal = {
      id: 'sig-fail',
      source: 'worker',
      type: 'failed',
      payload: {
        taskId: 't-2',
        workerId: 'w-2',
        workerType: 'puppet',
        emoji: '\u{1F9F8}',
        taskTitle: 'Build',
        error: 'Build failed',
      },
      timestamp: Date.now(),
      status: 'unread',
    };

    const item = signalToDisplayItem(signal);
    expect(item).toMatchObject({
      subtype: 'worker_failed',
      content: 'Build failed',
      workerType: 'puppet',
      emoji: '\u{1F9F8}',
    });
  });

  it('should convert progress signal with message content', () => {
    const signal: ControllerSignal = {
      id: 'sig-prog',
      source: 'worker',
      type: 'progress',
      payload: {
        workerId: 'w-3',
        taskId: 't-3',
        taskTitle: 'Deploy',
        workerType: 'puppet',
        emoji: '\u{1F9F8}',
        message: 'Deploying...',
      },
      timestamp: Date.now(),
      status: 'unread',
    };

    const item = signalToDisplayItem(signal);
    expect(item).toMatchObject({
      subtype: 'worker_progress',
      content: 'Deploying...',
      taskTitle: 'Deploy',
    });
  });

  it('should convert permission_request signal with meta and description content', () => {
    const signal: ControllerSignal = {
      id: 'sig-perm',
      source: 'worker',
      type: 'permission_request',
      payload: {
        requestId: 'perm-7-aaaa',
        workerId: 'w-9',
        taskId: 't-9',
        taskTitle: 'Deploy',
        workerType: 'puppet',
        emoji: '\u{1F9F8}',
        toolName: 'bash',
        toolArgs: { command: 'sudo reboot' },
        description: 'Execute shell command: sudo reboot',
      },
      timestamp: Date.now(),
      status: 'unread',
    };

    const item = signalToDisplayItem(signal);
    expect(item).toMatchObject({
      role: 'signal',
      subtype: 'permission_request',
      content: 'Execute shell command: sudo reboot',
      taskId: 't-9',
      taskTitle: 'Deploy',
      workerId: 'w-9',
      workerType: 'puppet',
      emoji: '\u{1F9F8}',
      read: false,
      permissionMeta: {
        requestId: 'perm-7-aaaa',
        toolName: 'bash',
        toolArgs: { command: 'sudo reboot' },
        description: 'Execute shell command: sudo reboot',
      },
    });
  });

  it('should convert inquiry_timeout signal with the question as content and inquiryMeta', () => {
    const signal: ControllerSignal = {
      id: 'sig-it',
      source: 'worker',
      type: 'inquiry_timeout',
      payload: {
        inquiryId: 'inq-2-efgh',
        workerId: 'w-11',
        taskId: 't-11',
        taskTitle: 'Fix bug',
        workerType: 'puppet',
        emoji: '\u{1F9F8}',
        question: 'Should I keep the temporary file?',
      },
      timestamp: Date.now(),
      status: 'unread',
    };

    const item = signalToDisplayItem(signal);
    expect(item).toMatchObject({
      role: 'signal',
      subtype: 'inquiry_timeout',
      content: 'Should I keep the temporary file?',
      taskId: 't-11',
      taskTitle: 'Fix bug',
      workerId: 'w-11',
      read: false,
      inquiryMeta: {
        inquiryId: 'inq-2-efgh',
        question: 'Should I keep the temporary file?',
      },
    });
  });

  it('should handle signal with missing optional fields', () => {
    const signal: ControllerSignal = {
      id: 'sig-min',
      source: 'worker',
      type: 'progress',
      payload: {
        workerId: 'w-4',
        taskId: 't-4',
        taskTitle: 'Minimal',
        message: 'working',
      },
      timestamp: Date.now(),
      status: 'unread',
    };

    const item = signalToDisplayItem(signal);
    expect(item.workerType).toBeUndefined();
    expect(item.emoji).toBeUndefined();
    expect(item.content).toBe('working');
  });

  // --- New lifecycle signals (issue #30) ---

  it('should convert worker_started signal with message content and worker id', () => {
    const signal: ControllerSignal = {
      id: 'sig-ws',
      source: 'worker',
      type: 'worker_started',
      payload: {
        taskId: 't-5',
        workerId: 'w-5',
        taskTitle: 'Refactor module',
        workerType: 'puppet',
        emoji: '\u{1F9F8}',
        message: 'Worker spawned and started the task.',
        reused: false,
      },
      timestamp: Date.now(),
      status: 'unread',
    };

    const item = signalToDisplayItem(signal);
    expect(item).toMatchObject({
      role: 'signal',
      subtype: 'worker_started',
      content: 'Worker spawned and started the task.',
      taskId: 't-5',
      workerId: 'w-5',
      taskTitle: 'Refactor module',
      workerType: 'puppet',
      emoji: '\u{1F9F8}',
      read: false,
    });
  });

  it('should convert task_queued signal without fabricating a worker id', () => {
    const signal: ControllerSignal = {
      id: 'sig-tq',
      source: 'system',
      type: 'task_queued',
      payload: {
        taskId: 't-6',
        taskTitle: 'Queued module',
        workerType: 'puppet',
        emoji: '\u{1F9F8}',
        message: 'All concurrency slots are busy — the task is queued and will start automatically when a slot frees.',
      },
      timestamp: Date.now(),
      status: 'unread',
    };

    const item = signalToDisplayItem(signal);
    expect(item).toMatchObject({
      role: 'signal',
      subtype: 'task_queued',
      content: 'All concurrency slots are busy — the task is queued and will start automatically when a slot frees.',
      taskId: 't-6',
      taskTitle: 'Queued module',
      read: false,
    });
    // No worker exists while queued — must stay undefined, not 'undefined'.
    expect(item.workerId).toBeUndefined();
  });
});

// --- compaction summaries ---

describe('compaction summaries', () => {
  const ts = '2026-11-30T08:10:00.000Z';
  const envelope = { parentUuid: null, sessionId: 's', timestamp: ts };
  /** 0.9.9 – 1.0.1: the marker names a separate summary entry. */
  const marker: SystemEntry = {
    ...envelope,
    type: EEntryType.System,
    uuid: 'c-1',
    subtype: ESystemSubtype.Compact,
    content: '[Context compacted] The entries above are the retained recent history.',
    compactMeta: { summarizedTokenCount: 41358, createdAt: ts, summaryEntryUuid: 'u-sum' },
  };
  const summary: UserEntry = {
    ...envelope,
    type: EEntryType.User,
    uuid: 'u-sum',
    actor: { kind: 'system', id: 'compaction' },
    message: { role: 'user', content: '[Conversation Summary]\n# Summary\n\n- did A\n- saw B' },
  };
  const taskPrompt: UserEntry = {
    ...envelope,
    type: EEntryType.User,
    uuid: 'u-task',
    actor: { kind: 'system', id: 'engine', taskId: 't-1' },
    message: { role: 'user', content: 'Migrate the orders table.' },
  };
  const typed: UserEntry = { ...envelope, type: EEntryType.User, uuid: 'u-1', message: { role: 'user', content: '继续' } };

  it('a summary is not a message of the user: on its own it becomes no row', () => {
    expect(isCompactionSummary(summary)).toBe(true);
    expect(entryToDisplayItem(summary)).toBeNull();
  });

  it('other system-written user entries — a worker task description — stay visible, and so do typed messages', () => {
    expect(isCompactionSummary(taskPrompt)).toBe(false);
    expect(entryToDisplayItem(taskPrompt)).toMatchObject({ role: 'user', content: 'Migrate the orders table.' });
    expect(entryToDisplayItem(typed)).toMatchObject({ role: 'user', content: '继续' });
  });

  it('the list mapping hands the summary to its marker, without the leading marker line, and drops the row', () => {
    const items = entriesToDisplayItems([marker, summary]);
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      role: 'system',
      subtype: ESystemSubtype.Compact,
      compactMeta: { summarizedTokenCount: 41358, summaryEntryUuid: 'u-sum' },
      compactSummary: '# Summary\n\n- did A\n- saw B',
    });
    // The marker's own text is a note for the model; it stays on the item, the summary is added.
    expect(items[0]?.content).toBe(marker.content);
    expect(items[1]).toBeNull();
  });

  it('order and the nulls of hidden entries are kept for everything else', () => {
    const blank: AssistantEntry = { ...envelope, type: EEntryType.Assistant, uuid: 'a-0', message: { role: 'assistant', content: '   ' } };
    const items = entriesToDisplayItems([typed, blank, marker, summary, taskPrompt]);
    expect(items.map((item) => (item === null ? null : item.id))).toEqual(['u-1', null, 'c-1', null, 'u-task']);
    expect(items[4]).toMatchObject({ role: 'user' });
  });

  it('a marker whose summary entry is not loaded shows no summary; nothing is invented', () => {
    const [item] = entriesToDisplayItems([marker]);
    expect(item).toMatchObject({ role: 'system' });
    expect(item?.compactSummary).toBeUndefined();
  });

  it('a marker that names something other than a summary gets nothing from it', () => {
    const odd: SystemEntry = { ...marker, compactMeta: { summaryEntryUuid: 'u-task' } };
    const [item] = entriesToDisplayItems([odd, taskPrompt]);
    expect(item?.compactSummary).toBeUndefined();
  });

  it('a marker that carries the summary as its own text shows it — before 0.9.9 and every compaction since', () => {
    // One record: there is nothing else to load for the summary, so a page
    // boundary can never split the marker from it.
    const own: SystemEntry = { ...marker, uuid: 'c-own', content: '# Summary\n\n- old work', compactMeta: { summarizedTokenCount: 900 } };
    const [item] = entriesToDisplayItems([own]);
    expect(item).toMatchObject({ role: 'system', subtype: ESystemSubtype.Compact });
    expect(item?.compactSummary).toBe('# Summary\n\n- old work');
    // Shown without the leading marker line when the stored text has one.
    const prefixed: SystemEntry = { ...own, content: '[Conversation Summary]\n# Summary\n\n- old work' };
    expect(entriesToDisplayItems([prefixed])[0]?.compactSummary).toBe('# Summary\n\n- old work');
  });

  it('the marker line is stripped only when the text starts with it', () => {
    expect(compactionSummaryText('[Conversation Summary]\nbody')).toBe('body');
    expect(compactionSummaryText('[Conversation Summary]body')).toBe('body');
    expect(compactionSummaryText('plain')).toBe('plain');
  });
});
