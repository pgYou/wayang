import { z } from 'zod';
import { SKIP_REPLY_TOOL_NAME } from '@wayang-ai/shared/tool-names';
import { defineTool, safeExecute } from './common';

/**
 * Skip-reply tool — allows the Controller to acknowledge a signal without
 * producing any user-visible output. UI skips rendering entries without
 * text; an entry with text renders its text (issue #96).
 */
export function skipReplyTool() {
  return defineTool({
    description: 'Acknowledge a signal without responding to the user. IMPORTANT: this tool terminates the turn immediately. You MUST NOT output any text in the same response — your response must contain ONLY this tool call. Text emitted alongside is shown to the user as a real reply and stays in the conversation context — while the task is still running, that announces a result before it exists. When you have something to tell the user, output text only and do not call this tool — a plain text reply ends the turn as well.',
    parameters: z.object({}),
    execute: safeExecute(SKIP_REPLY_TOOL_NAME, async () => {
      return '(skipped)';
    }),
  });
}
