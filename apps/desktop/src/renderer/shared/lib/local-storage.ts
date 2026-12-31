/**
 * renderer localStorage 的两个小件（issue #158 审查追加，维护者简化设计）。
 *
 * - `browserStorage()`：拿得到就用，拿不到（没有 window、被禁）返回 `undefined`，调用方按「不落盘」处理。
 * - `createDebouncedWrite()`：写入防抖 200ms + 退出 flush——trailing 防抖，窗口内多次变更合并成一次写；
 *   页面退场（pagehide / beforeunload）时同步 flush，挂起的最后一次状态不丢在退出时
 *   （维护者原话「退出前存一下」）。一个 timer + 一个 flush，不引库。
 */

export type KeyValueStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export function browserStorage(): KeyValueStorage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

export interface DebouncedWrite {
  /** 有变更：窗口内重复调用只推迟，到点写一次。 */
  schedule(): void;
  /** 挂起的写立刻落盘（页面退出时自动调用；测试可直接调）。没有挂起的写则无事。 */
  flush(): void;
}

export function createDebouncedWrite(write: () => void, delayMs = 200): DebouncedWrite {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let listening = false;
  const flush = (): void => {
    if (timer === undefined) return;
    clearTimeout(timer);
    timer = undefined;
    write();
  };
  return {
    flush,
    schedule(): void {
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(flush, delayMs);
      // 首次有变更才挂退场监听：模块导入本身没有副作用（纯 node 测试环境没有 window）。
      if (!listening && typeof window !== 'undefined') {
        listening = true;
        window.addEventListener('pagehide', flush);
        window.addEventListener('beforeunload', flush);
      }
    },
  };
}
