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
 */

export interface AppendOnlyList<T = unknown> {
  /** 这份列表叫什么（创建时按业务给的名字，日志和排错用）。 */
  readonly name: string;
  /** 正式记录一共多少条。 */
  count(): number;
  /** 落盘的东西在不在。 */
  exists(): boolean;
  /** 落盘的东西占多少字节。 */
  sizeBytes(): number;
  /** 追加一条正式记录。返回时这条已经落盘。 */
  append(entry: T): void;
  /** 追加多条，一次写完。 */
  appendAll(entries: readonly T[]): void;
  /** 全部正式记录，旧到新。 */
  readAll(): T[];
}
