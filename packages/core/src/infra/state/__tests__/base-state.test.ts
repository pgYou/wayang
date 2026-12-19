import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { join } from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { BaseWayangState } from '@/infra/state/base-state';
import type { StatePersistence } from '@/infra/state/base-state';
import { JsonMutableObject } from '@/infra/persistence/json-mutable-object';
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

/** A state with one list field: the opening snapshot is whatever `onList` decides. */
class TestStateWithList extends BaseWayangState {
  constructor(initialData: Record<string, any>) {
    super(initialData);
    this.declareListField('items');
  }

  publish(path: string, data: unknown): void {
    this.emitList(path, data);
  }

  protected override onList(
    path: string,
    callback: (event: StateEvent) => void,
    options: { limit?: number },
  ): void {
    callback({
      type: 'set',
      path,
      data: { opening: true, ...(options.limit !== undefined && { limit: options.limit }) },
      prev: undefined,
    });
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


  // --- list fields (a value that lives in a persistence list, not in data) ---

  describe('list fields', () => {
    it('refuses get / set / append on the path — the value is not in data', () => {
      const s = new TestStateWithList({ other: 1 });
      expect(() => s.get('items')).toThrow(/is a list field/);
      expect(() => s.set('items', [1])).toThrow(/is a list field/);
      expect(() => s.set('items.length', 0)).toThrow(/is a list field/);
      expect(() => s.append('items', 1)).toThrow(/is a list field/);
      expect(() => s.remove('items', 0)).toThrow(/is a list field/);
      // Other fields are untouched by the guard.
      s.set('other', 2);
      expect(s.get('other')).toBe(2);
    });

    it('delivers the opening snapshot on subscribe, then the emitted deltas', () => {
      const s = new TestStateWithList({ other: 1 });
      const events: StateEvent[] = [];
      s.on('items', (event) => events.push(event), { limit: 50 });

      // Synchronous, before subscribe returns.
      expect(events).toEqual([{ type: 'set', path: 'items', data: { opening: true, limit: 50 }, prev: undefined }]);

      s.publish('items', { appended: [1] });
      s.publish('items', { appended: [2] });
      expect(events.slice(1)).toEqual([
        { type: 'append', path: 'items', data: { appended: [1] }, prev: undefined },
        { type: 'append', path: 'items', data: { appended: [2] }, prev: undefined },
      ]);
    });

    it('emits nothing for a path nobody declared a list field', () => {
      const plain = new TestState({ items: [] });
      const events: StateEvent[] = [];
      plain.on('items', (event) => events.push(event));
      expect(events).toEqual([]);
    });
  });

  // --- Persistence by field name ---

  describe('persistence by field name', () => {
    let tempDir: string;
    let snapshot: JsonMutableObject<any>;

    beforeEach(() => {
      tempDir = mkdtempSync(join(tmpdir(), 'wayang-test-'));
      snapshot = new JsonMutableObject<any>('config', join(tempDir, 'state.json'));

      state = new TestState(
        {
          config: { name: 'test' },
          items: { list: [] },
        },
        { objects: { config: snapshot } },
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
      const items = new JsonMutableObject<any>('items', join(tempDir, 'items.json'));
      const s = new TestState({ items: { list: [] } }, { objects: { items } });
      s.append('items.list', { id: 1 });
      expect(items.read()).toEqual({ list: [{ id: 1 }] });
    });

    it('persists the whole top-level value after a remove under a snapshot field', () => {
      const items = new JsonMutableObject<any>('items', join(tempDir, 'items2.json'));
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
      state.set('items.list', []);
      expect(state.get('items.list')).toEqual([]);
      expect(snapshot.exists()).toBe(false);
    });
  });
});
