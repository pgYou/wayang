import type { ReactNode } from 'react';
import { ChevronRightIcon } from 'lucide-react';
import { cn } from '@/renderer/shared/lib/cn';

/**
 * 时间线「行」的积木：controller 工具行与成对事件行（worker 提问 / 权限申请 ⇄
 * controller 的回应，见 paired-events）共用同一份——折叠交互与展开卡因此不会各改各的。
 * - 行头：24px 高的按钮，整行可点，hover 只把字色转成前景色（不铺底色），尾部箭头指示折叠态；
 * - 展开卡：细边框浅底卡，里面是若干「标签 + 内容」块。
 */

/**
 * 行头按钮：24px 高、默认灰字，hover 只把字色转成前景色（不铺底色）；失败的调用再用
 * text-destructive + hover:text-destructive 盖掉，hover 仍是红。
 * 负外边距抵消 padding：内容仍与行左缘对齐，按钮本身保持胶囊的点击几何。
 */
export const LINE_BUTTON_CLASS =
  '-mx-2 inline-flex max-w-full h-6 cursor-pointer items-center gap-2 rounded-md px-2 text-left text-[13px] text-muted-foreground transition-colors hover:text-foreground';

/**
 * 行内标签（Badge）的小一档尺寸：带底色和描边的小块，同字号会显得比旁边的正文大，
 * 所以高度 16px、内文 11px（正文 13px）。圆角由调用方给（胶囊 rounded-full / 方标签 rounded-md）。
 */
export const LINE_BADGE_CLASS = 'h-4 gap-1 px-2 py-0 text-[11px] leading-3';

/** 折叠箭头：颜色跟所在行头走（静态灰、hover 转前景色），所以不自带字色。 */
export function LineChevron({ open, className }: { open: boolean; className?: string }) {
  return (
    <ChevronRightIcon
      className={cn(
        'size-3 shrink-0 transition-transform duration-200',
        open && 'rotate-90',
        className,
      )}
    />
  );
}

export function LineCard({ children, testId }: { children: ReactNode; testId?: string }) {
  return (
    <div
      data-testid={testId}
      className="mb-2 mt-1 flex flex-col gap-2 rounded-md border border-border bg-muted/50 p-3 text-xs"
    >
      {children}
    </div>
  );
}

/** 「标签 + 内容」块：标签是 muted 的一行小标题，内容由调用方给。 */
export function LineBlock({ label, children, testId }: { label: string; children: ReactNode; testId?: string }) {
  return (
    <div data-testid={testId}>
      <div className="mb-1 font-medium text-muted-foreground">{label}</div>
      {children}
    </div>
  );
}

/** 卡内正文：保留换行，长串可断。 */
export function LineText({
  children,
  muted = false,
  className,
  testId,
}: {
  children: ReactNode;
  muted?: boolean;
  className?: string;
  testId?: string;
}) {
  return (
    <p
      data-testid={testId}
      className={cn(
        'm-0 whitespace-pre-wrap break-words leading-relaxed',
        muted ? 'text-muted-foreground' : 'text-foreground',
        className,
      )}
    >
      {children}
    </p>
  );
}

/** 卡内等宽文本（参数、输出）：不限换行，超长可滚动。 */
export function LinePre({
  children,
  muted = false,
  className,
  testId,
}: {
  children: ReactNode;
  muted?: boolean;
  className?: string;
  testId?: string;
}) {
  return (
    <pre
      data-testid={testId}
      className={cn(
        'm-0 max-h-40 overflow-auto whitespace-pre-wrap break-all font-mono text-xs',
        muted ? 'text-muted-foreground' : 'text-foreground',
        className,
      )}
    >
      {children}
    </pre>
  );
}
