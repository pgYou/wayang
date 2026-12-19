import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { join, dirname } from 'node:path';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createMockCtx } from '@/__tests__/helpers';
import type { WorkspaceRef } from '@/infra/workspace-registry';
import { WorkerState } from '@/services/agents/worker-state';
import { EEntryType, ESystemSubtype } from '@wayang-ai/protocol';

// --- JSONL fixtures ---

const makeUser = (uuid: string, content: string) => ({
  type: EEntryType.User,
  uuid,
  parentUuid: null,
  sessionId: 'w-001',
  timestamp: new Date().toISOString(),
  message: { role: 'user' as const, content },
});

const makeSystem = (uuid: string, subtype: ESystemSubtype, content: string, compactMeta?: any) => ({
  type: EEntryType.System,
  uuid,
  parentUuid: null,
  sessionId: 'w-001',
  timestamp: new Date().toISOString(),
  subtype,
  content,
  ...(compactMeta !== undefined ? { compactMeta } : {}),
});

const makeCompactMarker = (uuid: string, content: string) =>
  makeSystem(uuid, ESystemSubtype.Compact, content, { summarizedTokenCount: 100 });

function writeConversationJsonl(dir: string, workerId: string, entries: any[]) {
  const filePath = join(dir, 'workers', workerId, 'conversation.jsonl');
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, entries.map((e) => JSON.stringify(e)).join('\n') + '\n');
}

describe('WorkerState', () => {
  let tempDir: string;
  let state: WorkerState;
  const workerId = 'w-001';

  /** A worker state over this test's session dir, the way the engine builds one. */
  const makeState = (workspace?: WorkspaceRef): WorkerState => {
    const ctx = createMockCtx({ sessionDir: tempDir });
    return new WorkerState(ctx, ctx.persistence.addWorker(workerId), workspace);
  };
  /** uuids of the LLM zone: from the start position to the last entry. */
  const zoneUuids = (s: WorkerState): string[] => s.conversation.readFrom(s.contextStart).map((e) => e.uuid);

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'wayang-test-'));
    state = makeState();
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('should initialize with worker session id', () => {
    expect(state.get('runtimeState.session.id')).toBe(workerId);
    expect(state.readConversation()).toEqual([]);
  });

  it('should set task info', () => {
    state.set('runtimeState.task', { id: 't1', description: 'do something' });
    expect(state.get('runtimeState.task.description')).toBe('do something');
  });

  it('should append conversation entries', () => {
    state.appendEntry({
      type: EEntryType.System,
      uuid: 'sys-1',
      parentUuid: null,
      sessionId: workerId,
      timestamp: new Date().toISOString(),
      subtype: ESystemSubtype.TaskResult,
      content: 'Task started',
    });

    expect(state.readConversation()).toHaveLength(1);
  });

  it('should persist and restore', async () => {
    state.set('runtimeState.task', { id: 't1', description: 'test task' });
    state.appendEntry({
      type: EEntryType.System,
      uuid: 'sys-1',
      parentUuid: null,
      sessionId: workerId,
      timestamp: new Date().toISOString(),
      subtype: ESystemSubtype.TaskResult,
      content: 'Task started',
    });

    const state2 = makeState();
    await state2.restore();

    expect(state2.get('runtimeState.task')).toEqual({ id: 't1', description: 'test task' });
    expect(state2.readConversation()).toHaveLength(1);
  });

  it('should create worker subdirectory', () => {
    state.set('runtimeState.task', { id: 't1', description: 'test' });
    const fs = require('fs');
    expect(fs.existsSync(join(tempDir, 'workers', workerId, 'runtime-state.json'))).toBe(true);
  });

  it('should window around a real compact marker on restore', async () => {
    // Old entries beyond budget + marker + new entries.
    // Each big entry is ~20_001 tokens (80_001 chars) — a single one blows the
    // 20_000 budget when walking back from the marker.
    writeConversationJsonl(tempDir, workerId, [
      makeUser('old-big-1', 'a'.repeat(80_001)),
      makeUser('old-big-2', 'b'.repeat(80_001)),
      makeUser('old-light', 'light message'),
      makeCompactMarker('m-1', 'SUMMARY: worker history before the marker'),
      makeUser('new-1', 'new message'),
    ]);

    const state2 = makeState();
    await state2.restore();

    // The LLM zone starts where the walk back from the marker ran out of
    // budget: light (4 tokens) fits, old-big-2 (20_001) blows it → the start
    // lands between old-big-2 and old-light. The records themselves all stay.
    expect(zoneUuids(state2)).toEqual(['old-light', 'm-1', 'new-1']);
    expect(state2.contextStart).toBe(3);
    expect(state2.readConversation()).toHaveLength(5);
  });

  it('scales the restore budget to the model window (same as the controller state)', async () => {
    // Entries of ~5k tokens: the default 20k budget keeps ~20k of them; a 32k
    // window scales the budget to 8k, so only the newest pre-marker entries
    // survive the restore. (The entry that blows the budget falls out —
    // cutIdx lands after it.)
    const big = (uuid: string) => makeUser(uuid, `${uuid} ${'x'.repeat(20_000)}`);
    writeConversationJsonl(tempDir, workerId, [
      big('old-1'),
      big('old-2'),
      big('old-3'),
      big('old-4'),
      big('old-5'),
      big('old-6'),
      big('old-7'),
      big('old-8'),
      makeCompactMarker('m-1', 'SUMMARY: worker history before the marker'),
      makeUser('new-1', 'new message'),
    ]);

    const defaultWindow = makeState();
    await defaultWindow.restore();
    expect(zoneUuids(defaultWindow)).toEqual(['old-6', 'old-7', 'old-8', 'm-1', 'new-1']);

    const scaled = makeState();
    await scaled.restore(32_000);
    expect(zoneUuids(scaled)).toEqual(['old-8', 'm-1', 'new-1']);
  });

  describe('workspace identity', () => {
    const workspace = { path: '/repo/my-project', slug: 'my-project' };
    const runtimeStatePath = () => join(tempDir, 'workers', workerId, 'runtime-state.json');

    it('stamps workspace into runtime-state and reads it back', async () => {
      const stateWithWs = makeState(workspace);
      stateWithWs.set('runtimeState.task', { id: 't1', description: 'ship it' });

      const onDisk = JSON.parse(readFileSync(runtimeStatePath(), 'utf-8'));
      expect(onDisk.workspace).toEqual(workspace);

      const restored = makeState(workspace);
      await restored.restore();
      expect(restored.get('runtimeState.workspace')).toEqual(workspace);
      expect(restored.get('runtimeState.task')).toEqual({ id: 't1', description: 'ship it' });
    });

    it('reads a pre-workspace runtime-state.json without losing fields', async () => {
      mkdirSync(join(tempDir, 'workers', workerId), { recursive: true });
      writeFileSync(
        runtimeStatePath(),
        JSON.stringify({
          session: { id: workerId, startedAt: 1 },
          task: { id: 'legacy-task', description: 'old' },
        }),
      );

      const legacy = makeState();
      await legacy.restore();
      expect(legacy.get('runtimeState.workspace')).toBeUndefined();
      expect(legacy.get('runtimeState.task')).toEqual({ id: 'legacy-task', description: 'old' });
    });

    it('re-applies the resolved identity to a pre-workspace file on restore', async () => {
      mkdirSync(join(tempDir, 'workers', workerId), { recursive: true });
      writeFileSync(
        runtimeStatePath(),
        JSON.stringify({
          session: { id: workerId, startedAt: 1 },
          task: { id: 'legacy-task', description: 'old' },
        }),
      );

      const stateWithWs = makeState(workspace);
      await stateWithWs.restore();
      expect(stateWithWs.get('runtimeState.workspace')).toEqual(workspace);
      expect(stateWithWs.get('runtimeState.task')).toEqual({ id: 'legacy-task', description: 'old' });
    });

    it('omits workspace when none was resolved', () => {
      const plain = makeState();
      plain.set('runtimeState.task', { id: 't1', description: 'x' });
      const onDisk = JSON.parse(readFileSync(runtimeStatePath(), 'utf-8'));
      expect('workspace' in onDisk).toBe(false);
    });
  });

  it('starts with a null contextUsage snapshot and never persists it', async () => {
    expect(state.get('dynamicState.contextUsage')).toBeNull();
    state.set('dynamicState.contextUsage', {
      usedTokens: 120,
      contextWindowTokens: 1000,
      ratio: 0.12,
      source: 'estimate',
    });
    // dynamicState is ephemeral: a fresh state over the same directory has
    // no snapshot until the agent publishes one.
    const state2 = makeState();
    await state2.restore();
    expect(state2.get('dynamicState.contextUsage')).toBeNull();
  });

  it('should not misjudge ClaudeCodeWorker-style records as compact markers', async () => {
    // Legacy success records (subtype=compact, no compactMeta) and new-style
    // task_result records are plain display entries — never windowing markers.
    writeConversationJsonl(tempDir, workerId, [
      makeUser('u-1', 'do the task'),
      makeSystem('legacy-ok', ESystemSubtype.Compact, 'legacy success summary'),
      makeUser('u-2', 'another task'),
      makeSystem('result-ok', ESystemSubtype.TaskResult, 'task finished successfully'),
    ]);

    const state2 = makeState();
    await state2.restore();

    expect(state2.readConversation()).toHaveLength(4);
    expect(state2.contextStart).toBe(1);
  });
});
