import { useState } from 'react';
import { EEntryType, ESystemSubtype, type ConversationEntry } from '@wayang-ai/protocol/types/conversation';
import { useCompacting, useCompactionQueued } from '@/renderer/shared/lib/store';

/**
 * 压缩生命周期行此刻的样子（docs/develop/desktop-v1.1.1/compaction-queue-mid-turn.md §8）。
 * 它是 ephemeral 层的一行：只由切片派生，不进 conversation。
 */
export type CompactionLifecycle =
  | { phase: 'queued' }
  | /** `startedAt`：压缩开始的那一刻（本地记的，server 不报开始时间），走表从它起算。 */
    { phase: 'compacting'; startedAt: number };

interface Track {
  compacting: boolean;
  queued: boolean;
  /** 本次压缩开始时列表的最后一行：之后尾部多出的标记行就是「落位」。 */
  baseTailUuid: string | undefined;
  startedAt: number;
  /** 排队中的那次压缩已经跑过：排队标记随后才清（settleQueuedCompaction），中间不再回「等待压缩」。 */
  ran: boolean;
}

function isCompactMarker(entry: ConversationEntry | undefined): boolean {
  return entry?.type === EEntryType.System && entry.subtype === ESystemSubtype.Compact;
}

/**
 * 切片 → 生命周期行（同 use-live-group-id 的派生方式，再加一点「上一拍」的记忆）：
 *
 * | compactionQueued | compacting | 标记行 | 行 |
 * |---|---|---|---|
 * | true | false | — | 等待压缩 · 本轮结束后执行 |
 * | * | true | 未落位 | 压缩中… + 走表 |
 * | * | true | 已落位 | 无——标记行接管 |
 * | true→false | false | 已落位 | 无（排队标记在压缩结束后才清，见 Track.ran） |
 * | false | false | — | 无 |
 *
 * 标记落位的时序：core 在 compactContext 里 appendEntries(标记)，之后才在 finally 里置
 * compacting=false（agent-base.ts runCompaction），两条 STATE_EVENT 按这个顺序到达 store；
 * 所以「标记已在、compacting 仍为 true」那一拍就要让行退场，否则会和标记行同帧并存。
 * 反过来（compacting 先翻 false、标记后到）行也先退场，不会并存——只是中间空一拍。
 *
 * 切会话 / 重启：切片归零（resetSlices → undefined → false），行自然消失。
 */
export function useCompactionLifecycle(entries: ConversationEntry[]): CompactionLifecycle | null {
  const compacting = useCompacting();
  const queued = useCompactionQueued();
  const tail = entries[entries.length - 1];
  const tailUuid = tail?.uuid;

  // 「上一拍」的记忆：压缩开始时记基线与起点；压缩结束而排队标记还在，记 ran。
  // 渲染期按 React 的「派生 state」写法同步校正，当次提交就用新值。
  const [track, setTrack] = useState<Track>({ compacting: false, queued: false, baseTailUuid: undefined, startedAt: 0, ran: false });
  if (track.compacting !== compacting || track.queued !== queued) {
    const next: Track = { ...track, compacting, queued };
    if (compacting && !track.compacting) {
      next.baseTailUuid = tailUuid;
      next.startedAt = Date.now();
      next.ran = false;
    }
    if (!compacting && track.compacting && queued) next.ran = true;
    setTrack(next);
  }

  const landed = compacting && tailUuid !== track.baseTailUuid && isCompactMarker(tail);
  if (landed) return null;
  if (compacting) return { phase: 'compacting', startedAt: track.startedAt };
  if (queued && !track.ran) return { phase: 'queued' };
  return null;
}
