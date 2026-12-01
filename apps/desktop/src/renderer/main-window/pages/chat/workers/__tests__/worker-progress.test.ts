import { describe, it, expect } from 'vitest';
import type { ControllerSignal } from '@wayang-ai/protocol/types/signal';
import { EEntryType, ESignalSubtype, type ConversationEntry, type SignalEntry } from '@wayang-ai/protocol/types/conversation';
import { formatProgressTime, latestWorkerProgress } from '../worker-progress';

/**
 * 卡片第三行的数据：每个 worker 最新的一条进度上报。进度信号先进信号队列（未读），被
 * controller 消费后记进会话；两处都要找，按时间取最新。
 */

const stamp = (minute: number): string => `2026-11-30T08:${String(minute).padStart(2, '0')}:00.000Z`;

const progressEntry = (n: number, workerId: string, content: string, minute: number): ConversationEntry =>
  ({
    type: EEntryType.Signal,
    subtype: ESignalSubtype.WorkerProgress,
    uuid: `e-${n}`,
    parentUuid: null,
    sessionId: 's-1',
    timestamp: stamp(minute),
    workerId,
    taskId: `task-${workerId}`,
    taskTitle: '任务',
    content,
  }) as SignalEntry;

const startedEntry = (n: number, workerId: string): ConversationEntry =>
  ({
    type: EEntryType.Signal,
    subtype: ESignalSubtype.WorkerStarted,
    uuid: `e-${n}`,
    parentUuid: null,
    sessionId: 's-1',
    timestamp: stamp(0),
    workerId,
    taskId: `task-${workerId}`,
    taskTitle: '任务',
    content: '',
  }) as SignalEntry;

const progressSignal = (id: string, workerId: string, message: string, minute: number): ControllerSignal =>
  ({
    id,
    status: 'unread',
    source: 'worker',
    type: 'progress',
    payload: { workerId, taskId: `task-${workerId}`, taskTitle: '任务', message },
    timestamp: Date.parse(stamp(minute)),
  }) as ControllerSignal;

const completedSignal = (workerId: string): ControllerSignal =>
  ({
    id: 'sig-done',
    status: 'unread',
    source: 'worker',
    type: 'completed',
    payload: { workerId, taskId: `task-${workerId}`, taskTitle: '任务', summary: 'ok' },
    timestamp: Date.parse(stamp(9)),
  }) as ControllerSignal;

describe('latestWorkerProgress', () => {
  it('takes the newest report per worker, whether it is still queued or already in the conversation', () => {
    const conversation = [progressEntry(1, 'w1', '扫描中', 1), progressEntry(2, 'w1', '已打包 9 月', 3), progressEntry(3, 'w2', '导出行数', 2)];
    const signals = [progressSignal('s1', 'w1', '已打包 11 月', 5)];
    const latest = latestWorkerProgress(conversation, signals, ['w1', 'w2']);
    expect(latest.get('w1')).toEqual({ text: '已打包 11 月', at: Date.parse(stamp(5)) });
    // A queued signal that is older than what the conversation already holds does not win.
    const older = latestWorkerProgress(conversation, [progressSignal('s0', 'w1', '旧的', 2)], ['w1']);
    expect(older.get('w1')?.text).toBe('已打包 9 月');
    expect(latest.get('w2')).toEqual({ text: '导出行数', at: Date.parse(stamp(2)) });
  });

  it('only reads progress reports: other subtypes, other workers and empty messages do not count', () => {
    const conversation = [
      startedEntry(1, 'w1'),
      progressEntry(2, 'w9', '别人的进度', 4),
      { ...progressEntry(3, 'w1', '有内容', 2), content: '' } as ConversationEntry,
    ];
    const signals = [completedSignal('w1'), progressSignal('s9', 'w9', '别人的进度', 6)];
    const latest = latestWorkerProgress(conversation, signals, ['w1']);
    expect(latest.size).toBe(0);
  });

  it('asks for nothing, finds nothing', () => {
    expect(latestWorkerProgress([progressEntry(1, 'w1', 'x', 1)], [], []).size).toBe(0);
    expect(latestWorkerProgress([], [], ['w1']).size).toBe(0);
  });
});

describe('formatProgressTime', () => {
  const now = new Date(2026, 10, 30, 20, 0).getTime();

  it('same day: hours and minutes', () => {
    expect(formatProgressTime(new Date(2026, 10, 30, 8, 5).getTime(), now)).toBe('08:05');
  });

  it('another day: month/day in front', () => {
    expect(formatProgressTime(new Date(2026, 10, 29, 23, 59).getTime(), now)).toBe('11/29 23:59');
  });
});
