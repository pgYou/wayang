import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowDownIcon } from 'lucide-react';
import type { ConversationEntry } from '@wayang-ai/protocol';
import { Button } from '@/renderer/shared/components/ui/button';
import { WayangMark } from '@/renderer/shared/components/shared/wayang-mark';
import { LoadingDots } from '@/renderer/shared/components/ui/thinking';
import { attachCompactionSummaries, entryToDisplayItem, type DisplayItem } from '@/renderer/shared/lib/display';
import { renderRow } from '../rows/render-row';
import { WorkspaceRootContext } from '../rows/tool-renderers';
import { useScrollLock } from '../use-scroll-lock';
import { usePrependAnchor, useAutoLoadEarlier } from '../use-prepend-anchor';
import type { WorkerConversationState } from '../use-conversation-stream';
import './worker-side-page.scss';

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
    // 压缩摘要挂到它的标记上（worker 也会压缩）；只有标记那一项会被换成带摘要的新对象。
    return attachCompactionSummaries(next, entries).filter((item): item is DisplayItem => item !== null);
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
 * 换 worker（侧边页切 tab）时跟随回到默认：身份是 workerId（见下面的复位 effect）。
 */
export function WorkerConversation({
  workerId,
  state,
  active,
  workspaceRoot,
  workspaceHome,
  target,
}: {
  target?: { entry: string };
  workerId: string;
  state: WorkerConversationState;
  active: boolean;
  /** 该 worker 会话的工作区根（任务 workspace，回退 controller 会话根）；工具行按它补全相对入参与缺省。 */
  workspaceRoot?: string;
  /** `~` 入参的展开基准：用户 home，与根无关（issue #130 的执行语义）；锚点未取回时 undefined。 */
  workspaceHome?: string;
}) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const pinnedRef = useRef(true);
  const [atBottom, setAtBottom] = useState(true);

  // 跟随的「锁」，与 ChatArea 同一套（use-scroll-lock）：往上翻的意图（滚轮、触摸、拖滚动条、
  // 翻页键）一出现就同步置 ref 停掉吸底；scroll 事件只负责「往下走并落回距底 ≤ 64px」时解锁。
  const { refreshAtBottom } = useScrollLock(scrollerRef, pinnedRef, setAtBottom);

  const items = useDisplayItems(state.stream.entries);

  // 往上翻（issue #124）：顶部露出「加载更早」时取上一页，接在最前面，视口不动。
  const loadEarlier = usePrependAnchor(scrollerRef, state.stream.entries[0]?.uuid, state.loadEarlier);
  const earlierRef = useRef<HTMLDivElement>(null);
  useAutoLoadEarlier(earlierRef, scrollerRef, state.hasEarlier && !state.loading, loadEarlier);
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

  // 换了 worker：跟随回到默认。组件不随切换重挂载，上一个 worker 里往上翻锁住的 pinnedRef 会残留——
  // 不复位的话新 worker 的会话到了不自动滚底、回底按钮一直亮着。workerId 变化时新 worker 的第一页
  // 还没读回来（use-worker-conversation 保留旧条目到新页到达），复位只动意图、不动列表，回底按钮按
  // 旧条目的几何重算；新条目到达时下面的吸底 effect 按默认的跟随压到底、按钮收起。
  // 声明在吸底 effect 之前：同一提交里两者都触发时先复位再吸底。
  useEffect(() => {
    pinnedRef.current = true;
    refreshAtBottom();
  }, [workerId, refreshAtBottom]);

  // 吸底跟随：条目变了且用户还在底部（没被往上翻的意图锁住），就压到底。行高要等 Markdown /
  // 折叠状态落定（ChatArea 也是先压一次、下一帧再压一次）。锁着的时候内容照样长：离底距离变了
  // 却不会有 scroll 事件，回底按钮的显隐线在这里重算；跟随时压完底也重算——压底落在距底 0，按钮
  // 随即收起，不等浏览器报 scroll。
  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const settle = (): void => {
      if (pinnedRef.current) el.scrollTop = el.scrollHeight;
      refreshAtBottom();
    };
    settle();
    const raf = requestAnimationFrame((): void => {
      if (el.isConnected) settle();
    });
    return () => cancelAnimationFrame(raf);
  }, [items, refreshAtBottom]);

  const visited = useRef<typeof target>(undefined);
  useEffect(() => {
    if (!target || visited.current === target || state.loading) return;
    const row = Array.from(scrollerRef.current?.querySelectorAll<HTMLElement>('[data-entry]') ?? [])
      .find(el => el.dataset.entry === target.entry);
    if (!row && state.hasEarlier) {
      state.loadEarlier();
      return;
    }
    if (row) {
      visited.current = target;
      pinnedRef.current = false;
      row.scrollIntoView?.({ block: 'center' });
    }
  }, [items, target, state]);

  let body: ReactNode;
  if (state.loading && items.length === 0) {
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
        {state.hasEarlier && (
          <div ref={earlierRef} className="flex justify-center">
            <Button variant="ghost" size="sm" data-testid="worker-load-earlier" onClick={loadEarlier}>
              加载更早
            </Button>
          </div>
        )}
        {items.map((item, index) => {
          const next = items[index + 1];
          return <div key={item.id} data-entry={item.id} className={target?.entry === item.id ? 'rounded-md ring-2 ring-primary' : undefined}>
            {renderRow(item, next?.role !== 'assistant', {
            latestAssistant: item.id === lastAssistantId,
            userVariant: 'prompt',
            systemVariant: 'result',
          })}</div>;
        })}
      </div>
    );
  }

  return (
    <WorkspaceRootContext.Provider value={{ root: workspaceRoot, home: workspaceHome }}>
      <div className="relative min-h-0 flex-1">
        <div ref={scrollerRef} className="h-full overflow-y-auto px-4 py-4" data-testid="worker-conversation">
          {body}
          {active && !state.loading && !state.stream.closed && (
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
    </WorkspaceRootContext.Provider>
  );
}
