import { useEffect, useState } from 'react';

/**
 * 一个每秒走一下的「现在」：只给需要显示流逝时间的地方用（worker 卡片的「已运行 X」）。
 * `active` 为 false 时不走表也不触发重渲染。
 */
export function useNow(active: boolean, intervalMs = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(id);
  }, [active, intervalMs]);
  return now;
}
