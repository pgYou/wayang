import { z } from 'zod';
import { defineTool, safeExecute } from './common';
import {
  MAX_PROGRESS_CHARS,
  PROGRESS_FALLBACK_MS,
  validateProgressMessage,
} from '../agents/progress-fallback';

export interface UpdateProgressDeps {
  /** Report progress for the current task (message only; routed through the run's idle tracker). */
  reportProgress: (message: string) => void;
}

export function updateProgressTool(deps: UpdateProgressDeps) {
  return defineTool({
    description:
      `Report progress for the current task with one short message (at most ${MAX_PROGRESS_CHARS} characters) — while the task runs, this is the only thing the user sees. `
      + 'Call it when you enter a new phase, when a sub-deliverable lands, when you recover from an error, and whenever 10 tool calls have passed since your last report. '
      + 'A longer or empty message is rejected with an error and NOT reported — shorten it; the details belong in the done/fail report. '
      + `If nothing is reported for ${PROGRESS_FALLBACK_MS / 60_000} minutes, your latest text is reported once on your behalf.`,
    parameters: z.object({
      message: z
        .string()
        .describe(`Progress description (a non-empty string of at most ${MAX_PROGRESS_CHARS} characters; longer messages are rejected)`),
    }),
    execute: safeExecute('update_progress', async ({ message }) => {
      const error = validateProgressMessage(message);
      if (error) return error;
      deps.reportProgress(message);
      return `Progress reported: ${message}`;
    }),
  });
}
