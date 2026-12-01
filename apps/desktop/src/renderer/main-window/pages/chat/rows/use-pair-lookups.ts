import { useRef } from 'react';
import type { DisplayItem } from '@/renderer/shared/lib/display';
import { buildPairLookups, type PairLookups } from './paired-events-model';
import { pairToolSections } from './paired-tool';

/**
 * buildPairLookups 会读到的、一条条目上的全部信息，压成一个字符串片段；相等 ⇒ 索引结果相等。
 * - 信号行：条目一经产生就不会再变，id + 子类型就足够（超时标记看子类型）；
 * - assistant 行：成对工具的调用参数（流式期间还在长）、状态、结果文本。
 */
function pairFragment(item: DisplayItem): string {
  if (item.role === 'signal') {
    return item.inquiryMeta || item.permissionMeta ? `s|${item.id}|${item.subtype}` : '';
  }
  if (item.role !== 'assistant') return '';
  return pairToolSections(item.sections ?? [])
    .map((tool) => `a|${tool.toolName}|${tool.callArgs}|${tool.status}|${tool.resultText}`)
    .join(';');
}

function signatureOf(items: readonly DisplayItem[]): string {
  return items.map(pairFragment).join('\n');
}

/**
 * 成对事件的索引（见 paired-events-model），引用稳定。
 *
 * 直接 useMemo 于三个条目数组的话，流式期间每来一个片段 streaming 都会变、索引就重建一次，
 * 而索引是每一行的 props——行的 memo 全部失效，整条时间线每个片段重渲染一遍，会话越长越卡。
 * 这里按「索引真正读到的东西」判断：已提交的会话在流式期间数组引用不变（上游 memo 住），
 * 签名只算一次；流式 / 未读那几条每次算，但也只有它们真的变了（比如流式行吐出一个
 * respond_* 调用）才重建索引。其余时候所有行拿到的都是同一个对象。
 */
export function usePairLookups(committed: readonly DisplayItem[], live: readonly DisplayItem[]): PairLookups {
  const cache = useRef<{ items: readonly DisplayItem[] | null; committedSig: string; liveSig: string; pairs: PairLookups } | null>(null);

  const committedSig = cache.current?.items === committed ? cache.current.committedSig : signatureOf(committed);
  const liveSig = signatureOf(live);
  const hit = cache.current;
  if (hit && hit.committedSig === committedSig && hit.liveSig === liveSig) {
    // 同一份内容换了数组（上游每次流式更新都会拼新数组）：对象不动，只记下新的数组引用，
    // 下次就能按引用直接命中、连签名都不用算。
    hit.items = committed;
    return hit.pairs;
  }
  const pairs = buildPairLookups([...committed, ...live]);
  cache.current = { items: committed, committedSig, liveSig, pairs };
  return pairs;
}
