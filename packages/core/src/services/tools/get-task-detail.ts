import { z } from 'zod';
import type { TaskDetail } from '@wayang-ai/protocol';
import type { ConversationEntry } from '@wayang-ai/protocol/types/conversation';
import type { AppendOnlyList } from '../../infra/persistence/append-only-list';
import { defineTool } from './common';
import { controllerExecute, success, failure } from './controller-result';
import {
  MAX_TRANSCRIPT_RESULT_CHARS,
  buildTranscriptHeader,
  buildTruncationNotice,
  buildWindowMeta,
  renderEntriesFitting,
  shrinkWindow,
} from '../worker-transcript';
import { recent } from '../conversation/list-read';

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
      'Get detailed information about a specific task, including its worker conversation. ' +
      'The conversation is the worker\'s own record — the same for a running worker and for ' +
      'one that already ended. ' +
      'The conversation is paginated and truncation is always marked explicitly: ' +
      'offset skips N entries counted back from the newest; output is ordered oldest→newest; ' +
      'type filtering is applied BEFORE pagination. ' +
      'limit (default 10 entries, counted back from the newest), maxChars (per-entry character ' +
      'cap, default 200) and full=true (complete text, all entries). ' +
      'A machine-readable meta line reports totalEntries / returnedEntries / offset / truncated.',
    parameters: z.object({
      taskId: z.string().describe('Task ID'),
      limit: z.number().int().min(1).optional().describe(`Max entries to return (default ${DEFAULT_LIMIT})`),
      offset: z.number().int().min(0).optional().describe('Skip the newest N entries (default 0)'),
      maxChars: z.number().int().min(1).optional().describe(`Per-entry character cap (default ${DEFAULT_MAX_CHARS})`),
      full: z.boolean().optional().describe('Return complete entry text and all entries (ignores limit/maxChars)'),
    }),
    // Full reports can be far longer than the default tool-output cap.
    execute: controllerExecute('get_task_detail', async ({ taskId, limit, offset, maxChars, full }) => {
      const task = deps.getTask(taskId);
      if (!task) return failure(`Task ${taskId} not found`);

      const lines = [
        `ID: ${task.id}`,
        `Status: ${task.status}`,
        `Priority: ${task.priority}`,
        `Description: ${task.description}`,
        `Created: ${new Date(task.createdAt).toISOString()}`,
      ];
      if (task.startedAt) lines.push(`Started: ${new Date(task.startedAt).toISOString()}`);
      if (task.completedAt) lines.push(`Completed: ${new Date(task.completedAt).toISOString()}`);
      if (task.result) lines.push(`Result: ${task.result}`);
      if (task.error) lines.push(`Error: ${task.error}`);
      if (task.workerSessionId) lines.push(`Worker: ${task.workerSessionId}`);
      // Workspace identity (path + slug); legacy tasks simply have none.
      if (task.workspace) lines.push(`Workspace: ${task.workspace.path} (slug: ${task.workspace.slug})`);
      // Extra directories granted to this task only (absent unless declared).
      if (task.taskAllowedDirs && task.taskAllowedDirs.length > 0) {
        lines.push(`Allowed dirs: ${task.taskAllowedDirs.join(', ')}`);
      }

      const isFull = full === true;
      const requestedLimit = limit ?? DEFAULT_LIMIT;

      // The worker's conversation: one list whether the worker is running or
      // long gone (issue #124).
      const list = deps.resolveConversation?.(task.workerSessionId ?? task.workerTranscriptId ?? '', task.id);
      const entries: ConversationEntry[] = list?.readAll() ?? [];

      if (entries.length === 0) return success(lines.join('\n'));

      const perEntryCap = isFull ? null : (maxChars ?? DEFAULT_MAX_CHARS);
      const requested = recent(list!, { offset: offset ?? 0, ...(!isFull && { limit: requestedLimit }) });
      // Render newest-first under the tool-output budget: if the requested
      // window cannot fit, the oldest entries are dropped and reported, so the
      // meta can never claim more than the caller actually sees.
      const rendered = renderEntriesFitting(
        requested.entries,
        requested.startIndex,
        { maxChars: perEntryCap, includeToolDetail: isFull },
        MAX_TRANSCRIPT_RESULT_CHARS - OUTPUT_OVERHEAD_CHARS,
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

      return success(lines.join('\n'));
    }, { maxResultChars: MAX_TRANSCRIPT_RESULT_CHARS }),
  });
}
