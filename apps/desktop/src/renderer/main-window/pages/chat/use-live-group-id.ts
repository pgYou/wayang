import { useMemo } from 'react';
import { useTasksInFlight } from '@/renderer/shared/lib/store';
import type { ConversationDisplayEntry } from './signal-groups';

/**
 * 走表的「中间过程」组（docs/develop/desktop-v1.1.1/elapsed-timer-realtime.md §3.1）：只有时间线
 * 尾部的组可能含最新轮次的已提交行（user 行是锚点，流式行与未读信号不在 displayEntries 里），且 controller
 * 还在生成（busy）或它派出的任务还在跑/排队时才 live；最终正文、新 user 行一 commit 就不再是
 * 尾组，自然停表。
 *
 * 任务在途只看布尔：worker 执行/排队期间 controller 并不 busy（controller-loop 每批信号唤醒一次就
 * 回 waitForSignal），只看 busy 会让「历时」在任务跑的时候冻住。
 */
export function useLiveGroupId(displayEntries: ConversationDisplayEntry[], busy: boolean): string | undefined {
  const tasksInFlight = useTasksInFlight();
  return useMemo(() => {
    const tail = displayEntries[displayEntries.length - 1];
    if (tail?.kind !== 'group') return undefined;
    return busy || tasksInFlight ? tail.id : undefined;
  }, [displayEntries, busy, tasksInFlight]);
}
