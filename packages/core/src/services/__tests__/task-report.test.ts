import { afterEach, expect, it, vi } from 'vitest';
import { EEntryType, type AssistantEntry, type ToolCallRecord, type ToolResultRecord } from '@wayang-ai/protocol';
import { createMockCtx, makeTask } from '@/__tests__/helpers';
import { MemoryPersistenceManager } from '@/__tests__/helpers/memory-persistence';
import { WorkerAgent } from '../agents/worker-agent';
import { signalToEntry } from '../agents/utils/signal-to-entry';
import { SignalQueue } from '../signal/signal-queue';
import { SkillRegistry } from '../skills/registry';
import { TaskExecuteEngine } from '../task-execute-engine';
import { TaskReportCollector, reportBrief } from '../task-report';
import { readWorkerConversationTool } from '../tools/read-worker-conversation';
import { snapshotToToolResultRecord } from '../agents/acp/event-mapper';
import { getTaskDetailTool } from '../tools/get-task-detail';

const call: ToolCallRecord = { toolCallId: 'cmd', toolName: 'Bash', arguments: '{"command":"pnpm test --token topsecret"}' };
const failure: ToolResultRecord = { toolCallId: 'cmd', toolName: 'Bash', output: { type: 'text', value: 'Exit code 1\npassword=hidden' } };
function step(uuid: string, turnId: string): AssistantEntry {
  return {
    type: EEntryType.Assistant, uuid, turnId, parentUuid: null, timestamp: new Date().toISOString(), sessionId: 's',
    message: { role: 'assistant', content: uuid, usage: { inputTokens: 3, outputTokens: 5 } },
    toolCalls: [call], toolResults: [failure],
  };
}
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it('merges out-of-order events with committed records and isolates reused workers', async () => {
  const list = new MemoryPersistenceManager().addWorker('w').conversation;
  list.append(step('previous', 'old'));
  const collector = new TaskReportCollector(list, { start: 1, turnId: 'current' }, 10);
  collector.observe(failure);
  collector.observe(call);
  collector.observe(call);
  expect(collector.snapshot(20).current).toHaveLength(0);
  list.append(step('this-turn', 'current'));
  const report = collector.snapshot(40, 'final');
  expect(report).toMatchObject({ steps: 1, durationMs: 30, totals: { calls: 1, failed: 1 }, usage: [{ input: 3, output: 5 }] });
  expect(report.failures[0]).toMatchObject({ entryId: 'this-turn', position: 2 });
  expect(report.commands[0].exitCode).toBe(1);
  expect(JSON.stringify(report)).not.toMatch(/topsecret|hidden/);
  const resolveConversation = vi.fn(() => list);
  const tool = getTaskDetailTool({ getTask: () => makeTask('t', { executionReport: report }), resolveConversation });
  expect(await tool.execute({ taskId: 't' })).toContain('Commands:');
  expect(resolveConversation).not.toHaveBeenCalled();
  for (const args of [{ includeConversation: true }, { limit: 1 }, { full: true }]) {
    const output = await tool.execute({ taskId: 't', ...args });
    expect(output).toContain('[conversation-meta]');
    expect(output).not.toContain('previous');
  }
  expect(await tool.execute({ taskId: 't', limit: 1, includeConversation: false })).not.toContain('[conversation-meta]');
});

it('only credits successful operations and records unknown shell effects separately', () => {
  const list = new MemoryPersistenceManager().addWorker('w').conversation;
  const collector = new TaskReportCollector(list, { start: 0, turnId: 't' }, 1, '/repo');
  for (const toolName of ['write_file', 'Edit', 'delete', 'edit_file', 'Read', 'Bash']) {
    const base = { toolName, toolCallId: toolName };
    collector.observe({ ...base, arguments: toolName === 'Bash' ? call.arguments : '{"path":"x"}' });
    collector.observe({ ...base, output: { type: 'text', value: 'ok' }, isError: toolName === 'edit_file',
      fileOperations: toolName === 'delete' ? [{ path: '/repo/x', operation: 'delete' }] : undefined });
  }
  const r = collector.snapshot(30);
  expect(r.files).toEqual([{ path: 'x', operations: ['create', 'modify', 'delete'] }]);
  expect(r.unknownFileEffects).toBe(1);
  expect(r.totals).toEqual({ files: 1, calls: 6, failed: 1 });
  expect(reportBrief(r)).not.toContain('pnpm');
});

it.each(['completed', 'failed', 'cancelled'] as const)('publishes a live snapshot then freezes %s exactly once', async status => {
  vi.useFakeTimers();
  const ctx = createMockCtx({ persistence: new MemoryPersistenceManager() });
  const queue = new SignalQueue(ctx);
  const engine = new TaskExecuteEngine(ctx, queue, new SkillRegistry([]));
  let finish!: () => void;
  vi.spyOn(WorkerAgent.prototype, 'run').mockImplementation(function (this: WorkerAgent, task) {
    const state = this.getState();
    state.reportTool?.(call);
    return new Promise(resolve => {
      finish = () => {
        state.appendEntry(step('record', task.executionTurnId!));
        resolve(status === 'failed' ? { status, error: 'bad' } : { status: 'completed', summary: 'done' });
      };
    });
  });
  engine.add(makeTask('task'));
  await vi.advanceTimersByTimeAsync(200);
  expect(engine.getActiveWorkers()[0]?.executionReport?.current[0]?.callId).toBe('cmd');
  expect(engine.get('task')?.executionReport?.phase).toBe('live');
  if (status === 'cancelled') engine.cancel('task');
  finish();
  await vi.advanceTimersByTimeAsync(200);
  const saved = ctx.persistence.tasks.read()?.history[0];
  expect(saved?.status).toBe(status);
  expect(saved?.executionReport).toEqual(engine.get('task')?.executionReport);
  expect(saved?.executionReport?.phase).toBe('final');
  expect(saved?.executionReport?.current).toEqual([]);
  expect(saved?.executionReport?.steps).toBe(status === 'cancelled' ? 0 : 1);
  const signals = queue.getUnreadSignals().filter(s => ['completed', 'failed', 'task_cancelled'].includes(s.type));
  expect(signals).toHaveLength(1);
  const entry = signalToEntry(signals[0], new Date().toISOString(), 's');
  expect(entry).toMatchObject({ content: expect.stringContaining('Execution (') });
  expect(JSON.stringify(entry)).not.toContain('pnpm');
});

it('requires a matching task and immutable entry identity to return a reported result', async () => {
  const list = new MemoryPersistenceManager().addWorker('w').conversation;
  list.append(step('a1', 'turn'));
  const executionReport = new TaskReportCollector(list, { start: 0, turnId: 'turn' }).snapshot(1, 'final');
  const task = makeTask('t', { workerSessionId: 'w', executionReport });
  const tool = readWorkerConversationTool({ resolveConversation: () => list, getTask: id => id === 't' ? task : undefined });
  const args = { workerId: 'w', taskId: 't', toolCallId: 'cmd' };
  expect(await tool.execute(args)).toContain('Exit code 1');
  expect(await tool.execute({ ...args, workerId: 'other' })).not.toContain('Exit code 1');
  expect(await tool.execute({ ...args, taskId: 'other' })).not.toContain('Exit code 1');
  executionReport.commands[0].entryId = 'different';
  expect(await tool.execute(args)).not.toContain('Exit code 1');
});

it('attributes ACP edits and deletes only with a completed operation and evidence', () => {
  const edit = { title: 'tool', toolCallId: 'acp', kind: 'edit' as const,
    content: [{ type: 'diff' as const, path: 'a', oldText: 'x', newText: 'y' }] };
  expect(snapshotToToolResultRecord({ ...edit, status: 'failed' }).fileOperations).toBeUndefined();
  expect(snapshotToToolResultRecord({ ...edit, status: 'completed' }).fileOperations).toEqual([{ path: 'a', operation: 'modify' }]);
  expect(snapshotToToolResultRecord({ ...edit, status: 'completed', kind: 'delete', rawInput: { path: 'b' } })
    .fileOperations).toEqual([{ path: 'b', operation: 'delete' }]);
});

it('recovers interrupted tasks from their persisted lower bound without counting an earlier stage', async () => {
  const persistence = new MemoryPersistenceManager();
  const ctx = createMockCtx({ persistence });
  const list = persistence.addWorker('w').conversation;
  list.append(step('earlier', 'previous'));
  list.append(step('current', 'turn'));
  persistence.tasks.write({ pending: [], history: [], running: [makeTask('t', {
    status: 'running', workerTranscriptId: 'w', reportSource: { start: 1, turnId: 'turn' },
  })] });
  const engine = new TaskExecuteEngine(ctx, new SignalQueue(ctx), new SkillRegistry([]));
  await engine.restore();
  expect(engine.get('t')?.executionReport).toMatchObject({ phase: 'final', coverage: 'partial', steps: 1 });
});
