import type { ConversationEntry, ControllerSignal } from '@wayang-ai/protocol';
import { EEntryType, ESignalSubtype } from '@wayang-ai/protocol/types/conversation';

/**
 * worker 卡片第三行的数据：每个 worker 最新的一条进展上报，以及它的时间。
 * 进度只存在于信号流里：worker 每调一次 update_progress 就产生一条进度信号，被 controller
 * 消费后记进 controller 会话；还没消费的留在信号队列。两处一起找。
 */

/** 一次进展上报：文案 + 时间（epoch ms）。 */
export interface WorkerProgress {
  text: string;
  at: number;
}

const EMPTY: ReadonlyMap<string, WorkerProgress> = new Map();

/**
 * 这些 worker 各自最新的一条进展（按时间取最大）。只找传入的 workerId，都找到了就停；
 * 没有进展上报的 worker 不在结果里。
 */
export function latestWorkerProgress(
  conversation: readonly ConversationEntry[],
  signals: readonly ControllerSignal[],
  workerIds: readonly string[],
): ReadonlyMap<string, WorkerProgress> {
  if (workerIds.length === 0) return EMPTY;
  const wanted = new Set(workerIds);
  const latest = new Map<string, WorkerProgress>();
  const offer = (workerId: string | undefined, text: string | undefined, at: number): void => {
    if (!workerId || !wanted.has(workerId) || !text) return;
    const current = latest.get(workerId);
    if (!current || at > current.at) latest.set(workerId, { text, at });
  };
  for (const signal of signals) {
    if (signal.type !== 'progress') continue;
    offer(signal.payload.workerId, signal.payload.message, signal.timestamp);
  }
  // 会话整份从新往旧扫一遍（只对进度信号解析时间戳）。不能「找到过就停」：信号队列里那条
  // 未必比会话里的新。
  for (let i = conversation.length - 1; i >= 0; i -= 1) {
    const entry = conversation[i];
    if (entry.type !== EEntryType.Signal || entry.subtype !== ESignalSubtype.WorkerProgress) continue;
    offer(entry.workerId, entry.content, new Date(entry.timestamp).getTime());
  }
  return latest;
}

/** 进展行的时间：当天只写时:分，跨天带上月/日。 */
export function formatProgressTime(ms: number, now = Date.now()): string {
  const date = new Date(ms);
  const time = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
  const sameDay = new Date(now).toDateString() === date.toDateString();
  return sameDay ? time : `${date.getMonth() + 1}/${date.getDate()} ${time}`;
}
