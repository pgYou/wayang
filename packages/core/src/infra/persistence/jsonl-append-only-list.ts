/**
 * JsonlAppendOnlyList — AppendOnlyList 的 JSONL 文件实现。
 *
 * 一行一条记录，只在文件末尾追加，写进去的记录不再变。
 * 读的时候坏行（典型情况：崩溃时写了一半）跳过，不让一行坏数据把整份历史弄坏。
 *
 * 内存里留什么：
 *  - 第一次用到时把文件整读一遍，记下每条在文件里的位置。这一遍和过去的恢复代价相同。
 *  - 正文只留最近 N 条（默认 500）。读到更早的，按位置把那一段从文件里补进来，
 *    之后一直留着——内存里的范围只增不减。
 *
 * 写入顺序：先写文件，成功后才进内存。内存里有的，文件里一定有。
 */

import {
  readFileSync,
  appendFileSync,
  existsSync,
  mkdirSync,
  statSync,
  openSync,
  readSync,
  closeSync,
} from 'node:fs';
import { dirname } from 'node:path';
import {
  ListCursorError,
  decodeCursor,
  encodeCursor,
  DEFAULT_PAGE_LIMIT,
  MAX_PAGE_LIMIT,
  PAGE_BYTES_LIMIT,
  type AppendOnlyList,
  type ListCursor,
  type ListPage,
  type ListPageOptions,
  type PendingEntry,
} from './append-only-list';

/** 内存里默认留多少条正文。 */
export const DEFAULT_CACHE_ENTRIES = 500;

export interface JsonlAppendOnlyListOptions<T> {
  /**
   * 从一条记录取它的 id（对话用 uuid，信号历史用 seq）。
   * 不给就按 uuid → id → seq 的顺序取。
   */
  idOf?: (entry: T) => string | undefined;
  /** 内存里留多少条正文（最近的）。 */
  cacheEntries?: number;
}

/** 文件里的一行：它的字节范围（起含、止不含）和解析出来的记录。 */
interface IndexedLine<T> {
  start: number;
  end: number;
  entry: T;
}

/** 把一段字节按行读成记录：坏行（崩溃写了一半的残行、损坏行）跳过，不给它位置。 */
function indexLines<T>(buffer: Buffer): IndexedLine<T>[] {
  const indexed: IndexedLine<T>[] = [];
  let start = 0;
  const takeLine = (end: number): void => {
    if (end > start) {
      try {
        indexed.push({ start, end: end + 1, entry: JSON.parse(buffer.subarray(start, end).toString('utf8')) as T });
      } catch {
        // Torn or corrupt line (typical case: crash mid-append). Skip it —
        // one bad line must not make the whole history unreadable.
      }
    }
    start = end + 1;
  };
  for (let newline = buffer.indexOf(0x0a); newline !== -1; newline = buffer.indexOf(0x0a, start)) {
    takeLine(newline);
  }
  // 最后一行没有换行：能解析就认，不能就是残行。
  if (start < buffer.length) takeLine(buffer.length);
  return indexed;
}

/**
 * 把一个 JSONL 文件整读成记录：坏行跳过。列表实现在内部用同一套读法；
 * SignalState 读旧格式的 `state-events.jsonl`（一次性迁移）也用它，
 * 不必为一个不再写的文件建列表。
 */
export function readJsonlLines<T>(filePath: string): T[] {
  if (!existsSync(filePath)) return [];
  return indexLines<T>(readFileSync(filePath)).map((line) => line.entry);
}

function defaultIdOf(entry: unknown): string | undefined {
  const record = entry as { uuid?: unknown; id?: unknown; seq?: unknown } | null | undefined;
  if (typeof record?.uuid === 'string') return record.uuid;
  if (record?.id !== undefined && record.id !== null) return String(record.id);
  if (record?.seq !== undefined && record.seq !== null) return String(record.seq);
  return undefined;
}

export class JsonlAppendOnlyList<T = unknown> implements AppendOnlyList<T> {
  private readonly idOf: (entry: T) => string | undefined;
  private readonly cacheEntries: number;

  /** 文件读过没有。没读之前 count / first / last 这些都要先把文件读一遍。 */
  private loaded = false;
  /** 第 i 条记录那一行在文件里的起止字节（起含、止不含）。坏行没有位置。 */
  private readonly lineStarts: number[] = [];
  private readonly lineEnds: number[] = [];
  /** 文件现在多大（字节）。 */
  private fileSize = 0;
  /** 文件最后一个字节是不是换行。不是的话，追加前先补一个。 */
  private endsWithNewline = true;
  /** 内存里的正文：第 cacheStart 条到最后一条。 */
  private cacheStart = 1;
  private cache: T[] = [];
  /** 待转正的那条，只在内存里。 */
  private pendingEntry: T | null = null;
  /** 当前这一条的句柄的凭据。换了（或没了）就是这一条已经结束。 */
  private pendingToken: object | null = null;

  constructor(
    readonly name: string,
    private readonly filePath: string,
    options: JsonlAppendOnlyListOptions<T> = {},
  ) {
    this.idOf = options.idOf ?? defaultIdOf;
    this.cacheEntries = Math.max(1, options.cacheEntries ?? DEFAULT_CACHE_ENTRIES);
  }

  // --- meta ---

  count(): number {
    this.ensureLoaded();
    return this.lineStarts.length;
  }

  exists(): boolean {
    return existsSync(this.filePath);
  }

  sizeBytes(): number {
    return this.exists() ? statSync(this.filePath).size : 0;
  }

  first(): T | null {
    if (this.count() === 0) return null;
    this.ensureCached(1);
    return this.entryAt(1);
  }

  last(): T | null {
    const count = this.count();
    return count === 0 ? null : this.entryAt(count);
  }

  /** 内存里现在留着第几条到第几条（诊断用）。 */
  cachedRange(): { start: number; end: number } {
    this.ensureLoaded();
    return { start: this.cacheStart, end: this.lineStarts.length };
  }

  // --- 写 ---

  append(entry: T): T {
    return this.appendAll([entry])[0];
  }

  appendAll(entries: readonly T[]): T[] {
    if (entries.length === 0) return [];
    this.ensureLoaded();
    const lines = entries.map((entry) => `${JSON.stringify(entry)}\n`);
    // 上次崩溃可能留下半行：先补一个换行，新记录从新的一行开始。
    const prefix = this.fileSize > 0 && !this.endsWithNewline ? '\n' : '';
    mkdirSync(dirname(this.filePath), { recursive: true });
    appendFileSync(this.filePath, prefix + lines.join(''));

    // 文件写成功了才动内存。留下的是落盘那一行的只读副本——内存里有的，和文件里的一模一样。
    const stored = lines.map((line) => deepFreeze(JSON.parse(line) as T));
    let offset = this.fileSize + prefix.length;
    stored.forEach((record, index) => {
      this.lineStarts.push(offset);
      offset += Buffer.byteLength(lines[index], 'utf8');
      this.lineEnds.push(offset);
      this.cache.push(record);
    });
    this.fileSize = offset;
    this.endsWithNewline = true;
    return stored;
  }

  // --- 读 ---

  readPage(options: ListPageOptions = {}): ListPage<T> {
    this.ensureLoaded();
    const count = this.lineStarts.length;
    if (options.before != null && options.from != null) {
      throw new ListCursorError('Pass either "before" or "from", not both');
    }
    const limit = Math.min(Math.max(1, Math.floor(options.limit ?? DEFAULT_PAGE_LIMIT)), MAX_PAGE_LIMIT);

    // 这一页落在第 start 到第 end 条（含两端）。
    let start: number;
    let end: number;
    if (options.before != null) {
      end = this.positionOf(options.before) - 1;
      start = Math.max(1, end - limit + 1);
    } else if (options.from != null) {
      start = this.positionOf(options.from);
      end = Math.min(count, start + limit - 1);
    } else {
      end = count;
      start = Math.max(1, end - limit + 1);
    }
    if (count === 0 || start > end) return { entries: [], before: null, after: null };

    this.ensureCached(start);
    // 一页最多 1 MB，超了就停。往回翻的那一页要紧贴游标，所以从尾往前数；其余从头往后数。
    const backward = options.before != null || options.from == null;
    const picked: T[] = [];
    let bytes = 0;
    let pickedStart = start;
    let pickedEnd = end;
    if (backward) {
      for (let position = end; position >= start; position--) {
        const entry = this.entryAt(position);
        const size = Buffer.byteLength(JSON.stringify(entry), 'utf8');
        if (picked.length > 0 && bytes + size > PAGE_BYTES_LIMIT) break;
        picked.unshift(entry);
        bytes += size;
        pickedStart = position;
      }
    } else {
      for (let position = start; position <= end; position++) {
        const entry = this.entryAt(position);
        const size = Buffer.byteLength(JSON.stringify(entry), 'utf8');
        if (picked.length > 0 && bytes + size > PAGE_BYTES_LIMIT) break;
        picked.push(entry);
        bytes += size;
        pickedEnd = position;
      }
    }

    return {
      entries: picked,
      before: pickedStart === 1 ? null : this.cursorOf(pickedStart),
      after: pickedEnd >= count ? null : this.cursorOf(pickedEnd + 1),
    };
  }

  readFrom(position: number): T[] {
    const count = this.count();
    const start = Math.min(Math.max(1, Math.floor(position)), count + 1);
    this.ensureCached(start);
    return this.cache.slice(start - this.cacheStart);
  }

  readRange(startPosition: number, endPosition: number): T[] {
    const count = this.count();
    const start = Math.min(Math.max(1, Math.floor(startPosition)), count + 1);
    const end = Math.min(Math.max(1, Math.floor(endPosition)), count);
    if (start > end) return [];
    this.ensureCached(start);
    return this.cache.slice(start - this.cacheStart, end - this.cacheStart + 1);
  }

  readAll(): T[] {
    return this.readFrom(1);
  }

  cursorAt(position: number): ListCursor | null {
    const count = this.count();
    if (!Number.isInteger(position) || position < 1 || position > count) return null;
    this.ensureCached(position);
    return this.cursorOf(position);
  }

  locate(id: string): ListCursor | null {
    const count = this.count();
    // 新的更可能被找：从尾部往前找，找到为止；只有真的要更早的才去补内存。
    for (let position = count; position >= 1; position--) {
      this.ensureCached(position);
      if (this.idOf(this.entryAt(position)) === id) return this.cursorOf(position);
    }
    return null;
  }

  // --- 待转正 ---

  beginPending(entry: T): PendingEntry<T> {
    if (this.pendingEntry !== null) {
      throw new Error(`${this.name}: a pending entry already exists — commit or drop it before beginning another`);
    }
    this.pendingEntry = entry;
    const token = {};
    this.pendingToken = token;
    const isLive = (): boolean => this.pendingToken === token;
    const id = this.idOf(entry);

    return {
      id,
      patch: (mutate) => {
        if (!isLive() || this.pendingEntry === null) return null;
        mutate(this.pendingEntry);
        return this.pending();
      },
      commit: (final) => {
        if (!isLive() || this.pendingEntry === null) return null;
        const entryToCommit = final ?? this.pendingEntry;
        if (this.idOf(entryToCommit) !== id) {
          throw new Error(`${this.name}: commit must keep the pending entry's id`);
        }
        this.clearPending();
        return this.append(entryToCommit);
      },
      drop: () => {
        if (!isLive()) return false;
        this.clearPending();
        return true;
      },
    };
  }

  pending(): T | null {
    return this.pendingEntry === null ? null : structuredClone(this.pendingEntry);
  }

  // --- 内部 ---

  private clearPending(): void {
    this.pendingEntry = null;
    this.pendingToken = null;
  }

  /** 第 position 条。调用前保证它已经在内存里。 */
  private entryAt(position: number): T {
    return this.cache[position - this.cacheStart];
  }

  private cursorOf(position: number): ListCursor {
    return encodeCursor(position, this.idOf(this.entryAt(position)) ?? '');
  }

  /** 游标指向的那一条的位置；对不上就拒绝。 */
  private positionOf(cursor: ListCursor): number {
    const { position, id } = decodeCursor(cursor);
    if (position > this.lineStarts.length) {
      throw new ListCursorError(
        `Cursor points past the end of "${this.name}" (position ${position}, ${this.lineStarts.length} entries)`,
      );
    }
    this.ensureCached(position);
    if ((this.idOf(this.entryAt(position)) ?? '') !== id) {
      throw new ListCursorError(`Cursor does not match "${this.name}" at position ${position}`);
    }
    return position;
  }

  /** 第一次用到时读一遍文件：记下每条的位置，正文只留最近的一段。 */
  private ensureLoaded(): void {
    if (this.loaded) return;
    this.loaded = true;
    if (!existsSync(this.filePath)) return;

    const buffer = readFileSync(this.filePath);
    const indexed = indexLines<T>(buffer);
    for (const line of indexed) {
      this.lineStarts.push(line.start);
      this.lineEnds.push(line.end);
    }

    this.fileSize = buffer.length;
    // 最后一行没有换行（残行，或者没写完换行就崩溃了）：下次追加前先补一个。
    this.endsWithNewline = buffer.length === 0 || buffer[buffer.length - 1] === 0x0a;
    const keep = Math.min(indexed.length, this.cacheEntries);
    this.cacheStart = indexed.length - keep + 1;
    this.cache = indexed.slice(indexed.length - keep).map((line) => deepFreeze(line.entry));
  }

  /** 保证第 start 条起都在内存里；不在，就把缺的那一段按位置从文件里补进来。 */
  private ensureCached(start: number): void {
    if (start >= this.cacheStart) return;
    const fromPosition = Math.max(1, start);
    const toPosition = this.cacheStart - 1;
    const fromByte = this.lineStarts[fromPosition - 1];
    const toByte = this.lineEnds[toPosition - 1];
    const span = Buffer.alloc(toByte - fromByte);
    const fd = openSync(this.filePath, 'r');
    try {
      readSync(fd, span, 0, span.length, fromByte);
    } finally {
      closeSync(fd);
    }

    const older = indexLines<T>(span);
    if (older.length !== toPosition - fromPosition + 1) {
      throw new Error(
        `${this.name}: the backing file changed under the list (expected ${toPosition - fromPosition + 1} entries at `
        + `${fromPosition}-${toPosition}, read ${older.length})`,
      );
    }
    this.cache = older.map((line) => deepFreeze(line.entry)).concat(this.cache);
    this.cacheStart = fromPosition;
  }
}

/** 正式记录一进内存就冻结，只读。 */
function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return value;
  for (const nested of Object.values(value as Record<string, unknown>)) deepFreeze(nested);
  return Object.freeze(value);
}
