import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { join } from 'node:path';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { JsonMutableObject } from '@/infra/persistence/json-mutable-object';

describe('JsonMutableObject', () => {
  let tempDir: string;
  let filePath: string;
  let object: JsonMutableObject<any>;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'wayang-test-'));
    filePath = join(tempDir, 'data.json');
    object = new JsonMutableObject('data', filePath);
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  const write = (value: unknown) => object.write(value as any);

  it('reports its name', () => {
    expect(object.name).toBe('data');
  });

  it('should return null when file does not exist', () => {
    expect(object.read()).toBeNull();
    expect(object.exists()).toBe(false);
    expect(object.sizeBytes()).toBe(0);
  });

  it('should write and read back data', () => {
    const data = { name: 'test', count: 42 };
    write(data);
    expect(object.read()).toEqual(data);
    expect(object.exists()).toBe(true);
    expect(object.sizeBytes()).toBe(`{\n  "name": "test",\n  "count": 42\n}`.length);
  });

  it('should overwrite previous data', () => {
    write({ version: 1 });
    write({ version: 2 });
    expect(object.read()).toEqual({ version: 2 });
  });

  it('should handle nested objects', () => {
    const data = { a: { b: { c: [1, 2, 3] } } };
    write(data);
    expect(object.read()).toEqual(data);
  });

  it('should create parent directories automatically', () => {
    const deepPath = join(tempDir, 'a', 'b', 'c', 'data.json');
    const deep = new JsonMutableObject('deep', deepPath);
    deep.write({ ok: true });
    expect(deep.read()).toEqual({ ok: true });
  });

  it('clears to null', () => {
    write({ name: 'test' });
    object.write(null);
    expect(object.read()).toBeNull();
  });

  // --- Atomic write ---

  it('should not leave temp files behind after a successful write', () => {
    write({ a: 1 });
    const leftovers = readdirSync(tempDir).filter(f => f.endsWith('.tmp'));
    expect(leftovers).toEqual([]);
  });

  it('should keep the previous content intact when serialization fails', () => {
    write({ ok: true });
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => write(cyclic)).toThrow();
    // The old snapshot must survive a failed write.
    expect(object.read()).toEqual({ ok: true });
  });

  it('should leave no temp file when the write fails', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => write(cyclic)).toThrow();
    expect(readdirSync(tempDir).filter(f => f.endsWith('.tmp'))).toEqual([]);
  });

  // --- Corruption handling ---

  it('should throw on corrupt snapshot instead of returning empty state', () => {
    writeFileSync(filePath, '{ not valid json');
    expect(() => object.read()).toThrow(/Corrupt snapshot/);
  });

  it('should quarantine the corrupt file so it can be inspected', () => {
    writeFileSync(filePath, '{ broken');
    expect(() => object.read()).toThrow();
    const corrupt = readdirSync(tempDir).filter(f => f.includes('.corrupt.'));
    expect(corrupt).toHaveLength(1);
    expect(readFileSync(join(tempDir, corrupt[0]), 'utf-8')).toBe('{ broken');
  });

  it('should treat an empty file as absent', () => {
    writeFileSync(filePath, '   ');
    expect(object.read()).toBeNull();
  });
});
