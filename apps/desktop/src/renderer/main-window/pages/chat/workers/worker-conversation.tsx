import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type UIEvent } from 'react';
import { ArrowDownIcon } from 'lucide-react';
import type { ConversationEntry } from '@wayang-ai/protocol';
import { Button } from '@/renderer/shared/components/ui/button';
import { WayangMark } from '@/renderer/shared/components/shared/wayang-mark';
import { LoadingDots } from '@/renderer/shared/components/ui/thinking';
import { entryToDisplayItem, type DisplayItem } from '@/renderer/shared/lib/display';
import { renderRow } from '../rows/render-row';
import { useScrollLock } from '../use-scroll-lock';
import type { WorkerConversationState } from './use-worker-conversation';
import './worker-side-page.scss';

/** 离底不超过这么多像素就算「在底部」（与 ChatArea 一致）。 */
const AT_BOTTOM_PX = 64;

/** 末尾这几条不进缓存：最可能被原地改写（中断标记、工具结果回填）。 */
const UNCACHED_TAIL = 2;

/**
 * 会话条目 → 显示项，按条目 uuid 缓存：已提交的条目不会再变，转一次就一直用同一个对象，
 * 行组件的 memo（按 item 引用比较）才能在追加新条目时跳过所有旧行。
 */
function useDisplayItems(entries: ConversationEntry[]): DisplayItem[] {
  const cache = useRef(new Map<string, DisplayItem>());
  return useMemo(() => {
    const next: DisplayItem[] = [];
    const seen = new Set<string>();
    entries.forEach((entry, index) => {
      seen.add(entry.uuid);
      let item = cache.current.get(entry.uuid);
      if (!item || index >= entries.length - UNCACHED_TAIL) {
        item = entryToDisplayItem(entry) ?? undefined;
        if (item) cache.current.set(entry.uuid, item);
        else cache.current.delete(entry.uuid);
      }
      if (item) next.push(item);
    });
    // 整份被换过（压缩）之后，旧条目的缓存就没有意义了。
    for (const uuid of cache.current.keys()) if (!seen.has(uuid)) cache.current.delete(uuid);
    return next;
  }, [entries]);
}

/**
 * worker 的会话列表：和 controller 会话页同一套行组件（renderRow），不套卡片。worker 会话里的
 * 「用户消息」是 controller 下发的任务说明：左对齐、淡灰底、超过 2 行折叠（renderRow 的
 * prompt 形态）。第三方 worker（claude-code）收尾时写一条「任务结果」系统条目，内容是整段
 * 结果摘要：渲染成左对齐的一块（系统行的 result 形态），不塞进居中的胶囊。
 * 用户停在底部时新内容来了自动跟随；往上翻去看的时候就不再拽他，只给一个回底按钮。
 * 进行中指示（跳动圆点）统一画在列表尾部：worker 还在跑就一直亮着。思考框自己不画。
 * 第一页读回来之前是 wayang 标的律动动画（空状态同款）。
 */
export function WorkerConversation({ state, active }: { state: WorkerConversationState; active: boolean }) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const pinnedRef = useRef(true);
  const [atBottom, setAtBottom] = useState(true);

  // 跟随的「锁」，与 ChatArea 同一套：往上翻的意图（滚轮、触摸、拖滚动条、翻页键）一出现
  // 就停掉吸底；只由输入事件触发，scroll 事件只负责滚回距底 ≤ 64px 时解锁。
  const stopFollowing = useCallback((): void => {
    pinnedRef.current = false;
  }, []);
  useScrollLock(scrollerRef, stopFollowing);

  const items = useDisplayItems(state.entries);
  const lastAssistantId = useMemo(() => {
    for (let i = items.length - 1; i >= 0; i -= 1) if (items[i].role === 'assistant') return items[i].id;
    return undefined;
  }, [items]);

  const scrollToBottom = (): void => {
    const el = scrollerRef.current;
    if (!el) return;
    pinnedRef.current = true;
    setAtBottom(true);
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
  };

  // 吸底跟随：条目变了且用户还在底部（没被往上翻的意图锁住），就压到底。行高要等 Markdown /
  // 折叠状态落定（ChatArea 也是先压一次、下一帧再压一次）。
  useEffect(() => {
    if (!pinnedRef.current) return;
    const el = scrollerRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    const raf = requestAnimationFrame((): void => {
      if (pinnedRef.current && el.isConnected) el.scrollTop = el.scrollHeight;
    });
    return () => cancelAnimationFrame(raf);
  }, [items]);

  const onScroll = (event: UIEvent<HTMLDivElement>): void => {
    const el = event.currentTarget;
    const bottom = el.scrollHeight - el.scrollTop - el.clientHeight < AT_BOTTOM_PX;
    // scroll 只管解锁：回到距底 ≤ 64px 就恢复跟随。离开底部不在这里判——那是输入意图的事。
    if (bottom) pinnedRef.current = true;
    setAtBottom(bottom);
  };

  let body: ReactNode;
  if (state.loading) {
    body = (
      <div className="flex justify-center py-10" data-testid="worker-conversation-loading">
        <WayangMark size={48} animated />
      </div>
    );
  } else if (state.error && items.length === 0) {
    body = (
      <p className="wayang-worker-side__notice" data-testid="worker-conversation-error">
        会话读取失败：{state.error}
      </p>
    );
  } else if (state.found === false) {
    body = (
      <p className="wayang-worker-side__notice" data-testid="worker-conversation-missing">
        没有这个 worker 的会话记录
      </p>
    );
  } else if (items.length === 0) {
    body = <p className="wayang-worker-side__notice">worker 还没有输出</p>;
  } else {
    body = (
      <div className="flex flex-col gap-3">
        {items.map((item, index) => {
          const next = items[index + 1];
          return renderRow(item, next?.role !== 'assistant', {
            latestAssistant: item.id === lastAssistantId,
            userVariant: 'prompt',
            systemVariant: 'result',
          });
        })}
      </div>
    );
  }

  return (
    <div className="relative min-h-0 flex-1">
      <div ref={scrollerRef} className="h-full overflow-y-auto px-4 py-4" onScroll={onScroll} data-testid="worker-conversation">
        {body}
        {active && !state.loading && (
          <div className="pt-3" data-testid="worker-busy-indicator">
            <LoadingDots />
          </div>
        )}
      </div>
      {!atBottom && (
        <Button
          variant="outline"
          size="icon"
          aria-label="回到底部"
          title="回到底部"
          data-testid="worker-conversation-bottom"
          className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full shadow-sm"
          onClick={scrollToBottom}
        >
          <ArrowDownIcon />
        </Button>
      )}
    </div>
  );
}
