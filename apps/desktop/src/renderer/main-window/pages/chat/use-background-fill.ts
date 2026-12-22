import { useEffect, useRef } from 'react';
import {
  CONVERSATION_FILL_FIRST_DELAY_MS,
  CONVERSATION_FILL_INTERVAL_MS,
  CONVERSATION_FILL_MAX_BATCHES,
  CONVERSATION_FILL_TARGET,
} from './use-conversation-stream';

export interface BackgroundFillOptions {
  /** 会话身份：换了就整套重来（rehydrate 会清空列表，旧游标作废）。懒新会话时 server 会话还没建立，是 undefined。 */
  sessionId: string | undefined;
  /** 还有没有更早的记录可以取（到头为 false）。 */
  hasEarlier: boolean;
  /** 前台或后台有一批在飞：后台让路，等下一拍。 */
  loadingEarlier: boolean;
  /** 已加载的条数：尾部页落地（>0）才开始，到目标就停。 */
  loadedCount: number;
  /** 已加载的第一条的游标：批落地后看它动没动（不动 = 批失败）。 */
  cursor: string | null;
  /** 取一批。必须走带锚点的那条（usePrependAnchor），否则读者会跳一行。 */
  fill: () => void;
}

/**
 * 会话窗口后台补齐（v1.1.1，docs/develop/desktop-v1.1.1/conversation-window-fill.md §3.3）。
 *
 * 尾部页落地后 300ms 起，每隔 200ms 取一批，直到补到 CONVERSATION_FILL_TARGET、到头、封顶、
 * 或某批失败（落地后游标不动）。一条 setTimeout 链，不碰 store / IPC，只看传入的这几个值。
 * 取消：切会话 / 卸载 / 懒新会话（列表清空）；用户上滚**不取消**——前台那一批在飞时让路即可。
 */
export function useBackgroundFill(options: BackgroundFillOptions): void {
  const latest = useRef(options);
  useEffect(() => {
    latest.current = options;
  });

  const batches = useRef(0);
  /** 上一拍发出去的 fill 还在等它落地；落地前记下的游标。 */
  const fired = useRef(false);
  /** 发出去之后观察到过 loadingEarlier：说明这一批真的走了「取页」的动作。 */
  const sawBusy = useRef(false);
  const beforeAtFire = useRef<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const landed = options.loadedCount > 0;

  useEffect(() => {
    if (!landed) return; // 空会话（新会话 / 懒新会话）：不起 timer
    batches.current = 0;
    fired.current = false;
    sawBusy.current = false;
    const schedule = (step: () => void, delay: number): void => {
      timer.current = setTimeout(() => {
        timer.current = null;
        step();
      }, delay);
    };
    const stop = (): void => {
      if (timer.current !== null) clearTimeout(timer.current);
      timer.current = null;
    };
    const step = (): void => {
      const o = latest.current;
      // 有一批在飞（上一批后台的，或用户触顶/点按钮发起的前台批）：让路，等下一拍。
      if (o.loadingEarlier) {
        schedule(step, CONVERSATION_FILL_INTERVAL_MS);
        return;
      }
      if (fired.current) {
        // 真取过一次、落地后游标没动：批失败，不重试。
        if (sawBusy.current && o.cursor === beforeAtFire.current) return;
        fired.current = false;
      }
      if (!o.hasEarlier) return; // 到头
      if (o.loadedCount >= CONVERSATION_FILL_TARGET) return; // 到目标
      if (batches.current >= CONVERSATION_FILL_MAX_BATCHES) return; // 封顶
      beforeAtFire.current = o.cursor;
      sawBusy.current = false;
      fired.current = true;
      batches.current += 1;
      try {
        o.fill();
      } catch {
        return; // fill 自己炸了：视同批失败
      }
      schedule(step, CONVERSATION_FILL_INTERVAL_MS);
    };
    schedule(step, CONVERSATION_FILL_FIRST_DELAY_MS);
    return stop;
  }, [options.sessionId, landed]);

  useEffect(() => {
    if (options.loadingEarlier && fired.current) sawBusy.current = true;
  }, [options.loadingEarlier]);
}
