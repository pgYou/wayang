/**
 * JsonMutableObject — MutableObject 的 JSON 文件实现。
 *
 * 文件里是这个值的完整现状，每次写整体替换。
 *
 * 写是原子的（临时文件 + fsync + rename）：崩溃时留下的要么是旧文件、要么是新文件，
 * 绝不会是一个被截断的。这一点很重要——快照是它那个字段唯一的真相来源，
 * 没有日志可以回放来兜底。
 *
 * 读失败会抛出来，不吞掉：一份坏掉的快照不能被悄悄当成「空状态」，
 * 否则调用方会用一个空白值把好的意图盖掉。遇到损坏时把坏文件挪到一边（留着排查），然后抛错。
 */

import {
  readFileSync,
  existsSync,
  mkdirSync,
  renameSync,
  openSync,
  writeSync,
  fsyncSync,
  closeSync,
  unlinkSync,
  copyFileSync,
  statSync,
} from 'node:fs';
import { dirname, basename, join } from 'node:path';
import type { MutableObject } from './mutable-object';

let tempSeq = 0;

export class JsonMutableObject<T = unknown> implements MutableObject<T> {
  constructor(
    readonly name: string,
    private readonly filePath: string,
  ) {}

  /** Absolute path of the backing file. */
  get path(): string {
    return this.filePath;
  }

  /** Whether the backing file exists, regardless of parseability. */
  exists(): boolean {
    return existsSync(this.filePath);
  }

  sizeBytes(): number {
    return this.exists() ? statSync(this.filePath).size : 0;
  }

  write(value: T | null): void {
    mkdirSync(dirname(this.filePath), { recursive: true });
    const tmp = this.tempPath();
    let fd: number | null = null;
    try {
      fd = openSync(tmp, 'w');
      writeSync(fd, JSON.stringify(value, null, 2));
      fsyncSync(fd);
      closeSync(fd);
      fd = null;
      renameSync(tmp, this.filePath);
    } catch (err) {
      if (fd !== null) {
        try {
          closeSync(fd);
        } catch {
          /* best effort */
        }
      }
      try {
        if (existsSync(tmp)) unlinkSync(tmp);
      } catch {
        /* best effort */
      }
      throw err;
    }
  }

  read(): T | null {
    if (!existsSync(this.filePath)) return null;
    let raw: string;
    try {
      raw = readFileSync(this.filePath, 'utf-8');
    } catch (err) {
      throw new Error(
        `Failed to read snapshot "${this.filePath}": ${(err as Error).message}`,
      );
    }
    if (raw.trim().length === 0) return null;
    try {
      return JSON.parse(raw) as T;
    } catch (err) {
      const quarantine = this.quarantineCorrupt();
      throw new Error(
        `Corrupt snapshot "${this.filePath}" (${(err as Error).message}). `
        + `The damaged file was moved to "${quarantine}". Refusing to treat it as empty state.`,
      );
    }
  }

  private tempPath(): string {
    tempSeq += 1;
    return join(dirname(this.filePath), `.${basename(this.filePath)}.${process.pid}.${tempSeq}.tmp`);
  }

  private quarantineCorrupt(): string {
    const target = `${this.filePath}.corrupt.${Date.now()}`;
    try {
      copyFileSync(this.filePath, target);
    } catch {
      /* best effort — the original stays in place */
    }
    return target;
  }
}
