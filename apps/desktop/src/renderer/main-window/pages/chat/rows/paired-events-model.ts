import { ESignalSubtype } from '@wayang-ai/protocol/types/conversation';
import type { DisplayItem } from '@/renderer/shared/lib/display';
import { pairToolSections, type PairedTool } from './paired-tool';

/**
 * 成对事件的「账本」（纯数据，行组件 paired-events 只管画）：
 * worker 发起 ⇄ controller 回应，两对——
 * - 提问：worker_inquiry 信号 ⇄ respond_inquiry；
 * - 权限申请：permission_request 信号 ⇄ respond_permission。
 *
 * 两半各在自己的入口渲染（信号行 / 工具行），靠 ChatArea 从时间线建出的
 * PairLookups 互相找到对方：回应行展开能看到原问题 / 原申请，请求行的状态
 * 也跟着回应走。
 */

/** The controller answering a worker's ask_question. */
export function isWorkerAnswerTool(toolName: string): boolean {
  return toolName === 'respond_inquiry';
}

/** The controller deciding a worker's permission request. */
export function isPermissionDecisionTool(toolName: string): boolean {
  return toolName === 'respond_permission';
}

/** The worker's question a respond_inquiry call answers (matched by inquiryId). */
export interface WorkerInquiryRef {
  inquiryId: string;
  question: string;
  context?: string;
  taskTitle?: string;
  workerType?: string;
  emoji?: string;
}

/** The worker's permission request a respond_permission call decides (matched by requestId). */
export interface PermissionRequestRef {
  requestId: string;
  toolName?: string;
  toolArgs?: Record<string, unknown>;
  description?: string;
  taskTitle?: string;
  workerType?: string;
  emoji?: string;
}

/** The controller's respond_inquiry / respond_permission call, as the request row sees it. */
export interface PairResponse {
  status: PairedTool['status'];
  /** respond_inquiry. */
  answer?: string;
  /** respond_permission. */
  approved?: boolean;
  reason?: string;
  /** Tool output once it came back (delivery note or the error). */
  resultText?: string;
}

/**
 * 一条成对事件行的状态——行头颜色的依据（图标与胶囊同色，不再另放状态图标）：
 * pending 等回应（时间线里还没有 respond_*，或它还在执行）/ ok 办成 / rejected 拒绝或
 * 送达失败 / expired 超时没等到答复。
 */
export type PairState = 'pending' | 'ok' | 'rejected' | 'expired';

export interface PairLookups {
  inquiries: ReadonlyMap<string, WorkerInquiryRef>;
  permissions: ReadonlyMap<string, PermissionRequestRef>;
  /** inquiryId → the controller's respond_inquiry (the latest one wins). */
  answers: ReadonlyMap<string, PairResponse>;
  /** requestId → the controller's respond_permission (the latest one wins). */
  decisions: ReadonlyMap<string, PairResponse>;
  /** inquiryIds that timed out before an answer came. */
  timedOut: ReadonlySet<string>;
}

export const EMPTY_PAIR_LOOKUPS: PairLookups = {
  inquiries: new Map(),
  permissions: new Map(),
  answers: new Map(),
  decisions: new Map(),
  timedOut: new Set(),
};

function parseJson(text: string | undefined): unknown {
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** inquiryId / answer of a respond_inquiry call, as far as they are well-formed. */
export function parseWorkerAnswer(callArgs?: string): { inquiryId?: string; answer?: string } {
  const args = parseJson(callArgs) as { inquiryId?: unknown; answer?: unknown } | undefined;
  return {
    inquiryId: typeof args?.inquiryId === 'string' ? args.inquiryId : undefined,
    answer: typeof args?.answer === 'string' ? args.answer : undefined,
  };
}

/** requestId / approved / reason of a respond_permission call, as far as they are well-formed. */
export function parsePermissionDecision(callArgs?: string): {
  requestId?: string;
  approved?: boolean;
  reason?: string;
} {
  const args = parseJson(callArgs) as { requestId?: unknown; approved?: unknown; reason?: unknown } | undefined;
  return {
    requestId: typeof args?.requestId === 'string' ? args.requestId : undefined,
    approved: typeof args?.approved === 'boolean' ? args.approved : undefined,
    reason: typeof args?.reason === 'string' && args.reason.trim() ? args.reason : undefined,
  };
}

/** Short handle of an id (`#` + last four), for telling same-looking events apart. */
export const shortHandle = (id: string): string => `#${id.slice(-4)}`;

/** 锚点键：请求行带着它（`data-pair`），回应行的跳转锚点凭它找回请求行。 */
export const pairKey = (kind: 'inquiry' | 'permission', id: string): string => `${kind}:${id}`;

/** A respond_inquiry call as the question row sees it. */
export function replyOfTool(tool: PairedTool): { inquiryId?: string; response: PairResponse } {
  const { inquiryId, answer } = parseWorkerAnswer(tool.callArgs);
  return { inquiryId, response: { status: tool.status, answer, resultText: tool.resultText } };
}

/** A respond_permission call as the request row sees it. */
export function decisionOfTool(tool: PairedTool): { requestId?: string; response: PairResponse } {
  const { requestId, approved, reason } = parsePermissionDecision(tool.callArgs);
  return { requestId, response: { status: tool.status, approved, reason, resultText: tool.resultText } };
}

/**
 * A request row's state. A timeout wins over whatever the controller tried
 * afterwards: the worker had already moved on when a late answer came back.
 */
export function requestState(response: PairResponse | undefined, timedOut = false): PairState {
  if (timedOut) return 'expired';
  if (!response) return 'pending';
  return responseState(response);
}

/** A respond_* call's state: still running reads as pending; a denial and a failed delivery both read as "rejected". */
export function responseState(response: Pick<PairResponse, 'status' | 'approved'>): PairState {
  if (response.status === 'loading') return 'pending';
  if (response.status === 'error' || response.approved === false) return 'rejected';
  return 'ok';
}

/**
 * A response the controller retried: the latest one wins — except that a delivery
 * which got through is never overwritten by one that bounced afterwards (a duplicate
 * answer comes back "already resolved"; the worker did get the first one).
 */
function recordResponse(map: Map<string, PairResponse>, id: string | undefined, response: PairResponse): void {
  if (!id) return;
  if (map.get(id)?.status === 'completed' && response.status === 'error') return;
  map.set(id, response);
}

/**
 * Index both halves of every pair across the timeline (conversation → streaming →
 * unread signals, in order). Requests are keyed by id on first sight.
 */
export function buildPairLookups(items: readonly DisplayItem[]): PairLookups {
  const inquiries = new Map<string, WorkerInquiryRef>();
  const permissions = new Map<string, PermissionRequestRef>();
  const answers = new Map<string, PairResponse>();
  const decisions = new Map<string, PairResponse>();
  const timedOut = new Set<string>();

  const context = (item: DisplayItem): Pick<PermissionRequestRef, 'taskTitle' | 'workerType' | 'emoji'> => ({
    taskTitle: item.taskTitle,
    workerType: item.workerType,
    emoji: item.emoji,
  });

  for (const item of items) {
    if (item.role === 'signal') {
      // A request is an immutable fact: the first entry that carries it wins (the
      // timeout signal repeats the question but not its context).
      const inquiry = item.inquiryMeta;
      if (inquiry && !inquiries.has(inquiry.inquiryId)) {
        inquiries.set(inquiry.inquiryId, {
          inquiryId: inquiry.inquiryId,
          question: inquiry.question,
          ...(inquiry.context !== undefined && { context: inquiry.context }),
          ...context(item),
        });
      }
      if (inquiry && item.subtype === ESignalSubtype.InquiryTimeout) timedOut.add(inquiry.inquiryId);
      const permission = item.permissionMeta;
      if (permission && !permissions.has(permission.requestId)) {
        permissions.set(permission.requestId, {
          requestId: permission.requestId,
          toolName: permission.toolName,
          toolArgs: permission.toolArgs,
          description: permission.description,
          ...context(item),
        });
      }
      continue;
    }
    if (item.role !== 'assistant') continue;
    for (const tool of pairToolSections(item.sections ?? [])) {
      if (isWorkerAnswerTool(tool.toolName)) {
        const { inquiryId, response } = replyOfTool(tool);
        recordResponse(answers, inquiryId, response);
      } else if (isPermissionDecisionTool(tool.toolName)) {
        const { requestId, response } = decisionOfTool(tool);
        recordResponse(decisions, requestId, response);
      }
    }
  }
  return { inquiries, permissions, answers, decisions, timedOut };
}
