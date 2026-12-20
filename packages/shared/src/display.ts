/**
 * Host-agnostic display view models: one `DisplayItem` per conversation
 * entry / signal. Both hosts (CLI TUI, desktop renderer) re-export this
 * module from their own display modules — the rendering rules live here
 * exactly once, host-specific row components stay in each app.
 */

import type { ConversationEntry, PermissionRequestMeta, WorkerInquiryMeta } from '@wayang-ai/protocol/types/conversation';
import { EEntryType, ESignalSubtype, isCompactionSummary } from '@wayang-ai/protocol/types/conversation';
import type {
  ControllerSignal,
  InquiryTimeoutSignalPayload,
  PermissionRequestSignalPayload,
  WorkerInquirySignalPayload,
} from '@wayang-ai/protocol/types/signal';
import { getSignalField } from '@wayang-ai/protocol/types/signal';
import { SKIP_REPLY_TOOL_NAME } from './tool-names';

/** A section within an assistant step. */
export interface DisplaySection {
  /** Section kind. */
  kind: 'content' | 'reasoning' | 'tool_call' | 'tool_result';
  /** Unique id within the step (for tool sections: toolCallId). */
  id: string;
  /** Section text body. */
  text: string;
  toolName?: string;
  isError?: boolean;
}

/**
 * Unified display type for ChatArea.
 *
 * One DisplayItem = one ConversationEntry (1:1 mapping).
 * Assistant entries carry sub-sections for reasoning / tool calls / tool results.
 */
export interface DisplayItem {
  id: string;
  timestamp: number;
  read: boolean;
  role: 'user' | 'assistant' | 'signal' | 'system';
  /** Primary text content. */
  content: string;
  /** Assistant-only: ordered sub-sections within this step. */
  sections?: DisplaySection[];
  /** signal / system subtype discriminator. */
  subtype?: string;
  /** assistant-only: this step's output was truncated by a user interrupt (ESC). */
  interrupted?: boolean;
  /**
   * assistant-only: the step's recorded duration (entry `timing.durationMs`,
   * best-effort — absent on legacy entries). Powers the「已思考 Xs」label;
   * the live「思考中 Xs」ticks from `timestamp` instead.
   */
  thinkingMs?: number;
  /** system-only: compaction marker metadata — present iff this is a real compact marker. */
  compactMeta?: { summarizedTokenCount?: number; summaryEntryUuid?: string };
  /**
   * system-only: the summary a compaction produced, on its marker. The summary itself is a `user`
   * entry (the model reads it in the message flow) that renders nothing on its own — see
   * `entriesToDisplayItems`.
   */
  compactSummary?: string;
  isError?: boolean;
  /** Worker signal context: task and worker IDs. */
  taskId?: string;
  taskTitle?: string;
  workerId?: string;
  /** Worker type label (e.g. 'puppet', 'claude-code') for emoji resolution. */
  workerType?: string;
  /** Display emoji for the worker type. */
  emoji?: string;
  /** signal-only: structured permission-request data (permission_request subtype). */
  permissionMeta?: PermissionRequestMeta;
  /** signal-only: structured worker-inquiry data (worker_inquiry subtype). */
  inquiryMeta?: WorkerInquiryMeta;
}

/**
 * Convert a persisted conversation entry to a single DisplayItem, or null for
 * hidden entries — an assistant step with nothing to show: a pure skip_reply
 * step, or whitespace-only text with no tool calls.
 */
export function entryToDisplayItem(entry: ConversationEntry): DisplayItem | null {
  const base = {
    id: entry.uuid,
    timestamp: new Date(entry.timestamp).getTime(),
    read: true,
  };

  switch (entry.type) {
    case EEntryType.User:
      // A compaction summary rides as a user entry, but nobody typed it: it shows through its
      // marker (see `attachCompactionSummaries`), never as a message of the user's.
      if (isCompactionSummary(entry)) return null;
      return { ...base, role: 'user', content: entry.message.content };

    case EEntryType.Assistant: {
      // Hide a skip_reply entry that has no text; a mixed entry (text +
      // skip_reply) renders its text (issue #96).
      const hasSkipReply = entry.toolCalls?.some(tc => tc.toolName === SKIP_REPLY_TOOL_NAME);
      if (hasSkipReply && !entry.message.content?.trim()) return null;

      const sections: DisplaySection[] = [];

      // Reasoning (extended thinking). Providers may emit whitespace-only
      // reasoning on pure tool-call steps — skip it so no empty
      // "thinking:" row is rendered.
      if (entry.message.reasoning?.trim()) {
        sections.push({ kind: 'reasoning', id: 'reasoning', text: entry.message.reasoning.trim() });
      }

      // Main text content (whitespace-only content is skipped for the same reason)
      if (entry.message.content?.trim()) {
        sections.push({ kind: 'content', id: 'content', text: entry.message.content });
      }

      // Tool calls
      for (const tc of entry.toolCalls ?? []) {
        // skip_reply's tool call is a turn terminator, not something to render.
        if (tc.toolName === SKIP_REPLY_TOOL_NAME) continue;
        sections.push({
          kind: 'tool_call',
          id: tc.toolCallId,
          text: tc.arguments,
          toolName: tc.toolName,
        });
      }

      // Tool results (paired by toolCallId)
      for (const tr of entry.toolResults ?? []) {
        if (tr.toolName === SKIP_REPLY_TOOL_NAME) continue;
        sections.push({
          kind: 'tool_result',
          id: tr.toolCallId,
          text: tr.output.value,
          toolName: tr.toolName,
          isError: tr.isError,
        });
      }

      // Nothing to show after all: whitespace-only text, no tool sections. Hide
      // the step instead of handing back an item with no sections. The live
      // entry is published on the first chunk, which can be a bare "\n\n"; a
      // committed step can be empty the same way. An empty row is not free —
      // in a gapped list it adds a gap of its own, so the tail jumps whenever
      // such a row appears or goes. An interrupted step always carries text or
      // thinking (hasVisibleOutput); the guard only keeps its badge reachable.
      if (sections.length === 0 && !entry.interrupted) return null;

      return {
        ...base,
        role: 'assistant',
        content: entry.message.content,
        sections,
        interrupted: entry.interrupted,
        thinkingMs: entry.timing?.durationMs,
      };
    }

    case EEntryType.Signal:
      return { ...base, role: 'signal', subtype: entry.subtype, content: entry.content, taskId: entry.taskId, taskTitle: entry.taskTitle, workerId: entry.workerId, workerType: entry.workerType, emoji: entry.emoji, permissionMeta: entry.permissionMeta, inquiryMeta: entry.inquiryMeta };

    case EEntryType.System:
      return { ...base, role: 'system', subtype: entry.subtype, content: entry.content, compactMeta: entry.compactMeta };
  }
}

/** The text a compaction summary starts with, so readers (and the model) can tell it apart. */
export const COMPACT_SUMMARY_PREFIX = '[Conversation Summary]';

export { isCompactionSummary };

/** A summary without its leading marker line; summaries carried by the marker itself come back as they are. */
export function compactionSummaryText(text: string): string {
  return text.startsWith(COMPACT_SUMMARY_PREFIX) ? text.slice(COMPACT_SUMMARY_PREFIX.length).replace(/^\s+/, '') : text;
}

/**
 * Put each compaction summary on its marker. A marker carries the summary as its own text;
 * the ones written by 0.9.9 – 1.0.1 name a separate summary entry instead
 * (`compactMeta.summaryEntryUuid`). Items are reused as they are except the markers that
 * gain a summary.
 */
export function attachCompactionSummaries(
  items: readonly (DisplayItem | null)[],
  entries: readonly ConversationEntry[],
): (DisplayItem | null)[] {
  const byUuid = new Map(entries.map((entry) => [entry.uuid, entry] as const));
  return items.map((item) => {
    if (item === null || item.compactMeta === undefined) return item;
    const summaryUuid = item.compactMeta.summaryEntryUuid;
    const summary = summaryUuid === undefined ? undefined : byUuid.get(summaryUuid);
    if (summaryUuid === undefined) {
      // The summary is the marker's own text.
      return item.content ? { ...item, compactSummary: compactionSummaryText(item.content) } : item;
    }
    return summary !== undefined && summary.type === EEntryType.User && isCompactionSummary(summary)
      ? { ...item, compactSummary: compactionSummaryText(summary.message.content) }
      : item;
  });
}

/**
 * Conversation entries → display rows, in order (null where nothing is shown): the per-entry
 * mapping plus the one link between entries — a compaction's summary goes to its marker.
 */
export function entriesToDisplayItems(entries: readonly ConversationEntry[]): (DisplayItem | null)[] {
  return attachCompactionSummaries(
    entries.map(entryToDisplayItem),
    entries,
  );
}

/** SignalType → ESignalSubtype mapping. */
const signalSubtypeMap: Record<string, ESignalSubtype> = {
  completed: ESignalSubtype.WorkerCompleted,
  failed: ESignalSubtype.WorkerFailed,
  progress: ESignalSubtype.WorkerProgress,
  task_queued: ESignalSubtype.TaskQueued,
  worker_started: ESignalSubtype.WorkerStarted,
  heartbeat: ESignalSubtype.Heartbeat,
  cancelled: ESignalSubtype.WorkerFailed,
  task_cancelled: ESignalSubtype.TaskCancelled,
  permission_request: ESignalSubtype.PermissionRequest,
  worker_inquiry: ESignalSubtype.WorkerInquiry,
  inquiry_timeout: ESignalSubtype.InquiryTimeout,
  message_undelivered: ESignalSubtype.MessageUndelivered,
};

/** Convert an unread signal to a DisplayItem (always unread). */
export function signalToDisplayItem(signal: ControllerSignal): DisplayItem {
  const base = {
    id: signal.id,
    timestamp: signal.timestamp,
    read: false,
  };

  if (signal.type === 'input') {
    return {
      ...base,
      role: 'user',
      content: signal.payload.text,
    };
  }

  // Permission requests carry structured data (tool name + args) that the
  // generic summary/error/message content extraction below cannot reach.
  if (signal.type === 'permission_request') {
    const p = signal.payload as PermissionRequestSignalPayload;
    return {
      ...base,
      role: 'signal',
      subtype: ESignalSubtype.PermissionRequest,
      content: p.description,
      taskId: p.taskId,
      taskTitle: p.taskTitle,
      workerId: p.workerId,
      workerType: p.workerType,
      emoji: p.emoji,
      permissionMeta: {
        requestId: p.requestId,
        toolName: p.toolName,
        toolArgs: p.toolArgs,
        description: p.description,
      },
    };
  }

  // Worker inquiries carry the question as content plus structured meta for
  // matching a later respond_inquiry call.
  if (signal.type === 'worker_inquiry') {
    const p = signal.payload as WorkerInquirySignalPayload;
    return {
      ...base,
      role: 'signal',
      subtype: ESignalSubtype.WorkerInquiry,
      content: p.question,
      taskId: p.taskId,
      taskTitle: p.taskTitle,
      workerId: p.workerId,
      workerType: p.workerType,
      emoji: p.emoji,
      inquiryMeta: {
        inquiryId: p.inquiryId,
        question: p.question,
        ...(p.context !== undefined && { context: p.context }),
      },
    };
  }

  // A worker question that timed out: carry the question too, so the row can
  // say which one it was and match the later respond_inquiry.
  if (signal.type === 'inquiry_timeout') {
    const p = signal.payload as InquiryTimeoutSignalPayload;
    return {
      ...base,
      role: 'signal',
      subtype: ESignalSubtype.InquiryTimeout,
      content: p.question,
      taskId: p.taskId,
      taskTitle: p.taskTitle,
      workerId: p.workerId,
      workerType: p.workerType,
      emoji: p.emoji,
      inquiryMeta: { inquiryId: p.inquiryId, question: p.question },
    };
  }

  const subtype = signalSubtypeMap[signal.type] ?? ESignalSubtype.WorkerProgress;
  const content = getSignalField(signal, 'summary')
    ?? getSignalField(signal, 'error')
    ?? getSignalField(signal, 'message')
    ?? '';

  const taskId = getSignalField(signal, 'taskId');
  const taskTitle = getSignalField(signal, 'taskTitle');

  return {
    ...base,
    role: 'signal',
    subtype,
    content,
    taskId,
    workerId: getSignalField(signal, 'workerId'),
    workerType: getSignalField(signal, 'workerType'),
    emoji: getSignalField(signal, 'emoji'),
    taskTitle,
  };
}
