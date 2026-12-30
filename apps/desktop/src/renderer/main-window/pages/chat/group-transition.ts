import { flushSync } from 'react-dom';

let active: ViewTransition | undefined;

/** Animate visible rows from their old layout to the committed final layout. */
export function toggleGroupWithTransition(scroller: HTMLElement | null, update: () => void) {
  active?.skipTransition();
  if (!scroller || !document.startViewTransition || matchMedia('(prefers-reduced-motion: reduce)').matches) {
    update();
    return;
  }
  // 文档级快照脱离滚动容器的 overflow。按当前会话视口裁剪，兼容侧栏和顶部提示条。
  const root = document.documentElement;
  const { top, right, bottom, left } = scroller.getBoundingClientRect();
  const clip = `inset(${top}px ${window.innerWidth - right}px ${window.innerHeight - bottom}px ${left}px)`;
  root.style.setProperty('--conversation-clip', clip);
  root.classList.add('wayang-group-transition');
  const transition = document.startViewTransition(() => flushSync(update));
  active = transition;
  const interrupt = () => transition.skipTransition();
  window.addEventListener('resize', interrupt);
  scroller.addEventListener('wheel', interrupt, { passive: true });
  scroller.addEventListener('touchmove', interrupt, { passive: true });
  void transition.finished.finally(() => {
    window.removeEventListener('resize', interrupt);
    scroller.removeEventListener('wheel', interrupt);
    scroller.removeEventListener('touchmove', interrupt);
    if (active === transition) {
      active = undefined;
      root.classList.remove('wayang-group-transition');
      root.style.removeProperty('--conversation-clip');
    }
  });
}
