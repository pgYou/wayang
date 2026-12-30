import { useNavigation } from '../timeline-navigation';
import { memo, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { TURN_BAR_MAX_SCALE, turnBarVisualState, type TurnDot } from '@/renderer/shared/lib/chat-metrics';
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/renderer/shared/components/ui/hover-card';
import { cn } from '@/renderer/shared/lib/cn';
import { useStopFollowing } from '../use-stop-following';
import './turn-nav.scss';

/**
 * TurnNav：聊天时间线左侧的轮次导航 rail
 *
 * - 每条 user 提问 = 一根横条，全部轮次按序均匀纵向堆叠（不按消息
 *   高度映射）；rail 垂直居中、上下各留 48px（轮次多时封顶于这个高度、
 *   自己滚动，不出界），滚动条不画；层级在输入卡片之上，下段与卡片
 *   同高时不被盖住；
 * - 固定行高虚拟滚动（@tanstack/react-virtual，行高 10px、overscan 6）：
 *   目录可达上千条，只挂载 rail 视口与 overscan 内的按钮——每根横条各带
 *   一个 HoverCard，全量挂载会让每次流式更新重渲染上千个 radix Root；
 * - 行高 10px、按钮 24×10 连续贴合无 gap——鼠标纵向滑动经过时 hover
 *   不断开；
 * - scroll active（视口内最靠上的 user 轮次）：只改颜色（前景色 +
 *   opacity .9），不改宽度；
 * - hover/focus「山峰」：悬停那根最长最亮（前景色、scaleX 2.6），邻近
 *   1–2 根按距离递减变长（1.7 / 1.25），不做阶梯式颜色渐变；横条固定
 *   左端向右伸长（origin-left），避免居中缩放造成长短错位；
 * - 入场：左移 6px 淡入，180ms ease-out，同批同时入场；只作用于横条的
 *   独立展示层，按钮命中区与纵向定位不动；
 * - hover 卡片：120ms 开 / 80ms 关，右侧弹出——第一段 user 提问，
 *   第二段所属轮次的 assistant 正文摘要；
 * - 点击跳转：对提问行锚点 scrollIntoView(block: 'start')；落点上方留多少
 *   由锚点自己的 scroll-margin-top 决定（chat-area，48px），这里不管偏移；
 * - 少于 2 条提问不显示。
 *
 * 动态值（虚拟行 translateY、山峰 opacity/scaleX）走 ref + effect 命令式
 * 注入——UI 纪律：JSX 不留内联样式（同 ContextRing 的 conic 先例）。
 */

const TURN_ANCHOR_ATTR = 'data-turn-uuid';

const RAIL_ROW_PX = 10;
const RAIL_OVERSCAN = 6;

export function anchorSelector(uuid: string): string {
  return `[${TURN_ANCHOR_ATTR}="${uuid}"]`;
}

interface TurnNavProps {
  items: readonly TurnDot[];
  /** The scrolling container that holds the turn anchors. */
  scrollContainer: HTMLElement | null;
  className?: string;
}

export function TurnNav({ items, scrollContainer, className }: TurnNavProps) {
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  /** 山峰焦点：hover/focus 到的那根；undefined = 无交互，回落 scroll active 色。 */
  const [focusIndex, setFocusIndex] = useState<number | undefined>(undefined);
  const railRef = useRef<HTMLDivElement>(null);
  const navigation = useNavigation();
  const stopFollowing = useStopFollowing();
  const getRailScrollElement = useCallback(() => railRef.current, []);
  const getRailItemKey = useCallback((index: number) => items[index]?.id ?? index, [items]);

  const railVirtualizer = useVirtualizer({
    count: items.length,
    estimateSize: () => RAIL_ROW_PX,
    getItemKey: getRailItemKey,
    getScrollElement: getRailScrollElement,
    overscan: RAIL_OVERSCAN,
  });
  const virtualRows = railVirtualizer.getVirtualItems();

  // Binary search the full directory, including unmounted turns. The current
  // turn (and short timelines) has no virtual address, so use its DOM anchor.
  useEffect(() => {
    if (!scrollContainer || items.length < 2) return;
    let frame = 0;
    const update = (): void => {
      const top = scrollContainer.scrollTop;
      const origin = scrollContainer.getBoundingClientRect().top;
      let lo = 0;
      let hi = items.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        const id = items[mid].id;
        const start = navigation?.current?.turnStart(id)
          ?? (scrollContainer.querySelector(anchorSelector(id))?.getBoundingClientRect().top ?? Infinity) - origin + top;
        if (start <= top + 48) lo = mid + 1;
        else hi = mid;
      }
      setActiveIndex(Math.max(0, lo - 1));
    };
    const schedule = (): void => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(update);
    };
    schedule();
    scrollContainer.addEventListener('scroll', schedule, { passive: true });
    return () => {
      scrollContainer.removeEventListener('scroll', schedule);
      cancelAnimationFrame(frame);
    };
  }, [items, scrollContainer, navigation]);

  // active 变化时把该条滚入 rail 自身视口（长目录下高亮条始终可见）。
  // 目录从 tail 一次扩展到上千项时，scrollToIndex 与 virtualizer 的测量
  // 更新处于同一个 commit，Chromium 可能合并 scroll 通知——补发一次只
  // 同步 rail observer，确保活动项对应的可视窗口立即挂载
  useEffect(() => {
    if (activeIndex === null || activeIndex < 0 || items.length < 2) return;
    railVirtualizer.scrollToIndex(activeIndex, { align: 'auto' });
    const element = railRef.current;
    if (!element) return;
    queueMicrotask(() => {
      if (railRef.current !== element) return;
      element.dispatchEvent(new Event('scroll'));
    });
  }, [activeIndex, items.length, railVirtualizer]);

  if (items.length < 2) return null;

  const jumpTo = (item: TurnDot): void => {
    if (navigation?.current?.jump('turn', item.id)) return;
    const el = scrollContainer?.querySelector(anchorSelector(item.id));
    if (!el) return;
    const reduceMotion =
      typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    // 点圆点 = 要离开底部去看早先的轮次，与上滚同义：先停掉吸底跟随再滚过去，不然跳转
    // 之后紧跟的流式片段会把列表拽回底部（跳转本身不是输入事件，锁认不出它）。
    stopFollowing();
    el.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
  };

  return (
    <nav
      aria-label="轮次导航"
      data-item-count={items.length}
      data-rendered-item-count={virtualRows.length}
      className={cn(
        'pointer-events-none absolute inset-y-0 left-3 z-30 w-6 transition-[opacity,transform,visibility] duration-150 ease-out motion-reduce:transition-none',
        className,
      )}
    >
      {/* rail 占满聊天区的高度、上下各留 48px（避开 header 的渐隐带），在输入卡片那一层
          照常延伸，不为卡片让位。nav 取 z-30：高于 composer 浮层（chat-page 的 z-20）、
          低于 popover / dialog（z-50）——rail 下段与卡片同高时不被盖住。滚动条不画
          （wayang-turn-nav-rail）。 */}
      <div
        ref={railRef}
        data-testid="turn-nav-rail"
        onPointerLeave={() => setFocusIndex(undefined)}
        onScroll={() => setFocusIndex(undefined)}
        className="wayang-turn-nav-rail pointer-events-auto absolute left-0 top-1/2 max-h-[calc(100%-6rem)] w-6 -translate-y-1/2 overflow-x-hidden overflow-y-auto py-1"
      >
        <RailSpacer totalSize={railVirtualizer.getTotalSize()}>
          {virtualRows.map((virtualRow) => {
            const item = items[virtualRow.index];
            if (!item) return null;
            return (
              <TurnNavItem
                key={virtualRow.key}
                item={item}
                index={virtualRow.index}
                itemCount={items.length}
                start={virtualRow.start}
                active={virtualRow.index === activeIndex}
                focusIndex={focusIndex}
                onFocus={setFocusIndex}
                onJump={() => jumpTo(item)}
              />
            );
          })}
        </RailSpacer>
      </div>
    </nav>
  );
}

/**
 * 撑高容器：高度 = virtualizer 总尺寸（动态值，命令式注入）。只渲染
 * 可视窗口与 overscan 内的虚拟行，DOM 按钮数不再等于目录总数。
 */
const RailSpacer = memo(function RailSpacer({ totalSize, children }: { totalSize: number; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.style.height = `${totalSize}px`;
  }, [totalSize]);
  return (
    <div ref={ref} className="relative w-6">
      {children}
    </div>
  );
});

interface TurnNavItemProps {
  item: TurnDot;
  index: number;
  /** Total directory size (aria-setsize — the DOM holds only the virtual window). */
  itemCount: number;
  /** The virtualizer's computed top offset (px). */
  start: number;
  active: boolean;
  focusIndex: number | undefined;
  onFocus: (index: number | undefined) => void;
  onJump: () => void;
}

const TurnNavItem = memo(function TurnNavItem({
  item,
  index,
  itemCount,
  start,
  active,
  focusIndex,
  onFocus,
  onJump,
}: TurnNavItemProps) {
  const rowRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLSpanElement>(null);

  // 虚拟行纵向定位（translateY）命令式注入。
  useEffect(() => {
    if (rowRef.current) rowRef.current.style.transform = `translateY(${start}px)`;
  }, [start]);

  const visual = turnBarVisualState(index, focusIndex ?? null);
  // 无交互焦点且为 scroll active：横条用前景色强调；交互中山峰接管配色。
  const showScrollActiveColor = focusIndex === undefined && active;
  const peak = visual.colorTone === 'focus';

  // 山峰动态值（opacity / scaleX）命令式注入：仅在相关输入变化时写。
  useEffect(() => {
    const el = barRef.current;
    if (!el) return;
    el.style.transform = `scaleX(${Math.min(visual.scaleX, TURN_BAR_MAX_SCALE)})`;
    el.style.opacity = String(
      showScrollActiveColor ? 0.9 : item.running ? Math.max(visual.opacity, 0.72) : visual.opacity,
    );
  }, [visual, showScrollActiveColor, item.running]);

  return (
    // 虚拟行容器：绝对定位 + translateY(start)（上方 effect 注入）；命中区
    // 固定 24×10，入场位移与山峰缩放都在内层，不改变纵向定位。
    <div ref={rowRef} className="absolute left-0 top-0 h-2.5 w-6">
      <HoverCard openDelay={120} closeDelay={80}>
        <HoverCardTrigger asChild>
          <button
            type="button"
            data-nav-index={index}
            aria-current={active ? 'location' : undefined}
            aria-label={`跳到提问 ${index + 1}：${item.preview}`}
            aria-posinset={index + 1}
            aria-setsize={itemCount}
            onClick={onJump}
            onFocus={() => onFocus(index)}
            onBlur={() => onFocus(undefined)}
            onPointerEnter={() => onFocus(index)}
            onPointerLeave={() => onFocus(undefined)}
            className="flex h-2.5 w-6 cursor-pointer items-center justify-start rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
          >
            {/* 展示层独立入场动画（左移 6px 淡入 180ms），命中区与定位不动。 */}
            <span className="wayang-turn-nav-enter block" aria-hidden="true">
              <span
                ref={barRef}
                className={cn(
                  'block h-0.5 w-3 origin-left rounded-full transition-[opacity,transform,background-color] duration-150 ease-out motion-reduce:transition-none',
                  peak || showScrollActiveColor ? 'bg-foreground' : 'bg-grey-5',
                )}
              />
            </span>
          </button>
        </HoverCardTrigger>
        <HoverCardContent align="start" side="right" sideOffset={8} className="w-80 p-3">
          <div className="flex flex-col gap-2">
            <p className="line-clamp-2 whitespace-pre-line text-sm font-medium leading-5">{item.preview}</p>
            <p
              className={cn(
                'line-clamp-3 whitespace-pre-line text-sm leading-5',
                item.assistantPreview ? 'text-popover-foreground/80' : 'text-muted-foreground',
              )}
            >
              {item.assistantPreview ?? (item.running ? '回答生成中…' : '暂无回复')}
            </p>
          </div>
        </HoverCardContent>
      </HoverCard>
    </div>
  );
});
