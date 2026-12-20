import { z } from 'zod';
import { defineTool, safeExecute } from './common';

export interface DoneToolDeps {
  onComplete: (summary: string) => void;
}

export function doneTool(deps: DoneToolDeps) {
  return defineTool({
    description: 'Report task completion and end the run. The summary is the result the user reads: what changed, how it was verified, what is left over.',
    parameters: z.object({
      summary: z.string().describe('Completion summary: what changed, how it was verified, what is left over'),
    }),
    execute: safeExecute('done', async ({ summary }: { summary: string }) => {
      deps.onComplete(summary);
      return `Task completed: ${summary}`;
    }),
  });
}
