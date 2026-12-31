import { z } from 'zod';
import { defineTool } from './common';
import { controllerExecute, success, failure } from './controller-result';
import type { PermissionResolutionStatus } from '../permission/permission-transport';

export interface RespondPermissionToolDeps {
  respondPermission: (
    requestId: string,
    approved: boolean,
    reason?: string,
  ) => PermissionResolutionStatus;
}

export function respondPermissionTool(deps: RespondPermissionToolDeps) {
  return defineTool({
    description:
      'Respond to a worker\'s permission request. Approve to allow the operation, deny to reject it.',
    parameters: z.object({
      requestId: z.string().describe('The request ID from the permission_request signal'),
      approved: z.boolean().describe('true to approve, false to deny'),
      reason: z.string().optional().describe('Reason for denial (shown to worker)'),
    }),
    execute: controllerExecute('respond_permission', async ({ requestId, approved, reason }) => {
      // Every status is terminal (issue #69): the worker-side wait is either
      // settled by this call or was already released. The error branches tell
      // the controller WHICH terminal state the request reached so it stops
      // instead of retrying a response that can no longer be delivered.
      const status = deps.respondPermission(requestId, approved, reason);
      if (status === 'not-found') {
        return failure(`[ERROR] Permission request ${requestId} not found: no live worker is waiting on it (the id may be stale or belong to a finished worker). Do not retry.`, true);
      }
      if (status === 'already-resolved') {
        return failure(`[ERROR] Permission request ${requestId} was already responded to earlier. The duplicate response was ignored — the worker already continued with the first answer.`, true);
      }
      if (status === 'expired') {
        return failure(`[ERROR] Permission request ${requestId} expired (timed out waiting for a response). The worker already received a timeout error and moved on — no response is needed.`, true);
      }
      if (status === 'worker-closed') {
        return failure(`[ERROR] Permission request ${requestId} belongs to a worker that was aborted or shut down. Its wait was already cancelled — no response is needed.`, true);
      }
      return success(approved
        ? `Permission granted for request ${requestId}.`
        : `Permission denied for request ${requestId}: ${reason ?? 'No reason provided'}.`);
    }),
  });
}
