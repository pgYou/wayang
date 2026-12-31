import { z } from 'zod';
import type { TaskDetail } from '@wayang-ai/protocol';
import type { ConversationEntry } from '@wayang-ai/protocol/types/conversation';
import type { AppendOnlyList } from '../../infra/persistence/append-only-list';
import { defineTool, safeExecute } from './common';
import {
  MAX_TRANSCRIPT_RESULT_CHARS,
  buildTranscriptHeader,
  buildTruncationNotice,
  buildWindowMeta,
  renderEntriesFitting,
  shrinkWindow,
  selectWindow,
} from '../worker-transcript';
import { clampToolOutput } from '../agents/utils/tool-output-clamp';
import { reportBrief } from '../task-report';

/** Output chars reserved for headers, notices and the meta line. */
const OUTPUT_OVERHEAD_CHARS = 1_500;

/** Default number of entries returned (counting back from the newest). */
const DEFAULT_LIMIT = 10;
/** Default per-entry character cap. */
const DEFAULT_MAX_CHARS = 200;

export interface GetTaskDetailDeps {
  /** Get a single task by id. */
  getTask: (taskId: string) => TaskDetail | undefined;
  /**
   * 按 workerId 找到它的对话——活着的、结束的一个读法（issue #124）。
   * 找不到返回 undefined。
   */
  resolveConversation?: (workerId: string, taskId?: string) => AppendOnlyList<ConversationEntry> | undefined;
}

export function getTaskDetailTool(deps: GetTaskDetailDeps) {
  return defineTool({
    description:
      'Get detailed information about a specific task, including live or final execution report. Use includeConversation=true for raw entries. ' +
      'The conversation is the worker\'s own record — the same for a running worker and for ' +
      'one that already ended. ' +
      'The conversation is paginated and truncation is always marked explicitly: ' +
      'offset skips N entries counted back from the newest; output is ordered oldest→newest; ' +
      'type filtering is applied BEFORE pagination. ' +
      'limit (default 10 entries, counted back from the newest), maxChars (per-entry character ' +
      'cap, default 200) and full=true (complete text, all entries). ' +
      'A machine-readable meta line reports totalEntries / returnedEntries / offset / truncated.',
    parameters: z.object({
      includeConversation: z.boolean().optional().describe('Append transcript (defaults off for tasks with reports)'),
      taskId: z.string().describe('Task ID'),
      limit: z.number().int().min(1).optional().describe(`Max entries to return (default ${DEFAULT_LIMIT})`),
      offset: z.number().int().min(0).optional().describe('Skip the newest N entries (default 0)'),
      maxChars: z.number().int().min(1).optional().describe(`Per-entry character cap (default ${DEFAULT_MAX_CHARS})`),
      full: z.boolean().optional().describe('Return complete entry text and all entries (ignores limit/maxChars)'),
    }),
    // Full reports can be far longer than the default tool-output cap.
    execute: safeExecute('get_task_detail', async ({ taskId, limit, offset, maxChars, full, includeConversation }) => {
      const task = deps.getTask(taskId);
      if (!task) return `Task ${taskId} not found`;

      const field = (value: string) => task.executionReport ? clampToolOutput(value, 2000) : value;
      const lines = [
        `ID: ${task.id}`,
        `Status: ${task.status}`,
        `Priority: ${task.priority}`,
        `Description: ${field(task.description)}`,
        `Created: ${new Date(task.createdAt).toISOString()}`,
      ];
      if (task.startedAt) lines.push(`Started: ${new Date(task.startedAt).toISOString()}`);
      if (task.completedAt) lines.push(`Completed: ${new Date(task.completedAt).toISOString()}`);
      if (task.result) lines.push(`Result: ${field(task.result)}`);
      if (task.error) lines.push(`Error: ${field(task.error)}`);
      if (task.workerSessionId) lines.push(`Worker: ${task.workerSessionId}`);
      // Workspace identity (path + slug); legacy tasks simply have none.
      if (task.workspace) lines.push(`Workspace: ${task.workspace.path} (slug: ${task.workspace.slug})`);
      // Extra directories granted to this task only (absent unless declared).
      if (task.taskAllowedDirs && task.taskAllowedDirs.length > 0) {
        lines.push(`Allowed dirs: ${task.taskAllowedDirs.join(', ')}`);
      }

      const report = task.executionReport;
      if (report) {
        lines.push('Execution report (' + report.phase + ', ' + new Date(report.asOf).toISOString() + ')');
        lines.push(reportBrief(report) ?? 'Not started');
        const details = [
          ['Coverage notes', report.reasons], ['Current activity', report.current],
          ['Last activity', report.lastActivity], ['Failures', report.failures],
          ['Tools', report.tools], ['Commands', report.commands], ['Files', report.files],
          ['Usage', report.usage], ['Omitted', report.omitted],
        ] as const;
        for (const [label, value] of details) {
          if (!value || (Array.isArray(value) && !value.length)) continue;
          const rows = Array.isArray(value) ? [...value] : [value];
          const total = rows.length;
          while (rows.length > 1 && JSON.stringify(rows).length > 1400) rows.pop();
          const omitted = total - rows.length;
          lines.push(label + ': ' + clampToolOutput(JSON.stringify(rows), 1400) +
            (omitted ? ' [' + omitted + ' more, see read_worker_conversation]' : ''));
        }
      }
      const explicit = [limit, offset, maxChars, full].some(v => v !== undefined);
      if (!(includeConversation ?? (!report || explicit))) return lines.join('\n');

      const isFull = full === true;
      const requestedLimit = limit ?? DEFAULT_LIMIT;

      // The worker's conversation: one list whether the worker is running or
      // long gone (issue #124).
      const list = deps.resolveConversation?.(task.workerSessionId ?? task.workerTranscriptId ?? '', task.id);
      if (!list) return lines.join('\n');
      const range = report?.range;
      const entries = range
        ? (range.endInclusive > range.startExclusive
          ? list.readRange(range.startExclusive + 1, range.endInclusive)
            .filter(e => !e.turnId || e.turnId === report.executionTurnId) : [])
        : list.readAll();
      if (!entries.length) return lines.join('\n');

      const perEntryCap = isFull ? null : (maxChars ?? DEFAULT_MAX_CHARS);
      const requested = selectWindow(entries, offset ?? 0, isFull ? entries.length : requestedLimit);
      const header = lines.join('\n');
      if (header.length > MAX_TRANSCRIPT_RESULT_CHARS / 2) {
        lines.splice(0, lines.length, header.slice(0, MAX_TRANSCRIPT_RESULT_CHARS / 2) + '… [truncated]');
      }
      const rendered = renderEntriesFitting(
        requested.entries,
        requested.startIndex,
        { maxChars: perEntryCap, includeToolDetail: isFull },
        MAX_TRANSCRIPT_RESULT_CHARS - OUTPUT_OVERHEAD_CHARS - lines.join('\n').length,
      );
      const win = shrinkWindow(requested, rendered.dropped);
      const body = rendered.lines;

      const meta = buildWindowMeta(win, { maxChars: perEntryCap, full: isFull, shortenedEntries: rendered.shortened });
      lines.push('');
      lines.push(buildTranscriptHeader(meta));
      lines.push(...body);
      const notice = buildTruncationNotice(meta);
      if (notice) lines.push(notice);
      lines.push(`[conversation-meta] ${JSON.stringify(meta)}`);

      return lines.join('\n');
    }, { maxResultChars: MAX_TRANSCRIPT_RESULT_CHARS }),
  });
}
