import { describe, it, expect } from 'vitest';
import type { AssistantEntry, ConversationEntry, SystemEntry, UserEntry } from '@wayang-ai/protocol';
import { EEntryType, ESystemSubtype } from '@wayang-ai/protocol';
import { conversationStats, lastReply, lastStepUsage, recent } from '@/services/conversation/list-read';
import { locateTurn, readTurn, TurnIndex } from '@/services/conversation/turn-index';
import { resolveContextStart } from '@/services/conversation/resolve-context-start';
import { createMockCtx } from '@/__tests__/helpers';
import { MemoryPersistenceManager } from '@/__tests__/helpers/memory-persistence';
import { WorkerState } from '@/services/agents/worker-state';
import { lastCompactSummary } from '@/services/agents/utils/compaction-summary';

const ts = (n: number) => `2026-01-0${n}T00:00:00.000Z`;

const user = (uuid: string, content = 'hi', turnId?: string): UserEntry => ({
  type: EEntryType.User,
  uuid,
  parentUuid: null,
  sessionId: 's1',
  timestamp: ts(1),
  message: { role: 'user', content },
  ...(turnId && { turnId }),
});

const system = (uuid: string, subtype: ESystemSubtype, turnId?: string): SystemEntry => ({
  type: EEntryType.System,
  uuid,
  parentUuid: null,
  sessionId: 's1',
  timestamp: ts(2),
  subtype,
  content: '',
  ...(turnId && { turnId }),
});

const assistant = (
  uuid: string,
  content: string,
  usage?: { inputTokens?: number; outputTokens?: number; cachedInputTokens?: number },
  turnId?: string,
  extra?: Partial<AssistantEntry>,
): AssistantEntry => ({
  type: EEntryType.Assistant,
  uuid,
  parentUuid: null,
  sessionId: 's1',
  timestamp: ts(3),
  message: { role: 'assistant', content, ...(usage && { usage }) } as AssistantEntry['message'],
  ...(turnId && { turnId }),
  ...extra,
});

const uuids = (entries: ConversationEntry[]): string[] => entries.map((e) => e.uuid);

/** A mock ctx whose persistence lives in memory — nothing here needs a disk. */
const memoryCtx = () => createMockCtx({ persistence: new MemoryPersistenceManager() } as any);

describe('list-read', () => {
  describe('lastStepUsage', () => {
    it('returns the newest assistant step usage, whatever came after it', () => {
      const list = memoryCtx().persistence.controllerConversation;
      list.appendAll([user('u1'), assistant('a1', 'x', { inputTokens: 10, outputTokens: 2 }), assistant('a2', 'y', { inputTokens: 20, outputTokens: 3 }), user('u2')]);
      expect(lastStepUsage(list)).toEqual({ inputTokens: 20, outputTokens: 3, cachedInputTokens: 0 });
    });

    it('normalizes missing numbers to 0 and skips steps the provider gave no usage', () => {
      const list = memoryCtx().persistence.controllerConversation;
      list.appendAll([assistant('a1', 'x'), assistant('a2', 'y', { inputTokens: 5 }), assistant('a3', 'z')]);
      expect(lastStepUsage(list)).toEqual({ inputTokens: 5, outputTokens: 0, cachedInputTokens: 0 });
    });

    it('returns undefined on an empty list or one without usage', () => {
      const list = memoryCtx().persistence.controllerConversation;
      expect(lastStepUsage(list)).toBeUndefined();
      list.appendAll([user('u1'), assistant('a1', 'x')]);
      expect(lastStepUsage(list)).toBeUndefined();
    });

    it("with since: 'lastCompaction' ignores steps before the last compaction marker", () => {
      const list = memoryCtx().persistence.controllerConversation;
      list.appendAll([
        user('u1'),
        assistant('a1', 'old', { inputTokens: 240_000, outputTokens: 1 }),
        { ...system('m1', ESystemSubtype.Compact), compactMeta: { summarizedTokenCount: 1, summaryEntryUuid: 'sum-1' } },
        user('sum-1'),
      ]);
      expect(lastStepUsage(list)).toEqual({ inputTokens: 240_000, outputTokens: 1, cachedInputTokens: 0 });
      expect(lastStepUsage(list, { since: 'lastCompaction' })).toBeUndefined();

      list.append(assistant('a2', 'new', { inputTokens: 12_000, outputTokens: 1 }));
      expect(lastStepUsage(list, { since: 'lastCompaction' })).toEqual({ inputTokens: 12_000, outputTokens: 1, cachedInputTokens: 0 });
    });

    // A turn that overlapped a compaction: the step began before the marker
    // and was committed after it, so it sits behind the marker in the list
    // while its usage still describes the pre-compaction prompt.
    it("with since: 'lastCompaction' skips a step that started before the marker but landed after it", () => {
      const list = memoryCtx().persistence.controllerConversation;
      list.appendAll([
        user('u1'),
        { ...system('m1', ESystemSubtype.Compact), timestamp: ts(2), compactMeta: { summarizedTokenCount: 1 } },
        assistant('a-straddled', 'late reply', { inputTokens: 343_153, outputTokens: 1 }, undefined, { startedAt: ts(1), endedAt: ts(3) }),
      ]);
      // Position alone would seed 343k — the pre-compaction prompt size.
      expect(lastStepUsage(list)).toEqual({ inputTokens: 343_153, outputTokens: 1, cachedInputTokens: 0 });
      expect(lastStepUsage(list, { since: 'lastCompaction' })).toBeUndefined();

      // A step that started after the marker is still the seed, straddled one or not.
      list.append(assistant('a-new', 'fresh', { inputTokens: 12_000, outputTokens: 1 }, undefined, { startedAt: ts(3) }));
      expect(lastStepUsage(list, { since: 'lastCompaction' })).toEqual({ inputTokens: 12_000, outputTokens: 1, cachedInputTokens: 0 });

      // Without since, the newest usage is returned whatever its timing.
      expect(lastStepUsage(list)).toEqual({ inputTokens: 12_000, outputTokens: 1, cachedInputTokens: 0 });
    });

    it("with since: 'lastCompaction' keeps a step with no startedAt (older records) as the seed", () => {
      const list = memoryCtx().persistence.controllerConversation;
      list.appendAll([
        { ...system('m1', ESystemSubtype.Compact), timestamp: ts(2), compactMeta: { summarizedTokenCount: 1 } },
        assistant('a-legacy', 'no timing', { inputTokens: 12_000, outputTokens: 1 }),
      ]);
      expect(lastStepUsage(list, { since: 'lastCompaction' })).toEqual({ inputTokens: 12_000, outputTokens: 1, cachedInputTokens: 0 });
    });
  });

  describe('recent', () => {
    it('returns the newest N entries, oldest first, with exact totals and indexes', () => {
      const list = memoryCtx().persistence.controllerConversation;
      list.appendAll([user('u1'), assistant('a1', 'one'), user('u2'), assistant('a2', 'two')]);

      const window = recent(list, { limit: 2 });
      expect(uuids(window.entries)).toEqual(['u2', 'a2']);
      expect(window).toMatchObject({ totalEntries: 4, returnedEntries: 2, startIndex: 3, endIndex: 4, windowTruncated: true });
    });

    it('applies the type filter before paging', () => {
      const list = memoryCtx().persistence.controllerConversation;
      list.appendAll([user('u1'), assistant('a1', 'one'), user('u2'), assistant('a2', 'two', undefined, undefined, { toolCalls: [{ toolCallId: 'c', toolName: 'bash', arguments: '{}' }] })]);

      expect(uuids(recent(list, { type: EEntryType.User }).entries)).toEqual(['u1', 'u2']);
      expect(uuids(recent(list, { type: EEntryType.Assistant, offset: 1, limit: 1 }).entries)).toEqual(['a1']);
      // "tool" = assistant entries that made tool calls.
      expect(uuids(recent(list, { type: 'tool' }).entries)).toEqual(['a2']);
      expect(recent(list, { type: EEntryType.Signal }).totalEntries).toBe(0);
    });

    it('gives everything when no limit is asked for', () => {
      const list = memoryCtx().persistence.controllerConversation;
      list.appendAll([user('u1'), user('u2')]);
      expect(uuids(recent(list).entries)).toEqual(['u1', 'u2']);
    });
  });

  describe('lastReply', () => {
    it('is the text of the newest assistant entry that has content', () => {
      const list = memoryCtx().persistence.controllerConversation;
      list.appendAll([assistant('a1', 'first reply'), assistant('a2', '   '), system('s1', ESystemSubtype.TaskResult), user('u1')]);
      expect(lastReply(list)).toBe('first reply');
    });

    it('is null when no assistant entry has content', () => {
      const list = memoryCtx().persistence.controllerConversation;
      list.appendAll([user('u1'), assistant('a1', '')]);
      expect(lastReply(list)).toBeNull();
    });
  });

  describe('conversationStats', () => {
    it('reports count, first/last timestamps, pending and whether anything was ever written', () => {
      const list = memoryCtx().persistence.controllerConversation;
      expect(conversationStats(list)).toEqual({ count: 0, firstAt: null, lastAt: null, hasPending: false, written: false });

      list.appendAll([user('u1'), user('u2', 'later')]);
      const stats = conversationStats(list);
      expect(stats).toEqual({ count: 2, firstAt: ts(1), lastAt: ts(1), hasPending: false, written: true });

      list.beginPending(assistant('s1', 'streaming'));
      expect(conversationStats(list).hasPending).toBe(true);
      expect(conversationStats(list).count).toBe(2);
    });
  });
});

describe('turn-index', () => {
  it('spans a conversation by turnId, oldest first, and locates a turn by id', () => {
    const list = memoryCtx().persistence.controllerConversation;
    list.appendAll([
      user('u1', 'q1', 'turn-1'),
      assistant('a1', 'r1', undefined, 'turn-1'),
      user('u2', 'q2', 'turn-2'),
      assistant('a2', 'r2', undefined, 'turn-2'),
      system('s2', ESystemSubtype.Error, 'turn-2'),
    ]);

    const spans = TurnIndex.of(list).spans();
    expect(spans).toEqual([
      { turnId: 'turn-1', start: 1, end: 2 },
      { turnId: 'turn-2', start: 3, end: 5 },
    ]);
    expect(locateTurn(list, 'turn-2')).toEqual({ turnId: 'turn-2', start: 3, end: 5, spans: [{ turnId: 'turn-2', start: 3, end: 5 }] });
    expect(locateTurn(list, 'nope')).toBeUndefined();
    expect(uuids(readTurn(list, 'turn-1'))).toEqual(['u1', 'a1']);
    expect(readTurn(list, 'nope')).toEqual([]);
  });

  it('is the same object for the same list, and catches up with entries appended later', () => {
    const list = memoryCtx().persistence.controllerConversation;
    list.appendAll([user('u1', 'q1', 'turn-1')]);
    const index = TurnIndex.of(list);
    expect(TurnIndex.of(list)).toBe(index);
    expect(index.spans()).toEqual([{ turnId: 'turn-1', start: 1, end: 1 }]);

    list.appendAll([user('u2', 'q2', 'turn-2'), assistant('a2', 'r2', undefined, 'turn-2')]);
    expect(index.spans()).toEqual([
      { turnId: 'turn-1', start: 1, end: 1 },
      { turnId: 'turn-2', start: 2, end: 3 },
    ]);
    expect(index.spanAt(3)?.turnId).toBe('turn-2');
  });

  it('groups legacy entries without turnId: a user entry starts a derived turn, the rest attach to the latest', () => {
    const list = memoryCtx().persistence.controllerConversation;
    list.appendAll([user('u1'), assistant('a1', 'r1'), user('u2'), system('s1', ESystemSubtype.Error)]);
    const spans = TurnIndex.of(list).spans();
    expect(spans.map((s) => [s.turnId, s.start, s.end])).toEqual([
      ['legacy-turn-0', 1, 2],
      ['legacy-turn-1', 3, 4],
    ]);
  });

  it('keeps a turn whole even when another turn lands between its entries', () => {
    const list = memoryCtx().persistence.controllerConversation;
    list.appendAll([user('u1', 'q', 'turn-1'), user('x1', 'interrupt', 'turn-9'), assistant('a1', 'late', undefined, 'turn-1')]);

    const located = locateTurn(list, 'turn-1');
    expect(located).toMatchObject({ start: 1, end: 3 });
    expect(located?.spans).toEqual([
      { turnId: 'turn-1', start: 1, end: 1 },
      { turnId: 'turn-1', start: 3, end: 3 },
    ]);
    expect(uuids(readTurn(list, 'turn-1'))).toEqual(['u1', 'a1']);
  });

  it('reads a live worker and the persisted group of a finished worker the same way', () => {
    const ctx = memoryCtx();
    const own = ctx.persistence.addWorker('w-1');
    const state = new WorkerState(ctx, own);
    state.beginTurn({ turnId: 'turn-w', actor: { kind: 'worker', id: 'w-1' } });
    state.appendEntry(user('task-1', 'do it'));
    state.appendEntry(assistant('a1', 'done', { inputTokens: 7, outputTokens: 1 }));

    // While the worker lives: through its state's list.
    const live = state.conversation;
    // After it is gone: the engine's group outlives the state.
    const gone = ctx.persistence.workers['w-1'].conversation;
    expect(gone).toBe(live);

    expect(uuids(readTurn(gone, 'turn-w'))).toEqual(['task-1', 'a1']);
    expect(lastStepUsage(gone)).toEqual({ inputTokens: 7, outputTokens: 1, cachedInputTokens: 0 });
    expect(lastReply(gone)).toBe('done');
    expect(uuids(recent(gone, { limit: 1 }).entries)).toEqual(['a1']);
  });
});

describe('resolveContextStart', () => {
  it('starts at 1 when there is no compaction marker', () => {
    expect(resolveContextStart([user('u1'), assistant('a1', 'r')])).toEqual({ start: 1 });
    expect(resolveContextStart([])).toEqual({ start: 1 });
  });

  it('ignores legacy subtype=compact records that carry no compactMeta', () => {
    const legacy = { ...system('old', ESystemSubtype.Compact), content: 'old success record' };
    expect(resolveContextStart([user('u1'), legacy, user('u2')])).toEqual({ start: 1 });
  });

  it('keeps the newest pre-marker entries that fit the budget', () => {
    const entries = [
      user('big-1', 'x'.repeat(80_001)),
      user('big-2', 'y'.repeat(80_001)),
      user('light', 'light'),
      { ...system('m1', ESystemSubtype.Compact), compactMeta: { summarizedTokenCount: 1, summaryEntryUuid: 'sum-1' } },
      user('sum-1', '[Conversation Summary]'),
      user('new-1'),
    ];
    // Walking back from the marker: light fits (~4 tokens), big-2 (~20k) blows the budget.
    expect(resolveContextStart(entries)).toEqual({ start: 3 });
    // A 32k window scales the budget to 8k — same cut here, since one big entry blows either budget.
    expect(resolveContextStart(entries, 32_000)).toEqual({ start: 3 });
  });

  it('scales the budget with the window: 32k keeps fewer pre-marker entries than the default', () => {
    const big = (uuid: string) => user(uuid, `${uuid} ${'x'.repeat(20_000)}`);
    const entries = [
      big('old-1'), big('old-2'), big('old-3'), big('old-4'), big('old-5'), big('old-6'), big('old-7'), big('old-8'),
      { ...system('m1', ESystemSubtype.Compact), compactMeta: { summarizedTokenCount: 1, summaryEntryUuid: 'sum-1' } },
      user('new-1'),
    ];
    // Default (256k → 20k budget): ~3 big entries before the marker.
    expect(resolveContextStart(entries).start).toBe(6);
    // 32k → 8k budget: only the last big entry survives.
    expect(resolveContextStart(entries, 32_000).start).toBe(8);
  });

  it('tells both marker formats apart the same way: the start is the same, the summary stays with the marker', () => {
    const big = (uuid: string) => user(uuid, `${uuid} ${'x'.repeat(80_001)}`);
    // The marker's content is the summary (before 0.9.9 and now)…
    const contentMarker = { ...system('m1', ESystemSubtype.Compact), content: 'THE SUMMARY', compactMeta: { summarizedTokenCount: 1 } };
    const entries = [big('old-1'), big('old-2'), user('light', 'light'), contentMarker, user('new-1')];
    expect(resolveContextStart(entries)).toEqual({ start: 3 });
    expect(lastCompactSummary(entries.slice(2))).toEqual({ text: 'THE SUMMARY' });
  });
});
