import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Activity } from 'lucide-react';
import type { DisplayItem } from '@/renderer/shared/lib/display';
import { cn } from '@/renderer/shared/lib/cn';
import { Collapse } from '@/renderer/shared/components/ui/collapse';
import { LINE_BUTTON_CLASS, LineChevron } from '../rows/line-parts';
import { scrollParent } from '../rows/paired-event-line';
import { REVEAL_ITEM_EVENT, signalGroupDuration, summarizeSignalGroup } from '../signal-groups';
import { useNow } from '../workers/use-now';
import './signal-group.scss';

/**
 * Signal 组：一行组头 + 展开后照常平铺的行（children 由 ChatArea 用现有的行组件渲染，
 * 不套卡片、不缩进）。
 *
 * - 组头与时间线的行头是同一个形式（line-parts 的行头按钮）：语义图标在最前（一段
 *   后台活动 = Activity），概要文字，折叠箭头跟在文字后面；
 * - 展开时组头吸顶：贴在 header 下沿那 24px 渐隐遮罩之下（滚动容器的 padding-top 正好
 *   24px），底色不透明，行从它下面滚过去；下面一条细分隔线。点一下收起；贴顶后往上铺一条
 *   页面底色的阴影，把遮罩与组头之间会漏出来的那半截行盖掉；
 * - 虚拟区的组员由列表独立挂载，组头只负责吸顶。普通布局下由 Collapse 裁切组员。
 */
export function SignalGroup({
  id,
  items,
  open,
  onOpenChange,
  live = false,
  children,
}: {
  /** 组 id（组内第一行的 id）：展开状态由 ChatArea 按它记。 */
  id: string;
  /** 组内的行——只用来算概要与历时；渲染走 children。 */
  items: DisplayItem[];
  open: boolean;
  onOpenChange: (id: string, open: boolean) => void;
  /**
   * 这一组还在进行中（ChatArea 只给时间线尾部的组）：「历时」从首行走到现在，每 500ms 一拍
   * （与思考框同节拍）；false 时定格在「末行 − 首行」，不挂定时器。tick 只重渲染组头自己，
   * children 是同一个 ReactNode，行不跟着重渲染。
   */
  live?: boolean;
  children: ReactNode;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  const [stuck, setStuck] = useState(false);
  const summary = useMemo(() => summarizeSignalGroup(items), [items]);
  const now = useNow(live, 500);
  // live：首行 → now（绝对时间现算，后台/休眠节流后恢复即准）；停表回到 末−首。
  // 不足 1 秒、时间戳不全不显示——两条口径都在 signalGroupDuration 里。
  const duration = useMemo(() => signalGroupDuration(items, live ? now : undefined), [items, live, now]);

  // 组里的行被要求「看见」（跳转锚点）时展开——事件从那一行冒泡上来。
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const reveal = (): void => onOpenChange(id, true);
    el.addEventListener(REVEAL_ITEM_EVENT, reveal);
    return () => el.removeEventListener(REVEAL_ITEM_EVENT, reveal);
  }, [id, onOpenChange]);

  // 贴顶检测（只在展开时有意义）：组头前放一个零高的哨兵，它越过滚动容器内容区的上沿，
  // 组头就是贴顶状态。贴顶时才往上铺一条页面底色的阴影（signal-group.scss），盖住 header
  // 渐隐遮罩与组头之间漏出来的行；没贴顶时那片区域是上一行的下半截，不能盖。
  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (!open || !sentinel || typeof IntersectionObserver === 'undefined') {
      setStuck(false);
      return;
    }
    const scroller = scrollParent(sentinel);
    // 内容区上沿 = 容器上沿 + 容器的 padding-top，组头就吸在这条线上。零高的目标在容器
    // 里交集比例恒为 1，不跨阈值就不回调——哨兵待在顶部那段内边距里时组头其实已经贴顶，
    // 所以用负的 rootMargin 把观察区的上沿收到内容区上沿，哨兵一越过就有回调。
    const inset = scroller ? Number.parseFloat(getComputedStyle(scroller).paddingTop) || 0 : 0;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry) return;
        const contentTop = (scroller?.getBoundingClientRect().top ?? 0) + inset;
        // 只认「在内容区上沿之上」：组还在视口下方时哨兵在观察区外，那不是贴顶。
        setStuck(entry.boundingClientRect.top < contentTop - 0.5);
      },
      { root: scroller, rootMargin: `-${inset}px 0px 0px 0px`, threshold: [0, 1] },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [open]);

  return (
    <div
      ref={rootRef}
      className={cn('wayang-signal-group flex flex-col', !children && 'wayang-signal-group-virtual')}
      data-testid="signal-group"
      data-state={open ? 'open' : 'closed'}
      data-live={live ? 'true' : 'false'}
    >
      <div ref={sentinelRef} aria-hidden className="h-0" />
      {/* 吸顶偏移为 0：滚动容器的 padding-top（24px）已经把组头顶在 header 下沿那 24px 渐隐
          遮罩之下（= 首行的静止位置）；Chromium 从内容区算 top，再给值就会往下多出一段。 */}
      <div
        data-testid="signal-group-bar"
        className={cn(
          'sticky top-0 z-5 bg-background',
          open && 'border-b border-border pb-1',
          stuck && 'wayang-signal-group-stuck',
        )}
      >
        <button
          type="button"
          data-testid="signal-group-toggle"
          aria-expanded={open}
          title={summary}
          onClick={() => onOpenChange(id, !open)}
          className={LINE_BUTTON_CLASS}
        >
          <Activity className="size-3 shrink-0" />
          <span className="min-w-0 truncate">{summary}</span>
          {duration && <span className="shrink-0 text-muted-foreground/70">· 历时 {duration}</span>}
          <LineChevron open={open} />
        </button>
      </div>
      {children && <Collapse open={open} className="wayang-signal-group-panel">
        <div className="flex flex-col gap-3 pt-3">{children}</div>
      </Collapse>}
    </div>
  );
}
