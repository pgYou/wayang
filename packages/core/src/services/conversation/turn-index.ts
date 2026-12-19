/**
 * TurnIndex — 一份对话的轮次划分，只有位置和 turnId（issue #124）。
 *
 * 轮次怎么划分是对话的事，列表不知道。这里按列表建一份轻量的索引：
 * 打开时读一遍得到，之后列表长了再接着读——同一份列表只建一份。
 * 记录的正文不在这里：要哪一轮的正文，按位置回列表取。
 */

import type { ConversationEntry } from '@wayang-ai/protocol';
import type { AppendOnlyList } from '../../infra/persistence/append-only-list';
import { resolveEntryTurnId, type TurnResolutionState } from './conversation-index';

/** 一轮里连续的一段记录：第 start 到第 end 条（含两端，位置从 1 起）。 */
export interface TurnSpan {
  turnId: string;
  start: number;
  end: number;
}

/** 一轮在列表里的位置：它连续的几段，和合起来的起止。 */
export interface TurnLocation {
  turnId: string;
  /** 这一轮的第一条。 */
  start: number;
  /** 这一轮的最后一条。 */
  end: number;
  /** 连续的几段，旧到新（通常只有一段）。 */
  spans: TurnSpan[];
}

export class TurnIndex {
  private readonly resolution: TurnResolutionState = { legacySeq: 0 };
  /** 已经读到列表的第几条。 */
  private synced = 0;
  /** turnId → 它的几段。同一轮一般只有一段；旧数据里也可能被别的轮隔开。 */
  private readonly spansById = new Map<string, TurnSpan[]>();
  private spanList: TurnSpan[] = [];

  private constructor(private readonly list: AppendOnlyList<ConversationEntry>) {}

  /** 这份列表的轮次索引。同一个列表永远是同一个。 */
  static of(list: AppendOnlyList<ConversationEntry>): TurnIndex {
    let index = indexes.get(list);
    if (index === undefined) {
      index = new TurnIndex(list);
      indexes.set(list, index);
    }
    return index;
  }

  /** 所有连续的段，旧到新。先补上列表里新追加的记录。 */
  spans(): readonly TurnSpan[] {
    this.sync();
    return this.spanList;
  }

  /** 按 turnId 找一轮；没有就 undefined。 */
  locate(turnId: string): TurnLocation | undefined {
    this.sync();
    const spans = this.spansById.get(turnId);
    if (spans === undefined || spans.length === 0) return undefined;
    return { turnId, start: spans[0].start, end: spans.at(-1)!.end, spans: [...spans] };
  }

  /** 有哪些轮次（去重），按第一次出现排。 */
  turnIds(): readonly string[] {
    this.sync();
    return [...this.spansById.keys()];
  }

  /** 第 position 条属于哪一轮。 */
  spanAt(position: number): TurnSpan | undefined {
    this.sync();
    // 轮次按位置连续排布：二分找 start ≤ position 的最后一段。
    let low = 0;
    let high = this.spanList.length - 1;
    let found: TurnSpan | undefined;
    while (low <= high) {
      const mid = (low + high) >> 1;
      const span = this.spanList[mid];
      if (span.start <= position) {
        found = span;
        low = mid + 1;
      } else {
        high = mid - 1;
      }
    }
    return found !== undefined && position <= found.end ? found : undefined;
  }

  /** 把列表里还没读过的记录接着读进来。 */
  private sync(): void {
    const fresh = this.list.readFrom(this.synced + 1);
    if (fresh.length === 0) return;
    fresh.forEach((entry, index) => {
      const position = this.synced + index + 1;
      const turnId = resolveEntryTurnId(entry, this.resolution);
      const last = this.spanList.at(-1);
      // 轮次是连续的：同一轮接着上一段往后延，换了轮才开新的一段。
      if (last !== undefined && last.turnId === turnId) {
        last.end = position;
        return;
      }
      const span: TurnSpan = { turnId, start: position, end: position };
      this.spanList.push(span);
      const known = this.spansById.get(turnId);
      if (known === undefined) this.spansById.set(turnId, [span]);
      else known.push(span);
    });
    this.synced += fresh.length;
  }
}

const indexes = new WeakMap<AppendOnlyList<ConversationEntry>, TurnIndex>();

/** 某一轮在列表里的位置；没有这一轮就 undefined。 */
export function locateTurn(list: AppendOnlyList<ConversationEntry>, turnId: string): TurnLocation | undefined {
  return TurnIndex.of(list).locate(turnId);
}

/** 某一轮的全部记录，旧到新；没有这一轮就是空数组。 */
export function readTurn(list: AppendOnlyList<ConversationEntry>, turnId: string): ConversationEntry[] {
  const located = locateTurn(list, turnId);
  if (located === undefined) return [];
  return located.spans.flatMap((span) => list.readRange(span.start, span.end));
}
