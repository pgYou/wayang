import { memo, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from 'react';
import { CircleCheckIcon, CircleXIcon, FoldVerticalIcon } from 'lucide-react';
import { ESystemSubtype } from '@wayang-ai/protocol/types/conversation';
import type { DisplayItem } from '@/renderer/shared/lib/display';
import { cn } from '@/renderer/shared/lib/cn';
import { formatTokens } from '@/renderer/shared/lib/chat-metrics';
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/renderer/shared/components/ui/hover-card';
import { ScrollArea } from '@/renderer/shared/components/ui/scroll-area';
import { Tooltip } from '@/renderer/shared/components/ui/tooltip';
import { MarkdownContent } from '../markdown/markdown-content';

export interface SystemRowProps {
  item: DisplayItem;
  className?: string;
  /**
   * `pill`（默认）：居中胶囊条，给「已压缩上下文」这类短标记用的。
   * `result`：worker 会话里的收尾条目（任务结果 / 出错）——它们的内容是整段结果摘要，
   * 塞进胶囊就成了一个居中的大药丸；改成左对齐的一块：一行小标题 + 正文。
   * 其余子类型（压缩标记、提问记录…）不受影响，仍是胶囊。
   *
   * 基础行样式（`wayang-system-row` 外层 + `Pill` 胶囊）也从这里导出，ephemeral 的
   * `CompactionLifecycleRow` 复用，保证压缩三态视觉同一套。
   */
  variant?: 'pill' | 'result';
}

/** 居中胶囊最宽占对话列表宽度的多少；超出的文字截成省略号，不换行。 */
const PILL_MAX_WIDTH = 'max-w-[60%]';

/** 悬停浮层和触发器之间的距离。 */
const HOVER_GAP = 8;

/** 胶囊本体：单行，超出宽度显示省略号。尺寸约束在它外面那层。压缩生命周期行也用它（同一套基础样式 + 图标）。 */
export function Pill({ children, className, innerRef }: { children: ReactNode; className?: string; innerRef?: Ref<HTMLSpanElement> }) {
  return (
    <span ref={innerRef} className={cn('block truncate rounded-full bg-muted px-3 py-1', className)}>
      {children}
    </span>
  );
}

/**
 * 普通系统行：单行胶囊。文字被截掉时，悬停或键盘聚焦浮出全文；没被截断的短句
 * （比如「Response interrupted by user.」）不打扰。
 */
function PlainPill({ item }: { item: DisplayItem }) {
  const textRef = useRef<HTMLSpanElement>(null);
  const [truncated, setTruncated] = useState(false);
  useLayoutEffect(() => {
    const el = textRef.current;
    if (el) setTruncated(el.scrollWidth > el.clientWidth);
  }, [item.content]);
  return (
    <Tooltip
      content={<span className="whitespace-pre-wrap break-words">{item.content}</span>}
      disabled={!truncated}
      className={PILL_MAX_WIDTH}
      data-testid="system-pill"
    >
      <Pill innerRef={textRef} className={item.isError ? 'text-destructive' : undefined}>
        {item.content}
      </Pill>
    </Tooltip>
  );
}

/**
 * 压缩标记：一行带图标的标签，底色与普通系统行一致（维护者 12-22 指令：压缩三态不单独搞一套
 * 样式，统一 system single 行基础样式 + 图标，compaction-queue-mid-turn §8.4）。它是压缩的完成态，
 * 接管 ephemeral 的压缩生命周期行。压缩写下的摘要不单独占行（它不是用户发的消息），悬停标记时
 * 浮出一块带样式的面板看：标题 + 摘要正文，正文过长在面板里滚动。
 */
function CompactMarker({ item }: { item: DisplayItem }) {
  const tokens = item.compactMeta?.summarizedTokenCount;
  const label = tokens !== undefined ? `已压缩上下文 · ${formatTokens(tokens)} tokens` : '已压缩上下文';
  const summary = item.compactSummary;
  const pill = (
    <Pill>
      <span className="inline-flex items-center gap-2">
        <FoldVerticalIcon className="size-3.5 shrink-0" />
        {label}
      </span>
    </Pill>
  );
  if (!summary) {
    return (
      <div className={cn('min-w-0', PILL_MAX_WIDTH)} data-testid="compact-marker">
        {pill}
      </div>
    );
  }
  return (
    <HoverCard openDelay={150} closeDelay={100}>
      <HoverCardTrigger asChild>
        <div className={cn('min-w-0 cursor-default', PILL_MAX_WIDTH)} data-testid="compact-marker">
          {pill}
        </div>
      </HoverCardTrigger>
      <HoverCardContent
        align="center"
        side="top"
        sideOffset={HOVER_GAP}
        className="w-96 max-w-[min(24rem,80vw)] p-0"
        data-testid="compact-summary"
      >
        <div className="flex items-center gap-2 border-b border-border px-3 py-2 text-xs">
          <FoldVerticalIcon className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="font-medium text-foreground">已压缩上下文</span>
          {tokens !== undefined && (
            <span className="ml-auto text-muted-foreground">压缩了约 {formatTokens(tokens)} tokens</span>
          )}
        </div>
        {/* 一块预览的大小，不是整篇摘要：限高加在滚动视口上，视口自己 overflow 滚动，外层跟着它的高度走。 */}
        <ScrollArea className="[&>[data-slot=scroll-area-viewport]]:max-h-56">
          <div className="px-3 py-2 leading-relaxed text-foreground">
            <MarkdownContent content={summary} />
          </div>
        </ScrollArea>
      </HoverCardContent>
    </HoverCard>
  );
}

/** 系统提示行：居中单行胶囊（普通灰底；错误文本 destructive），或 worker 会话里的收尾块。 */
export const SystemRow = memo(function SystemRow({ item, className, variant = 'pill' }: SystemRowProps) {
  const terminal = item.subtype === ESystemSubtype.TaskResult || item.subtype === ESystemSubtype.Error;
  if (variant === 'result' && terminal) {
    const failed = item.subtype === ESystemSubtype.Error;
    return (
      <div className={cn('wayang-system-row flex flex-col gap-1 py-1', className)} data-variant="result">
        <div className={cn('flex items-center gap-2 text-[13px] text-muted-foreground', failed && 'text-destructive')}>
          {failed ? <CircleXIcon className="size-3 shrink-0" /> : <CircleCheckIcon className="size-3 shrink-0" />}
          <span>{failed ? '任务失败' : '任务结果'}</span>
        </div>
        {item.content && (
          <div className={cn('wrap-anywhere whitespace-pre-wrap text-sm leading-relaxed', failed ? 'text-destructive' : 'text-foreground')}>
            {item.content}
          </div>
        )}
      </div>
    );
  }
  return (
    <div className={cn('wayang-system-row flex items-center justify-center py-1 text-[13px] text-muted-foreground', className)}>
      {item.compactMeta !== undefined ? <CompactMarker item={item} /> : <PlainPill item={item} />}
    </div>
  );
});
