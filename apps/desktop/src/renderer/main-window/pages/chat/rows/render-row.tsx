import type { ReactNode } from 'react';
import type { buildConversationItems } from '@/renderer/shared/lib/store';
import { UserRow } from './user-row';
import { SystemRow } from './system-row';
import { AssistantRow } from './assistant-row';
import { SignalRow } from './signal-row';
import type { PairLookups } from './paired-events-model';

/**
 * 时间线的行渲染：controller 会话（chat-area）和 worker 会话（侧边页）共用同一套行组件。
 */
export interface RenderRowOptions {
  /** 拼接序列的最后一条 assistant（操作栏常驻展示，不需 hover）。 */
  latestAssistant?: boolean;
  pairs?: PairLookups;
  /** 提问行的形态：controller 会话里是用户气泡，worker 会话里是左对齐的任务说明。 */
  userVariant?: 'user' | 'prompt';
  /** 系统行的形态：worker 会话里收尾的任务结果 / 出错条目渲染成左对齐的一块。 */
  systemVariant?: 'pill' | 'result';
}

export function renderRow(
  item: ReturnType<typeof buildConversationItems>[number],
  /** 连续 assistant 块的最后一条（操作栏只在这里渲染）。 */
  isAssistantBlockLast = false,
  options: RenderRowOptions = {},
): ReactNode {
  switch (item.role) {
    case 'user':
      return (
        // 提问行是 TurnNav 跳转的锚点（data-turn-uuid）。scroll-margin-top 让
        // scrollIntoView(block: 'start') 在行上方留出 48px——不顶着 header，
        // 也不压进 header 下沿那 24px 的渐隐遮罩。
        <div key={item.id} data-turn-uuid={item.id} className="scroll-mt-12">
          <UserRow item={item} variant={options.userVariant} />
        </div>
      );
    case 'assistant':
      return (
        <AssistantRow
          key={item.id}
          item={item}
          showActions={isAssistantBlockLast}
          pinnedActions={options.latestAssistant}
          pairs={options.pairs}
        />
      );
    case 'signal':
      return <SignalRow key={item.id} item={item} pairs={options.pairs} />;
    case 'system':
      return <SystemRow key={item.id} item={item} variant={options.systemVariant} />;
  }
}
