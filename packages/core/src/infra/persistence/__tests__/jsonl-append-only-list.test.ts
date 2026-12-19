import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { join } from 'node:path';
import { mkdtempSync, rmSync, appendFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { JsonlAppendOnlyList } from '@/infra/persistence/jsonl-append-only-list';

describe('JsonlAppendOnlyList', () => {
  let tempDir: string;
  let filePath: string;
  let list: JsonlAppendOnlyList<any>;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'wayang-test-'));
    filePath = join(tempDir, 'data.jsonl');
    list = new JsonlAppendOnlyList('data', filePath);
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('should return empty array when file does not exist', () => {
    expect(list.readAll()).toEqual([]);
  });

  it('reports its name', () => {
    expect(list.name).toBe('data');
  });

  it('should append and read entries', () => {
    list.append({ id: 1, text: 'first' });
    list.append({ id: 2, text: 'second' });

    const entries = list.readAll() as any[];
    expect(entries).toHaveLength(2);
    expect(entries[0]).toEqual({ id: 1, text: 'first' });
    expect(entries[1]).toEqual({ id: 2, text: 'second' });
  });

  it('appends several entries in one write', () => {
    list.appendAll([{ id: 1 }, { id: 2 }]);
    list.appendAll([]);
    expect(list.readAll()).toEqual([{ id: 1 }, { id: 2 }]);
  });

  it('should handle mixed types', () => {
    list.append('plain string');
    list.append(42);
    list.append({ key: 'value' });

    const entries = list.readAll();
    expect(entries).toEqual(['plain string', 42, { key: 'value' }]);
  });

  it('reports whether the file exists and how big it is', () => {
    expect(list.exists()).toBe(false);
    expect(list.sizeBytes()).toBe(0);
    list.append({ id: 1 });
    expect(list.exists()).toBe(true);
    expect(list.sizeBytes()).toBe(`{"id":1}\n`.length);
  });

  // --- Torn-line tolerance ---

  it('should skip a torn trailing line instead of failing the whole read', () => {
    list.append({ id: 1 });
    appendFileSync(filePath, '{"id":2,"partial":tr');

    const entries = list.readAll() as any[];
    expect(entries).toEqual([{ id: 1 }]);
  });

  it('should skip corrupt lines in the middle of the file', () => {
    list.append({ id: 1 });
    appendFileSync(filePath, 'not json at all\n');
    list.append({ id: 3 });

    const entries = list.readAll() as any[];
    expect(entries.map(e => e.id)).toEqual([1, 3]);
  });

  it('should return empty array for an empty file', () => {
    writeFileSync(filePath, '');
    expect(list.readAll()).toEqual([]);
  });
});
