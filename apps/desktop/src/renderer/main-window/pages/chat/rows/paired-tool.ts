import type { DisplaySection } from '@/renderer/shared/lib/display';

/**
 * One tool call paired with its result (assistant-row pairs them by toolCallId).
 * Shared by the generic tool line and the dedicated question / answer rows.
 */
export interface PairedTool {
  id: string;
  toolName: string;
  callArgs?: string;
  resultText?: string;
  isError?: boolean;
  status: 'loading' | 'completed' | 'error';
}

/** Pair a step's tool_call / tool_result sections by toolCallId, in first-seen order. */
export function pairToolSections(sections: DisplaySection[]): PairedTool[] {
  const map = new Map<string, PairedTool>();
  for (const s of sections) {
    if (s.kind === 'tool_call') {
      map.set(s.id, {
        id: s.id,
        toolName: s.toolName ?? 'tool',
        callArgs: s.text,
        status: 'loading',
      });
    } else if (s.kind === 'tool_result') {
      const existing = map.get(s.id);
      const status = s.isError ? 'error' : 'completed';
      if (existing) {
        existing.resultText = s.text;
        existing.isError = s.isError;
        existing.status = status;
      } else {
        map.set(s.id, {
          id: s.id,
          toolName: s.toolName ?? 'tool',
          resultText: s.text,
          isError: s.isError,
          status,
        });
      }
    }
  }
  return [...map.values()];
}
