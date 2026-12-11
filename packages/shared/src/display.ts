/**
 * Host-agnostic display view models: one `DisplayItem` per conversation
 * entry / signal. Both hosts (CLI TUI, desktop renderer) re-export this
 * module from their own display modules — the rendering rules live here
 * exactly once, host-specific row components stay in each app.
 */

import type { ConversationEntry, PermissionRequestMeta, WorkerInquiryMeta } from '@wayang-ai/protocol/types/conversation';
import { EEntryType } from '@wayang-ai/protocol/types/conversation';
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
  compactMeta?: { summarizedTokenCount?: number };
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

/** Convert a persisted conversation entry to a single DisplayItem, or null for hidden entries (e.g. skip_reply). */
export function entryToDisplayItem(entry: ConversationEntry): DisplayItem | null {
  const base = {
    id: entry.uuid,
    timestamp: new Date(entry.timestamp).getTime(),
    read: true,
  };

  switch (entry.type) {
    case EEntryType.User:
      return { ...base, role: 'user', content: entry.message.content };

    case EEntryType.Assistant: {
      // Hide any entry that contains a skip_reply tool call
      const hasSkipReply = entry.toolCalls?.some(tc => tc.toolName === SKIP_REPLY_TOOL_NAME);
      if (hasSkipReply) return null;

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
        sections.push({
          kind: 'tool_call',
          id: tc.toolCallId,
          text: tc.arguments,
          toolName: tc.toolName,
        });
      }

      // Tool results (paired by toolCallId)
      for (const tr of entry.toolResults ?? []) {
        sections.push({
          kind: 'tool_result',
          id: tr.toolCallId,
          text: tr.output.value,
          toolName: tr.toolName,
          isError: tr.isError,
        });
      }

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
