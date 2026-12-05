import { useCallback, useEffect, type RefObject } from 'react';

/** 离底不超过这么多像素就算「在底部」：跟随的解锁线，也是回底按钮的显隐线。 */
const AT_BOTTOM_PX = 64;

/** 往上翻的按键。Space / PageDown / End / ArrowDown 是往下翻，不会离开底部。 */
const UPWARD_KEYS = new Set(['PageUp', 'ArrowUp', 'Home']);

/** 用户手势能让它滚起来的 overflow-y 取值。hidden / clip 不算：手势落在上面直接链到祖先。 */
const SCROLLABLE_OVERFLOW_Y = new Set(['auto', 'scroll', 'overlay']);

/** 按键落在输入控件里是编辑操作（输入框里的 ↑ / Home），不是在翻列表。 */
function isEditableTarget(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
}

function distanceToBottom(el: HTMLElement): number {
  return el.scrollHeight - el.scrollTop - el.clientHeight;
}

/**
 * 手势是不是冲着 scroller 本身来的。落在它里面某个自己也能滚的块（思考框正文、展开的详情行、
 * 代码块）上时：那块往上还能滚，这一下就归它——容器自己不动，不能锁（锁了也不会有容器的
 * scroll 事件来解：人明明在底部，跟随却停了、回底按钮也不出现）；那块已经到顶，浏览器会把滚动
 * 链交给容器，才算容器手势。所以行内块不加 overscroll-behavior: contain——加了之后到顶不再
 * 链给容器，这里却仍会把它当成容器手势去锁。
 * upward 为 false 表示方向未知（按下滚动条）：中间夹着任何可滚的块就不算容器手势。
 */
function reachesScroller(target: EventTarget | null, scroller: HTMLElement, upward: boolean): boolean {
  for (let node = target instanceof Element ? target : null; node && node !== scroller; node = node.parentElement) {
    if (!(node instanceof HTMLElement) || node.scrollHeight <= node.clientHeight) continue;
    if (!SCROLLABLE_OVERFLOW_Y.has(getComputedStyle(node).overflowY)) continue;
    if (!upward || node.scrollTop > 0) return false;
  }
  return true;
}

/**
 * 吸底跟随的「意图锁」：滚轮上滚、手指下滑、拖滚动条、PageUp / ArrowUp / Home——任一出现就
 * 同步置 pinnedRef.current = false。吸底 effect 开头读这个 ref 做早期返回；不经过 React 状态，
 * 手势与紧跟的流式片段之间没有陈旧窗口。
 *
 * 只认输入事件，scroll 事件不算：程序化压底也会触发 scroll，靠它判会把吸底误判成手势。
 * 解锁也归这里：scroll 事件「往下走并落回距底 ≤ 64px」才恢复跟随。方向不可省——触控板上滚的
 * 每一小步都还在 64px 内，只看距离的话手势后的第一个 scroll 事件就把锁解开，紧跟的流式片段
 * 立刻压回底部，用户被按在底部上滚不走。
 *
 * 返回 refreshAtBottom：内容在静止的读者脚下长高时离底距离变了却没有 scroll 事件，调用方在
 * 吸底 effect 里用它重算回底按钮的显隐。
 */
export function useScrollLock(
  scrollerRef: RefObject<HTMLElement | null>,
  pinnedRef: RefObject<boolean>,
  onAtBottom: (atBottom: boolean) => void,
): () => void {
  const refreshAtBottom = useCallback((): void => {
    const el = scrollerRef.current;
    if (el) onAtBottom(distanceToBottom(el) < AT_BOTTOM_PX);
  }, [scrollerRef, onAtBottom]);

  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;

    // 上一次已知的位置：手势置锁时和每个 scroll 事件之后都记，scroll 事件的走向相对它判。
    // 锁的时刻也记一次，是为了把「程序化压底已生效、它的 scroll 事件还没派发」的那段算进基准——
    // 否则用户的上滚会和那次压底合并成一个「往下走」的 scroll 事件。
    let lastTop = el.scrollTop;

    const onScroll = (): void => {
      const top = el.scrollTop;
      const movedDown = top > lastTop;
      lastTop = top;
      const atBottom = distanceToBottom(el) < AT_BOTTOM_PX;
      // 往下走并落回距底 ≤ 64px 才是回到底部；往上翻的那一下即使还在 64px 内也不是。
      if (atBottom && movedDown) pinnedRef.current = true;
      onAtBottom(atBottom);
    };

    // 内容没长过视口就翻不动，也就没有「往上翻」——不锁。否则在短会话上碰一下滚轮，
    // 之后新内容来了就不再跟随，而人明明还停在底部、连 scroll 事件都不会有来解锁。
    const lockIfScrollable = (event: Event, upward: boolean): void => {
      if (el.scrollHeight <= el.clientHeight || !reachesScroller(event.target, el, upward)) return;
      lastTop = el.scrollTop;
      pinnedRef.current = false;
    };

    let lastTouchY: number | null = null;
    const onWheel = (event: WheelEvent): void => {
      if (event.deltaY < 0) lockIfScrollable(event, true);
    };
    const onTouchStart = (event: TouchEvent): void => {
      lastTouchY = event.touches[0]?.clientY ?? null;
    };
    const onTouchMove = (event: TouchEvent): void => {
      const y = event.touches[0]?.clientY;
      // 手指往下走 = 内容往上翻。和上一个触点比而不是和起点比：手势中途折返也认得出来。
      if (y !== undefined && lastTouchY !== null && y > lastTouchY) lockIfScrollable(event, true);
      lastTouchY = y ?? null;
    };
    const onPointerDown = (event: PointerEvent): void => {
      // 拖滚动条：落点在滚动条槽里（offsetWidth 含滚动条，clientWidth 不含）。点内容不算——
      // 点一行复制代码不该把跟随停掉。
      const gutter = el.offsetWidth - el.clientWidth;
      if (gutter > 0 && event.clientX >= el.getBoundingClientRect().right - gutter) lockIfScrollable(event, false);
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (UPWARD_KEYS.has(event.key) && !isEditableTarget(event.target)) lockIfScrollable(event, true);
    };

    el.addEventListener('scroll', onScroll, { passive: true });
    el.addEventListener('wheel', onWheel, { passive: true });
    el.addEventListener('touchstart', onTouchStart, { passive: true });
    el.addEventListener('touchmove', onTouchMove, { passive: true });
    el.addEventListener('pointerdown', onPointerDown);
    el.addEventListener('keydown', onKeyDown);
    return () => {
      el.removeEventListener('scroll', onScroll);
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('pointerdown', onPointerDown);
      el.removeEventListener('keydown', onKeyDown);
    };
  }, [scrollerRef, pinnedRef, onAtBottom]);

  return refreshAtBottom;
}
