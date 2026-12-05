import { useEffect, type RefObject } from 'react';

/** 往上翻的按键。Space / PageDown / End / ArrowDown 是往下翻，不会离开底部。 */
const UPWARD_KEYS = new Set(['PageUp', 'ArrowUp', 'Home']);

/** 按键落在输入控件里是编辑操作（输入框里的 ↑ / Home），不是在翻列表。 */
function isEditableTarget(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
}

/**
 * 「用户要往上翻」的意图锁：滚轮上滚、手指下滑、拖滚动条、PageUp / ArrowUp / Home——
 * 任一出现就调 lock（调用方据此停掉吸底跟随）。
 *
 * 只认输入事件，scroll 事件不算：程序化压底也会触发 scroll，靠它判会把吸底误判成手势。
 * 解锁交给调用方的 scroll 处理（滚回距底 ≤ 64px 时恢复跟随）。
 */
export function useScrollLock(scrollerRef: RefObject<HTMLElement | null>, lock: () => void): void {
  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;

    // 内容没长过视口就翻不动，也就没有「往上翻」——不锁。否则在短会话上碰一下滚轮，
    // 之后新内容来了就不再跟随，而人明明还停在底部、连 scroll 事件都不会有来解锁。
    const lockIfScrollable = (): void => {
      if (el.scrollHeight > el.clientHeight) lock();
    };

    let lastTouchY: number | null = null;
    const onWheel = (event: WheelEvent): void => {
      if (event.deltaY < 0) lockIfScrollable();
    };
    const onTouchStart = (event: TouchEvent): void => {
      lastTouchY = event.touches[0]?.clientY ?? null;
    };
    const onTouchMove = (event: TouchEvent): void => {
      const y = event.touches[0]?.clientY;
      // 手指往下走 = 内容往上翻。和上一个触点比而不是和起点比：手势中途折返也认得出来。
      if (y !== undefined && lastTouchY !== null && y > lastTouchY) lockIfScrollable();
      lastTouchY = y ?? null;
    };
    const onPointerDown = (event: PointerEvent): void => {
      // 拖滚动条：落点在滚动条槽里（offsetWidth 含滚动条，clientWidth 不含）。点内容不算——
      // 点一行复制代码不该把跟随停掉。
      const gutter = el.offsetWidth - el.clientWidth;
      if (gutter > 0 && event.clientX >= el.getBoundingClientRect().right - gutter) lockIfScrollable();
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (UPWARD_KEYS.has(event.key) && !isEditableTarget(event.target)) lockIfScrollable();
    };

    el.addEventListener('wheel', onWheel, { passive: true });
    el.addEventListener('touchstart', onTouchStart, { passive: true });
    el.addEventListener('touchmove', onTouchMove, { passive: true });
    el.addEventListener('pointerdown', onPointerDown);
    el.addEventListener('keydown', onKeyDown);
    return () => {
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('pointerdown', onPointerDown);
      el.removeEventListener('keydown', onKeyDown);
    };
  }, [scrollerRef, lock]);
}
