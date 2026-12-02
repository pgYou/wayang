import { memo } from 'react';
import { CircleCheckIcon, CircleXIcon } from 'lucide-react';
import { ESystemSubtype } from '@wayang-ai/protocol/types/conversation';
import type { DisplayItem } from '@/renderer/shared/lib/display';
import { cn } from '@/renderer/shared/lib/cn';

export interface SystemRowProps {
  item: DisplayItem;
  className?: string;
  /**
   * `pill`（默认）：居中胶囊条，给「上下文已压缩」这类短标记用的。
   * `result`：worker 会话里的收尾条目（任务结果 / 出错）——它们的内容是整段结果摘要，
   * 塞进胶囊就成了一个居中的大药丸；改成左对齐的一块：一行小标题 + 正文。
   * 其余子类型（压缩标记、提问记录…）不受影响，仍是胶囊。
   */
  variant?: 'pill' | 'result';
}

/** 系统提示行：居中胶囊条（普通灰底；错误文本 destructive）。 */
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
    <div className={cn('wayang-system-row flex items-center justify-center py-1 text-center text-[13px] text-muted-foreground', className)}>
      <span className="rounded-full bg-muted px-3 py-1">
        {item.isError ? <span className="text-destructive">{item.content}</span> : item.content}
      </span>
    </div>
  );
});
