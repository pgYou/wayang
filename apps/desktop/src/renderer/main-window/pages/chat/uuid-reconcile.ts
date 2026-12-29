/**
 * issue #158 §3：生成展示项之前按消息 UUID 一次性对账。输入三路证据——正式记录（会话分页）、
 * 未读用户信号、本地待发表——输出每段该画哪些行。同一 UUID 每帧最多一行。
 */
import type { ControllerSignal, ConversationEntry } from '@wayang-ai/protocol';
import { isMessageUuid } from '@wayang-ai/protocol';
import type { DisplayItem } from '@/renderer/shared/lib/display';
import { signalToDisplayItem } from '@/renderer/shared/lib/display';
import type { PendingInput } from '@/renderer/shared/lib/pending-outbox';

export interface ReconcileInput {
  entries: readonly ConversationEntry[];
  unreadSignals: readonly ControllerSignal[];
  pending: readonly PendingInput[];
  /** UUIDs whose formal row was already seen (possibly outside the loaded page). */
  committed: ReadonlySet<string>;
  /**
   * 空闲路径的接管宽限：`queued:false` 本地尾行遇到同 U 的真实未读信号时，U 在此集合里
   * 真实行才接管待处理分区；不在则本地行留在尾部、真实行暂不画（两次推送间分界线不闪）。
   */
  settled: ReadonlySet<string>;
}

export interface LocalTailItem extends DisplayItem {
  uuid: string;
  state: PendingInput['state'];
  error?: string;
}

export interface Reconciled {
  /** 待处理分区：带 UUID 的真实未读信号 + 点击时已知 busy 的本地待发项。 */
  pendingItems: DisplayItem[];
  /** 尾部普通正文：空闲路径点击、尚未被真实信号接管的本地待发项。 */
  tailItems: LocalTailItem[];
}

function uuidOf(sig: ControllerSignal): string | undefined {
  return sig.source === 'user' && sig.type === 'input' && isMessageUuid(sig.payload.uuid) ? sig.payload.uuid : undefined;
}

/** UUIDs of the unread user input signals that carry one. */
export function realUnreadUuids(unreadSignals: readonly ControllerSignal[]): ReadonlySet<string> {
  const out = new Set<string>();
  for (const sig of unreadSignals) {
    const uuid = uuidOf(sig);
    if (uuid !== undefined) out.add(uuid);
  }
  return out;
}

export function reconcileByUuid({ entries, unreadSignals, pending, committed, settled }: ReconcileInput): Reconciled {
  const done = new Set(committed);
  for (const e of entries) if (e.type === 'user') done.add(e.uuid);

  const legacyItems: DisplayItem[] = [];
  const uuidSignals = new Map<string, DisplayItem>();
  for (const sig of unreadSignals) {
    const uuid = uuidOf(sig);
    if (uuid === undefined) {
      legacyItems.push(signalToDisplayItem(sig));
      continue;
    }
    if (done.has(uuid)) continue; // 正式记录优先：抑制同 U 的信号行
    uuidSignals.set(uuid, { ...signalToDisplayItem(sig), id: uuid });
  }

  const held = new Set<string>();
  const pendingItems: DisplayItem[] = [...legacyItems];
  const tailItems: LocalTailItem[] = [];
  for (const p of pending) {
    if (done.has(p.uuid)) continue;
    const real = uuidSignals.has(p.uuid);
    // 真实行接管：点击时已知 busy 的本地项立即让位；空闲路径的本地项等宽限计满。
    if (real && (p.queued || settled.has(p.uuid))) continue;
    const item: LocalTailItem = {
      uuid: p.uuid,
      id: p.uuid,
      timestamp: p.createdAt,
      read: false,
      role: 'user',
      content: p.text,
      state: p.state,
      error: p.error,
    };
    if (p.queued) {
      pendingItems.push(item);
    } else {
      // 宽限期内本地行留在尾部，同一 U 的真实行这一帧不画。
      if (real) held.add(p.uuid);
      tailItems.push(item);
    }
  }
  for (const [uuid, item] of uuidSignals) if (!held.has(uuid)) pendingItems.push(item);
  return { pendingItems, tailItems };
}
