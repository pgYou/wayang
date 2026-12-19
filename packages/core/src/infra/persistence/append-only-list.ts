/**
 * AppendOnlyList — 只能往后追加的列表，是一种持久化对象。
 *
 * 一份对话就是一个 AppendOnlyList。它跟会话走：worker 的 agent 结束了，它的对话还在。
 *
 * 只管数据，不管两件事：
 *  - 条目的含义。列表不知道「一轮」「压缩标记」这些概念。
 *  - 发订阅事件。谁改了它，谁负责发事件；这份工作归 state。
 *
 * 名字、方法名都不带存储技术：现在是 JSONL 文件，以后可以换成数据库。
 *
 * 约定：
 *  - 位置从 1 起，只增不改，中间不空号。`append` 返回时这条已经落盘。
 *  - 写进去的记录不再变：列表留下的是落盘那一份的只读副本，调用方手里的对象随它自己处置。
 *  - 同一时间最多一条待转正的，它只在内存里，任何读都读不到它。
 */

// --- 读一页的上限。只管按页取，readFrom / readRange / readAll 不受限。 ---

/** 一页默认多少条。 */
export const DEFAULT_PAGE_LIMIT = 200;
/** 一页最多多少条。 */
export const MAX_PAGE_LIMIT = 1000;
/** 一页最多多少字节。超了就停；单条再大也整条返回。 */
export const PAGE_BYTES_LIMIT = 1024 * 1024;

/** 游标：读到哪儿的记号。列表给一个字符串，下次原样带回来，它就知道从哪一条接着读。 */
export type ListCursor = string;

/** 游标对不上（不是这份列表的、或者位置上已经不是那一条了）。客户端应该重新取尾部。 */
export class ListCursorError extends Error {
  readonly code = 'LIST_CURSOR_INVALID';
  constructor(message: string) {
    super(message);
    this.name = 'ListCursorError';
  }
}

/** 游标里带着位置和那一条的 id。对客户端是不透明的字符串。 */
export function encodeCursor(position: number, id: string): ListCursor {
  return Buffer.from(JSON.stringify([position, id]), 'utf8').toString('base64url');
}

export function decodeCursor(cursor: string): { position: number; id: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
  } catch {
    throw new ListCursorError(`Invalid cursor: "${cursor}"`);
  }
  if (
    !Array.isArray(parsed) || parsed.length !== 2
    || typeof parsed[0] !== 'number' || !Number.isInteger(parsed[0]) || parsed[0] < 1
    || typeof parsed[1] !== 'string'
  ) {
    throw new ListCursorError(`Invalid cursor: "${cursor}"`);
  }
  return { position: parsed[0], id: parsed[1] };
}

export interface ListPageOptions {
  /** 取这一条之前的记录（不含它）。null 等于没给。 */
  before?: ListCursor | null;
  /** 从这一条开始取（含它）。null 等于没给。 */
  from?: ListCursor | null;
  /** 最多多少条，默认 200，上限 1000。 */
  limit?: number;
}

export interface ListPage<T> {
  /** 这一页的记录，旧到新。 */
  entries: T[];
  /** 这页第一条的游标；这页已经顶到第 1 条时为 null。 */
  before: ListCursor | null;
  /** 这页最后一条之后那一条的游标；这页已经到底时为 null。 */
  after: ListCursor | null;
}

/**
 * 待转正的一条的句柄。只有当前这一条的句柄写得进去：这一条结束（转正或作废）后句柄作废，
 * 迟到的 `patch` / `commit` 被拒绝（返回 null），`drop` 返回 false。
 */
export interface PendingEntry<T> {
  /** 这一条的 id。 */
  readonly id: string | undefined;
  /** 原位更新待转正的那条，返回更新后的快照。 */
  patch(mutate: (draft: T) => void): T | null;
  /** 转正：落盘，变成正式的，位置不变。可以带上最终内容（id 必须不变）。 */
  commit(final?: T): T | null;
  /** 作废待转正的那条。 */
  drop(): boolean;
}

export interface AppendOnlyList<T = unknown> {
  /** 这份列表叫什么（创建时按业务给的名字，日志和排错用）。 */
  readonly name: string;
  /** 正式记录一共多少条。 */
  count(): number;
  /** 落盘的东西在不在。 */
  exists(): boolean;
  /** 落盘的东西占多少字节。 */
  sizeBytes(): number;
  /** 第一条正式记录；没有就 null。 */
  first(): T | null;
  /** 最后一条正式记录；没有就 null。待转正的不算。 */
  last(): T | null;
  /** 追加一条正式记录。返回时这条已经落盘；返回的是列表留下的那一份（只读）。 */
  append(entry: T): T;
  /** 追加多条，一次写完。返回列表留下的那几份（只读），顺序同入参。 */
  appendAll(entries: readonly T[]): T[];
  /** 取一页。 */
  readPage(options?: ListPageOptions): ListPage<T>;
  /** 从第 position 条到最后一条正式记录，整段给。 */
  readFrom(position: number): T[];
  /** 第 start 到第 end 条，含两端。 */
  readRange(start: number, end: number): T[];
  /** 全部正式记录，旧到新。 */
  readAll(): T[];
  /** 按 id 找那一条的游标；没有就 null。 */
  locate(id: string): ListCursor | null;
  /** 第 position 条的游标；没有这一条就 null。 */
  cursorAt(position: number): ListCursor | null;
  /** 在尾部放一条待转正的，返回它的句柄。上一条没结束就报错。 */
  beginPending(entry: T): PendingEntry<T>;
  /** 待转正的那条的快照；没有就 null。 */
  pending(): T | null;
}
