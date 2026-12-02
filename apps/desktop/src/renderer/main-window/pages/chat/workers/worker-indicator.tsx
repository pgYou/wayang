import { ArrowUpToLine, PinIcon, TerminalSquareIcon } from 'lucide-react';
import { Button } from '@/renderer/shared/components/ui/button';
import { cn } from '@/renderer/shared/lib/cn';
import type { WorkerPanelController } from './use-worker-panel';

export interface WorkerIndicatorProps {
  panel: WorkerPanelController;
  /** 运行中的 worker 数。 */
  count: number;
}

/**
 * header 右上角的「N Worker 运行中」：worker 卡片面板的入口，恒展示——没有 worker 时 hover
 * 也出（空）面板、点击也能固定，交互一直在。交互状态在 use-worker-panel，这里只负责长相：
 * - hover 出悬浮面板，点击固定 / 再点收起；面板开着时底色加深，像菜单栏里被点住的那一项；
 * - 右侧内嵌一个图标位，一直在占位，所以指示器的宽度不会变来变去。图标在按钮里面，点它和
 *   点指示器是一回事：
 *     悬浮面板出来（hover 着）时是图钉——「可以固定」；
 *     固定后是「收起到顶」（ArrowUpToLine，像桌面悬浮窗收得只剩标题栏）——一直可见，点了收起；
 *     其余时候隐形。
 */
export function WorkerIndicator({ panel, count }: WorkerIndicatorProps) {
  const pinned = panel.mode === 'pinned';
  const floating = panel.mode === 'floating';
  const open = pinned || floating;
  const Icon = pinned ? ArrowUpToLine : PinIcon;
  return (
    <Button
      {...panel.indicatorProps}
      variant="outline"
      size="sm"
      aria-pressed={pinned}
      title={pinned ? '收起 worker 面板' : '运行中的 worker'}
      data-testid="worker-indicator"
      className={cn('mr-1 px-2 font-normal text-foreground', open ? 'border-transparent bg-grey-3 hover:bg-grey-3' : 'bg-muted hover:bg-grey-3')}
    >
      <TerminalSquareIcon className="size-3 text-muted-foreground" />
      <span>{count} Worker 运行中</span>
      <Icon
        data-testid="worker-indicator-slot"
        data-icon={pinned ? 'collapse' : 'pin'}
        data-visible={open ? 'true' : 'false'}
        className={cn('size-3 text-muted-foreground', !open && 'invisible')}
      />
    </Button>
  );
}
