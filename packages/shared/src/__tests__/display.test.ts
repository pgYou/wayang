import { describe, it, expect } from 'vitest';
import { entryToDisplayItem } from '../display';
import { EEntryType, ESignalSubtype, ESystemSubtype } from '@wayang-ai/protocol/types/conversation';
import type { UserEntry, AssistantEntry, SignalEntry, SystemEntry } from '@wayang-ai/protocol/types/conversation';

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

  it('should return null for skip_reply entries', () => {
    const entry = makeAssistantEntry('', {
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
});
