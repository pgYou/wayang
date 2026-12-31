import { z } from 'zod';
import { FINISH_TURN_TOOL_NAME } from '@wayang-ai/shared/tool-names';
import { defineTool } from './common';
import { controllerExecute, success } from './controller-result';

export function finishTurnTool() {
  return defineTool({
    description: 'Request a silent end to this turn, alone or alongside tools whose results need no further reasoning. The runtime checks all results and outstanding requests first. Do not include user-facing text.',
    parameters: z.object({}).strict(),
    execute: controllerExecute(FINISH_TURN_TOOL_NAME, async () => success('Turn finish requested.')),
  });
}
