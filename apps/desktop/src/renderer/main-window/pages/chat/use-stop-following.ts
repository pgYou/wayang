import { createContext, useContext } from 'react';

/**
 * 「停止跟随」的能力经 context 下发（ChatArea 提供，useScrollLock 的 stopFollowing）。
 *
 * 调用方是两处程序化跳转：轮次导航圆点（parts/turn-nav）与成对事件的回跳锚点（rows/
 * paired-event-line 的 PairJump）。后者深在时间线里——要经 ConversationDisplayEntry → renderRow →
 * 成对事件行好几层 memo 行，逐层传 prop 得给每一行加一个 prop；context 的值引用稳定，
 * 行的 memo 不受影响。两处都在 scrollIntoView 之前调用：点一下要离开底部，与上滚手势同义，
 * 吸底 effect 在下一个流式片段到达时读到的是已置下的锁，列表不会被拽回底部。
 *
 * 没有 Provider（在时间线外单独渲染行，如测试）时是 no-op：跳转照常，只是没有跟随可停。
 */
export type StopFollowing = () => void;

const StopFollowingContext = createContext<StopFollowing | null>(null);
const noop = (): void => undefined;

export const StopFollowingProvider = StopFollowingContext.Provider;

export function useStopFollowing(): StopFollowing {
  return useContext(StopFollowingContext) ?? noop;
}
