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
}

export interface LocalTailItem extends DisplayItem {
  uuid: string;
  state: PendingInput['state'];
  error?: string;
}

export interface Reconciled {
  /** 待处理分区：带 UUID 的真实未读信号 + 点击时已知 busy 的本地待发项。 */
  pendingItems: DisplayItem[];
  /** 尾部普通正文：空闲路径点击、尚未观察到排队信号的本地待发项。 */
  tailItems: LocalTailItem[];
}

function uuidOf(sig: ControllerSignal): string | undefined {
  return sig.source === 'user' && sig.type === 'input' && isMessageUuid(sig.payload.uuid) ? sig.payload.uuid : undefined;
}

export function reconcileByUuid({ entries, unreadSignals, pending, committed }: ReconcileInput): Reconciled {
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

  const pendingItems: DisplayItem[] = [...legacyItems, ...uuidSignals.values()];
  const tailItems: LocalTailItem[] = [];
  for (const p of pending) {
    if (done.has(p.uuid) || uuidSignals.has(p.uuid)) continue;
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
      tailItems.push(item);
    }
  }
  return { pendingItems, tailItems };
}
