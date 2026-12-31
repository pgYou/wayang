import { TerminalSquareIcon } from 'lucide-react';
import { Button } from '@/renderer/shared/components/ui/button';
import { cn } from '@/renderer/shared/lib/cn';
import type { WorkerPanelController } from './use-worker-panel';

export interface WorkerIndicatorProps {
  panel: WorkerPanelController;
  count: number;
}

export function WorkerIndicator({ panel, count }: WorkerIndicatorProps) {
  const open = panel.mode === 'floating';
  return (
    <Button
      {...panel.indicatorProps}
      variant="outline"
      size="sm"
      title="打开 Worker 列表"
      data-testid="worker-indicator"
      className={cn('mr-1 px-2 font-normal text-foreground', open ? 'border-transparent bg-grey-3 hover:bg-grey-3' : 'bg-muted hover:bg-grey-3')}
    >
      <TerminalSquareIcon className="size-3 text-muted-foreground" />
      <span>{count} Worker 运行中</span>
    </Button>
  );
}
