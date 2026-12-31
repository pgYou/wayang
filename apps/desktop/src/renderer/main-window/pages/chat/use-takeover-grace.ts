import { useEffect, useRef, useState } from 'react';

/**
 * issue #158 §3 空闲路径的接管宽限：`queued:false` 的本地尾行遇到同 U 的真实未读信号时，
 * 信号持续未读满 150ms（与「发送中…」同节奏）真实行才接管待处理分区；unread→read 两次
 * 推送之间分界线不闪一帧。信号已读或本地项消失即取消计时、撤回资格。
 */
export const TAKEOVER_GRACE_MS = 150;

export function useTakeoverGrace(pending: readonly { uuid: string; queued: boolean }[], realUuids: ReadonlySet<string>): ReadonlySet<string> {
  const key = pending.filter((p) => !p.queued && realUuids.has(p.uuid)).map((p) => p.uuid).join('\n');
  const [settled, setSettled] = useState<ReadonlySet<string>>(() => new Set());
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());

  useEffect(() => {
    const want = new Set(key === '' ? [] : key.split('\n'));
    const live = timers.current;
    for (const [uuid, timer] of live) {
      if (want.has(uuid)) continue;
      clearTimeout(timer);
      live.delete(uuid);
      setSettled((prev) => (prev.has(uuid) ? new Set([...prev].filter((u) => u !== uuid)) : prev));
    }
    for (const uuid of want) {
      // 计满的留在表里（句柄已失效），同一候选不重计。
      if (live.has(uuid)) continue;
      live.set(uuid, setTimeout(() => setSettled((prev) => new Set([...prev, uuid])), TAKEOVER_GRACE_MS));
    }
  }, [key]);

  useEffect(() => {
    const live = timers.current;
    return () => {
      for (const timer of live.values()) clearTimeout(timer);
      live.clear();
    };
  }, []);

  return settled;
}
