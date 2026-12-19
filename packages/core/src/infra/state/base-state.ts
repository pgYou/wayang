import { get, set, cloneDeep } from 'lodash-es';
import type { StateEvent } from '@wayang-ai/protocol';
import type { MutableObject } from '../persistence/mutable-object';
import type { AppendOnlyList } from '../persistence/append-only-list';

export type { StateEvent };

// --- Persistence declaration -- -

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- state-tree root is intentionally untyped at this layer; typed reads happen via get<T>() at call sites (changing the default cascades across every bare get() in the repo)
type AnyData = Record<string, any>;

/**
 * 快照字段怎么落盘：改了就把整个顶层值写回去。
 *
 * 直接给 MutableObject；盘上写的内容和字段不一样时，再带一个 `project`
 * （信号快照就是这种：state 里只有 `signals`，盘上要写 `{ signals, idHighWaterMark }`）。
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- field values are the concrete state class's data shape; the declaration stays permissive
export type ObjectField<V> = MutableObject<V> | { object: MutableObject<any>; project: (value: V, data: AnyData) => unknown };

/**
 * 追加列表字段：`append` 往列表追加一条；`set` / `update` / `remove` 只动内存，
 * 绝不重写文件——否则之前追加进去的历史就没了。
 * `beforeAppend` 在追加前给记录盖章（对话的 `v` / `parentId`）。
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- entry shape is the concrete list's element type; the declaration stays permissive
export type ListField<V> = (V extends readonly (infer E)[] ? AppendOnlyList<E> : never)
  | { list: AppendOnlyList<any>; beforeAppend?: (entry: any, current: any[]) => any };

/** 一个 state 哪些字段落盘、落到哪个持久化对象。key 就是顶层字段名，拼错编译不过。 */
export interface StatePersistence<Data extends AnyData = AnyData> {
  objects?: { [K in keyof Data]?: ObjectField<Data[K]> };
  lists?: { [K in keyof Data]?: ListField<Data[K]> };
}

/** `lists` 声明展开后的样子：列表本身，加上追加前的盖章（没有就是不加）。 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the list declaration's element type is the concrete state class's concern
type ListDeclaration = { list: AppendOnlyList<any>; beforeAppend?: (entry: any, current: any[]) => any };

// --- BaseWayangState ---

export abstract class BaseWayangState<Data extends AnyData = AnyData> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- state-tree root is intentionally untyped at this layer; typed reads happen via get<T>() at call sites (changing the default cascades across every bare get() in the repo)
  protected data: Record<string, any>;
  private readonly objectFields = new Map<string, ObjectField<any>>();
  private readonly listFields = new Map<string, ListDeclaration>();
  private subscriptions = new Map<string, Set<(event: StateEvent) => void>>();

  constructor(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- mirrors `data`'s untyped state-tree root
    initialData: Record<string, any>,
    persistence: StatePersistence<Data> = {},
  ) {
    this.data = initialData;
    for (const [key, field] of Object.entries(persistence.objects ?? {})) {
      if (field !== undefined) this.objectFields.set(key, field);
    }
    for (const [key, field] of Object.entries(persistence.lists ?? {})) {
      if (field === undefined) continue;
      this.listFields.set(key, 'list' in field ? field : { list: field });
    }
  }

  // --- Read ---

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- public default generic: bare get() callers across the repo rely on it; per-call sites pass an explicit T
  get<T = any>(path: string): T {
    return get(this.data, path);
  }

  // --- Write operations ---

  set(path: string, value: unknown): void {
    const prev = get(this.data, path);
    set(this.data, path, value);
    this.persist(path);
    this.notify(path, 'set', prev);
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- partial update merges an untyped object into the state tree root (see `data`)
  update(path: string, partial: Record<string, any>): void {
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

  append(path: string, entry: unknown): void {
    const arr = get(this.data, path);
    if (!Array.isArray(arr)) {
      throw new Error(`State.append: path "${path}" is not an array`);
    }
    const declaration = this.listFields.get(path.split('.')[0]);
    const stamped = declaration?.beforeAppend !== undefined ? declaration.beforeAppend(entry, arr) : entry;
    arr.push(stamped);
    // Replace with new array reference so React detects the change
    set(this.data, path, [...arr]);
    declaration?.list.append(stamped);
    this.persist(path);
    this.notify(path, 'append', undefined);
  }

  remove(path: string, idx?: number): void {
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

  on(path: string, callback: (event: StateEvent) => void): () => void {
    if (!this.subscriptions.has(path)) {
      this.subscriptions.set(path, new Set());
    }
    this.subscriptions.get(path)!.add(callback);
    return () => this.subscriptions.get(path)?.delete(callback);
  }

  // --- Restore (abstract) ---

  abstract restore(): Promise<void>;

  // --- Persistence ---

  /**
   * 快照字段：这个路径所属的顶层字段声明了落盘，就把整个顶层值写回去。
   * 追加列表字段不在这里——只有 `append` 往后加一条，别的操作只动内存。
   */
  private persist(path: string): void {
    const topKey = path.split('.')[0];
    const field = this.objectFields.get(topKey);
    if (field === undefined) return;
    const value = this.data[topKey];
    if ('project' in field) field.object.write(field.project(value, this.data));
    else field.write(value);
  }

  // --- Notification ---

  private notify(changePath: string, type: StateEvent['type'], prev: unknown): void {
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
