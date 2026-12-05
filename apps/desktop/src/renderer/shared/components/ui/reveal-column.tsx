import { useLayoutEffect, useRef, useState, type ReactNode, type TransitionEvent } from 'react';
import { cn } from '@/renderer/shared/lib/cn';
import './reveal-column.scss';

export interface RevealColumnProps {
  /** 展开 / 收起。 */
  open: boolean;
  /** 展开后的宽度（px）。与 `widthVar` 二选一。 */
  width?: number;
  /**
   * 展开后的宽度来自这个 CSS 变量（含 `--`），比如为了让媒体查询按窗口宽度调它。
   * 栏和内容层的宽度都写 `var(…)`，变量一变两边一起跟着变。
   */
  widthVar?: string;
  /** 关掉过渡（拖拽调宽时）。 */
  instant?: boolean;
  className?: string;
  innerClassName?: string;
  children: ReactNode;
  testId?: string;
}

/**
 * 系统要「减少动态效果」：reveal-column.scss 把栏宽过渡关了，切换时不会有 transitionend，
 * 得和 instant 一样当场算到位（拖动区、裁切都挂在 settled 上，不能卡在过渡态）。
 */
function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
}

/**
 * 可展开的一栏：宽度在 0 ↔ width 之间缓动，同一行里的其他栏跟着平滑变窄、变宽。
 * 展开宽度可以给像素值，也可以给一个 CSS 变量名（随媒体查询变）。
 * 内容层宽度钉死，过渡中不重排，并钉在栏的右缘——展开时它原地不动，只是左缘逐渐露出来
 * （比容器宽时 margin-left: auto 会被当成 0，所以用绝对定位）。过渡期间裁掉溢出，展开
 * 到位后放开（卡片的阴影才不会被切）。首次挂载直接就是目标宽度，没有过渡。
 */
export function RevealColumn({ open, width, widthVar, instant = false, className, innerClassName, children, testId }: RevealColumnProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);
  const [settled, setSettled] = useState(true);
  const wasOpen = useRef(open);

  // 只在开合切换时进入「过渡中」；没有过渡（instant、减少动态效果）就当场算到位。
  useLayoutEffect(() => {
    if (wasOpen.current === open) return;
    wasOpen.current = open;
    setSettled(instant || prefersReducedMotion());
  }, [open, instant]);

  // 宽度是运行期的值：提交后、绘制前写到元素上，首次挂载不会从 auto 过渡。
  useLayoutEffect(() => {
    const openWidth = widthVar ? `var(${widthVar})` : `${width ?? 0}px`;
    if (rootRef.current) rootRef.current.style.width = open ? openWidth : '0px';
    if (innerRef.current) innerRef.current.style.width = openWidth;
  }, [open, width, widthVar]);

  const handleTransitionEnd = (event: TransitionEvent<HTMLDivElement>): void => {
    if (event.target === event.currentTarget && event.propertyName === 'width') setSettled(true);
  };

  return (
    <div
      ref={rootRef}
      data-testid={testId}
      data-open={open ? 'open' : 'closed'}
      data-settled={open && settled ? 'true' : 'false'}
      data-instant={instant ? 'true' : 'false'}
      className={cn('wayang-reveal-column', className)}
      onTransitionEnd={handleTransitionEnd}
    >
      <div ref={innerRef} className={cn('wayang-reveal-column__inner', innerClassName)}>
        {children}
      </div>
    </div>
  );
}
