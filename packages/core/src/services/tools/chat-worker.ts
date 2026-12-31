import { z } from 'zod';
import { defineTool, safeExecute } from './common';
import type { WorkerMessageDelivery } from '../task-execute-engine';

export interface ChatWorkerToolDeps {
  sendMessageToWorker: (workerId: string, message: string) => WorkerMessageDelivery;
}

export function chatWorkerTool(deps: ChatWorkerToolDeps) {
  return defineTool({
    description:
      'Send a message to a running worker. Use this to provide additional guidance, ' +
      'correct the worker\'s approach, or ask the worker to check something. ' +
      'Puppet reads at the next step. Claude Code receives guidance after a tool call or on a follow-up turn. ' +
      'For an active ACP worker this interrupts the current turn (including running tools) and resumes in the same session. ' +
      'Idle multi-stage workers read messages at the next stage.',
    parameters: z.object({
      workerId: z.string().describe('ID of the target worker'),
      message: z.string().describe('Message to send to the worker'),
    }),
    execute: safeExecute('chat_worker', async ({ workerId, message }) => {
      const status = deps.sendMessageToWorker(workerId, message);
      if (status === 'not_running') {
        return `[ERROR] Worker ${workerId} is not running (it may have just finished). ` +
          `Use get_worker_status("${workerId}") or read_worker_conversation("${workerId}") to inspect what it produced.`;
      }
      if (status === 'finished') {
        return `[ERROR] Worker ${workerId} has already finished; message not delivered. ` +
          `Use read_worker_conversation("${workerId}") / get_task_detail to inspect its output.`;
      }
      if (status === 'queued') {
        return `Message queued for worker ${workerId}. Claude Code can read it after a tool call or at turn end. ` +
          'Active ACP workers resume with queued guidance once the interrupted turn settles. Idle workers read it next stage.';
      }
      return `Message delivered to worker ${workerId} — it will be read at the worker's next step.`;
    }),
  });
}
