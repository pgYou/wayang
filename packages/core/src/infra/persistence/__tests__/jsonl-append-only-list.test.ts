import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { join } from 'node:path';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';

// The write-failure cases need appendFileSync to fail on demand; a plain
// spyOn cannot redefine a builtin's exports, so the module is wrapped once.
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return { ...actual, appendFileSync: vi.fn(actual.appendFileSync) };
});
import { JsonlAppendOnlyList, DEFAULT_CACHE_ENTRIES } from '@/infra/persistence/jsonl-append-only-list';
import { ListCursorError, MAX_PAGE_LIMIT, PAGE_BYTES_LIMIT, decodeCursor } from '@/infra/persistence/append-only-list';

const idOf = (entry: { id?: number; uuid?: string }): string | undefined => String(entry.id ?? entry.uuid);

/** `n` records `{ id: 1..n }`. */
const records = (n: number, pad = 0): Array<{ id: number; pad?: string }> =>
  Array.from({ length: n }, (_, index) => ({ id: index + 1, ...(pad > 0 && { pad: 'x'.repeat(pad) }) }));

const ids = (entries: Array<{ id?: number }>): number[] => entries.map((entry) => entry.id as number);

describe('JsonlAppendOnlyList', () => {
  let tempDir: string;
  let filePath: string;
  let list: JsonlAppendOnlyList<any>;

  beforeEach(() => {
    tempDir = mkdtemp();
    filePath = join(tempDir, 'data.jsonl');
    list = new JsonlAppendOnlyList('data', filePath, { idOf });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    rmTemp(tempDir);
  });

  // --- meta + plain read / write ---

  it('returns nothing for a file that does not exist', () => {
    expect(list.readAll()).toEqual([]);
    expect(list.count()).toBe(0);
    expect(list.exists()).toBe(false);
    expect(list.sizeBytes()).toBe(0);
    expect(list.first()).toBeNull();
    expect(list.last()).toBeNull();
  });

  it('reports its name', () => {
    expect(list.name).toBe('data');
  });

  it('appends, then count grows by one and readAll reads it back', () => {
    list.append({ id: 1, text: 'first' });
    list.append({ id: 2, text: 'second' });

    expect(list.count()).toBe(2);
    expect(list.readAll()).toEqual([{ id: 1, text: 'first' }, { id: 2, text: 'second' }]);
    expect(list.first()).toEqual({ id: 1, text: 'first' });
    expect(list.last()).toEqual({ id: 2, text: 'second' });
    expect(list.exists()).toBe(true);
    expect(list.sizeBytes()).toBe(`{"id":1,"text":"first"}\n{"id":2,"text":"second"}\n`.length);
  });

  it('appends several entries in one write', () => {
    list.appendAll([{ id: 1 }, { id: 2 }]);
    list.appendAll([]);
    expect(readFile()).toBe('{"id":1}\n{"id":2}\n');
    expect(ids(list.readAll())).toEqual([1, 2]);
  });

  it('handles mixed types', () => {
    list.append('plain string');
    list.append(42);
    list.append({ key: 'value' });

    expect(list.readAll()).toEqual(['plain string', 42, { key: 'value' }]);
  });

  it('reads an old file as it is — nothing is rewritten on first use', () => {
    writeFile('{"uuid":"u1","type":"user"}\n{"uuid":"u2","type":"assistant","message":{"content":"中文"}}\n');
    const before = readFile();

    expect(list.readAll()).toEqual([
      { uuid: 'u1', type: 'user' },
      { uuid: 'u2', type: 'assistant', message: { content: '中文' } },
    ]);
    expect(readFile()).toBe(before);
    expect(list.locate('u2')).not.toBeNull();
  });

  // --- reading by position ---

  it('readRange covers both ends and clamps out-of-range positions', () => {
    list.appendAll(records(5));

    expect(ids(list.readRange(2, 4))).toEqual([2, 3, 4]);
    expect(ids(list.readRange(1, 1))).toEqual([1]);
    expect(ids(list.readRange(-3, 2))).toEqual([1, 2]);
    expect(ids(list.readRange(4, 99))).toEqual([4, 5]);
    expect(ids(list.readRange(4, 2))).toEqual([]);
  });

  it('readFrom gives everything from one position to the last entry', () => {
    list.appendAll(records(5));

    expect(ids(list.readFrom(3))).toEqual([3, 4, 5]);
    expect(ids(list.readFrom(1))).toEqual([1, 2, 3, 4, 5]);
    expect(ids(list.readFrom(99))).toEqual([]);
  });

  // --- torn / corrupt lines ---

  it('skips a torn trailing line instead of failing the whole read', () => {
    writeFile('{"id":1}\n{"id":2,"partial":tr');

    expect(list.readAll()).toEqual([{ id: 1 }]);
    expect(list.count()).toBe(1);
  });

  it('skips corrupt lines in the middle of the file', () => {
    writeFile('{"id":1}\nnot json at all\n{"id":3}\n');

    expect(ids(list.readAll())).toEqual([1, 3]);
  });

  it('treats an empty file as empty', () => {
    writeFile('');
    expect(list.readAll()).toEqual([]);
  });

  it('adds the missing newline before appending after a torn tail', () => {
    // A crash left half a line behind: the next record must start on a fresh line.
    writeFile('{"id":1}\n{"id":2,"par');

    list.append({ id: 3 });

    expect(readFile()).toBe('{"id":1}\n{"id":2,"par\n{"id":3}\n');
    expect(ids(list.readAll())).toEqual([1, 3]);
  });

  it('adds the missing newline before appending after an unterminated complete line', () => {
    writeFile('{"id":1}');

    list.appendAll([{ id: 2 }, { id: 3 }]);

    expect(readFile()).toBe('{"id":1}\n{"id":2}\n{"id":3}\n');
    expect(ids(list.readAll())).toEqual([1, 2, 3]);
  });

  it('appends on an empty (zero-byte) file without adding a newline first', () => {
    writeFile('');
    list.append({ id: 1 });
    expect(readFile()).toBe('{"id":1}\n');
  });

  it('is on disk by the time append returns', () => {
    list.append({ id: 1 });
    expect(readFile()).toBe('{"id":1}\n');
    // A second list over the same file sees it.
    expect(new JsonlAppendOnlyList('other', filePath, { idOf }).readAll()).toEqual([{ id: 1 }]);
  });

  // --- committed entries are frozen ---

  it('freezes the stored copy — also nested — so nobody can change history', () => {
    list.append({ id: 1, message: { content: 'a' }, toolCalls: [{ toolName: 'bash' }] });
    const stored = list.readAll()[0] as any;

    expect(() => { stored.id = 9; }).toThrow(TypeError);
    expect(() => { stored.message.content = 'b'; }).toThrow(TypeError);
    expect(() => { stored.toolCalls[0].toolName = 'rm'; }).toThrow(TypeError);
    expect(list.readAll()).toEqual([{ id: 1, message: { content: 'a' }, toolCalls: [{ toolName: 'bash' }] }]);
  });

  it('keeps its own copy — what the caller does with its object afterwards does not touch the record', () => {
    const entry = { id: 1, message: { content: 'a' } };
    const stored = list.append(entry);

    expect(stored).not.toBe(entry);
    (entry.message as any).content = 'changed later';
    expect(list.readAll()).toEqual([{ id: 1, message: { content: 'a' } }]);
    expect(readFile()).toBe('{"id":1,"message":{"content":"a"}}\n');
  });

  it('hands back the stored copies of a batch, in order', () => {
    const stored = list.appendAll([{ id: 1 }, { id: 2 }]);
    expect(ids(stored)).toEqual([1, 2]);
    expect(Object.isFrozen(stored[0])).toBe(true);
    expect(list.appendAll([])).toEqual([]);
  });

  it('freezes entries loaded from the file too', () => {
    writeFile('{"id":1,"nested":{"a":1}}\n');
    const loaded = list.readAll()[0] as any;
    expect(() => { loaded.nested.a = 2; }).toThrow(TypeError);
  });

  // --- write failure ---

  it('does not add the entry to memory when the write fails', () => {
    list.append({ id: 1 });
    vi.mocked(fs.appendFileSync).mockImplementationOnce(() => {
      throw new Error('disk full');
    });

    expect(() => list.append({ id: 2 })).toThrow('disk full');

    expect(list.count()).toBe(1);
    expect(ids(list.readAll())).toEqual([1]);
    expect(readFile()).toBe('{"id":1}\n');
  });

  it('does not add any of a batch to memory when the write fails', () => {
    list.append({ id: 1 });
    vi.mocked(fs.appendFileSync).mockImplementationOnce(() => {
      throw new Error('disk full');
    });

    expect(() => list.appendAll([{ id: 2 }, { id: 3 }])).toThrow('disk full');
    expect(ids(list.readAll())).toEqual([1]);
  });

  // --- in-memory cache ---

  describe('in-memory cache', () => {
    it('keeps only the newest entries in memory after the first read', () => {
      writeFile(records(10).map((e) => JSON.stringify(e)).join('\n') + '\n');
      const small = new JsonlAppendOnlyList<any>('small', filePath, { idOf, cacheEntries: 3 });

      expect(small.cachedRange()).toEqual({ start: 8, end: 10 });
      expect(small.count()).toBe(10);
    });

    it('keeps everything a list appended itself — the in-memory range only grows', () => {
      const small = new JsonlAppendOnlyList<any>('small', filePath, { idOf, cacheEntries: 3 });
      small.appendAll(records(10));
      expect(small.cachedRange()).toEqual({ start: 1, end: 10 });
    });

    it('loads the whole file on first use and keeps the newest 500 by default', () => {
      writeFile(records(600).map((e) => JSON.stringify(e)).join('\n') + '\n');
      expect(list.cachedRange()).toEqual({ start: 101, end: 600 });
      expect(DEFAULT_CACHE_ENTRIES).toBe(500);
    });

    it('keeps everything when the file is smaller than the cache', () => {
      list.appendAll(records(5));
      expect(list.cachedRange()).toEqual({ start: 1, end: 5 });
    });

    it('reads the cached range without touching the file', () => {
      writeFile(records(10).map((e) => JSON.stringify(e)).join('\n') + '\n');
      const small = new JsonlAppendOnlyList<any>('small', filePath, { idOf, cacheEntries: 3 });
      expect(small.cachedRange()).toEqual({ start: 8, end: 10 }); // loaded
      fs.rmSync(filePath);

      expect(ids(small.readRange(8, 10))).toEqual([8, 9, 10]);
      expect(small.last()).toEqual({ id: 10 });
      expect(ids(small.readPage({ limit: 2 }).entries)).toEqual([9, 10]);
    });

    it('loads an earlier range from the file by position, and the cache only grows', () => {
      writeFile(records(10).map((e) => JSON.stringify(e)).join('\n') + '\n');
      const small = new JsonlAppendOnlyList<any>('small', filePath, { idOf, cacheEntries: 3 });

      expect(ids(small.readRange(4, 6))).toEqual([4, 5, 6]);
      // 4-7 were missing and are now in memory: the range is 4-10.
      expect(small.cachedRange()).toEqual({ start: 4, end: 10 });
      expect(ids(small.readRange(4, 10))).toEqual([4, 5, 6, 7, 8, 9, 10]);

      // Reading 2-3 grows it further; what was loaded stays.
      expect(ids(small.readFrom(2))).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10]);
      expect(small.cachedRange()).toEqual({ start: 2, end: 10 });
    });

    it('answers first and last even when they are not in memory', () => {
      writeFile(records(10).map((e) => JSON.stringify(e)).join('\n') + '\n');
      const small = new JsonlAppendOnlyList<any>('small', filePath, { idOf, cacheEntries: 2 });

      expect(small.last()).toEqual({ id: 10 });
      expect(small.first()).toEqual({ id: 1 });
      expect(small.cachedRange()).toEqual({ start: 1, end: 10 });
    });

    it('returns what was stored, byte for byte, when older entries come back from the file', () => {
      const original = records(40, 300);
      writeFile(original.map((e) => JSON.stringify(e)).join('\n') + '\n');
      const small = new JsonlAppendOnlyList<any>('small', filePath, { idOf, cacheEntries: 2 });

      const reread = small.readAll();
      expect(reread).toEqual(original);
      expect(reread.map((e) => JSON.stringify(e)).join('\n')).toBe(readFile().trimEnd());
    });

    it('appends after an older range was loaded keep positions and content consistent', () => {
      const small = new JsonlAppendOnlyList<any>('small', filePath, { idOf, cacheEntries: 2 });
      small.appendAll(records(10));
      small.readFrom(5);
      small.appendAll(records(3).map((e) => ({ id: e.id + 10 })));

      expect(ids(small.readAll())).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]);
      expect(small.count()).toBe(13);
    });

    it('loads the cache of a file that has corrupt lines without shifting positions', () => {
      writeFile(['{"id":1}', 'garbage', '{"id":2}', '{"id":3}'].join('\n') + '\n');
      const small = new JsonlAppendOnlyList<any>('small', filePath, { idOf, cacheEntries: 1 });

      expect(small.count()).toBe(3);
      expect(ids(small.readAll())).toEqual([1, 2, 3]);
    });
  });

  // --- pages and cursors ---

  describe('pages and cursors', () => {
    beforeEach(() => {
      list.appendAll(records(450));
    });

    it('returns the tail page by default — 200 entries, newest last', () => {
      const page = list.readPage();
      expect(page.entries).toHaveLength(200);
      expect(ids(page.entries)).toEqual(Array.from({ length: 200 }, (_, i) => i + 251));
    });

    it('pages backwards with `before` until it reaches the head', () => {
      const first = list.readPage({ limit: 100 });
      expect(ids(first.entries)).toEqual(Array.from({ length: 100 }, (_, i) => i + 351));
      expect(first.after).toBeNull(); // already at the tail
      expect(decodeCursor(first.before!)).toEqual({ position: 351, id: '351' });

      const second = list.readPage({ before: first.before, limit: 100 });
      expect(ids(second.entries)).toEqual(Array.from({ length: 100 }, (_, i) => i + 251));
      expect(decodeCursor(second.before!)).toEqual({ position: 251, id: '251' });

      const third = list.readPage({ before: second.before, limit: 100 });
      expect(ids(third.entries)).toEqual(Array.from({ length: 100 }, (_, i) => i + 151));

      const head = list.readPage({ before: third.before, limit: 1000 });
      expect(ids(head.entries)).toEqual(Array.from({ length: 150 }, (_, i) => i + 1));
      expect(head.before).toBeNull(); // 顶到第 1 条
      expect(decodeCursor(head.after!)).toEqual({ position: 151, id: '151' });
    });

    it('returns an empty page with null cursors when nothing is before the cursor', () => {
      const head = list.readPage({ before: list.locate('1')!, limit: 10 });
      expect(head).toEqual({ entries: [], before: null, after: null });
    });

    it('pages forwards with `from` until it reaches the tail', () => {
      const first = list.readPage({ from: list.locate('1')!, limit: 100 });
      expect(ids(first.entries)).toEqual(Array.from({ length: 100 }, (_, i) => i + 1));
      expect(first.before).toBeNull(); // starts at entry 1
      expect(decodeCursor(first.after!)).toEqual({ position: 101, id: '101' });

      const second = list.readPage({ from: first.after, limit: 100 });
      expect(ids(second.entries)).toEqual(Array.from({ length: 100 }, (_, i) => i + 101));

      const tail = list.readPage({ from: second.after, limit: 1000 });
      expect(ids(tail.entries)).toEqual(Array.from({ length: 250 }, (_, i) => i + 201));
      expect(tail.after).toBeNull(); // 到底
    });

    it('refuses `before` and `from` together', () => {
      const cursor = list.locate('10')!;
      expect(() => list.readPage({ before: cursor, from: cursor })).toThrow(ListCursorError);
    });

    it('refuses a cursor whose id is not the entry at that position', () => {
      // A cursor minted by another list (same position, different entry).
      const foreign = new JsonlAppendOnlyList<any>('foreign', join(tempDir, 'other.jsonl'), { idOf });
      foreign.appendAll([{ uuid: 'other-1' }]);
      const cursor = foreign.locate('other-1')!;

      expect(() => list.readPage({ from: cursor })).toThrow(/does not match/);
    });

    it('refuses a cursor that points past the end', () => {
      const small = new JsonlAppendOnlyList<any>('small', join(tempDir, 'small.jsonl'), { idOf });
      small.append({ id: 1 });
      const cursor = list.locate('450')!;

      expect(() => small.readPage({ before: cursor })).toThrow(/past the end/);
    });

    it('refuses a malformed cursor', () => {
      expect(() => list.readPage({ before: 'not-a-cursor' })).toThrow(ListCursorError);
      expect(() => list.readPage({ from: Buffer.from('{"a":1}').toString('base64url') })).toThrow(ListCursorError);
    });

    it('locates an entry by id, and answers null for an unknown id', () => {
      expect(decodeCursor(list.locate('7')!)).toEqual({ position: 7, id: '7' });
      expect(list.locate('nope')).toBeNull();
    });

    it('locates entries that are not in memory', () => {
      const small = new JsonlAppendOnlyList<any>('small', filePath, { idOf, cacheEntries: 5 });
      expect(decodeCursor(small.locate('3')!)).toEqual({ position: 3, id: '3' });
      // It walked back only as far as it had to.
      expect(small.cachedRange()).toEqual({ start: 3, end: 450 });
    });

    it('clamps the limit to [1, 1000]', () => {
      expect(list.readPage({ limit: 5000 }).entries).toHaveLength(450); // fewer entries than the cap
      expect(ids(list.readPage({ limit: 0 }).entries)).toEqual([450]);

      list.appendAll(records(1200).map((e) => ({ id: e.id + 450 })));
      expect(list.readPage({ limit: 5000 }).entries).toHaveLength(MAX_PAGE_LIMIT);
      expect(ids(list.readPage({ limit: 5000 }).entries).slice(0, 1)).toEqual([651]);
    });
  });

  describe('byte cap', () => {
    it('stops a page at 1 MB, but always returns at least one whole entry', () => {
      // ~400 KB each: two fit (800 KB), the third would cross 1 MB.
      list.appendAll(records(4, 400_000));

      const page = list.readPage();
      expect(ids(page.entries)).toEqual([3, 4]);
      expect(decodeCursor(page.before!)).toEqual({ position: 3, id: '3' });
      expect(page.after).toBeNull();

      const rest = list.readPage({ before: page.before });
      expect(ids(rest.entries)).toEqual([1, 2]);
      expect(rest.before).toBeNull();
    });

    it('returns a single entry whole even when it alone exceeds the cap', () => {
      list.appendAll(records(2, PAGE_BYTES_LIMIT));

      const page = list.readPage();
      expect(ids(page.entries)).toEqual([2]);
      expect((page.entries[0] as any).pad).toHaveLength(PAGE_BYTES_LIMIT);
      expect(decodeCursor(page.before!)).toEqual({ position: 2, id: '2' });

      const rest = list.readPage({ before: page.before });
      expect(ids(rest.entries)).toEqual([1]);
      expect(rest.before).toBeNull();
    });

    it('keeps a backward page adjacent to the cursor when the cap cuts it', () => {
      // Entry 1 is bigger than the cap; the page before entry 4 must be the entries nearest the cursor.
      list.appendAll([{ id: 1, pad: 'x'.repeat(PAGE_BYTES_LIMIT + 10) }, { id: 2 }, { id: 3 }, { id: 4 }]);

      const page = list.readPage({ before: list.locate('4')!, limit: 10 });
      expect(ids(page.entries)).toEqual([2, 3]);
      expect(decodeCursor(page.before!)).toEqual({ position: 2, id: '2' });

      const rest = list.readPage({ before: page.before, limit: 10 });
      expect(ids(rest.entries)).toEqual([1]);
      expect(rest.before).toBeNull();
    });
  });

  // --- the pending entry ---

  describe('pending entry', () => {
    it('holds the pending entry in memory only — no read sees it and the file does not change', () => {
      list.append({ id: 1 });
      const before = readFile();

      list.beginPending({ id: 2, text: '' });

      expect(list.pending()).toEqual({ id: 2, text: '' });
      expect(list.count()).toBe(1);
      expect(ids(list.readAll())).toEqual([1]);
      expect(ids(list.readPage().entries)).toEqual([1]);
      expect(list.last()).toEqual({ id: 1 });
      expect(list.locate('2')).toBeNull();
      expect(readFile()).toBe(before);
    });

    it('patches in place and hands out snapshots', () => {
      const handle = list.beginPending({ id: 1, message: { content: '' } });

      const first = handle.patch((draft: any) => { draft.message.content += 'a'; })!;
      const second = handle.patch((draft: any) => { draft.message.content += 'b'; })!;

      expect(first).toEqual({ id: 1, message: { content: 'a' } });
      expect(second).toEqual({ id: 1, message: { content: 'ab' } });
      // A snapshot is a copy: changing it does not change the pending entry.
      (second.message as any).content = 'changed';
      expect(list.pending()).toEqual({ id: 1, message: { content: 'ab' } });
    });

    it('commits: one file append, position at the tail, same id, pending cleared', () => {
      list.append({ id: 1 });
      const handle = list.beginPending({ id: 2, message: { content: 'a' } });
      handle.patch((draft: any) => { draft.message.content += 'b'; });

      const committed = handle.commit();

      expect(committed).toEqual({ id: 2, message: { content: 'ab' } });
      expect(list.pending()).toBeNull();
      expect(list.count()).toBe(2);
      expect(readFile()).toBe('{"id":1}\n{"id":2,"message":{"content":"ab"}}\n');
      expect(ids(list.readAll())).toEqual([1, 2]);
      expect(decodeCursor(list.locate('2')!)).toEqual({ position: 2, id: '2' });
    });

    it('commits with a final value that keeps the id', () => {
      const handle = list.beginPending({ id: 1, message: { content: 'par' } });

      const committed = handle.commit({ id: 1, message: { content: 'partial' } });

      expect(committed).toEqual({ id: 1, message: { content: 'partial' } });
      expect(list.readAll()).toEqual([{ id: 1, message: { content: 'partial' } }]);
    });

    it('refuses to commit a final value with another id', () => {
      const handle = list.beginPending({ id: 1 });
      expect(() => handle.commit({ id: 2 })).toThrow(/keep the pending entry's id/);
      // Nothing was written, and the entry is still pending.
      expect(list.count()).toBe(0);
      expect(list.pending()).toEqual({ id: 1 });
    });

    it('hands back the stored copy when it commits', () => {
      const handle = list.beginPending({ id: 1, message: { content: 'a' } });
      const committed = handle.commit() as any;
      expect(committed).toEqual({ id: 1, message: { content: 'a' } });
      expect(() => { committed.message.content = 'b'; }).toThrow(TypeError);
      expect(list.readAll()[0]).toBe(committed);
    });

    it('drops: nothing reaches the file, pending is cleared', () => {
      const handle = list.beginPending({ id: 1 });

      expect(handle.drop()).toBe(true);

      expect(list.pending()).toBeNull();
      expect(list.count()).toBe(0);
      expect(list.exists()).toBe(false);
    });

    it('refuses to begin a second pending entry while one is open', () => {
      list.beginPending({ id: 1 });
      expect(() => list.beginPending({ id: 2 })).toThrow(/pending entry already exists/);
      expect(list.pending()).toEqual({ id: 1 });
    });

    it('invalidates the handle once the entry is over — late patch / commit are rejected', () => {
      const handle = list.beginPending({ id: 1 });
      handle.commit();

      expect(handle.patch(() => { throw new Error('must not run'); })).toBeNull();
      expect(handle.commit({ id: 1 })).toBeNull();
      expect(handle.drop()).toBe(false);
      expect(list.count()).toBe(1);
      expect(list.pending()).toBeNull();
    });

    it('invalidates the handle after a drop too', () => {
      const handle = list.beginPending({ id: 1 });
      handle.drop();

      expect(handle.patch(() => undefined)).toBeNull();
      expect(handle.commit()).toBeNull();
      expect(list.count()).toBe(0);
    });

    it('lets the next entry begin after the previous one is over', () => {
      list.beginPending({ id: 1 }).commit();
      const second = list.beginPending({ id: 2 });

      expect(second.id).toBe('2');
      expect(second.commit()).toEqual({ id: 2 });
      expect(ids(list.readAll())).toEqual([1, 2]);
    });
  });

  // --- helpers ---

  function mkdtemp(): string {
    return fs.mkdtempSync(join(tmpdir(), 'wayang-test-'));
  }

  function rmTemp(dir: string): void {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  function readFile(): string {
    return fs.readFileSync(filePath, 'utf-8');
  }

  function writeFile(content: string): void {
    fs.writeFileSync(filePath, content);
  }
});
