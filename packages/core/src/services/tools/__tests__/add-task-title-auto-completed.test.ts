/**
 * Issue #133 — the add_task result note for auto-completed titles: all three
 * success paths append the note; the failure path does not; results are
 * byte-identical when the controller wrote the title itself (or the marker is
 * absent / deps not injected / no toolCallId). The schema keeps title required.
 */

import { describe, expect, it } from 'vitest';
import type { TaskDetail } from '@wayang-ai/protocol';
import { z } from 'zod';
import { addTaskTool } from '@/services/tools/add-task';
import { TitleRepairTracker } from '@/services/agents/controller-agent/tool-call-repair';

const NOTE_SNIPPET = 'auto-filled from the description';

const baseDeps = {
  addTask: (t: TaskDetail) => { void t; return 'w-1'; },
  workspaceDir: '/tmp/wayang-title-note-ws',
};

describe('add_task auto-completed-title note (issue #133)', () => {
  it('appends the note to all three success results when the title was auto-completed', async () => {
    const tracker = new TitleRepairTracker();
    const deps = { ...baseDeps, isTitleAutoCompleted: (id: string) => tracker.isTitleAutoCompleted(id) };

    // started worker
    tracker.register('call-a', 'llm');
    const started = await addTaskTool(deps).execute({ title: 't', description: 'd' }, { toolCallId: 'call-a' });
    expect(started).toContain(NOTE_SNIPPET);
    expect(started).toContain('FIRST key');

    // queued
    tracker.register('call-b', 'heuristic');
    const queued = await addTaskTool({ ...deps, addTask: () => undefined }).execute({ title: 't', description: 'd' }, { toolCallId: 'call-b' });
    expect(queued).toContain(NOTE_SNIPPET);

    // worker reuse
    tracker.register('call-c', 'llm');
    const reused = await addTaskTool({
      ...deps,
      assignToWorker: () => true,
      validateIdleWorker: () => null,
      validateWorkerWorkspace: () => null,
    }).execute({ title: 't', description: 'd', assignToWorker: 'w-9' }, { toolCallId: 'call-c' });
    expect(reused).toContain(NOTE_SNIPPET);
  });

  it('does not append the note to the worker-could-not-accept failure path', async () => {
    const tracker = new TitleRepairTracker();
    const result = await addTaskTool({
      ...baseDeps,
      assignToWorker: () => false,
      validateIdleWorker: () => null,
      isTitleAutoCompleted: (id: string) => tracker.isTitleAutoCompleted(id),
    }).execute({ title: 't', description: 'd', assignToWorker: 'w-9' }, { toolCallId: 'call-f' });
    expect(result).toContain('could not accept the task');
    expect(result).not.toContain(NOTE_SNIPPET);
  });

  it('keeps results byte-identical when the controller wrote the title itself', async () => {
    const tracker = new TitleRepairTracker();
    const tool = addTaskTool({ ...baseDeps, isTitleAutoCompleted: (id: string) => tracker.isTitleAutoCompleted(id) });
    // No marker registered → the note must not appear; two such calls agree
    // byte-for-byte (modulo the generated task id) with a tool that has no
    // deps injection at all.
    const norm = (s: string) => s.replace(/t-\d+-\w+/g, 't-ID');
    const withDeps = await tool.execute({ title: 't', description: 'd' }, { toolCallId: 'call-x' });
    const withDeps2 = await tool.execute({ title: 't', description: 'd' }, { toolCallId: 'call-y' });
    const withoutDeps = await addTaskTool(baseDeps).execute({ title: 't', description: 'd' }, { toolCallId: 'call-z' });
    expect(withDeps).not.toContain(NOTE_SNIPPET);
    expect(norm(withDeps)).toBe(norm(withDeps2));
    expect(norm(withDeps)).toBe(norm(withoutDeps));
  });

  it('leaves results unchanged when there is no toolCallId (no options)', async () => {
    const tracker = new TitleRepairTracker();
    tracker.register('call-q', 'llm'); // registered but unreachable without an id
    const result = await addTaskTool({ ...baseDeps, isTitleAutoCompleted: (id: string) => tracker.isTitleAutoCompleted(id) })
      .execute({ title: 't', description: 'd' });
    expect(result).not.toContain(NOTE_SNIPPET);
  });

  it('keeps title required in the schema', () => {
    const schema = (addTaskTool(baseDeps) as { inputSchema: z.ZodType }).inputSchema;
    expect(schema.safeParse({ description: 'd' }).success).toBe(false);
    expect(schema.safeParse({ title: 't', description: 'd' }).success).toBe(true);
  });
});
