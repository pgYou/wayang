import { useCallback, useEffect, useRef, useState } from 'react';
import { EMPTY_CONVERSATION_STREAM, hasEarlier, type ConversationStream } from '@wayang-ai/shared/conversation-stream';
import { SLICE, workerConversationKey, workerConversationTarget } from '@/shared/ipc-contract';
import { wayang } from '@/renderer/shared/lib/wayang-api';
import { useConnectionStatus, useSliceValue, wayangStore } from '@/renderer/shared/lib/store';

/** How many entries a page carries (issue 124): the opening tail and each page fetched by scrolling up. */
export const CONVERSATION_PAGE_LIMIT = 200;

/**
 * 会话打开后的默认窗口（v1.1.1）：首屏仍是尾部一页 200，之后由 useBackgroundFill 在后台分批补到
 * 这么多条。每批就是 CONVERSATION_PAGE_LIMIT，复用同一个「加载更早」。想调窗口大小只改这一个数
 * （1000 = 首屏 200 + 4×200，见 docs/develop/desktop-v1.1.1/conversation-window-fill.md §3.1）。
 */
export const CONVERSATION_FILL_TARGET = 1000;
/** 尾部页落地后等多久取第一批：让首帧和吸底先出。 */
export const CONVERSATION_FILL_FIRST_DELAY_MS = 300;
/** 两批之间的间隔：上一批落地 + 一次完整重渲染之后再取下一批。 */
export const CONVERSATION_FILL_INTERVAL_MS = 200;
/** 硬上限（防死循环）：正常 4 批；1 MB 页截断让某批不足 200 时会多取几次，到这里封顶。 */
export const CONVERSATION_FILL_MAX_BATCHES = 8;

/** A `list_read` target: the controller's conversation, or one worker's. */
type ListRef = 'controller' | { worker: string };

function describe(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** The conversation held under `key` (empty until the first page arrives). */
function useConversationAt(key: string): ConversationStream {
  return useSliceValue<ConversationStream>(key) ?? EMPTY_CONVERSATION_STREAM;
}

/**
 * 取上一页，接在 `key` 这份对话的最前面（issue 124）。游标对不上（页面还在时换了会话）就放弃：
 * 什么都不接，下一次尾部快照会把列表整个换掉。
 */
function loadEarlierInto(key: string, list: ListRef, beforePrepend?: () => void): Promise<void> | null {
  const identity = wayangStore.getStatus();
  const stream = wayangStore.conversationOf(key);
  if (!hasEarlier(stream)) return null;
  return wayang
    .readList({ list, before: stream.before ?? undefined, limit: CONVERSATION_PAGE_LIMIT })
    .then((page) => {
      if (identity !== wayangStore.getStatus() || wayangStore.conversationOf(key).before !== stream.before) return;
      beforePrepend?.();
      wayangStore.prependConversation(key, page);
    })
    .catch(() => {
      // Stale cursor: nothing is prepended, and the next tail snapshot resets the list.
    });
}

/**
 * 「取上一页」的动作：同一时刻只取一页，在飞的时候再调是空操作。
 * 没有目标（还没选定 worker）时也是空操作。
 */
function useLoadEarlier(
  key: string,
  list: ListRef | null,
  onBusyChange?: (busy: boolean) => void,
): (beforePrepend?: () => void) => void {
  const inFlight = useRef(false);
  return useCallback((beforePrepend?: () => void) => {
    if (list === null || inFlight.current) return;
    const request = loadEarlierInto(key, list, beforePrepend);
    if (request === null) return; // nothing earlier to fetch: the gate stays open
    inFlight.current = true;
    onBusyChange?.(true);
    void request.finally(() => {
      inFlight.current = false;
      onBusyChange?.(false);
    });
  }, [key, list]);
}

/**
 * controller 的对话在页面侧的状态（issue 124）。已加载的记录和正在生成的那一条都在 store 里
 * （订阅先给尾部一页，之后只推增量）；这里加的是「往上翻」：列表顶部露出「加载更早」时按游标
 * 取上一页，接在最前面。
 */
export function useConversationStream(): {
  stream: ConversationStream;
  /** 还有没有更早的记录可以取。 */
  hasEarlier: boolean;
  /** 正在取上一页。 */
  loadingEarlier: boolean;
  /** 取上一页（没有更早的、或正在取的时候是空操作）。 */
  loadEarlier: (beforePrepend?: () => void) => void;
} {
  const stream = useConversationAt(SLICE.conversation);
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const loadEarlier = useLoadEarlier(SLICE.conversation, 'controller', setLoadingEarlier);
  return { stream, hasEarlier: hasEarlier(stream), loadingEarlier, loadEarlier };
}

export interface WorkerConversationState {
  /** 这个 worker 的对话：已加载的记录 + 正在生成的那一条。 */
  stream: ConversationStream;
  /** 第一页还没读回来。 */
  loading: boolean;
  /** 读完第一页后：server 找没找到这个 worker 的对话。 */
  found: boolean | undefined;
  /** 最近一次读取失败的原因（保留已读到的内容）。 */
  error: string | null;
  /** 还有没有更早的记录可以取。 */
  hasEarlier: boolean;
  /** 取上一页（没有更早的、或正在取的时候是空操作）。 */
  loadEarlier: (beforePrepend?: () => void) => void;
}

/**
 * 一个 worker 的对话（侧边页的数据源，issue 124）。挂上时让主进程去订阅这个 worker 的对话：
 * 先拿尾部一页，之后只收增量；worker 结束时 server 推一次收尾的尾部快照，订阅随之结束。不轮询。
 * worker 已经结束了也一样：订阅落空，尾部那一页照常读得到——对话比 worker 活得久。
 */
export function useWorkerConversation(workerId: string | null, archived = false): WorkerConversationState {
  const key = workerId === null ? '' : workerConversationKey(workerId);
  const live = useConversationAt(key);
  const {sessionId, connectionEpoch} = useConnectionStatus();
  const [loading, setLoading] = useState(workerId !== null);
  const [found, setFound] = useState<boolean | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  /** Whose opening page has landed; null before the first one. */
  const [landedFor, setLandedFor] = useState<string | null>(null);
  const loadEarlier = useLoadEarlier(key, workerId === null ? null : { worker: workerId });

  useEffect(() => {
    if (workerId === null) {
      setLoading(false);
      setFound(undefined);
      setError(null);
      return;
    }
    let disposed = false;
    setLoading(true);
    // 换了 worker：上一次读取的结果（找没找到、为什么失败）不属于这一个。
    setFound(undefined);
    setError(null);
    const opening = archived
      ? wayang.readList({list: {worker: workerId}, limit: CONVERSATION_PAGE_LIMIT}).then(page => ({page}))
      : wayang.subscribeWorkerConversation({ workerId, connectionEpoch, limit: CONVERSATION_PAGE_LIMIT });
    void opening
      .then(({ page }) => {
        if (disposed) return;
        // The opening page is applied like any snapshot: it lands under the
        // subscription's key, where the deltas that follow already go.
        wayangStore.applyState({ target: workerConversationTarget(workerId), path: 'conversation', data: page });
        setFound(page.found);
        setError(null);
        setLandedFor(workerId);
      })
      .catch((err: unknown) => {
        if (!disposed) setError(describe(err));
      })
      .finally(() => {
        if (!disposed) setLoading(false);
      });
    return () => {
      disposed = true;
      if (archived) return;
      // The last subscriber ends the server subscription.
      void (connectionEpoch === undefined ? wayang.unsubscribeWorkerConversation(workerId) : wayang.unsubscribeWorkerConversation(workerId, connectionEpoch)).catch(() => { /* server gone: it died with the server */ });
    };
    // A new server (reconnect, session switch) means a new subscription.
  }, [workerId, sessionId, connectionEpoch, archived]);

  // 换 worker（切 tab）时，新 worker 的第一页落地之前，列表还显示上一个 worker 的条目——不让
  // 列表闪成空白。读取失败也算到头：这时显示的是当前 worker 自己的（可能为空的）列表和失败原因，
  // 不能一直停在别人的对话上。订阅本身还活着，开头那一页晚些经推送到了，条目照常接上。
  // WorkerConversation 不随切换重挂载，读者停在哪儿就还在哪儿。
  const landed = landedFor === workerId || error !== null || live.entries.length > 0;
  /** 最近一个「第一页已落地」的 worker，和它当时显示的内容。 */
  const lastShown = useRef<{ workerId: string | null; stream: ConversationStream }>({ workerId: null, stream: EMPTY_CONVERSATION_STREAM });
  useEffect(() => {
    if (workerId !== null && landed) lastShown.current = { workerId, stream: live };
  }, [workerId, landed, live]);
  const stream = workerId === null
    ? EMPTY_CONVERSATION_STREAM
    : landed
      ? live
      : lastShown.current.stream;

  return { stream, loading, found, error, hasEarlier: hasEarlier(stream), loadEarlier };
}
