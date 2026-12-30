import { useNavigation } from '../timeline-navigation';
import { useRowExpansion } from '../use-row-expansion';
import { useState, type ReactNode } from 'react';
import { ArrowUpIcon, type LucideIcon } from 'lucide-react';
import { Badge } from '@/renderer/shared/components/ui/badge';
import { Collapse } from '@/renderer/shared/components/ui/collapse';
import { cn } from '@/renderer/shared/lib/cn';
import { LINE_BADGE_CLASS, LINE_BUTTON_CLASS, LineCard, LineChevron, LineText } from './line-parts';
import { revealGroupOf } from '../signal-groups';
import { useStopFollowing } from '../use-stop-following';
import type { PairState } from './paired-events-model';
import type { PairedTool } from './paired-tool';
import './paired-event-line.scss';

/**
 * 成对事件行的骨架（paired-events 里的四种行都由它搭成）：行头是 controller 工具行的
 * 那颗 24px 按钮，里面换成「语义图标 + 胶囊标签 + 一句摘要」。
 * - 图标说是什么：由调用方给（气泡 = 提问，盾牌 = 权限；问号 / 感叹号是 worker 发起，
 *   回复箭头 / 对勾 / 叉是 controller 的回应）；
 * - 颜色说状态，只落在语义图标上——胶囊透明、不染色，后面的文字也保持中性；时间线
 *   既有的语义色，不再另放状态图标：等待中 sky、办成 success、拒绝 / 失败 destructive、
 *   超时未答复退成 muted；
 * - 胶囊标签写明是哪条消息（emoji + 文案）。
 *
 * 请求行带 `data-pair` 锚点；回应行的展开卡里有一个跳转锚点（locatePair），点一下
 * 回到被回应的那一行——在视线外才滚动，并让那一行闪一下；那一行已不在列表里
 * （如被上下文压缩掉）则什么都不做。
 */

/** 状态只由语义图标的颜色说；文字与胶囊保持中性（失败 / 拒绝也不变红）。 */
const STATE: Record<PairState, { lead: string }> = {
  pending: { lead: 'text-sky' },
  ok: { lead: 'text-success' },
  rejected: { lead: 'text-destructive' },
  expired: { lead: 'text-muted-foreground' },
};

export interface PairEventRowProps {
  testId: string;
  cardTestId: string;
  state: PairState;
  /** 语义图标：哪一对、哪一半。 */
  Lead: LucideIcon;
  /** 胶囊标签：动词（回应行才有）+ emoji + 名词。 */
  verb?: string;
  emoji?: string;
  noun: string;
  /** 胶囊后的那一句摘要（单行截断）。 */
  summary?: ReactNode;
  /** 请求行的锚点键（pairKey）：回应行的跳转锚点据此找到这一行。 */
  pairKey?: string;
  expansionKey?: string;
  /** 展开卡的内容。 */
  children: ReactNode;
}

export function PairEventRow({ testId, cardTestId, state, Lead, verb, emoji, noun, summary, pairKey, expansionKey, children }: PairEventRowProps) {
  const [open, setOpen] = useRowExpansion(expansionKey);
  const look = STATE[state];
  return (
    <div className="wayang-paired-event flex flex-col" data-pair={pairKey}>
      <button
        type="button"
        data-testid={testId}
        data-state={open ? 'open' : 'closed'}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className={LINE_BUTTON_CLASS}
      >
        <Lead className={cn('size-3 shrink-0', look.lead)} />
        {/* 胶囊透明、只留一圈细边框，不带状态色——状态只由前面的图标说；行头 hover 只转
            字色、不铺底色，透明胶囊在任何时候都只是一圈描边。胶囊比正文小一档（外 12px /
            内 10px，高 16px）：带描边的小块，同字号会显得比旁边的正文大。 */}
        <Badge variant="outline" className={cn(LINE_BADGE_CLASS, 'rounded-full bg-transparent text-foreground')}>
          {verb && <span>{verb}</span>}
          {emoji && (
            // emoji 位图填满整个字身，同字号下比汉字显大一圈：与内文同字号后再缩 0.9。
            <span aria-hidden className="text-[11px] leading-none scale-90">
              {emoji}
            </span>
          )}
          <span>{noun}</span>
        </Badge>
        {summary && <span className="min-w-0 truncate">{summary}</span>}
        <LineChevron open={open} />
      </button>
      <Collapse open={open}>
        <LineCard testId={cardTestId}>{children}</LineCard>
      </Collapse>
    </div>
  );
}

/** 请求行摘要：「任务名 · 内容」——任务名加重，内容是 worker 的原话。 */
export function RequestSummary({ taskTitle, text }: { taskTitle?: string; text: string }) {
  return (
    <>
      {taskTitle && (
        <>
          <span className="font-medium text-foreground">{taskTitle}</span>
          {' · '}
        </>
      )}
      {text}
    </>
  );
}

/** 展开卡里的文字开关 / 锚点（muted 一行，hover 转前景色）。负外边距抵消按钮的 padding，让它在卡的纵向节奏里不占额外的高度。 */
const CARD_BUTTON_CLASS =
  '-mx-1 -my-1 inline-flex h-6 max-w-full cursor-pointer items-center gap-1 rounded-md px-1 text-xs text-muted-foreground transition-colors hover:text-foreground';

/** 卡内默认收起的次要信息（背景、原始调用）：一行文字开关，点开才展开。 */
export function MoreBlock({ label, testId, children }: { label: string; testId: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button
        type="button"
        data-testid={`${testId}-toggle`}
        data-state={open ? 'open' : 'closed'}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className={CARD_BUTTON_CLASS}
      >
        {label}
        <LineChevron open={open} />
      </button>
      <Collapse open={open}>{children}</Collapse>
    </div>
  );
}

const FLASH_MS = 1400;

/** 请求行（`data-pair` 等于 key 的那一行）；那一行已不在列表里（如被上下文压缩掉）时为 null。 */
export function findPairRow(key: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-pair="${key.replace(/"/g, '\\"')}"]`);
}

/**
 * 回到成对事件的另一半（请求行）：那一行在视线外才滚动过去（居中），然后让它闪一下。
 * 闪烁只是「就是这一行」的提示——行头底色从 sky-soft 淡出（paired-event-line.scss）。
 * 请求行可能收在某个 signal 组里：先请那个组展开，等动画走完再定位（位置才稳定）。
 * 行由调用方先用 findPairRow 找好——找不到就整条 no-op，不走到这里（见 PairJump）。
 */
export function locatePair(row: HTMLElement): void {
  const locate = (): void => {
    const scroller = scrollParent(row);
    if (scroller && !inView(row.getBoundingClientRect(), scroller.getBoundingClientRect())) {
      const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      row.scrollIntoView?.({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'center' });
    }
    flash(row);
  };
  // 目标在收起的 signal 组里：先请组展开，等动画走完再定位；不在组里就照常同步定位。
  const opening = revealGroupOf(row);
  if (opening) void opening.then(locate);
  else locate();
}

/** The nearest ancestor that actually scrolls (the chat scroller in the app). */
export function scrollParent(el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const { overflowY } = getComputedStyle(p);
    if (overflowY === 'auto' || overflowY === 'scroll') return p;
  }
  return null;
}

/**
 * 整行落在滚动区的安全区内才算「在视线内」：上下各留 48px——顶部是 header 下沿的
 * 渐隐遮罩，底部是悬浮的输入栏。
 */
export function inView(row: DOMRect, scroller: DOMRect): boolean {
  return row.top >= scroller.top + 48 && row.bottom <= scroller.bottom - 48;
}

const flashTimers = new WeakMap<HTMLElement, number>();

/**
 * 数据属性不归 React 管：置上即播动画，播完摘掉；连点时先摘再置，动画从头播。
 * 以动画结束事件为准（后台窗口的定时器会被节流），定时器只在没有动画时兜底
 * （prefers-reduced-motion）。
 */
function flash(row: HTMLElement): void {
  const head = row.querySelector<HTMLElement>(':scope > button');
  if (row.hasAttribute('data-flash')) {
    endFlash(row);
    // 强制回流，让下一次置上重新触发动画。
    void head?.offsetWidth;
  }
  row.setAttribute('data-flash', '');
  head?.addEventListener('animationend', () => endFlash(row), { once: true });
  window.clearTimeout(flashTimers.get(row));
  flashTimers.set(row, window.setTimeout(() => endFlash(row), FLASH_MS));
}

function endFlash(row: HTMLElement): void {
  window.clearTimeout(flashTimers.get(row));
  flashTimers.delete(row);
  row.removeAttribute('data-flash');
}

/** 回应行展开卡里的跳转锚点：点一下回到被回应的那一行。 */
export function PairJump({ target, label, testId }: { target: string; label: string; testId: string }) {
  const navigation = useNavigation();
  const stopFollowing = useStopFollowing();
  const jump = (): void => {
    // 与轮次导航的圆点跳转同一套判空：目标锚点已不在列表里（如被上下文压缩掉）就整条 no-op。
    // 否则锁置下了、列表却没动——回底按钮亮了，视线还停在原地。
    const row = findPairRow(target);
    if (!row) {
      navigation?.current?.revealPair?.(target);
      navigation?.current?.jump('pair', target, () => {
        const mounted = findPairRow(target);
        if (mounted) locatePair(mounted);
      });
      return;
    }
    // 同轮次导航：点回跳就是离开底部，先停掉吸底跟随再定位。locatePair 可能要等所在的 signal
    // 组展开（动画）才真正 scrollIntoView——现在就置锁，期间到达的流式片段也不会把列表压回底部。
    stopFollowing();
    locatePair(row);
  };
  return (
    <button type="button" data-testid={testId} onClick={jump} className={CARD_BUTTON_CLASS}>
      <ArrowUpIcon className="size-3" />
      {label}
    </button>
  );
}

/** 卡片底部的一行小字：任务 · worker 类型 · 短号——原信号行行头的上下文，回查时用得上。 */
export function TaskLine({
  taskTitle,
  workerType,
  handle,
}: {
  taskTitle?: string;
  workerType?: string;
  handle?: string;
}) {
  const text = [taskTitle, workerType].filter(Boolean).join(' · ');
  if (!text && !handle) return null;
  return (
    <LineText muted className="text-[11px]" testId="paired-event-task">
      {text}
      {handle && (
        <span className="font-mono text-muted-foreground/80">
          {text ? ' · ' : ''}
          {handle}
        </span>
      )}
    </LineText>
  );
}

/** A response that did not get through: the error is the one thing worth reading, so it is never folded away. */
export function DeliveryError({ tool, testId }: { tool: PairedTool; testId: string }) {
  if (!tool.isError || !tool.resultText) return null;
  return (
    <LineText className="text-destructive" testId={testId}>
      {tool.resultText}
    </LineText>
  );
}
