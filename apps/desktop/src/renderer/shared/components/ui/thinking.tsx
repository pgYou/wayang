import { useState, useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { Brain, ChevronRightIcon } from 'lucide-react';
import { cn } from '@/renderer/shared/lib/cn';
import { formatDuration } from '@/renderer/shared/lib/chat-metrics';
import { Collapse } from '@/renderer/shared/components/ui/collapse';
import './thinking.scss';

/**
 * LoadingDots — 跳动圆点加载指示器。
 */
export function LoadingDots({ className }: { className?: string }) {
  return (
    <div
      className={cn('wayang-loading-dots flex items-center gap-1 py-1', className)}
      aria-label="Loading"
    >
      <span className="inline-block size-1.5 animate-[pulse-dot_1.4s_ease-in-out_infinite] rounded-full bg-grey-6" />
      <span className="inline-block size-1.5 animate-[pulse-dot_1.4s_ease-in-out_0.2s_infinite] rounded-full bg-grey-6" />
      <span className="inline-block size-1.5 animate-[pulse-dot_1.4s_ease-in-out_0.4s_infinite] rounded-full bg-grey-6" />
    </div>
  );
}

export type ThinkingSemanticDOM = 'root' | 'header' | 'content';

export interface ThinkingProps {
  /** 思考内容 */
  children?: React.ReactNode;
  /** 状态标题文本（如 "深度思考中…"） */
  title?: React.ReactNode;
  /** 加载中状态 — true 展示默认加载动画，ReactNode 则自定义 */
  loading?: boolean | React.ReactNode;
  /**
   * 思考开始时刻（epoch ms）。进行中每秒重算「思考中 Xs」；晚挂载也不
   * 漂移（起点来自数据而非 mount 时间）。
   */
  startedAt?: number;
  /**
   * 完成态时长（entry `timing.durationMs`）。已知时「已思考 Xs」显示它
   * （历史会话直接可用）；未知（旧数据无 timing）降级为不带秒数的文案。
   */
  durationMs?: number;
  /** 默认是否展开（非受控） */
  defaultExpanded?: boolean;
  /** 是否展开（受控） */
  expanded?: boolean;
  /** 展开/折叠回调 */
  onExpand?: (expanded: boolean) => void;
  /** 语义化节点 className */
  classNames?: Partial<Record<ThinkingSemanticDOM, string>>;
  /** 根节点 className */
  className?: string;
}

/**
 * 思考耗时状态机：
 * - 进行中（active）：elapsed = now - startedAt（缺省 mount 时刻），每 500ms tick（对齐刻度）；
 * - 同一 mount 内 active→false：定时器已停，定格在最后的 tick；若此刻
 *   durationMs（权威记录）已到，覆盖为它；
 * - 挂载即完成态：elapsed = durationMs（无则 null——不显示秒数）。
 */
/** 进行中计时的刷新间隔：思考结束前每 500ms 看一次表。 */
export const THINKING_TICK_MS = 500;

function useThinkingElapsed(active: boolean, startedAt?: number, durationMs?: number): number | null {
  const [elapsed, setElapsed] = useState<number | null>(() =>
    active ? 0 : durationMs !== undefined ? durationMs : null,
  );
  const startRef = useRef(startedAt ?? Date.now());

  // 思考结束前每 500ms 刷一次。不能直接 setInterval(500)：那样第一次跳动落在挂载后 500ms，
  // 秒数的翻转和真实秒沿错开、最多拖后近一秒，看着像卡住。所以每次都算到「下一个 500ms 刻度」
  // 还有多久再排下一次——刻度对齐 startedAt，秒数一到就翻。
  useEffect(() => {
    if (!active) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = (): void => {
      const elapsedNow = Date.now() - startRef.current;
      setElapsed(elapsedNow);
      const wait = THINKING_TICK_MS - (elapsedNow % THINKING_TICK_MS);
      timer = setTimeout(tick, wait);
    };
    tick();
    return () => {
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [active]);

  // Same-mount completion: prefer the recorded duration over the last tick.
  const prevActiveRef = useRef(active);
  useEffect(() => {
    if (prevActiveRef.current && !active && durationMs !== undefined) {
      setElapsed(durationMs);
    }
    prevActiveRef.current = active;
  }, [active, durationMs]);

  return elapsed;
}

/**
 * Thinking — 可折叠思考过程展示，支持 loading 态、自定义 title。
 * loading 态下组件自己不画加载圆点（进行中指示统一由列表放在尾部），只变标题「思考中 Xs」。
 *
 * 折叠逻辑：
 * - 用户未操作过：按 defaultExpanded 决定初始状态；loading→true 时自动展开；loading→false（reasoning 结束）时自动收起
 * - 用户操作过（点击了折叠/展开）：始终以用户操作结果为准，不再自动收起/展开
 *
 * 默认标题带耗时：进行中「思考中 Xs」（每 500ms 刷新，秒数到点就翻），完成「已思考 Xs」
 * （durationMs 未知的历史数据退化为「已思考」）。显式 title 传入时完全优先。
 */
export function Thinking({
  children,
  title,
  loading = false,
  startedAt,
  durationMs,
  defaultExpanded,
  expanded: expandedProp,
  onExpand,
  classNames = {},
  className,
}: ThinkingProps) {
  const isControlled = expandedProp !== undefined;
  const [internalExpanded, setInternalExpanded] = useState(defaultExpanded);
  const expanded = isControlled ? expandedProp : internalExpanded;

  const userInteractedRef = useRef(false);

  // 内容区限高、超出滚动。进行中推理是流式长出来的：跟着最新一行走（像日志尾巴），
  // 用户往上翻了就不打扰；结束后归零，下次展开从头看。
  const contentRef = useRef<HTMLDivElement>(null);
  const stickToBottomRef = useRef(true);

  const onContentScroll = useCallback((event: React.UIEvent<HTMLDivElement>) => {
    const el = event.currentTarget;
    stickToBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
  }, []);

  useLayoutEffect(() => {
    const el = contentRef.current;
    if (!el) return;
    if (loading) {
      if (stickToBottomRef.current) el.scrollTop = el.scrollHeight;
    } else {
      el.scrollTop = 0;
      stickToBottomRef.current = true;
    }
  }, [loading, children]);

  useEffect(() => {
    if (isControlled || userInteractedRef.current) return;

    if (loading) {
      if (!expanded) {
        setInternalExpanded(true);
        onExpand?.(true);
      }
    } else {
      if (expanded) {
        setInternalExpanded(false);
        onExpand?.(false);
      }
    }
  }, [loading]);

  const toggleExpand = useCallback(() => {
    userInteractedRef.current = true;
    const next = !expanded;
    if (!isControlled) {
      setInternalExpanded(next);
    }
    onExpand?.(next);
  }, [expanded, isControlled, onExpand]);

  // 耗时状态机（hook 必须先于下面的条件 return）。
  const elapsed = useThinkingElapsed(Boolean(loading), startedAt, durationMs);

  const hasContent = children !== undefined && children !== null && children !== '';
  if (!hasContent && !loading) return null;

  // 加载指示不在这里画：列表统一在自己的尾部放 LoadingDots。loading 只管标题、耗时和自动展开；
  // 传 ReactNode 时仍作为加载区内容渲染。
  const loadingContent: React.ReactNode = loading === true ? null : loading || null;

  // 默认标题：进行中「思考中 Xs」（每秒更新）；完成「已思考 Xs」——历史
  // 数据无 timing（elapsed=null）时退化为不带秒数的「已思考」。
  const defaultTitle = loading
    ? `思考中 ${formatDuration(elapsed ?? 0)}`
    : elapsed !== null
      ? `已思考 ${formatDuration(elapsed)}`
      : '已思考';
  const resolvedTitle = title ?? defaultTitle;

  return (
    <div
      className={cn(
        'wayang-thinking flex flex-col rounded-lg',
        className,
        classNames.root,
      )}
    >
      {/* Header — 可点击折叠/展开。与时间线的行头是同一个形式（line-parts 的行头按钮）：
          语义图标在最前（思考 = 大脑，进行中带进行色），文字，折叠箭头跟在文字后面；
          24px 高、hover 只把字色转成前景色（不铺底色，行内子元素都不自带灰色、跟着行色走），
          负外边距让静止时与行左缘对齐。 */}
      <button
        type="button"
        className={cn(
          'wayang-thinking-header -mx-2 inline-flex h-6 cursor-pointer items-center gap-2 rounded-md px-2 text-left text-[13px] text-muted-foreground transition-colors hover:text-foreground',
          classNames.header,
        )}
        onClick={toggleExpand}
        aria-expanded={expanded ?? false}
      >
        <Brain className={cn('size-3 shrink-0', Boolean(loading) && 'text-sky')} />
        <span className="select-none">{resolvedTitle}</span>
        <ChevronRightIcon
          className={cn(
            'size-3 shrink-0 transition-transform duration-200',
            expanded && 'rotate-90',
          )}
        />
      </button>

      {/* Content — 折叠/展开；限高，超出在框内滚动 */}
      <Collapse open={expanded ?? false} className="wayang-thinking-content">
        <div
          ref={contentRef}
          onScroll={onContentScroll}
          data-testid="thinking-content"
          className={cn(
            'mx-2 mb-2 max-h-60 overflow-y-auto rounded-sm border-l-2 border-border/60 bg-muted/40 px-3 py-2 text-xs leading-relaxed text-muted-foreground',
            classNames.content,
          )}
        >
          {hasContent && children}
          {loading && loadingContent}
        </div>
      </Collapse>
    </div>
  );
}
