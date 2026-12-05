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
      `Report progress for the current task with one short message (at most ${MAX_PROGRESS_CHARS} characters). `
      + 'Use it only at moments the user would genuinely want to know about (new phase, sub-deliverable ready, error recovered). '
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
