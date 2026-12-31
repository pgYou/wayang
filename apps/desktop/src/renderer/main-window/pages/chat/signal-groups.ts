import { ESignalSubtype } from '@wayang-ai/protocol/types/conversation';
import { FINISH_TURN_TOOL_NAME, SKIP_REPLY_TOOL_NAME } from '@wayang-ai/shared/tool-names';
import type { DisplayItem } from '@/renderer/shared/lib/display';
import { isAskUserTool } from './rows/ask-records';
import { parsePermissionDecision, parseWorkerAnswer } from './rows/paired-events-model';

/**
 * Signal 组：时间线里「非用户、非正文」的连续段落——分组规则与组头概要
 * （desktop-app-design 会话流一节）。
 *
 * 用户读的是自己的消息和 controller 的正文；两者之间成片的 worker ⇄ controller 往来
 * （建任务、进度、权限审批、提问、完成）对用户是背景信息。连续的这类行归成一组，
 * 默认收起成一行概要（parts/signal-group），展开后照常平铺。
 *
 * 规则只看「这一行是什么」，不看它来自哪一步——纯派生，不改会话数据：
 * - 锚点行自己占位、把时间线切开：用户消息、有正文的 controller 输出、向用户提问的
 *   记录（ask_user_question）、系统错误行。后两类折起来容易漏掉；
 * - 其余都进组：worker 信号、只有工具调用或只有思考的 controller 步骤、非错误的系统行；
 * - 少于 MIN_GROUP 条的段落不成组：一条换成另一行灰字没有收益。
 *
 * 流式中的那一轮与待处理段不经过这里（ChatArea 单独渲染），永远不会被折进去。
 */

/** 时间线上的一段：单独一行，或一个 signal 组。`index` 是它在 items 里的下标（组是首行的）。 */
export type ConversationDisplayEntry =
  | { kind: 'row'; groupId?: string; item: DisplayItem; index: number }
  | { kind: 'group'; headerOnly?: boolean; id: string; items: DisplayItem[]; index: number };

/** 不进组的行：自己占位，并把前后切成不同的组。 */
export function isGroupAnchor(item: DisplayItem): boolean {
  if (item.role === 'user') return true;
  // 错误和提示（如「上下文还不需要压缩」，compaction-queue-mid-turn）要留在明面上；压缩标记也是——
  // 它是压缩留下的唯一一行（摘要在悬停它的浮层里）。其余系统行是背景。
  if (item.role === 'system') return item.subtype === 'error' || item.subtype === 'notice' || item.compactMeta !== undefined;
  if (item.role === 'assistant') {
    const sections = item.sections ?? [];
    if (sections.some((s) => s.kind === 'content')) return true;
    // controller 问用户的记录：哪怕这一步没写正文，也是用户要看、要答的。
    if (sections.some((s) => s.kind === 'tool_call' && isAskUserTool(s.toolName ?? ''))) return true;
  }
  return false;
}

/** 少于这么多条的段落不成组。 */
export const MIN_GROUP = 2;

/** 把时间线切成「行 / 组」交替的序列；顺序与 items 一致。组的 id 取组内第一行的 id——
 *  尾部的组不断追加时它不变，展开状态因此跟得住。 */
export function buildSignalGroups(items: DisplayItem[]): ConversationDisplayEntry[] {
  const displayEntries: ConversationDisplayEntry[] = [];
  let run: DisplayItem[] = [];
  let runStart = 0;
  const flush = (): void => {
    if (run.length >= MIN_GROUP) {
      displayEntries.push({ kind: 'group', id: run[0].id, items: run, index: runStart });
    } else {
      run.forEach((item, offset) => displayEntries.push({ kind: 'row', item, index: runStart + offset }));
    }
    run = [];
  };
  items.forEach((item, index) => {
    if (isGroupAnchor(item)) {
      flush();
      displayEntries.push({ kind: 'row', item, index });
      runStart = index + 1;
    } else {
      run.push(item);
    }
  });
  flush();
  return displayEntries;
}

/** 概要里的一类事件计数。 */
interface GroupCounts {
  approvals: number;
  tasksAdded: number;
  inquiries: number;
  timeouts: number;
  progress: number;
  completed: number;
  failed: number;
  cancelled: number;
  updated: number;
  chats: number;
  inspections: number;
  started: number;
  other: number;
}

/** 只读状态、不改任务的工具调用：概要里归为「查看状态」。 */
const INSPECT_TOOLS = new Set(['list_tasks', 'get_task_detail', 'get_worker_status', 'read_worker_conversation', 'query_signals']);

function countGroup(items: DisplayItem[]): GroupCounts {
  const c: GroupCounts = {
    approvals: 0, tasksAdded: 0, inquiries: 0, timeouts: 0, progress: 0, completed: 0, failed: 0,
    cancelled: 0, updated: 0, chats: 0, inspections: 0, started: 0, other: 0,
  };
  // 权限申请 / worker 提问与 controller 的回应是同一件事：按申请计一次。
  // 回应只认组里没有对应申请的（申请在别的组里），免得漏计。
  const permissionIds = new Set<string>();
  const inquiryIds = new Set<string>();
  for (const item of items) {
    if (item.role === 'signal') {
      if (item.permissionMeta) permissionIds.add(item.permissionMeta.requestId);
      if (item.inquiryMeta) inquiryIds.add(item.inquiryMeta.inquiryId);
    }
  }
  for (const item of items) {
    if (item.role === 'signal') {
      switch (item.subtype) {
        case ESignalSubtype.PermissionRequest: c.approvals += 1; break;
        case ESignalSubtype.WorkerInquiry: c.inquiries += 1; break;
        case ESignalSubtype.InquiryTimeout: c.timeouts += 1; break;
        case ESignalSubtype.WorkerProgress: c.progress += 1; break;
        case ESignalSubtype.WorkerCompleted: c.completed += 1; break;
        case ESignalSubtype.WorkerFailed: c.failed += 1; break;
        case ESignalSubtype.TaskCancelled: c.cancelled += 1; break;
        case ESignalSubtype.WorkerStarted:
        case ESignalSubtype.TaskQueued:
          c.started += 1;
          break;
        default:
          c.other += 1;
      }
      continue;
    }
    if (item.role !== 'assistant') {
      c.other += 1;
      continue;
    }
    for (const section of item.sections ?? []) {
      if (section.kind !== 'tool_call') continue;
      switch (section.toolName) {
        case 'add_task': c.tasksAdded += 1; break;
        case 'update_task': c.updated += 1; break;
        case 'cancel_task': c.cancelled += 1; break;
        case 'chat_worker': c.chats += 1; break;
        case 'respond_permission':
          if (!permissionIds.has(parsePermissionDecision(section.text).requestId ?? '')) c.approvals += 1;
          break;
        case 'respond_inquiry':
          if (!inquiryIds.has(parseWorkerAnswer(section.text).inquiryId ?? '')) c.inquiries += 1;
          break;
        case FINISH_TURN_TOOL_NAME:
        case SKIP_REPLY_TOOL_NAME:
          break;
        default:
          if (INSPECT_TOOLS.has(section.toolName ?? '')) c.inspections += 1;
          else c.other += 1;
      }
    }
  }
  return c;
}

/** 组头概要：按事件类别计数，「权限审批 → 添加任务 → 答复提问 → 进度上报 → 完成 / 失败 → 其余」。 */
export function summarizeSignalGroup(items: DisplayItem[]): string {
  const c = countGroup(items);
  const parts: string[] = [];
  if (c.approvals) parts.push(`处理 ${c.approvals} 次权限审批`);
  if (c.tasksAdded) parts.push(`添加 ${c.tasksAdded} 个任务`);
  if (c.inquiries) parts.push(`答复 ${c.inquiries} 次提问`);
  if (c.progress) parts.push(`${c.progress} 次进度上报`);
  if (c.completed) parts.push(`${c.completed} 个任务完成`);
  if (c.failed) parts.push(`${c.failed} 个任务失败`);
  if (c.cancelled) parts.push(`取消 ${c.cancelled} 个任务`);
  if (c.timeouts) parts.push(`${c.timeouts} 次提问超时`);
  if (c.updated) parts.push(`更新任务 ${c.updated} 次`);
  if (c.chats) parts.push(`给 worker 发消息 ${c.chats} 次`);
  if (c.inspections) parts.push(`查看状态 ${c.inspections} 次`);
  // 派发 / 启动只在组里没有「添加任务」时才提——同一批任务说两遍是噪音。
  if (c.started && !c.tasksAdded) parts.push(`${c.started} 个任务启动`);
  if (c.other) parts.push(`其他 ${c.other} 项`);
  if (parts.length === 0) parts.push(`${items.length} 条信号`);
  return parts.join('，');
}

/** 「历时」：组内首行到末行的时间，照参考图的写法（3 分 14 秒）。 */
export function formatGroupDuration(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  if (totalSeconds < 60) return `${totalSeconds} 秒`;
  const minutes = Math.floor(totalSeconds / 60);
  if (minutes < 60) return totalSeconds % 60 ? `${minutes} 分 ${totalSeconds % 60} 秒` : `${minutes} 分`;
  return `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分`;
}

/**
 * 组头的「历时」文案；不足 1 秒（同一秒内的事情，没有信息量）、时间戳不全或倒挂时不出。
 * `until` 给出时（走表中的 live 组）算「首行 → until」，否则「首行 → 末行」；两道门槛不变。
 */
export function signalGroupDuration(items: DisplayItem[], until?: number): string | undefined {
  const first = items[0]?.timestamp;
  const last = items[items.length - 1]?.timestamp;
  const span = (until ?? last ?? Number.NaN) - (first ?? Number.NaN);
  if (!Number.isFinite(span) || span < 1000) return undefined;
  return formatGroupDuration(span);
}

/* ------------------- 跳转锚点 ↔ 收起的组 ------------------- */

/** 一行想让自己被看见（成对事件的跳转锚点）时冒泡的事件：所在的折叠组听到就展开。 */
export const REVEAL_ITEM_EVENT = 'wayang:reveal-item';

/** 展开动画的时长（Collapse 的 300ms）加一点余量；没有动画事件时到点即继续。 */
const EXPAND_SETTLE_MS = 360;

/**
 * 这一行在收起的 signal 组里吗？在的话请组展开，返回「展开完成」的 Promise
 * （等动画走完，目标行的位置才稳定）；不在的话返回 null，调用方照常进行。
 */
export function revealGroupOf(row: HTMLElement): Promise<void> | null {
  const group = row.closest<HTMLElement>('.wayang-signal-group[data-state="closed"]');
  if (!group) return null;
  row.dispatchEvent(new CustomEvent(REVEAL_ITEM_EVENT, { bubbles: true }));
  return new Promise((resolve) => {
    let settled = false;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      group.removeEventListener('transitionend', finish);
      window.clearTimeout(timer);
      resolve();
    };
    const timer = window.setTimeout(finish, EXPAND_SETTLE_MS);
    group.addEventListener('transitionend', finish);
  });
}
