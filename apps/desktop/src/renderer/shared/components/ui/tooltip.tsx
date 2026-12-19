import * as React from 'react';
import { createPortal } from 'react-dom';
import { cn } from '@/renderer/shared/lib/cn';

export interface TooltipProps {
  /** 完整内容。 */
  content: React.ReactNode;
  /** 用不上提示的时候（文字没有被截断）：包装层照常渲染，只是不响应悬停、不占 Tab 焦点。 */
  disabled?: boolean;
  /** 包装层的类名：尺寸约束（最宽多少）写在这里。 */
  className?: string;
  children: React.ReactNode;
}

/** 悬停多久再出，免得鼠标划过时一路闪。 */
const OPEN_DELAY_MS = 150;
/** 浮层和触发器之间的距离，以及离窗口边缘的最小距离。 */
const GAP = 8;
const EDGE = 8;

/**
 * 轻量文字提示：悬停或键盘聚焦在一段被截断的文字上时，在它上方浮出完整文本
 * （上方放不下就放下方）。仓库没有装 radix tooltip，这里自己定位：浮层经 Portal
 * 挂在 body 上（不受时间线滚动容器裁切），挂载后按触发器和自身的实际尺寸算出位置，
 * 命令式写进 style。Esc、滚动、窗口缩放都会关掉它。
 */
export function Tooltip({ content, disabled = false, className, children, ...rest }: TooltipProps) {
  const triggerRef = React.useRef<HTMLSpanElement>(null);
  const tipRef = React.useRef<HTMLDivElement>(null);
  const [open, setOpen] = React.useState(false);
  const timer = React.useRef<number | null>(null);

  const cancel = React.useCallback((): void => {
    if (timer.current === null) return;
    window.clearTimeout(timer.current);
    timer.current = null;
  }, []);
  const show = React.useCallback((): void => {
    cancel();
    timer.current = window.setTimeout(() => setOpen(true), OPEN_DELAY_MS);
  }, [cancel]);
  const hide = React.useCallback((): void => {
    cancel();
    setOpen(false);
  }, [cancel]);

  React.useEffect(() => cancel, [cancel]);

  // 先以不可见状态挂载，量出尺寸、定好位置再显示。
  React.useLayoutEffect(() => {
    const tip = tipRef.current;
    const trigger = triggerRef.current;
    if (!open || disabled || !tip || !trigger) return;
    const rect = trigger.getBoundingClientRect();
    const { width, height } = tip.getBoundingClientRect();
    const centered = rect.left + rect.width / 2 - width / 2;
    const left = Math.min(Math.max(centered, EDGE), Math.max(window.innerWidth - width - EDGE, EDGE));
    const top = rect.top - height - GAP >= EDGE ? rect.top - height - GAP : rect.bottom + GAP;
    tip.style.left = `${Math.round(left)}px`;
    tip.style.top = `${Math.round(top)}px`;
    tip.dataset.placed = 'true';
  }, [open, disabled, content]);

  React.useEffect(() => {
    if (!open) return;
    const close = (): void => setOpen(false);
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') close();
    };
    document.addEventListener('keydown', onKey);
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
    };
  }, [open]);

  return (
    <>
      <span
        ref={triggerRef}
        tabIndex={disabled ? undefined : 0}
        onPointerEnter={disabled ? undefined : show}
        onPointerLeave={disabled ? undefined : hide}
        onPointerCancel={disabled ? undefined : hide}
        onFocus={disabled ? undefined : () => setOpen(true)}
        onBlur={disabled ? undefined : hide}
        className={cn('inline-block min-w-0 max-w-full rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring/40', className)}
        {...rest}
      >
        {children}
      </span>
      {open && !disabled &&
        createPortal(
          <div
            ref={tipRef}
            role="tooltip"
            data-slot="tooltip"
            className="invisible fixed left-0 top-0 z-50 max-w-96 rounded-lg border border-border bg-popover px-3 py-1 text-[13px] leading-relaxed text-popover-foreground shadow-lg data-[placed=true]:visible"
          >
            {content}
          </div>,
          document.body,
        )}
    </>
  );
}
