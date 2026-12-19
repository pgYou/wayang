/**
 * MutableObject — 整体替换的持久化对象。
 *
 * 一个值对应一份落盘的数据：runtime-state、meta、tasks、信号快照这些。
 * 每次写都是把整个值换掉，原子写：崩溃时文件要么是旧的、要么是新的，不会写了一半。
 *
 * 只管数据，不发订阅事件（和 AppendOnlyList 一样，事件归 state）。
 * 名字、方法名不带存储技术：现在是 JSON 文件，以后可以换。
 */

export interface MutableObject<T = unknown> {
  /** 这个对象叫什么（创建时按业务给的名字，日志和排错用）。 */
  readonly name: string;
  /**
   * 读整个值。没有文件、或文件是空的，返回 null。
   * 文件坏了会抛错，不当成空值——否则下一次写会把好的意图盖成空白。
   */
  read(): T | null;
  /** 用这个值整个替换掉，原子写。传 null 等于清空。 */
  write(value: T | null): void;
  /** 落盘的东西在不在（只看文件在不在，不看能不能解析）。 */
  exists(): boolean;
  /** 落盘的东西占多少字节。 */
  sizeBytes(): number;
}
