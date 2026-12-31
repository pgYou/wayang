import { endReasons, type EndReason, type TaskDetail, type WorkerPage, type WorkerQuery, type WorkerRecord } from '@wayang-ai/protocol';
import { isValidWorkerId } from '../../infra/persistence/file-persistence-manager';
import type { TasksSnapshot } from '../../infra/persistence/persistence-manager';

export function ended(record: WorkerRecord, reason: EndReason, recovered = false): WorkerRecord {
  if (record.phase === 'ended') return record;
  const { workerId, workerType, emoji, transcriptId, createdAt, latestTaskId } = record;
  return {
    workerId, workerType, emoji, transcriptId, createdAt, latestTaskId, phase: 'ended',
    reason: record.phase === 'running' ? record.stopRequested ?? reason : reason,
    evidence: recovered ? 'recovered' : 'recorded',
    endedAt: recovered ? undefined : Date.now(),
  };
}

function valid(id?: string): id is string {
  return typeof id === 'string' && isValidWorkerId(id);
}

export function groupTasks(tasks: TasksSnapshot) {
  const all = [...tasks.history, ...tasks.running];
  const aliases = new Map<string, string | null>();
  for (const {workerSessionId: id, workerTranscriptId: alias} of all) {
    if (!valid(id) || !valid(alias)) continue;
    aliases.set(alias, aliases.has(alias) && aliases.get(alias) !== id ? null : id);
  }
  const groups = new Map<string, TaskDetail[]>();
  for (const task of all) {
    const alias = task.workerTranscriptId;
    const id = valid(task.workerSessionId) ? task.workerSessionId
      : valid(alias) ? aliases.get(alias) ?? alias : undefined;
    if (!id) continue;
    const group = groups.get(id) ?? [];
    group.push(task);
    groups.set(id, group);
  }
  for (const group of groups.values()) {
    group.sort((a,b) => (a.startedAt ?? a.createdAt) - (b.startedAt ?? b.createdAt));
  }
  return groups;
}

export function restoreIndex(tasks: TasksSnapshot) {
  const index = tasks.workerIndex;
  if (index !== undefined && (index?.version !== 1 || !index.records || typeof index.records !== 'object' || Array.isArray(index.records))) {
    throw new Error('Unsupported worker index');
  }
  const records: Record<string, WorkerRecord> = Object.create(null);
  let recovered = false;
  for (const [id, record] of Object.entries(index?.records ?? {})) {
    if (!valid(id) || record?.workerId !== id || !record.latestTaskId || typeof record.workerType !== 'string'
      || (record.transcriptId !== undefined && !valid(record.transcriptId))
      || !['running','idle','ended'].includes(record.phase)
      || (record.phase === 'ended' && !endReasons.includes(record.reason))
      || (record.phase === 'running' && record.stopRequested && !['disposed','cancelled','shutdown'].includes(record.stopRequested))) {
      throw new Error('Invalid worker record');
    }
    if (record.phase !== 'ended') recovered = true;
    records[id] = ended(record, 'interrupted', true);
  }
  for (const [workerId, group] of groupTasks(tasks)) {
    const task = group.at(-1)!;
    const previous = records[workerId];
    if (previous?.latestTaskId === task.id) continue;
    const interrupted = task.status === 'running';
    records[workerId] = {
      workerId, workerType: task.workerType ?? 'puppet', latestTaskId: task.id,
      transcriptId: group.find(t => valid(t.workerTranscriptId))?.workerTranscriptId,
      phase: 'ended', reason: interrupted ? 'interrupted' : 'unknown',
      evidence: interrupted ? 'recovered' : 'legacy',
    };
  }
  return { records, recovered };
}

export function historyPage(tasks: TasksSnapshot, revision: number, session: string, query: WorkerQuery): WorkerPage {
  const {reason, order = 'desc', limit = 50, cursor} = query;
  const times = new Map(tasks.history.map(t => [t.id, t.completedAt ?? t.startedAt ?? t.createdAt]));
  const rows = Object.values(tasks.workerIndex?.records ?? {}).flatMap(record =>
    record.phase === 'ended' && (!reason || record.reason === reason)
      ? [{...record, time: record.endedAt ?? times.get(record.latestTaskId) ?? 0}] : []);
  rows.sort((a,b) => (order === 'desc' ? -1 : 1) * (a.time - b.time || (a.workerId < b.workerId ? -1 : 1)));
  const encode = (row: WorkerPage['rows'][number]) =>
    Buffer.from(JSON.stringify([session, revision, reason, order, row.time, row.workerId])).toString('base64url');
  const start = cursor ? rows.findIndex(row => encode(row) === cursor) + 1 : 0;
  if (cursor && !start) throw new Error('Invalid or stale worker cursor');
  const page = rows.slice(start, start + limit);
  return { rows: page, revision, nextCursor: start + limit < rows.length ? encode(page[page.length - 1]) : undefined };
}
