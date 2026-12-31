import { z } from 'zod';
import { EEntryType, type ActiveWorkerInfo, type TaskDetail } from '@wayang-ai/protocol';
import type { ConversationEntry } from '@wayang-ai/protocol/types/conversation';
import type { AppendOnlyList } from '../../infra/persistence/append-only-list';
import { isValidWorkerId } from '../../infra/persistence/file-persistence-manager';
import { defineTool, safeExecute } from './common';
import {
  MAX_TRANSCRIPT_RESULT_CHARS,
  buildTranscriptHeader,
  buildTruncationNotice,
  buildWindowMeta,
  formatLastActivity,
  renderEntriesFitting,
  shrinkWindow,
  summarizeTranscript,
} from '../worker-transcript';
import { recent, type ConversationEntryFilter } from '../conversation/list-read';

/** Output chars reserved for the header, notices and the meta line. */
const OUTPUT_OVERHEAD_CHARS = 1_500;

/** Default number of entries returned (counting back from the newest). */
const DEFAULT_LIMIT = 20;
/** Default per-entry character cap. */
const DEFAULT_MAX_CHARS = 200;

export interface ReadWorkerConversationDeps {
  /**
   * 按 workerId 找到它的对话——活着的 worker、结束的 worker 一个读法（issue #124）。
   * 找不到（没这个 worker、也没有任务提到它）返回 undefined。
   */
  resolveConversation: (workerId: string, taskId?: string) => AppendOnlyList<ConversationEntry> | undefined;
  /** Active workers — used to tell the failure modes apart. */
  listWorkers?: () => ActiveWorkerInfo[];
  /** Known tasks — finished workers stay referenced via workerSessionId/workerTranscriptId. */
  getTask?: (id: string) => TaskDetail | undefined;
  listTasks?: () => TaskDetail[];
  /** Injectable clock (tests). */
  now?: () => number;
}

export function readWorkerConversationTool(deps: ReadWorkerConversationDeps) {
  return defineTool({
    description:
      'Read a worker\'s conversation — the same records the worker page shows, in one ' +
      'append-only list. It works the same way for running AND completed/failed/cancelled ' +
      'workers: the conversation outlives the worker. Pagination: offset skips N entries counted ' +
      'back from the newest; output is ordered oldest→newest; type filtering is applied BEFORE ' +
      'pagination. limit (default 20, max entries), maxChars (per-entry cap, default 200), ' +
      'full=true (complete text, all entries), type (filter: user/assistant/system/signal/tool). ' +
      'Truncation is always marked explicitly and reported as totalEntries / returnedEntries / ' +
      'offset / truncated.',
    parameters: z.object({
      taskId: z.string().optional().describe('Required with toolCallId to retrieve a reported invocation'),
      toolCallId: z.string().optional().describe('Return one command or failure by report callId within taskId'),
      workerId: z.string().describe('Worker ID (e.g. w-1793587065421-6h37)'),
      limit: z.number().int().min(1).optional().describe(`Max entries to return (default ${DEFAULT_LIMIT})`),
      offset: z.number().int().min(0).optional().describe('Skip the newest N entries (default 0)'),
      maxChars: z.number().int().min(1).optional().describe(`Per-entry character cap (default ${DEFAULT_MAX_CHARS})`),
      full: z.boolean().optional().describe('Return complete entry text and all entries (ignores limit/maxChars)'),
      type: z.enum(FILTER_TYPES).optional()
        .describe('Only entries of this type; "tool" = assistant entries that made tool calls'),
    }),
    execute: safeExecute('read_worker_conversation', async ({ workerId, taskId, toolCallId, limit, offset, maxChars, full, type }) => {
      const now = deps.now?.() ?? Date.now();
      if (!isValidWorkerId(workerId)) {
        return `Invalid worker id "${workerId}" — worker ids are alphanumeric with dashes/underscores only.`;
      }

      const list = deps.resolveConversation(workerId);
      if (list === undefined) {
        const known = (deps.listWorkers?.().some((w) => w.workerId === workerId) ?? false)
          || (deps.listTasks?.().some((t) => t.workerSessionId === workerId || t.workerTranscriptId === workerId) ?? false);
        return known
          ? `Worker ${workerId} exists but its conversation cannot be located.`
          : `Unknown worker ${workerId}: no active worker and no task references it.`;
      }

      if (toolCallId !== undefined || taskId !== undefined) {
        if (!taskId || !toolCallId) return 'Provide both taskId and toolCallId to locate an invocation.';
        const task = deps.getTask?.(taskId);
        const report = task?.executionReport;
        if (!task || !report?.range || (task.workerSessionId !== workerId && task.workerTranscriptId !== workerId)) {
          return 'No matching task report for this worker.';
        }
        const ref = [...report.commands, ...report.failures].find(c => c.callId === toolCallId);
        const position = ref?.position;
        if (!position || position <= report.range.startExclusive || position > report.range.endInclusive) {
          return 'No committed record for this call in the task report.';
        }
        const entry = list.readRange(position, position)[0];
        if (entry?.type !== EEntryType.Assistant || entry.uuid !== ref.entryId ||
            (entry.turnId && entry.turnId !== report.executionTurnId)) return 'Record no longer available.';
        const result = entry.toolResults?.find(t => t.toolCallId === toolCallId);
        return result ? JSON.stringify(result) : 'Result not recorded.';
      }
      const entries = list.readAll();
      if (entries.length === 0) {
        return `Worker ${workerId} exists but has not written any conversation entries yet.`;
      }

      const isFull = full === true;
      const filter = type as ConversationEntryFilter | undefined;
      const perEntryCap = isFull ? null : (maxChars ?? DEFAULT_MAX_CHARS);
      const requested = recent(list, {
        ...(filter !== undefined && { type: filter }),
        offset: offset ?? 0,
        ...(!isFull && { limit: limit ?? DEFAULT_LIMIT }),
      });
      const rendered = renderEntriesFitting(
        requested.entries,
        requested.startIndex,
        { maxChars: perEntryCap, includeToolDetail: isFull },
        MAX_TRANSCRIPT_RESULT_CHARS - OUTPUT_OVERHEAD_CHARS,
      );
      const win = shrinkWindow(requested, rendered.dropped);

      const base = buildWindowMeta(win, {
        maxChars: perEntryCap,
        full: isFull,
        shortenedEntries: rendered.shortened,
      });
      const meta = {
        workerId,
        ...base,
        ...(filter !== undefined && { filter, totalEntriesBeforeFilter: entries.length }),
      };

      const summary = summarizeTranscript(entries);
      const lines = [
        `Worker ${workerId} conversation (${entries.length} entries)`,
        `Last activity: ${formatLastActivity(summary.lastActivityAt, now)}; ` +
          `currentTool: ${summary.currentTool ?? '-'}; terminal marker: ${summary.terminalSubtype ?? '-'}`,
        buildTranscriptHeader(meta) + (filter !== undefined ? ` [type=${filter}; ${entries.length} entries in conversation]` : ''),
        ...rendered.lines,
      ];
      const notice = buildTruncationNotice(meta);
      if (notice) lines.push(notice);
      lines.push(`[transcript-meta] ${JSON.stringify(meta)}`);
      return lines.join('\n');
    }, { maxResultChars: MAX_TRANSCRIPT_RESULT_CHARS }),
  });
}

/** Entry types accepted by the `type` filter (`tool` = assistant entries with tool calls). */
const FILTER_TYPES = ['user', 'assistant', 'system', 'signal', 'tool'] as const;
