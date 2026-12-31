export const endReasons = ['completed', 'failed', 'cancelled', 'disposed', 'idle_timeout', 'shutdown', 'interrupted', 'unknown'] as const;
export type EndReason = typeof endReasons[number];
export type WorkerRecord = {
  workerId: string;
  workerType: string;
  emoji?: string;
  transcriptId?: string;
  createdAt?: number;
  latestTaskId: string;
} & (
  | { phase: 'running'; stopRequested?: 'cancelled' | 'disposed' | 'shutdown' }
  | { phase: 'idle'; idleSince: number }
  | { phase: 'ended'; endedAt?: number; reason: EndReason; evidence: 'recorded' | 'recovered' | 'legacy' }
);
export interface WorkerQuery {
  limit?: number;
  cursor?: string;
  reason?: EndReason;
  order?: 'asc' | 'desc';
}
export interface WorkerPage {
  rows: (Extract<WorkerRecord, {phase: 'ended'}> & { time: number })[];
  nextCursor?: string;
  revision: number;
}
export type WorkerDetail = WorkerRecord & { taskIds: string[] };

export function validWorkerQuery(value: unknown): value is WorkerQuery {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const { limit, cursor, reason, order } = value as WorkerQuery;
  return (limit === undefined || (Number.isInteger(limit) && limit >= 1 && limit <= 100))
    && (cursor === undefined || (typeof cursor === 'string' && cursor.length > 0 && cursor.length <= 4096))
    && (reason === undefined || endReasons.includes(reason))
    && (order === undefined || order === 'asc' || order === 'desc');
}
