/**
 * 待处理分界线：线下是 controller 还没消费的 signal（含忙碌时发出的消息），消费后
 * 移到线上、恢复正常显示。与 TUI 的「··· waiting for process ···」同一位、同一职责。
 */
export function PendingDivider({ count }: { count: number }) {
  return (
    <div
      role="separator"
      aria-label="待处理"
      data-testid="pending-divider"
      className="flex items-center gap-2 text-[11px] text-muted-foreground/80"
    >
      <span className="h-px flex-1 bg-border" />
      <span>
        待处理{count > 1 ? ` · ${count}` : ''}
      </span>
      <span className="h-px flex-1 bg-border" />
    </div>
  );
}
