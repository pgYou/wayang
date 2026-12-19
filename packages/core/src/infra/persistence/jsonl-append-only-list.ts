/**
 * JsonlAppendOnlyList — AppendOnlyList 的 JSONL 文件实现。
 *
 * 一行一条记录，只在文件末尾追加，写进去的记录不再变。
 * 读的时候坏行（典型情况：崩溃时写了一半）跳过，不让一行坏数据把整份历史弄坏。
 */

import { readFileSync, writeFileSync, appendFileSync, existsSync, mkdirSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import type { AppendOnlyList } from './append-only-list';

/**
 * 把一个 JSONL 文件整读成记录：坏行跳过。列表实现在内部用它；
 * SignalState 读旧格式的 `state-events.jsonl`（一次性迁移）也用它，不必为一个不再写的文件建列表。
 */
export function readJsonlLines<T>(filePath: string): T[] {
  if (!existsSync(filePath)) return [];
  const text = readFileSync(filePath, 'utf-8');
  if (text.length === 0) return [];

  const entries: T[] = [];
  for (const line of text.split('\n')) {
    if (line.length === 0) continue;
    try {
      entries.push(JSON.parse(line) as T);
    } catch {
      // Torn or corrupt line (typical case: crash mid-append). Skip it —
      // one bad line must not make the whole history unreadable.
      continue;
    }
  }
  return entries;
}

export class JsonlAppendOnlyList<T = unknown> implements AppendOnlyList<T> {
  constructor(
    readonly name: string,
    private readonly filePath: string,
  ) {}

  count(): number {
    return this.readAll().length;
  }

  exists(): boolean {
    return existsSync(this.filePath);
  }

  sizeBytes(): number {
    return this.exists() ? statSync(this.filePath).size : 0;
  }

  append(entry: T): void {
    this.appendAll([entry]);
  }

  appendAll(entries: readonly T[]): void {
    if (entries.length === 0) return;
    mkdirSync(dirname(this.filePath), { recursive: true });
    appendFileSync(this.filePath, entries.map((entry) => `${JSON.stringify(entry)}\n`).join(''));
  }

  readAll(): T[] {
    return readJsonlLines<T>(this.filePath);
  }
}
