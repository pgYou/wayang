import { HourglassIcon, LoaderCircleIcon } from 'lucide-react';
import { useNow } from '../workers/use-now';
import { formatGroupDuration } from '../signal-groups';
import type { CompactionLifecycle } from '../use-compaction-lifecycle';

/**
 * 压缩生命周期行（ephemeral，不落盘）：排在对话列表尾部、进行中指示之上——标记行落位
 * 时也在这个位置，行退场、标记接管，读者看到的是「同一处换了内容」。文案与待处理分界线
 * 同一档（12px、muted），压缩中带转动图标 + 每 500ms 走一次的历时。
 */
export function CompactionLifecycleRow({ lifecycle }: { lifecycle: CompactionLifecycle }) {
  const compacting = lifecycle.phase === 'compacting';
  const now = useNow(compacting, 500);
  return (
    <div
      data-testid="compaction-lifecycle"
      data-phase={lifecycle.phase}
      className="flex items-center justify-center gap-2 text-[12px] text-muted-foreground/80"
    >
      {compacting ? <LoaderCircleIcon className="size-3.5 shrink-0 animate-spin" /> : <HourglassIcon className="size-3.5 shrink-0" />}
      <span>{compacting ? '压缩中…' : '等待压缩 · 本轮结束后执行'}</span>
      {compacting && <span data-testid="compaction-elapsed">· {formatGroupDuration(now - lifecycle.startedAt)}</span>}
    </div>
  );
}
