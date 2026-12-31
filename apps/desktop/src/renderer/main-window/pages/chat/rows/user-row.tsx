import { useRowExpansion } from '../use-row-expansion';
import { Fragment, memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { CheckIcon, CopyIcon } from 'lucide-react';
import type { DisplayItem } from '@/renderer/shared/lib/display';
import { FOLD_THRESHOLD_PX, formatMessageTime } from '@/renderer/shared/lib/chat-metrics';
import { Button } from '@/renderer/shared/components/ui/button';
import { cn } from '@/renderer/shared/lib/cn';
import { useSkillCatalog } from '../prompt-editor/use-skill-catalog';
import { splitForBubble } from '../prompt-editor/skill-token';
import { MentionChip } from './mention-chip';

export interface UserRowProps {
  item: DisplayItem;
  /**
   * `user`（默认）：controller 会话里的用户消息——右侧灰蓝气泡。
   * `prompt`：worker 会话里的任务说明（controller 对 worker 说的话）——左侧、淡灰底，
   * 超过 2 行就折叠：这里看的是 worker 做了什么，不是在读一条长消息。
   */
  variant?: 'user' | 'prompt';
}

/**
 * 两种形态的折叠参数。收起高度与 line-clamp 的截断高度对齐：正文 text-sm（14px）×
 * leading-relaxed（1.625）≈ 22.75px 一行，加上下 py-2（16px）——用户气泡收成 4 行：
 * 4 行 91 + 留白 16 = 107；prompt 2 行 61.5 取 62。
 * collapsedPx 远低于 thresholdPx：够不着阈值的消息不折叠，也就不能限高（见下方 layout effect）。
 */
const FOLD = {
  // actions：操作条的排布。气泡在右时「显示更多」贴气泡左缘、时间在右；气泡在左时镜像过来。
  user: { collapsedPx: 107, thresholdPx: FOLD_THRESHOLD_PX, clamp: 'line-clamp-4', row: 'justify-end', column: 'items-end', bubble: 'bg-sky-soft', actions: 'flex-row' },
  prompt: { collapsedPx: 62, thresholdPx: 63, clamp: 'line-clamp-2', row: 'justify-start', column: 'items-start', bubble: 'bg-grey-2', actions: 'flex-row-reverse' },
} as const;

/**
 * 用户消息行——右侧灰蓝气泡（sky 系特殊位：用户在场感）。
 * 长消息折叠（>300px 默认收起成 4 行）：`max-height 107px ↔ 测量高度` 高度缓动，
 * 省略号 line-clamp 延迟到收起动画结束后再上，避免内容瞬跳。够不着阈值的消息不折叠，
 * 也不限高——限高只会把它的末尾截掉，却没有「显示更多」可以点。
 * 气泡下操作条：一侧常驻「显示更多/收起」文本胶囊（对齐气泡内缘，小号灰字，
 * hover 恢复前景色 + 胶囊底），另一侧 hover 显示时间与复制。气泡在右时前者在左、后者在右；
 * 气泡在左（prompt）时镜像：时间与复制在左，「显示更多」在右。
 * 长串没有断点的英文（路径、commit hash）靠 wrap-anywhere 在任意处断行：气泡不会被顶宽。
 * Memoized：行组件接收 memo 化的稳定 item 引用，流式更新不重绘历史行。
 */
export const UserRow = memo(function UserRow({ item, variant = 'user' }: UserRowProps) {
  const fold = FOLD[variant];
  const contentRef = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState<number | null>(null);
  const [expanded, setExpanded] = useRowExpansion(item.id);
  const [clampOn, setClampOn] = useState(true);
  const [copied, setCopied] = useState(false);
  const clampTimer = useRef<number | undefined>(undefined);

  // 任务说明是「标题 / 空行 / 正文」：折叠时空行会白占一行、省略号孤零零落在那一行，
  // 所以收起时把多出来的空行并掉；展开后是原文。
  const text = variant === 'prompt' && !expanded ? item.content.replace(/\n{2,}/g, '\n') : item.content;

  // 消息里的 `@skill 名字`（issue 128 2.11）：名字在 skill 列表里才画成块，其余照原文。
  const { skills } = useSkillCatalog();
  const parts = useMemo(() => splitForBubble(text, (name) => skills.some((skill) => skill.name === name)), [text, skills]);

  const expandable = height !== null && height > fold.thresholdPx;
  const folded = expandable && !expanded;
  const clamped = folded && clampOn;

  // 折叠动画走 max-height 精确值（收起高度 ↔ 测量高度）：两端都是具体像素，
  // 标准可插值、速度均匀（grid-rows 的 px↔fr 在 Chromium 不插值，已试错弃用）。
  // 首帧 paint 前完成测量 + 上限设置（同批 layout effect），无闪帧；clamp 前
  // 提下 scrollHeight 是截断值，所以测量发生在加 clamp 之前。
  // 限高只给折叠着的消息（未测量前先按收起高度，同一帧内按测量结果校正）：够不着阈值的
  // 短消息不限高——collapsedPx 比它矮时，限高会把末尾截掉却没有「显示更多」可以点。
  useLayoutEffect(() => {
    const el = contentRef.current;
    if (!el) return;
    if (height === null) setHeight(el.scrollHeight);
    el.style.maxHeight = height === null || folded ? `${fold.collapsedPx}px` : expanded ? `${height}px` : '';
  }, [text, folded, expanded, height, fold.collapsedPx]);

  useEffect(() => () => window.clearTimeout(clampTimer.current), []);

  const toggleExpand = (): void => {
    if (expanded) {
      setExpanded(false);
      // 收起动画（300ms）结束后再上省略号截断。
      window.clearTimeout(clampTimer.current);
      clampTimer.current = window.setTimeout(() => setClampOn(true), 320);
    } else {
      window.clearTimeout(clampTimer.current);
      setClampOn(false);
      setExpanded(true);
    }
  };

  const onCopy = (): void => {
    void navigator.clipboard?.writeText(item.content);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className={cn('wayang-user-row group flex', fold.row)} data-variant={variant}>
      <div className={cn('flex min-w-0 max-w-[78%] flex-col', fold.column)}>
        <div
          ref={contentRef}
          data-testid="user-row-bubble"
          className={cn(
            // 渐变曲率圆角（squircle）：radius 档位大一档补偿视觉显瘦。
            'wrap-anywhere overflow-hidden rounded-squircle px-4 py-2 text-sm font-medium leading-relaxed text-foreground transition-[max-height] duration-300 ease-in-out',
            fold.bubble,
          )}
        >
          {/* 省略号截断放在文字块上，不放在气泡上：气泡有上下留白，截断落在留白外沿，
              被截掉的那一行会从底部留白里露出字头。 */}
          <div className={cn('whitespace-pre-wrap', clamped && fold.clamp)}>
            {parts.map((part, index) =>
              part.type === 'skill' ? (
                <MentionChip key={index} name={part.name} />
              ) : (
                <Fragment key={index}>{part.text}</Fragment>
              ),
            )}
          </div>
        </div>
        {/* 操作条与气泡同宽（self-stretch）：缘对齐气泡外缘。左对齐的气泡把两端镜像过来。 */}
        <div className={cn('flex self-stretch h-6 items-center justify-between gap-2', fold.actions)}>
          {/* 常驻折叠/展开：小号灰字胶囊，hover 恢复前景色与底色。 */}
          <span>
            {expandable && (
              <Button
                variant="ghost"
                size="xs"
                data-testid="user-row-toggle"
                onClick={toggleExpand}
                className="h-5 rounded-full px-2 text-[11px] text-muted-foreground hover:text-foreground"
              >
                {expanded ? '收起' : '显示更多'}
              </Button>
            )}
          </span>
          <span className="flex items-center gap-2 opacity-0 transition-opacity group-hover:opacity-100">
            {item.timestamp > 0 && (
              <span className="font-mono text-[12px] text-muted-foreground/70">
                {formatMessageTime(item.timestamp)}
              </span>
            )}
            <Button
              variant="ghost"
              size="icon-xs"
              onClick={onCopy}
              title="复制消息"
              aria-label="复制消息"
            >
              {copied ? <CheckIcon className="text-success" /> : <CopyIcon />}
            </Button>
          </span>
        </div>
      </div>
    </div>
  );
});
