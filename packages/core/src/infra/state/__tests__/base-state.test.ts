import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { join } from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { BaseWayangState } from '@/infra/state/base-state';
import type { StatePersistence } from '@/infra/state/base-state';
import { JsonMutableObject } from '@/infra/persistence/json-mutable-object';
import { JsonlAppendOnlyList } from '@/infra/persistence/jsonl-append-only-list';
import { applyAppendEnvelope } from '@/infra/state/conversation-envelope';
import { MemoryAppendOnlyList } from '@/__tests__/helpers/memory-persistence';
import type { StateEvent } from '@wayang-ai/protocol';

// Minimal concrete subclass for testing
class TestState extends BaseWayangState {
  constructor(
    initialData: Record<string, any>,
    persistence: StatePersistence = {},
  ) {
    super(initialData, persistence);
  }

  async restore(): Promise<void> {
    // no-op for base tests
  }
}

describe('BaseWayangState', () => {
  let state: TestState;

  beforeEach(() => {
    state = new TestState({
      name: 'test',
      count: 0,
      nested: { a: 1, b: { c: 2 } },
      items: [10, 20, 30],
    });
  });

  // --- get ---

  describe('get', () => {
    it('should get top-level value', () => {
      expect(state.get('name')).toBe('test');
    });

    it('should get nested value', () => {
      expect(state.get('nested.a')).toBe(1);
      expect(state.get('nested.b.c')).toBe(2);
    });

    it('should get array', () => {
      expect(state.get('items')).toEqual([10, 20, 30]);
    });

    it('should return undefined for missing path', () => {
      expect(state.get('nonexistent')).toBeUndefined();
      expect(state.get('nested.x')).toBeUndefined();
    });
  });

  // --- set ---

  describe('set', () => {
    it('should set top-level value', () => {
      state.set('count', 5);
      expect(state.get('count')).toBe(5);
    });

    it('should set nested value', () => {
      state.set('nested.b.c', 99);
      expect(state.get('nested.b.c')).toBe(99);
    });

    it('should create intermediate objects', () => {
      state.set('new.path.value', 'hello');
      expect(state.get('new.path.value')).toBe('hello');
    });

    it('should replace entire object', () => {
      state.set('nested', { x: 1 });
      expect(state.get('nested')).toEqual({ x: 1 });
    });
  });

  // --- update ---

  describe('update', () => {
    it('should merge partial object', () => {
      state.update('nested', { d: 3 });
      expect(state.get('nested')).toEqual({ a: 1, b: { c: 2 }, d: 3 });
    });

    it('should overwrite existing keys', () => {
      state.update('nested', { a: 100 });
      expect(state.get('nested.a')).toBe(100);
    });

    it('should set value if target is undefined', () => {
      state.update('missing', { x: 1 });
      expect(state.get('missing')).toEqual({ x: 1 });
    });
  });

  // --- append ---

  describe('append', () => {
    it('should append to array', () => {
      state.append('items', 40);
      expect(state.get('items')).toEqual([10, 20, 30, 40]);
    });

    it('should throw if target is not array', () => {
      expect(() => state.append('name', 'x')).toThrow('not an array');
    });
  });

  // --- append: conversation envelope via the list declaration ---

  describe('append (conversation envelope)', () => {
    let convState: TestState;

    beforeEach(() => {
      convState = new TestState(
        {
          conversation: [],
          runtimeState: [] as Array<Record<string, unknown>>,
        },
        {
          // v / parentId are stamped by the declaration's beforeAppend hook — the
          // base class itself knows nothing about conversations.
          lists: { conversation: { list: new MemoryAppendOnlyList('conversation'), beforeAppend: applyAppendEnvelope } },
        },
      );
    });

    /** Minimal conversation entry shaped like the persisted JSONL records. */
    const userEntry = (uuid: string, extra: Record<string, unknown> = {}) => ({
      type: 'user',
      uuid,
      parentUuid: null,
      sessionId: 's1',
      timestamp: new Date().toISOString(),
      message: { role: 'user', content: 'hi' },
      ...extra,
    });

    it('should stamp v=1 and parentId=null on the first conversation entry', () => {
      convState.append('conversation', userEntry('u1'));
      const first = convState.get<Record<string, unknown>[]>('conversation')[0];
      expect(first.v).toBe(1);
      expect(first.parentId).toBeNull();
    });

    it('should chain parentId to the pre-append last entry uuid', () => {
      convState.append('conversation', userEntry('u1'));
      convState.append('conversation', userEntry('u2'));
      const entries = convState.get<Record<string, unknown>[]>('conversation');
      expect(entries[0].parentId).toBeNull();
      expect(entries[1].parentId).toBe('u1');
      expect(entries[1].v).toBe(1);
    });

    it('should not overwrite explicit v / parentId values (explicit null included)', () => {
      convState.append('conversation', userEntry('u1'));
      convState.append('conversation', userEntry('u2', { v: 2, parentId: null }));
      convState.append('conversation', userEntry('u3', { parentId: 'custom-parent' }));

      const entries = convState.get<Record<string, unknown>[]>('conversation');
      expect(entries[1].v).toBe(2);
      expect(entries[1].parentId).toBeNull();
      expect(entries[2].parentId).toBe('custom-parent');
    });

    it('should anchor the compact marker and the first entry after it to parentId=null', () => {
      convState.append('conversation', userEntry('u1'));
      convState.append('conversation', {
        type: 'system',
        uuid: 'c1',
        parentUuid: null,
        sessionId: 's1',
        timestamp: new Date().toISOString(),
        subtype: 'compact',
        content: 'summary',
        compactMeta: { summarizedTokenCount: 5 },
      });
      convState.append('conversation', userEntry('u2'));

      const entries = convState.get<Record<string, unknown>[]>('conversation');
      // A compaction boundary starts a fresh chain: the marker and the first
      // entry after it both anchor to null (shared envelope semantics).
      expect(entries[1].parentId).toBeNull();
      expect(entries[2].parentId).toBeNull();
      // Chaining resumes after the boundary.
      convState.append('conversation', userEntry('u3'));
      const after = convState.get<Record<string, unknown>[]>('conversation');
      expect(after[3].parentId).toBe('u2');
    });

    it('should not chain or stamp version on a path that declared no stamping', () => {
      convState.append('runtimeState', { note: 'a' });
      convState.append('runtimeState', { note: 'b' });

      const rt = convState.get<Record<string, unknown>[]>('runtimeState');
      expect(rt[0].v).toBeUndefined();
      expect(rt[0].parentId).toBeUndefined();
      expect(rt[1].v).toBeUndefined();
      expect(rt[1].parentId).toBeUndefined();
    });

    it('should leave non-object conversation entries untouched', () => {
      convState.append('conversation', 'raw-string');
      const entries = convState.get('conversation');
      expect(entries).toEqual(['raw-string']);
    });
  });

  // --- remove ---

  describe('remove', () => {
    it('should remove last element by default', () => {
      state.remove('items');
      expect(state.get('items')).toEqual([10, 20]);
    });

    it('should remove at index', () => {
      state.remove('items', 1);
      expect(state.get('items')).toEqual([10, 30]);
    });

    it('should throw if target is not array', () => {
      expect(() => state.remove('name')).toThrow('not an array');
    });
  });

  // --- Subscription ---

  describe('on (subscription)', () => {
    it('should notify on exact match', () => {
      const events: StateEvent[] = [];
      state.on('count', (e) => events.push(e));

      state.set('count', 5);
      expect(events).toHaveLength(1);
      expect(events[0].type).toBe('set');
      expect(events[0].data).toBe(5);
    });

    it('should notify ancestor subscribers', () => {
      const events: StateEvent[] = [];
      state.on('nested', (e) => events.push(e));

      state.set('nested.b.c', 99);
      expect(events).toHaveLength(1);
      expect(events[0].data).toEqual({ a: 1, b: { c: 99 } });
    });

    it('should notify descendant subscribers', () => {
      const events: StateEvent[] = [];
      state.on('nested.b.c', (e) => events.push(e));

      state.set('nested', { a: 1, b: { c: 99 } });
      expect(events).toHaveLength(1);
      expect(events[0].data).toBe(99);
    });

    it('should not notify unrelated subscribers', () => {
      const events: StateEvent[] = [];
      state.on('name', (e) => events.push(e));

      state.set('count', 5);
      expect(events).toHaveLength(0);
    });

    it('should support unsubscribe', () => {
      const events: StateEvent[] = [];
      const unsub = state.on('count', (e) => events.push(e));

      state.set('count', 1);
      unsub();
      state.set('count', 2);

      expect(events).toHaveLength(1);
    });

    it('should notify on append', () => {
      const events: StateEvent[] = [];
      state.on('items', (e) => events.push(e));

      state.append('items', 40);
      expect(events).toHaveLength(1);
      expect(events[0].type).toBe('append');
    });

    it('should notify on remove', () => {
      const events: StateEvent[] = [];
      state.on('items', (e) => events.push(e));

      state.remove('items', 0);
      expect(events).toHaveLength(1);
      expect(events[0].type).toBe('remove');
    });
  });

  // --- Persistence by field name ---

  describe('persistence by field name', () => {
    let tempDir: string;
    let snapshot: JsonMutableObject<any>;
    let list: JsonlAppendOnlyList<any>;
    let logs: JsonlAppendOnlyList<any>;

    beforeEach(() => {
      tempDir = mkdtempSync(join(tmpdir(), 'wayang-test-'));
      snapshot = new JsonMutableObject<any>('config', join(tempDir, 'state.json'));
      list = new JsonlAppendOnlyList<any>('entries', join(tempDir, 'log.jsonl'));
      logs = new JsonlAppendOnlyList<any>('logs', join(tempDir, 'events.jsonl'));

      state = new TestState(
        {
          config: { name: 'test' },
          entries: [],
          nested: { logs: [] },
        },
        {
          objects: { config: snapshot },
          lists: { entries: list, nested: { list: logs } },
        },
      );
    });

    afterEach(() => {
      rmSync(tempDir, { recursive: true, force: true });
    });

    // --- Snapshot fields (MutableObject) ---

    it('should auto-persist to JSON on set', () => {
      state.set('config', { name: 'updated' });
      expect(snapshot.read()).toEqual({ name: 'updated' });
    });

    it('should auto-persist to JSON on update', () => {
      state.update('config', { extra: true });
      expect(snapshot.read()).toEqual({ name: 'test', extra: true });
    });

    it('should auto-persist to JSON on deep set', () => {
      state.set('config.name', 'new');
      expect(snapshot.read()).toEqual({ name: 'new' });
    });

    it('persists the whole top-level value after an append under a snapshot field', () => {
      state.append('nested.logs', { id: 1 });
      expect(logs.readAll()).toEqual([{ id: 1 }]);
    });

    it('persists the whole top-level value after a remove under a snapshot field', () => {
      const items = new JsonMutableObject<any>('items', join(tempDir, 'items.json'));
      const s = new TestState({ items: { list: [1, 2, 3] } }, { objects: { items } });
      s.remove('items.list', 0);
      expect(items.read()).toEqual({ list: [2, 3] });
    });

    it('writes the projected shape when the declaration carries a project', () => {
      const store = new JsonMutableObject<any>('window', join(tempDir, 'window.json'));
      const s = new TestState(
        { window: [1], mark: 7 },
        {
          objects: {
            window: { object: store, project: (value, data) => ({ window: value, mark: data.mark }) },
          },
        },
      );
      s.set('window', [1, 2]);
      expect(store.read()).toEqual({ window: [1, 2], mark: 7 });
      s.set('mark', 9);
      s.set('window', [3]);
      expect(store.read()).toEqual({ window: [3], mark: 9 });
    });

    it('does not persist a field that declared nothing', () => {
      state.set('nested.logs', []);
      expect(state.get('nested.logs')).toEqual([]);
      expect(snapshot.exists()).toBe(false);
    });

    // --- Append-only list fields ---

    it('appends to the list and keeps the in-memory array in step', () => {
      state.append('entries', { id: 1 });
      state.append('entries', { id: 2 });
      expect(list.readAll()).toEqual([{ id: 1 }, { id: 2 }]);
      expect(state.get('entries')).toEqual([{ id: 1 }, { id: 2 }]);
    });

    it('stamps the entry through beforeAppend before it reaches both the memory and the list', () => {
      const stamped = new JsonlAppendOnlyList<any>('stamped', join(tempDir, 'stamped.jsonl'));
      const s = new TestState(
        { stamped: [] },
        {
          lists: {
            stamped: {
              list: stamped,
              beforeAppend: (entry: any, current: any[]) => ({ ...entry, parentId: current.at(-1)?.id ?? null }),
            },
          },
        },
      );
      s.append('stamped', { id: 'a' });
      s.append('stamped', { id: 'b' });
      expect(stamped.readAll()).toEqual([
        { id: 'a', parentId: null },
        { id: 'b', parentId: 'a' },
      ]);
      expect(s.get('stamped')).toEqual(stamped.readAll());
    });

    it('never rewrites the list on set / remove — only the in-memory window changes', () => {
      state.append('entries', { id: 1 });
      state.append('entries', { id: 2 });
      state.append('entries', { id: 3 });

      state.set('entries', [{ id: 3 }]);
      expect(list.readAll()).toEqual([{ id: 1 }, { id: 2 }, { id: 3 }]);

      state.remove('entries', 0);
      expect(state.get('entries')).toEqual([]);
      expect(list.readAll()).toEqual([{ id: 1 }, { id: 2 }, { id: 3 }]);
    });

    it('still notifies subscribers of a list field append', () => {
      const events: StateEvent[] = [];
      state.on('entries', (event) => events.push(event));
      state.append('entries', { id: 1 });
      expect(events).toHaveLength(1);
      expect(events[0].type).toBe('append');
      expect(events[0].data).toEqual([{ id: 1 }]);
    });
  });
});
