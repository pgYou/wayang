import { z } from 'zod';
import type { ActiveWorkerInfo, TaskDetail, WorkerLiveStatus } from '@wayang-ai/protocol';
import type { ConversationEntry } from '@wayang-ai/protocol/types/conversation';
import type { AppendOnlyList } from '../../infra/persistence/append-only-list';
import { defineTool } from './common';
import { controllerExecute, success, failure } from './controller-result';
import {
  MAX_TRANSCRIPT_RESULT_CHARS,
  formatDuration,
  formatLastActivity,
  isValidWorkerId,
  summarizeTranscript,
} from '../worker-transcript';
import { lastReply } from '../conversation/list-read';

/** How much of the worker's last reply the status line carries. */
const LAST_REPLY_CHARS = 200;

/**
 * Status of one worker as the controller sees it.
 *
 * Inference basis for the fields the worker objects do not expose directly
 * (documented, because a wrong signal is worse than no signal):
 *  - `lastActivityAt` / `currentTool` / `entries` / `lastEntryType` / `lastReply`
 *    come from the worker's conversation — one append-only list per worker
 *    that outlives the worker (issue #124), so a running and a finished worker
 *    are read the same way. `activitySource: 'none'` means the worker has no
 *    conversation entries at all — which is what `null` activity fields then
 *    mean. That is deliberately distinct from `streamEnded` / `resultReceived`
 *    being `null`, which means the worker TYPE records nothing that answers
 *    the question.
 *  - `resultReceived` / `streamEnded`: live worker flag when the worker type
 *    implements `getLiveStatus()` (claude-code: `_terminalResult` /
 *    stream-loop exit). Otherwise inferred from the conversation: a trailing
 *    `system` entry with subtype `task_result` / `error` is written only after
 *    the run finishes, so it proves both. A settled task status
 *    (completed/failed/cancelled) is treated the same way.
 *  - `runningForMs`: now - startedAt for a live worker; for a finished worker
 *    the recorded run duration (completedAt - startedAt) when available.
 */
export interface WorkerStatusSnapshot {
  workerId: string;
  /** Worker type label (e.g. 'puppet', 'claude-code'); 'unknown' if untraceable. */
  type: string;
  taskId: string | null;
  status: 'running' | 'idle' | 'completed' | 'failed' | 'cancelled' | 'unknown';
  /** How long the worker has been running / ran (ms); null when unknown. */
  runningForMs: number | null;
  /**
   * Whether the activity fields came from the worker's conversation
   * ('conversation') or it has no entries ('none' — the nulls below then mean
   * "no entries", not "type unknown").
   */
  activitySource: 'conversation' | 'none';
  /** Epoch ms of the newest conversation entry; null when there is none. */
  lastActivityAt: number | null;
  /** Milliseconds since the newest conversation entry; null when there is none. */
  lastActivityAgoMs: number | null;
  /** Name of the most recent tool call, or null. */
  currentTool: string | null;
  /** Start of the worker's newest reply text (at most 200 chars); null when it has none. */
  lastReply: string | null;
  streamEnded: boolean | null;
  resultReceived: boolean | null;
  /** Epoch ms when an idle (multi-stage) worker parked; null when not idle. */
  idleSince: number | null;
  /** The worker is still tracked by the engine (live in-memory instance). */
  live: boolean;
  /** Type of the newest conversation entry, for a quick sanity check. */
  lastEntryType: string | null;
  /** Number of conversation entries seen. */
  entries: number;
}

export interface GetWorkerStatusDeps {
  /** Currently tracked workers (engine.getActiveWorkers()). */
  listWorkers: () => ActiveWorkerInfo[];
  /** All known tasks — resolves type/taskId/status for finished workers. */
  listTasks: () => TaskDetail[];
  /**
   * 按 workerId 找到它的对话——活着的、结束的一个读法（issue #124）。
   * 找不到返回 undefined。
   */
  resolveConversation: (workerId: string) => AppendOnlyList<ConversationEntry> | undefined;
  /** Live run flags from the in-memory worker instance, when available. */
  getLiveStatus?: (workerId: string) => WorkerLiveStatus | undefined;
  /** Injectable clock (tests). */
  now?: () => number;
}

const SETTLED_TASK_STATUSES: ReadonlySet<string> = new Set(['completed', 'failed', 'cancelled']);

function taskStatusToWorkerStatus(status: TaskDetail['status']): WorkerStatusSnapshot['status'] {
  if (status === 'running') return 'running';
  if (SETTLED_TASK_STATUSES.has(status)) return status as WorkerStatusSnapshot['status'];
  return 'unknown';
}

/** Resolved activity data plus whether the worker has a conversation at all. */
interface ActivityData {
  entries: ConversationEntry[];
  lastReply: string | null;
  source: 'conversation' | 'none';
}

/** Read the worker's activity fields off its conversation — the same records read_worker_conversation shows. */
function resolveActivity(workerId: string, deps: GetWorkerStatusDeps): ActivityData {
  const list = deps.resolveConversation(workerId);
  if (list === undefined) return { entries: [], lastReply: null, source: 'none' };
  const entries = list.readAll();
  return { entries, lastReply: lastReply(list), source: 'conversation' };
}

/** Build one snapshot, or null when nothing (active worker, task, conversation) proves the id exists. */
function buildSnapshot(
  workerId: string,
  deps: GetWorkerStatusDeps,
  now: number,
): WorkerStatusSnapshot | null {
  const active = deps.listWorkers().find((w) => w.workerId === workerId);
  const tasks = deps.listTasks();
  // Match by engine worker id (workerSessionId) or the instance's own id
  // (workerTranscriptId) — the controller may legitimately pass either.
  const task = active
    ? tasks.find((t) => t.id === active.taskId)
    : tasks.find((t) => t.workerSessionId === workerId || t.workerTranscriptId === workerId);

  const activity = resolveActivity(workerId, deps);
  const entries = activity.entries;
  // An unknown id is one where no active worker, task, or conversation proves
  // it exists. A tracked worker with no entries yet IS known (it is 'running'
  // with nothing written) — it must return a snapshot, not not-found.
  if (!active && !task && activity.source === 'none') return null;

  const summary = summarizeTranscript(entries);
  const live = deps.getLiveStatus?.(workerId);
  const workerType = active?.workerType ?? task?.workerType ?? 'unknown';
  const settled = task ? SETTLED_TASK_STATUSES.has(task.status) : false;
  // Puppet workers write no terminal marker and expose no SDK result flag, so
  // the conversation cannot prove either fact while they are still running.
  const terminalTracked = workerType !== 'puppet';
  const inferredTerminal = summary.hasTerminalEntry || settled;

  let runningForMs: number | null = null;
  if (active) {
    runningForMs = Math.max(0, now - active.startedAt);
  } else if (task?.startedAt) {
    runningForMs = Math.max(0, (task.completedAt ?? now) - task.startedAt);
  }

  return {
    workerId,
    type: workerType,
    taskId: active?.taskId ?? task?.id ?? null,
    status: active?.status ?? (task ? taskStatusToWorkerStatus(task.status) : 'unknown'),
    runningForMs,
    activitySource: activity.source,
    lastActivityAt: summary.lastActivityAt,
    lastActivityAgoMs: summary.lastActivityAt === null ? null : Math.max(0, now - summary.lastActivityAt),
    currentTool: summary.currentTool,
    lastReply: activity.lastReply === null ? null : activity.lastReply.slice(0, LAST_REPLY_CHARS),
    streamEnded: live?.streamEnded ?? (inferredTerminal ? true : terminalTracked ? false : null),
    resultReceived: live?.resultReceived ?? (inferredTerminal ? true : terminalTracked ? false : null),
    idleSince: active?.status === 'idle' ? (active.idleSinceMs ?? null) : null,
    live: active !== undefined,
    lastEntryType: summary.lastEntryType,
    entries: summary.totalEntries,
  };
}

function boolLabel(v: boolean | null): string {
  return v === null ? 'unknown' : String(v);
}

/** Multi-line, human-readable rendering of one snapshot. */
function formatSnapshot(s: WorkerStatusSnapshot, now: number): string[] {
  return [
    `Worker ${s.workerId} (${s.type})`,
    `  task: ${s.taskId ?? '-'}`,
    `  status: ${s.status}${s.live ? ' (tracked)' : ' (no longer tracked)'}`,
    `  runningForMs: ${s.runningForMs === null ? 'unknown' : `${s.runningForMs} (${formatDuration(s.runningForMs)})`}`,
    `  activity: ${formatLastActivity(s.lastActivityAt, now)}`,
    `  currentTool: ${s.currentTool ?? '-'}`,
    `  lastReply: ${s.lastReply ?? '-'}`,
    `  streamEnded: ${boolLabel(s.streamEnded)}`,
    `  resultReceived: ${boolLabel(s.resultReceived)}`,
    `  idleSince: ${s.idleSince === null ? '-' : formatLastActivity(s.idleSince, now)}`,
    `  entries: ${s.entries} (last: ${s.lastEntryType ?? '-'})`,
  ];
}

/** One-line rendering for the "all workers" listing. */
function formatSnapshotLine(s: WorkerStatusSnapshot): string {
  const activity = s.lastActivityAgoMs === null ? 'none' : `${formatDuration(s.lastActivityAgoMs)} ago`;
  return `  [${s.status}] ${s.workerId} (${s.type}) task=${s.taskId ?? '-'} ` +
    `runningFor=${s.runningForMs === null ? 'unknown' : formatDuration(s.runningForMs)} ` +
    `lastActivity=${activity} tool=${s.currentTool ?? '-'} ` +
    `streamEnded=${boolLabel(s.streamEnded)} resultReceived=${boolLabel(s.resultReceived)}`;
}

export function getWorkerStatusTool(deps: GetWorkerStatusDeps) {
  return defineTool({
    description:
      'Get the liveness of one worker (workerId given) or of all current workers (omitted). ' +
      'Reports status, runningForMs, lastActivityAt (epoch ms of the newest conversation entry; ' +
      'lastActivityAgoMs is how long ago that was), currentTool, lastReply (start of its newest reply), ' +
      'streamEnded, resultReceived and idleSince ' +
      '— use it to tell "still working" from "stuck / already finished and just not released" ' +
      'before deciding to wait, chat, or cancel. Activity fields come from the worker\'s conversation, ' +
      'the same records read_worker_conversation shows; null activity means "no entries yet", while ' +
      'streamEnded/resultReceived null means the worker type does not track that fact. ' +
      'Unknown worker ids return a not-found message instead of throwing. ' +
      'A machine-readable [worker-status] line carries the same data as JSON.',
    parameters: z.object({
      workerId: z.string().optional().describe('Worker ID; omit to list all current workers'),
    }),
    execute: controllerExecute('get_worker_status', async ({ workerId }) => {
      const now = deps.now?.() ?? Date.now();

      if (workerId !== undefined && !isValidWorkerId(workerId)) {
        return failure(`Invalid worker id "${workerId}" — worker ids are alphanumeric with dashes/underscores only.`);
      }

      if (workerId === undefined) {
        const workers = deps.listWorkers();
        if (workers.length === 0) {
          return success('No workers are running or idle.\n[worker-status] []');
        }
        const snapshots = workers
          .map((w) => buildSnapshot(w.workerId, deps, now))
          .filter((s): s is WorkerStatusSnapshot => s !== null);
        const lines = [`Workers (${snapshots.length}):`, ...snapshots.map(formatSnapshotLine)];
        lines.push(`[worker-status] ${JSON.stringify(snapshots)}`);
        return success(lines.join('\n'));
      }

      const snapshot = buildSnapshot(workerId, deps, now);
      if (!snapshot) {
        return failure(`Worker ${workerId} not found (not tracked, no task references it, no conversation entries).`);
      }
      return success([...formatSnapshot(snapshot, now), `[worker-status] ${JSON.stringify(snapshot)}`].join('\n'));
    }, { maxResultChars: MAX_TRANSCRIPT_RESULT_CHARS }),
  });
}
