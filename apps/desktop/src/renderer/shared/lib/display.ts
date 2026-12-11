import type { ControllerSignal, InquiryTimeoutSignalPayload, PermissionRequestSignalPayload, WorkerInquirySignalPayload } from '@wayang-ai/protocol/types/signal';
import { getSignalField } from '@wayang-ai/protocol/types/signal';
import { ESignalSubtype } from '@wayang-ai/protocol/types/conversation';
import type { DisplayItem } from '@wayang-ai/shared/display';

// Display view models and the entry conversion live in @wayang-ai/shared —
// the rendering rules are maintained exactly once for both hosts. This
// module keeps the desktop-side live signal conversion and re-exports the rest.
export type { DisplayItem, DisplaySection } from '@wayang-ai/shared/display';
export { entryToDisplayItem } from '@wayang-ai/shared/display';

/** SignalType → ESignalSubtype mapping. */
const signalSubtypeMap: Record<string, ESignalSubtype> = {
  completed: ESignalSubtype.WorkerCompleted,
  failed: ESignalSubtype.WorkerFailed,
  progress: ESignalSubtype.WorkerProgress,
  task_queued: ESignalSubtype.TaskQueued,
  worker_started: ESignalSubtype.WorkerStarted,
  heartbeat: ESignalSubtype.Heartbeat,
  cancelled: ESignalSubtype.WorkerFailed,
  task_cancelled: ESignalSubtype.TaskCancelled,
  permission_request: ESignalSubtype.PermissionRequest,
  worker_inquiry: ESignalSubtype.WorkerInquiry,
  inquiry_timeout: ESignalSubtype.InquiryTimeout,
  message_undelivered: ESignalSubtype.MessageUndelivered,
};

/** Convert an unread signal to a DisplayItem (always unread). */
export function signalToDisplayItem(signal: ControllerSignal): DisplayItem {
  const base = {
    id: signal.id,
    timestamp: signal.timestamp,
    read: false,
  };

  if (signal.type === 'input') {
    return {
      ...base,
      role: 'user',
      content: signal.payload.text,
    };
  }

  // Permission requests carry structured data (tool name + args) that the
  // generic summary/error/message content extraction below cannot reach.
  if (signal.type === 'permission_request') {
    const p = signal.payload as PermissionRequestSignalPayload;
    return {
      ...base,
      role: 'signal',
      subtype: ESignalSubtype.PermissionRequest,
      content: p.description,
      taskId: p.taskId,
      taskTitle: p.taskTitle,
      workerId: p.workerId,
      workerType: p.workerType,
      emoji: p.emoji,
      permissionMeta: {
        requestId: p.requestId,
        toolName: p.toolName,
        toolArgs: p.toolArgs,
        description: p.description,
      },
    };
  }

  // Worker inquiries carry the question as content plus structured meta for
  // matching a later respond_inquiry call.
  if (signal.type === 'worker_inquiry') {
    const p = signal.payload as WorkerInquirySignalPayload;
    return {
      ...base,
      role: 'signal',
      subtype: ESignalSubtype.WorkerInquiry,
      content: p.question,
      taskId: p.taskId,
      taskTitle: p.taskTitle,
      workerId: p.workerId,
      workerType: p.workerType,
      emoji: p.emoji,
      inquiryMeta: {
        inquiryId: p.inquiryId,
        question: p.question,
        ...(p.context !== undefined && { context: p.context }),
      },
    };
  }

  // A worker question that timed out: carry the question too, so the row can
  // say which one it was and match the later respond_inquiry.
  if (signal.type === 'inquiry_timeout') {
    const p = signal.payload as InquiryTimeoutSignalPayload;
    return {
      ...base,
      role: 'signal',
      subtype: ESignalSubtype.InquiryTimeout,
      content: p.question,
      taskId: p.taskId,
      taskTitle: p.taskTitle,
      workerId: p.workerId,
      workerType: p.workerType,
      emoji: p.emoji,
      inquiryMeta: { inquiryId: p.inquiryId, question: p.question },
    };
  }

  const subtype = signalSubtypeMap[signal.type] ?? ESignalSubtype.WorkerProgress;
  const content = getSignalField(signal, 'summary')
    ?? getSignalField(signal, 'error')
    ?? getSignalField(signal, 'message')
    ?? '';

  const taskId = getSignalField(signal, 'taskId');
  const taskTitle = getSignalField(signal, 'taskTitle');

  return {
    ...base,
    role: 'signal',
    subtype,
    content,
    taskId,
    workerId: getSignalField(signal, 'workerId'),
    workerType: getSignalField(signal, 'workerType'),
    emoji: getSignalField(signal, 'emoji'),
    taskTitle,
  };
}
