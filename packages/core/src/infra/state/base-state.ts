import { get, set, cloneDeep } from 'lodash-es';
import type { StateEvent } from '@wayang-ai/protocol';
import type { SubscribeOptions } from '@wayang-ai/protocol/types/subscribable';
import type { MutableObject } from '../persistence/mutable-object';

export type { StateEvent };

// --- Persistence declaration ---

/* eslint-disable @typescript-eslint/no-explicit-any --
 * The state tree is intentionally untyped at this layer: typed reads happen via get<T>() at call
 * sites, and the persistence declarations mirror whatever shape each concrete state class holds.
 */
type AnyData = Record<string, any>;

/**
 * 快照字段怎么落盘：改了就把整个顶层值写回去。
 *
 * 直接给 MutableObject；盘上写的内容和字段不一样时，再带一个 `project`
 * （信号快照就是这种：state 里只有 `signals`，盘上要写 `{ signals, idHighWaterMark }`）。
 */
export type ObjectField<V> = MutableObject<V> | { object: MutableObject<any>; project: (value: V, data: AnyData) => unknown };

/** 一个 state 哪些字段落盘、落到哪个持久化对象。key 就是顶层字段名，拼错编译不过。 */
export interface StatePersistence<Data extends object = AnyData> {
  objects?: { [K in keyof Data]?: ObjectField<Data[K]> };
}

// --- BaseWayangState ---

export abstract class BaseWayangState<Data extends object = AnyData> {
  protected data: Record<string, any>;
  private readonly objectFields = new Map<string, ObjectField<AnyData>>();
  /**
   * list 字段：值不在 data 里，在 state 拿着的持久化列表上。对它 get 没有意义、set 直接报错；
   * 读走列表，订阅走这里——订阅时先给尾部一页，之后只推增量。
   */
  private readonly listFields = new Set<string>();
  private subscriptions = new Map<string, Set<(event: StateEvent) => void>>();
  /* eslint-enable @typescript-eslint/no-explicit-any */

  constructor(
    initialData: Data,
    persistence: StatePersistence<Data> = {},
  ) {
    this.data = initialData as AnyData;
    for (const [key, field] of Object.entries(persistence.objects ?? {})) {
      if (field !== undefined) this.objectFields.set(key, field as ObjectField<AnyData>);
    }
  }

  /** 把一个顶层字段声明成 list 字段（见 {@link listFields}）。 */
  protected declareListField(path: string): void {
    this.listFields.add(path);
  }

  private rejectListField(path: string, operation: string): void {
    if (this.listFields.has(path.split('.')[0])) {
      throw new Error(
        `State.${operation}: "${path}" is a list field — read it through the list, change it through the state's list methods`,
      );
    }
  }

  // --- Read ---

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- public default generic: bare get() callers across the repo rely on it; per-call sites pass an explicit T
  get<T = any>(path: string): T {
    this.rejectListField(path, 'get');
    return get(this.data, path);
  }

  // --- Write operations ---

  set(path: string, value: unknown): void {
    this.rejectListField(path, 'set');
    const prev = get(this.data, path);
    set(this.data, path, value);
    try {
      this.persist(path);
    } catch (err) {
      // Persist-then-publish: a failed write leaves memory as it was on disk
      // (issue #158 §2), so a retry sees the pre-write state.
      set(this.data, path, prev);
      throw err;
    }
    this.notify(path, 'set', prev);
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- partial update merges an untyped object into the state tree root (see `data`)
  update(path: string, partial: Record<string, any>): void {
    this.rejectListField(path, 'update');
    const prev = cloneDeep(get(this.data, path));
    const target = get(this.data, path);
    if (target && typeof target === 'object') {
      Object.assign(target, partial);
    } else {
      set(this.data, path, partial);
    }
    this.persist(path);
    this.notify(path, 'update', prev);
  }

  /** 只给在内存里的数组用（`inbox`、`activeWorkers`、`tasks.*` 这些）。照常通知，不落盘到列表。 */
  append(path: string, entry: unknown): void {
    this.rejectListField(path, 'append');
    const arr = get(this.data, path);
    if (!Array.isArray(arr)) {
      throw new Error(`State.append: path "${path}" is not an array`);
    }
    // New array reference so React detects the change; `prev` stays the
    // untouched old array so a failed write can restore it as-is.
    const prev = arr;
    const next = [...arr, entry];
    set(this.data, path, next);
    try {
      this.persist(path);
    } catch (err) {
      set(this.data, path, prev);
      throw err;
    }
    this.notify(path, 'append', undefined);
  }

  remove(path: string, idx?: number): void {
    this.rejectListField(path, 'remove');
    const arr = get(this.data, path);
    if (!Array.isArray(arr)) {
      throw new Error(`State.remove: path "${path}" is not an array`);
    }
    const prev = idx !== undefined ? arr[idx] : arr[arr.length - 1];
    if (idx === undefined) {
      arr.pop();
    } else {
      arr.splice(idx, 1);
    }
    this.persist(path);
    this.notify(path, 'remove', prev);
  }

  // --- Subscription ---

  on(path: string, callback: (event: StateEvent) => void, options: SubscribeOptions = {}): () => void {
    // List field: the opening snapshot is delivered synchronously first, then
    // events flow — nothing can slip between the two on a single thread.
    if (this.listFields.has(path)) this.onList(path, callback, options);
    if (!this.subscriptions.has(path)) {
      this.subscriptions.set(path, new Set());
    }
    this.subscriptions.get(path)!.add(callback);
    return () => this.subscriptions.get(path)?.delete(callback);
  }

  /**
   * 订阅一个 list 字段时先给什么。默认什么都不给；持有列表的子类决定
   * （对话是先给尾部一页加待转正的那条）。
   */
  protected onList(_path: string, _callback: (event: StateEvent) => void, _options: SubscribeOptions): void {
    // no opening snapshot by default
  }

  /** 发一个 list 字段的变更：`data` 是增量，原样给这条路径上的订阅者。 */
  protected emitList(path: string, data: unknown): void {
    const event: StateEvent = { type: 'append', path, data, prev: undefined };
    for (const [subPath, callbacks] of this.subscriptions) {
      if (subPath === path || subPath.startsWith(path + '.') || path.startsWith(subPath + '.')) {
        for (const cb of callbacks) cb(event);
      }
    }
  }

  // --- Restore (abstract) ---

  abstract restore(): Promise<void>;

  // --- Persistence ---

  /** 快照字段：这个路径所属的顶层字段声明了落盘，就把整个顶层值写回去。 */
  private persist(path: string): void {
    const topKey = path.split('.')[0];
    const field = this.objectFields.get(topKey);
    if (field === undefined) return;
    const value = this.data[topKey];
    if ('project' in field) field.object.write(field.project(value, this.data));
    else field.write(value);
  }

  // --- Notification ---

  protected notify(changePath: string, type: StateEvent['type'], prev: unknown): void {
    const event: StateEvent = { type, path: changePath, data: get(this.data, changePath), prev };

    for (const [subPath, callbacks] of this.subscriptions) {
      // Exact match
      if (changePath === subPath) {
        for (const cb of callbacks) cb(event);
        continue;
      }

      // Subscription is ancestor of change (subPath is shorter)
      if (changePath.startsWith(subPath + '.')) {
        for (const cb of callbacks) {
          cb({ ...event, data: get(this.data, subPath) });
        }
        continue;
      }

      // Subscription is descendant of change (subPath is longer)
      if (subPath.startsWith(changePath + '.')) {
        const newVal = get(this.data, subPath);
        // Phase A: always notify descendants (skip change detection for now)
        for (const cb of callbacks) {
          cb({ ...event, data: newVal });
        }
      }
    }
  }
}
