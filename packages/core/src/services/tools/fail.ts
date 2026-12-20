import { z } from 'zod';
import { defineTool, safeExecute } from './common';

export interface FailToolDeps {
  onFail: (error: string) => void;
}

export function failTool(deps: FailToolDeps) {
  return defineTool({
    description: 'Report task failure and end the run. The error says why the task could not be completed, and what part was finished.',
    parameters: z.object({
      error: z.string().describe('Why the task could not be completed, and what part was finished'),
    }),
    execute: safeExecute('fail', async ({ error }: { error: string }) => {
      deps.onFail(error);
      return `Task failed: ${error}`;
    }),
  });
}
