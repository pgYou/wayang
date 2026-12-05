import { useCallback } from 'react';

/** 对话列容器：留白变量都维护在它上面（chat-page.scss）。 */
const COLUMN_SELECTOR = '.wayang-chat-column';

/**
 * 把输入栏浮层卡片（Composer / AskPanel）的实际高度写到对话列容器的 --composer-height 上：
 * 对话列表底部的留白（--chat-bottom，chat-page.scss）据此算——卡片长高（多行输入、换成
 * 回答面板）列表就多让出多少，最新一条始终不被盖住。
 *
 * 高度是运行期的测量值：ResizeObserver 观测卡片，命令式 setProperty 写到容器（容器经
 * closest 向上找，不靠 props 层层传），JSX 里不写 style。首帧还没测到时，容器一侧靠
 * var() 的 fallback（144px）顶着。
 *
 * 返回的是 ref 回调：卡片挂上就 observe，卸下（或 ref 换到别的元素）就 disconnect——
 * React 19 的 ref 回调返回清理函数即此意。
 */
export function useComposerHeight(): (card: HTMLElement | null) => void | (() => void) {
  return useCallback((card: HTMLElement | null) => {
    if (!card || typeof ResizeObserver === 'undefined') return;
    const column = card.closest<HTMLElement>(COLUMN_SELECTOR);
    if (!column) return;
    const observer = new ResizeObserver(() => {
      column.style.setProperty('--composer-height', `${Math.round(card.getBoundingClientRect().height)}px`);
    });
    observer.observe(card);
    return () => observer.disconnect();
  }, []);
}
