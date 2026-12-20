import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AssistantEntry, ConversationEntry, StateEvent, SystemEntry, UserEntry } from '@wayang-ai/protocol';
import { EEntryType, ESystemSubtype } from '@wayang-ai/protocol';
import { ControllerAgentState } from '@/services/agents/controller-state';
import { WorkerState } from '@/services/agents/worker-state';
import { createMockCtx } from '@/__tests__/helpers';
import type { StepHandle } from '@/services/agents/agent-state';

const ts = '2026-01-01T00:00:00.000Z';

const user = (uuid: string, content = 'hi'): UserEntry => ({
  type: EEntryType.User,
  uuid,
  parentUuid: null,
  sessionId: 's1',
  timestamp: ts,
  message: { role: 'user', content },
});

const marker = (uuid: string): SystemEntry => ({
  type: EEntryType.System,
  uuid,
  parentUuid: null,
  sessionId: 's1',
  timestamp: ts,
  subtype: ESystemSubtype.Compact,
  content: '[Context compacted]',
  compactMeta: { summarizedTokenCount: 10, summaryEntryUuid: 'sum-1' },
});

const assistant = (uuid: string, usage?: { inputTokens: number; outputTokens: number }): AssistantEntry => ({
  type: EEntryType.Assistant,
  uuid,
  parentUuid: null,
  sessionId: 's1',
  timestamp: ts,
  message: { role: 'assistant', content: 'working', ...(usage && { usage }) },
});

const streaming = (uuid: string): AssistantEntry => ({
  type: EEntryType.Assistant,
  uuid,
  parentUuid: null,
  sessionId: 's1',
  timestamp: ts,
  message: { role: 'assistant', content: '', reasoning: '' },
});

const turn = {
  turnId: 'turn-1',
  rootTurnId: 'root-1',
  causationId: 'sig-9',
  actor: { kind: 'controller' as const, id: 'ctrl' },
  workspaceSlug: 'repo-a',
};

/** What a subscriber to `conversation` received, in order. */
function record(state: ControllerAgentState): StateEvent[] {
  const events: StateEvent[] = [];
  state.on('conversation', (event) => events.push(event));
  return events;
}

describe('AgentState (through ControllerAgentState)', () => {
  let tempDir: string;
  let state: ControllerAgentState;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'wayang-agent-state-'));
    state = new ControllerAgentState(createMockCtx({ sessionDir: tempDir } as any));
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  // --- turn lineage + envelope ---

  it('stamps turn lineage on everything appended after beginTurn', () => {
    state.beginTurn(turn);
    const stored = state.appendEntry(user('u1'));

    expect(stored).toMatchObject({
      uuid: 'u1',
      turnId: 'turn-1',
      rootTurnId: 'root-1',
      causationId: 'sig-9',
      actor: { kind: 'controller', id: 'ctrl' },
      workspaceSlug: 'repo-a',
    });
    expect(state.readConversation()[0]).toMatchObject({ turnId: 'turn-1', actor: { kind: 'controller', id: 'ctrl' } });
  });

  it('appends nothing of a turn when no turn was begun', () => {
    state.appendEntry(user('u1'));
    const entry = state.readConversation()[0] as UserEntry;
    expect(entry.turnId).toBeUndefined();
    expect(entry.actor).toBeUndefined();
  });

  it('never overwrites lineage the producer already set', () => {
    state.beginTurn(turn);
    // A signal entry keeps the originating worker's lineage; only turnId joins the consuming turn.
    state.appendEntry({
      ...user('sig-1'),
      type: EEntryType.Signal,
      subtype: 'worker_completed',
      taskTitle: 't',
      content: 'done',
      rootTurnId: 'worker-root',
      causationId: 'task-1',
      actor: { kind: 'worker', id: 'w-1', taskId: 'task-1' },
    } as unknown as ConversationEntry);
    expect(state.readConversation()[0]).toMatchObject({
      turnId: 'turn-1',
      rootTurnId: 'worker-root',
      causationId: 'task-1',
      actor: { kind: 'worker', id: 'w-1', taskId: 'task-1' },
    });
  });

  it('a new beginTurn switches the lineage for later appends', () => {
    state.beginTurn(turn);
    state.beginTurn({ turnId: 'turn-2', actor: { kind: 'controller', id: 'ctrl' } });
    state.appendEntry(user('u1'));
    expect(state.readConversation()[0]).toMatchObject({ turnId: 'turn-2' });
    expect((state.readConversation()[0] as UserEntry).rootTurnId).toBeUndefined();
  });

  it('stamps v and the parentId chain, and anchors a compaction boundary to null', () => {
    state.appendEntry(user('u1'));
    state.appendEntry(assistant('a1'));
    state.appendEntry(marker('m1'));
    state.appendEntry(user('sum-1', '[Conversation Summary]'));

    const [u1, a1, m1, sum] = state.readConversation() as (UserEntry | AssistantEntry)[];
    expect(u1).toMatchObject({ v: 1, parentId: null });
    expect(a1).toMatchObject({ v: 1, parentId: 'u1' });
    // The marker and the first entry after it start a fresh chain.
    expect(m1).toMatchObject({ parentId: null });
    expect(sum).toMatchObject({ parentId: null });
  });

  it('never overwrites v / parentId the caller already set', () => {
    state.appendEntry(user('u1'));
    state.appendEntry({ ...user('u2'), v: 2, parentId: null });
    state.appendEntry({ ...user('u3'), parentId: 'custom' });
    const [, u2, u3] = state.readConversation();
    expect(u2).toMatchObject({ v: 2, parentId: null });
    expect(u3).toMatchObject({ parentId: 'custom' });
  });

  it('appendEntries chains a batch in one write and announces it as one change', () => {
    const events = record(state);
    const stored = state.appendEntries([user('u1'), user('u2'), user('u3')]);

    expect(stored.map((e) => e.uuid)).toEqual(['u1', 'u2', 'u3']);
    expect(readFileSync(join(tempDir, 'conversation.jsonl'), 'utf-8').trim().split('\n')).toHaveLength(3);
    expect(events.filter((e) => e.type === 'append')).toEqual([
      { type: 'append', path: 'conversation', data: { appended: stored.map((e) => e) }, prev: undefined },
    ]);
  });

  // --- the list is not a data field ---

  it('refuses get / set / append on the conversation path', () => {
    expect(() => state.get('conversation')).toThrow(/is a list field/);
    expect(() => state.set('conversation', [])).toThrow(/is a list field/);
    expect(() => state.append('conversation', user('u1'))).toThrow(/is a list field/);
    // Other runtime fields work as before.
    state.set('dynamicState.busy', true);
    expect(state.get('dynamicState.busy')).toBe(true);
  });

  // --- subscription: a tail page first, then deltas ---

  it('delivers the tail page (and the pending entry) synchronously on subscribe, then deltas', () => {
    state.appendEntries([user('u1'), user('u2')]);
    const events = record(state);

    expect(events).toHaveLength(1);
    expect(events[0].type).toBe('set');
    expect(events[0].data).toMatchObject({
      entries: [{ uuid: 'u1' }, { uuid: 'u2' }],
      pending: null,
      before: null,
      after: null,
      found: true,
    });

    state.appendEntry(user('u3'));
    expect(events).toHaveLength(2);
    expect(events[1].data).toEqual({ appended: [expect.objectContaining({ uuid: 'u3' })] });
  });

  it('limits the opening tail page to the requested number of entries', () => {
    state.appendEntries([user('u1'), user('u2'), user('u3')]);
    const events: StateEvent[] = [];
    state.on('conversation', (event) => events.push(event), { limit: 2 });
    const page = events[0].data as { entries: unknown[]; before: string | null };
    expect(page.entries.map((e) => (e as UserEntry).uuid)).toEqual(['u2', 'u3']);
    expect(page.before).not.toBeNull();
  });

  // --- the pending entry ---

  it('a step is invisible until its first patch, then shows as pending — and never reaches the file', () => {
    const events = record(state);
    state.appendEntry(user('u1'));
    const fileBefore = readFileSync(join(tempDir, 'conversation.jsonl'), 'utf-8');

    const step = state.beginStep(streaming('s1'));
    // The opening tail page and the earlier append — nothing about the step.
    expect(events).toHaveLength(2);
    expect(state.pendingEntry()).toBeNull();

    step.patch((draft) => { draft.message.reasoning += 'think'; });
    step.patch((draft) => { draft.message.content += 'hel'; });

    const deltas = events.slice(2).map((e) => e.data as { pending: AssistantEntry });
    expect(deltas.map((d) => Object.keys(d))).toEqual([['pending'], ['pending']]);
    expect(deltas.map((d) => [d.pending.uuid, d.pending.message.content, d.pending.message.reasoning])).toEqual([
      ['s1', '', 'think'],
      ['s1', 'hel', 'think'],
    ]);
    expect(state.pendingEntry()).toMatchObject({ uuid: 's1', message: { content: 'hel' } });
    // Pending lives in memory only.
    expect(readFileSync(join(tempDir, 'conversation.jsonl'), 'utf-8')).toBe(fileBefore);
    expect(state.conversation.count()).toBe(1);
    expect(state.conversation.readPage().entries.map((e) => e.uuid)).toEqual(['u1']);
  });

  it('a snapshot handed to subscribers does not change under them', () => {
    const step = state.beginStep(streaming('s1'));
    const first = step.patch((draft) => { draft.message.content = 'a'; })!;
    step.patch((draft) => { draft.message.content += 'b'; });
    expect(first.message.content).toBe('a');
  });

  it('commit turns the pending entry into a committed one in place: one file line, one committed event, same uuid', () => {
    const events = record(state);
    state.appendEntry(user('u1'));
    events.length = 0;

    const step = state.beginStep(streaming('s1'));
    step.patch((draft) => { draft.message.content = 'hello'; });
    events.length = 0;

    expect(step.commit({ ...streaming('s1'), message: { role: 'assistant', content: 'hello' }, finishReason: 'stop' })).toBe(true);

    expect(events).toHaveLength(1);
    expect(events[0].data).toEqual({ committed: expect.objectContaining({ uuid: 's1', finishReason: 'stop' }) });
    expect(state.pendingEntry()).toBeNull();
    expect(state.conversation.count()).toBe(2);
    expect(state.conversation.locate('s1')).not.toBeNull();
    expect(readFileSync(join(tempDir, 'conversation.jsonl'), 'utf-8').trim().split('\n')).toHaveLength(2);
  });

  it('committing a step the page never saw is announced as a plain append', () => {
    const events = record(state);
    const step = state.beginStep(streaming('s1'));
    events.length = 0;

    expect(step.commit({ ...streaming('s1'), toolCalls: [{ toolCallId: 'c1', toolName: 'bash', arguments: '{}' }] })).toBe(true);
    expect(events).toHaveLength(1);
    expect(events[0].data).toEqual({ appended: [expect.objectContaining({ uuid: 's1' })] });
    expect((events[0].data as { appended: ConversationEntry[] }).appended[0]).toMatchObject({ parentId: null, v: 1 });
  });

  it('commit stamps the current turn and chains parentId', () => {
    state.beginTurn(turn);
    state.appendEntry(user('u1'));
    const step = state.beginStep(streaming('s1'));
    step.commit();
    expect(state.readConversation()[1]).toMatchObject({ uuid: 's1', turnId: 'turn-1', parentId: 'u1', v: 1 });
  });

  it('refuses to commit a different uuid than the pending entry', () => {
    const step = state.beginStep(streaming('s1'));
    expect(() => step.commit(streaming('other'))).toThrow(/keep the pending entry's id/);
    expect(step.commit()).toBe(true);
    expect(state.readConversation().map((e) => e.uuid)).toEqual(['s1']);
  });

  it('drop discards the pending entry and clears the page', () => {
    const events = record(state);
    const step = state.beginStep(streaming('s1'));
    step.patch((draft) => { draft.message.content = 'partial'; });
    events.length = 0;

    expect(step.drop()).toBe(true);
    expect(events.map((e) => e.data)).toEqual([{ pending: null }]);
    expect(state.pendingEntry()).toBeNull();
    expect(state.conversation.count()).toBe(0);
    expect(state.conversation.exists()).toBe(false);
  });

  it('dropping a step that was never shown announces nothing', () => {
    const events = record(state);
    events.length = 0;
    expect(state.beginStep(streaming('s1')).drop()).toBe(true);
    expect(events).toEqual([]);
  });

  it('refuses to open a second step while one is open', () => {
    state.beginStep(streaming('s1'));
    expect(() => state.beginStep(streaming('s2'))).toThrow(/already open|already exists/);
  });

  it('a finished step invalidates its handle: late patch / commit are rejected and write nothing', () => {
    const events = record(state);
    const step: StepHandle = state.beginStep(streaming('s1'));
    step.patch((draft) => { draft.message.content = 'seen'; });
    // The turn is interrupted: the step is closed right here.
    step.drop();
    events.length = 0;

    expect(step.patch((draft) => { draft.message.content += 'late'; })).toBeNull();
    expect(step.commit({ ...streaming('s1'), message: { role: 'assistant', content: 'late' } })).toBe(false);
    expect(step.drop()).toBe(false);

    expect(events).toEqual([]);
    expect(state.conversation.count()).toBe(0);
    expect(state.pendingEntry()).toBeNull();
  });

  it('after a commit the handle is dead too, and the next step can open', () => {
    const first = state.beginStep(streaming('s1'));
    expect(first.commit()).toBe(true);
    expect(first.patch(() => undefined)).toBeNull();
    expect(first.commit()).toBe(false);

    const second = state.beginStep(streaming('s2'));
    expect(second.uuid).toBe('s2');
    expect(second.commit()).toBe(true);
    expect(state.readConversation().map((e) => e.uuid)).toEqual(['s1', 's2']);
  });

  it('a commit that cannot reach the disk still closes the step: the page drops the row, and the next step can open', () => {
    state.appendEntries([user('u1')]);
    const events = record(state);
    const step = state.beginStep(streaming('s1'));
    step.patch((draft) => { draft.message.content = 'hel'; });
    expect(state.pendingEntry()).not.toBeNull();
    const shown = events.length;

    // The disk fails under the write: the conversation file is replaced by a directory.
    const file = join(tempDir, 'conversation.jsonl');
    const fileBefore = readFileSync(file, 'utf-8');
    rmSync(file);
    mkdirSync(file);
    expect(() => step.commit()).toThrow();

    // The step is not stored, and the page is told the pending row is gone.
    const pendingEvents = events.slice(shown).map((event) => event.data).filter((data) => data !== null && typeof data === 'object' && 'pending' in (data as object));
    expect(pendingEvents.at(-1)).toEqual({ pending: null });
    expect(state.pendingEntry()).toBeNull();

    // The step is closed: the next turn is not blocked by it, and stores normally once the disk is back.
    rmSync(file, { recursive: true });
    writeFileSync(file, fileBefore);
    const next = state.beginStep(streaming('s2'));
    expect(next.commit()).toBe(true);
    expect(state.readConversation().map((e) => e.uuid)).toEqual(['u1', 's2']);
    expect(readFileSync(file, 'utf-8').trim().split('\n')).toHaveLength(2);
  });

  // --- restore ---

  it('restore computes the LLM start and leaves the marker, summary included, in the zone', async () => {
    // A marker whose content is the summary (before 0.9.9, and the current format).
    state.appendEntries([user('u1', 'x'.repeat(80_000)), user('u2'), { ...marker('m1'), compactMeta: { summarizedTokenCount: 10 }, content: 'THE SUMMARY' }]);
    const restored = new ControllerAgentState(createMockCtx({ sessionDir: tempDir } as any));
    await restored.restore();

    expect(restored.contextStart).toBe(2);
    expect(restored.conversation.readFrom(restored.contextStart).map((e) => e.uuid)).toEqual(['u2', 'm1']);
    // Nothing is copied onto the state: the summary travels with the marker.
    expect((restored.conversation.readFrom(2)[1] as SystemEntry).content).toBe('THE SUMMARY');
    expect(restored.get('compactSummary')).toBeUndefined();
  });

  it('restore of a 0.9.9 marker keeps its pair inside the zone', async () => {
    state.appendEntries([user('u1'), marker('m1'), user('sum-1', '[Conversation Summary]')]);
    const restored = new ControllerAgentState(createMockCtx({ sessionDir: tempDir } as any));
    await restored.restore();
    expect(restored.contextStart).toBe(1);
    expect(restored.conversation.readFrom(1).map((e) => e.uuid)).toEqual(['u1', 'm1', 'sum-1']);
    expect(restored.get('compactSummary')).toBeUndefined();
  });

  it('compaction marker and summary land in the list through appendEntries, and the page sees both at once', async () => {
    const events = record(state);
    state.appendEntries([marker('m1'), user('sum-1', '[Conversation Summary]')]);
    expect(events.filter((e) => e.type === 'append')).toHaveLength(1);
    expect(state.readConversation().map((e) => e.uuid)).toEqual(['m1', 'sum-1']);
  });
});

describe('WorkerState', () => {
  it('reads the same conversation through the injected group as the page does', () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'wayang-worker-state-'));
    try {
      const ctx = createMockCtx({ sessionDir: tempDir } as any);
      const own = ctx.persistence.addWorker('w-1');
      const state = new WorkerState(ctx, own);
      state.beginTurn({ turnId: 'turn-w', actor: { kind: 'worker', id: 'w-1', taskId: 't-1' } });
      state.appendEntry(user('u1'));

      // The group the engine keeps outlives the state: same object, same records.
      expect(ctx.persistence.workers['w-1']).toBe(own);
      expect(own.conversation.readAll()).toEqual(state.readConversation());
      expect(own.conversation.readAll()[0]).toMatchObject({ turnId: 'turn-w', parentId: null });
      expect(readFileSync(join(tempDir, 'workers', 'w-1', 'conversation.jsonl'), 'utf-8')).toContain('"turnId":"turn-w"');
      expect(state.get('runtimeState.session.id')).toBe('w-1');
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
