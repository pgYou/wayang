import { z } from 'zod';
import type { TaskDetail } from '@wayang-ai/protocol';
import { defineTool } from './common';
import { controllerExecute, success, failure } from './controller-result';

export interface UpdateTaskDeps {
  /** Update a pending task — returns true if found and updated. */
  updateTask: (taskId: string, updates: Partial<Pick<TaskDetail, 'description' | 'priority'>>) => boolean;
}

export function updateTaskTool(deps: UpdateTaskDeps) {
  return defineTool({
    description: 'Update a pending task description or priority',
    parameters: z.object({
      taskId: z.string().describe('Task ID to update'),
      description: z.string().optional().describe('New task description'),
      priority: z.enum(['normal', 'high']).optional().describe('New priority'),
    }),
    execute: controllerExecute('update_task', async ({ taskId, description, priority }) => {
      if (!description && !priority) {
        return failure('Nothing to update — provide description or priority');
      }
      const updated = deps.updateTask(taskId, { description, priority } as Partial<Pick<TaskDetail, 'description' | 'priority'>>);
      if (!updated) return failure(`Task ${taskId} not found or not in pending status`);
      return success(`Task ${taskId} updated`);
    }),
  });
}
