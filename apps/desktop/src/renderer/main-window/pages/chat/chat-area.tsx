import { useOptionalUiStore } from '@/renderer/main-window/stores/ui-store';
import { toggleGroupWithTransition } from './group-transition';
import { flushSync } from 'react-dom';
import { NavigationProvider, conversationWindow, countVirtualizableEntries, type TimelineNavigation } from './timeline-navigation';
import { VirtualConversation } from './parts/virtual-conversation';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { ControllerSignal } from '@wayang-ai/protocol';
import {
  SLICE,
  useConnectionStatus,
  useSliceValue,
} from '@/renderer/shared/lib/store';
import { entriesToDisplayItems, entryToDisplayItem, type DisplayItem } from '@/renderer/shared/lib/display';
import { Button } from '@/renderer/shared/components/ui/button';
import { useConversationStream } from './use-conversation-stream';
import { usePrependAnchor, useAutoLoadEarlier } from './use-prepend-anchor';
import { useBackgroundFill } from './use-background-fill';
import { registerScrollToBottom, setAtBottomState } from './use-at-bottom';
import { useLiveGroupId } from './use-live-group-id';
import { useCompactionLifecycle } from './use-compaction-lifecycle';
import { CompactionLifecycleRow } from './parts/compaction-lifecycle-row';
import { buildTurnDirectory, type TurnDot } from '@/renderer/shared/lib/chat-metrics';
import { useWorkspaceAnchors } from '@/renderer/shared/lib/use-workspace-anchors';
import { WayangMark } from '@/renderer/shared/components/shared/wayang-mark';
import { LoadingDots } from '@/renderer/shared/components/ui/thinking';
import { AssistantRow } from './rows/assistant-row';
import { renderRow } from './rows/render-row';
import { usePairLookups } from './rows/use-pair-lookups';
import { buildSignalGroups } from './signal-groups';
import { PendingDivider } from './parts/pending-divider';
import { conversationEntryKey, leadingRole, ConversationDisplayEntry } from './parts/conversation-display-entry';
import { TurnNav } from './parts/turn-nav';
import { useScrollLock } from './use-scroll-lock';
import { realUnreadUuids, reconcileByUuid } from './uuid-reconcile';
import { useTakeoverGrace } from './use-takeover-grace';
import { pendingOutbox, usePendingOutbox } from '@/renderer/shared/lib/pending-outbox';
import { StopFollowingProvider } from './use-stop-following';
import { WorkspaceRootContext } from './rows/tool-renderers';

/** 历史块数超过此上限时启用虚拟列表。 */
const MAX_NON_VIRTUAL_CONVERSATION_ENTRIES = 24;

interface ChatAreaProps {
  busy: boolean;
  /**
   * The controller is compacting its context (cold-start or the context ring's
   * button). Not `busy` — no turn is running — but the list still shows the
   * activity dots, otherwise the tail is silent for the whole compaction.
   */
  compacting?: boolean;
}

/**
 * 会话流：居中阅读栏（max-w-250，1000px）+ 空状态欢迎建议 +
 * 自动滚底与浮动回底按钮 + 侧边轮次圆点导航。
 * 空态建议卡片是「可点击交互容器」（非标准按钮样式），保留原生 button 承载无障碍。
 */
export function ChatArea({ busy, compacting = false }: ChatAreaProps) {
  const navigation = useRef<TimelineNavigation | null>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const pinnedRef = useRef(true);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [scrollEl, setScrollEl] = useState<HTMLElement | null>(null);

  // 跟随的「锁」：用户一有往上翻的意图（滚轮、触摸、拖滚动条、翻页键）就停掉吸底，
  // 之后新内容来了不再把列表拽回底部。锁是同步 ref（吸底 effect 直接读），只由输入事件触发；
  // scroll 事件只负责解锁，且必须是「往下走并落回距底 ≤ 64px」——细节都在 use-scroll-lock。
  const { refreshAtBottom, stopFollowing } = useScrollLock(scrollRef, pinnedRef, setAtBottomState);

  // 程序化跳转（轮次导航圆点、成对事件回跳）= 用户要去早先的轮次，与上滚同义：先停跟随，
  // 经 StopFollowingProvider 交给时间线里的两处 scrollIntoView。回底按钮直接置为「离开底部」——
  // scrollIntoView 还没发生，按当前位置重算仍是「在底部」；随后的 scroll 事件会按真实落点更正。
  const onProgrammaticScroll = useCallback((): void => {
    if (stopFollowing()) setAtBottomState(false);
  }, [stopFollowing]);

  // 对话是一份分页加载的列表（issue #124）：订阅先给尾部一页、之后只推增量，正在输出的那一行
  // 来自 pending，转正时按 uuid 原位替换（不再靠去重）。列表顶部露出「加载更早」时取上一页。
  const { stream: conversation, hasEarlier, loadingEarlier, loadEarlier } = useConversationStream();
  const loadEarlierAnchored = usePrependAnchor(scrollRef, conversation.entries[0]?.uuid, loadEarlier);
  const earlierRef = useRef<HTMLDivElement>(null);
  useAutoLoadEarlier(earlierRef, scrollRef, hasEarlier && !loadingEarlier, loadEarlierAnchored);
  // 默认窗口 = 首屏 200 + 后台分批补到 1000（CONVERSATION_FILL_TARGET）。后台批也走带锚的那条，
  // 视口不动；前台触顶加载优先，用户上滚不取消（use-background-fill）。
  const sessionId = useConnectionStatus().sessionId;
  useBackgroundFill({
    sessionId,
    hasEarlier,
    loadingEarlier,
    loadedCount: conversation.entries.length,
    cursor: conversation.before,
    fill: loadEarlierAnchored,
  });
  const signals = useSliceValue<ControllerSignal[]>(SLICE.signals);

  // controller 时间线的会话锚点（issue #130）：根 = controllerWorkspace，home = 锚点里的
  // home（桌面端 controllerWorkspace 恰好就是 home，但 `~` 的展开仍按 home 走，不借根）。
  // 锚点未取回时是 undefined，范围字段退原样标注分支。
  const anchors = useWorkspaceAnchors();

  const conversationItems = useMemo<DisplayItem[]>(
    // 整份一起转：压缩摘要要挂到它的标记上（单条转不出这层关系）。
    () => entriesToDisplayItems(conversation.entries).filter((d): d is DisplayItem => d !== null),
    [conversation.entries],
  );
  // The streaming row is the list's pending entry; it is not in `entries`
  // until it is committed, where it lands under the same uuid.
  const streamingItems = useMemo<DisplayItem[]>(() => {
    const item = conversation.pending ? entryToDisplayItem(conversation.pending) : null;
    return item ? [item] : [];
  }, [conversation.pending]);
  // issue #158 §3：生成展示项之前按消息 UUID 一次性对账。正式记录 > 已转正集合 > 未读信号 > 本地待发；
  // 同一 UUID 每帧最多一行。待处理分区 = 带 UUID 的真实未读信号 + 点击时已知 busy 的本地项；
  // 空闲路径的本地项先作普通尾部行，真实信号持续未读满宽限期再移入待处理分区。
  // 本地待发表按视图/会话身份过滤（pending-outbox.scopeFor）：懒创建期是本地视图 id，
  // 会话创建后是会话 id——切会话后上一场的待发行不渲染到这里。
  const pendingInputs = usePendingOutbox(pendingOutbox.scopeFor(sessionId));
  const userEntryUuids = useMemo(
    () => new Set(conversation.entries.filter((e) => e.type === 'user').map((e) => e.uuid)),
    [conversation.entries],
  );
  // 扫全表而非当前 scope：`session:none`（会话 id 未知时发出）和其他会话的条目从不在
  // pendingInputs 里，只按当前 scope 清理会让它们在正式行落地后永远留在表内。
  useEffect(() => {
    for (const p of pendingOutbox.all()) {
      if (userEntryUuids.has(p.uuid)) pendingOutbox.remove(p.uuid);
    }
  }, [pendingInputs, userEntryUuids]);
  const unreadSignals = useMemo(() => (signals ?? []).filter((s) => s.status === 'unread'), [signals]);
  const realUuids = useMemo(() => realUnreadUuids(unreadSignals), [unreadSignals]);
  const settled = useTakeoverGrace(pendingInputs, realUuids);
  const { pendingItems: unreadSignalItems, tailItems } = useMemo(
    () => {
      // 已转正的 UUID 直接进 done（remove 时条目已离开待发表，交集本就为空）。
      const done = new Set([...userEntryUuids, ...pendingOutbox.committedUuids()]);
      return reconcileByUuid({ entries: [], unreadSignals, pending: pendingInputs, committed: done, settled });
    },
    [unreadSignals, pendingInputs, userEntryUuids, settled],
  );
  // 空闲路径防闪现（§3）：「发送中」只在 sending 持续 150ms 后出现，离开状态立即取消计时。
  const idleSending = tailItems.some((t) => t.state === 'sending');
  const [showSending, setShowSending] = useState(false);
  useEffect(() => {
    if (!idleSending) {
      setShowSending(false);
      return;
    }
    const timer = setTimeout(() => setShowSending(true), 150);
    return () => clearTimeout(timer);
  }, [idleSending]);

  // 拼接序列（conversation → streaming → unread）里最后一条 assistant：其操作行常驻展示。
  const lastAssistantId = useMemo(() => {
    const seq = [...conversationItems, ...streamingItems, ...tailItems, ...unreadSignalItems];
    for (let i = seq.length - 1; i >= 0; i -= 1) {
      if (seq[i].role === 'assistant') return seq[i].id;
    }
    return undefined;
  }, [conversationItems, streamingItems, unreadSignalItems]);

  // 成对事件的双向索引（见 paired-events-model）：请求行据此拿到回应，回应行据此知道
  // 答给谁。请求可能来自会话，也可能还是未读信号；回应一开始只在流式区——三处都收。
  // 引用稳定（use-pair-lookups）：它是每一行的 props，流式期间每次重建会让行的 memo 全失效。
  const pairs = usePairLookups(conversationItems, [...streamingItems, ...unreadSignalItems]);
  // 已提交会话的最后一行后面跟着的角色：流式行，或者未读信号的第一条。
  const followingCommittedRole = streamingItems[0]?.role ?? unreadSignalItems[0]?.role;

  // 轮次导航目录：每条 user 提问一项 + 所属轮次的 assistant 正文摘要
  // （buildTurnDirectory 派生；流式中的尾轮标 running）。
  const turnDots = useMemo<TurnDot[]>(
    () => buildTurnDirectory(conversationItems, busy),
    [conversationItems, busy],
  );

  // Signal 组（见 signal-groups.ts）：非用户、非正文的连续段落收成一组，默认收起。展开状态
  // 按组 id（组内第一行）记——尾部的组不断追加时 id 不变，状态跟得住。只作用于已提交的
  // 会话：流式行和待处理段在下面单独渲染，永远不会被折进去。
  const groupedEntries = useMemo(() => buildSignalGroups(conversationItems), [conversationItems]);
  const historyEnd = useMemo(() => countVirtualizableEntries(groupedEntries, busy), [groupedEntries, busy]);
  // 走表的组见 use-live-group-id（docs/develop/desktop-v1.1.1/elapsed-timer-realtime.md §3.1）。
  const liveGroupId = useLiveGroupId(groupedEntries, busy);
  // 压缩生命周期行（ephemeral，compaction-queue-mid-turn §8）：切片派生，排在尾部队列里，
  // 标记行落位即退场。有它的时候不再画进行中圆点——同一件事不画两遍。
  const compaction = useCompactionLifecycle(conversation.entries);
  const groupStore = useOptionalUiStore()?.sessionView;
  const [localGroups, setOpenGroups] = useState<ReadonlySet<string>>(() => new Set());
  const subscribeGroups = useCallback((notify: () => void) => groupStore?.subscribeGroups(notify) ?? (() => undefined), [groupStore]);
  const openGroups = useSyncExternalStore(subscribeGroups, () => groupStore?.expandedGroups ?? localGroups);
  const setGroupOpen = useCallback((id: string, open: boolean): void => {
    if (groupStore) return groupStore.setGroupExpanded(id, open);
    setOpenGroups((prev) => {
      if (prev.has(id) === open) return prev;
      const next = new Set(prev);
      if (open) next.add(id);
      else next.delete(id);
      return next;
    });
  }, [groupStore]);

  const { displayEntries, virtualEntryCount, collapsedPairs } = useMemo(
    () => conversationWindow(groupedEntries, historyEnd, openGroups, MAX_NON_VIRTUAL_CONVERSATION_ENTRIES),
    [groupedEntries, historyEnd, openGroups],
  );
  const revealPair = useCallback((key: string) => {
    const id = collapsedPairs.get(key);
    if (id) flushSync(() => setGroupOpen(id, true));
  }, [collapsedPairs, setGroupOpen]);
  const animateGroup = useCallback((id: string, open: boolean) => {
    toggleGroupWithTransition(scrollRef.current, () => setGroupOpen(id, open));
  }, [setGroupOpen]);
  // Attach the history and navigation to the same scroll container before paint.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el) setScrollEl(el);
  }, []);

  // 会话身份变化（切换会话、懒新会话的 server 会话在首条消息时建立）：跟随回到默认。ChatArea 不随
  // 切换重挂载（切换走 IPC + store.rehydrate），上一场里往上翻锁住的 pinnedRef 会残留——不复位的话
  // 新会话不自动滚底、回底按钮一直亮着。身份信号是 connection.sessionId：server ready 时报出，先于
  // 新内容到达，此时列表还是旧内容——复位只动意图，回底按钮按旧内容的几何重算（读者还翻在旧内容上，
  // 按钮该留）；新内容到达时下面的吸底 effect 按默认的跟随压到底，按钮随压底收起。
  // 声明在吸底 effect 之前：同一提交里两者都触发时先复位再吸底，压底当次提交就生效，不会先按旧几何
  // 判成「不在底部」把按钮留住、再等下一批内容才压底。
  // 切换中 / 还没连上（sessionId 为空）不是身份，不复位。
  useEffect(() => {
    if (sessionId === undefined) return;
    pinnedRef.current = true;
    refreshAtBottom();
  }, [sessionId, refreshAtBottom]);

  // 吸底跟随（pinned 态）：新内容 commit 后把滚动容器直接压到底；用户往上翻了（锁着）就不碰列表，
  // 只重算回底按钮的显隐。
  // 不用 scrollIntoView——commit 时刻浏览器尚未完成新行布局（markdown/
  // 代码块高度延迟确定），读到的是旧 scrollHeight，滚完后内容继续长高
  // 就停在半途。requestAnimationFrame 再压一次兜住异步布局。
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    // 锁着的时候内容照样长：读者脚下离底的距离变了却不会有 scroll 事件，回底按钮的显隐线在这里重算。
    // 跟随时压完底也重算：压底落在距底 0，按钮随即收起，不等浏览器报 scroll——新会话的底恰好落在
    // 读者原来的位置时根本没有 scroll 事件可等。
    const settle = (): void => {
      if (pinnedRef.current) el.scrollTop = el.scrollHeight;
      refreshAtBottom();
    };
    settle();
    const raf = requestAnimationFrame((): void => {
      if (el.isConnected) settle();
    });
    return () => cancelAnimationFrame(raf);
  }, [conversationItems, streamingItems, tailItems, unreadSignalItems, busy, refreshAtBottom]);

  // 注册回底动作（useAtBottom 的 scrollToBottom 消费端）：直接把滚动
  // 容器压到底（scrollTop = scrollHeight），不依赖 bottomRef 锚点的
  // scrollIntoView——锚点对齐语义受并行追加动画（streaming effect 的
  // 非平滑滚动）干扰时会让 smooth 滚动半途失去目标，压底恒定到最底。
  useEffect(() => {
    registerScrollToBottom((): void => {
      pinnedRef.current = true;
      setAtBottomState(true);
      const el = scrollRef.current;
      if (el) el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    });
    return () => {
      registerScrollToBottom(null);
    };
  }, []);

  // 尾部的进行中指示（跳动圆点）：controller 在忙或在压缩，且最后一行还没有可见输出——没有流式行，
  // 或流式行还没有正文和工具（只有 reasoning，甚至 sections 一时还是空的：新一步刚开始的那
  // 一瞬）。只看「有没有可见输出」，不看「有没有 reasoning」：否则那个空的一瞬会让圆点闪灭。
  // 思考框自己不画圆点。压缩（冷启动或按钮触发）可能跑几分钟，期间列表尾部同样要有动静。
  const lastLive = streamingItems[streamingItems.length - 1]?.sections ?? [];
  const liveHasOutput = lastLive.some(
    (section) => section.kind === 'content' || section.kind === 'tool_call' || section.kind === 'tool_result',
  );
  const showBusy = (busy || compacting) && !liveHasOutput && !compaction;

  const isEmpty =
    conversationItems.length === 0 &&
    streamingItems.length === 0 &&
    tailItems.length === 0 &&
    unreadSignalItems.length === 0 &&
    !busy;

  // Late markdown layout, history measurements and changes in the live tail
  // can all change content height without a React commit in ChatArea.
  useLayoutEffect(() => {
    const content = contentRef.current;
    const el = scrollRef.current;
    if (!content || !el) return;
    const observer = new ResizeObserver(() => {
      if (pinnedRef.current) el.scrollTop = el.scrollHeight;
      refreshAtBottom();
    });
    observer.observe(content);
    return () => observer.disconnect();
  }, [isEmpty, refreshAtBottom]);

  const renderEntry = (displayEntry: (typeof displayEntries)[number], index: number) => (
    <ConversationDisplayEntry
      key={conversationEntryKey(displayEntry)}
      entry={displayEntry}
      open={displayEntry.kind === 'group' && openGroups.has(displayEntry.id)}
      onOpenChange={displayEntry.kind === 'group' && displayEntry.headerOnly ? animateGroup : setGroupOpen}
      pairs={pairs}
      followingRole={displayEntries[index + 1] ? leadingRole(displayEntries[index + 1]) : followingCommittedRole}
      pinnedAssistantId={lastAssistantId}
      live={displayEntry.kind === 'group' && displayEntry.id === liveGroupId}
    />
  );

  return (
    <WorkspaceRootContext.Provider value={anchors ? { root: anchors.controllerWorkspace, home: anchors.home } : undefined}>
      <NavigationProvider value={navigation}>
      <StopFollowingProvider value={onProgrammaticScroll}>
        <div className="relative min-h-0 flex-1 ">
        <div ref={scrollRef} className="h-full overflow-y-auto py-6 [overflow-anchor:none]" data-testid="chat-scroller">
          {isEmpty ? (
            <div className="mx-auto flex h-full max-w-2xl flex-col items-center justify-start gap-6 pt-[20vh] px-6">
              {/* 与初始页同款：W 形标（带律动）+ 标题 + 两行小字，不套卡片。 */}
              <div className="flex flex-col items-center text-center">
                {/* SVG 四周自带留白（墨迹约占盒子的 54%），盒子要比看起来需要的大一档。 */}
                <WayangMark size={112} animated />
                <h2 className="mt-1 text-2xl font-semibold tracking-tight text-foreground">Welcome play with Wayang</h2>
                <p className="mt-2 text-sm leading-6 text-muted-foreground">
                  <span className="block">你提出想法，我永远在线，任务同时进行</span>
                  <span className="block">与 Wayang 一起感受实时响应、思维不停的魅力 ~</span>
                </p>
              </div>
            </div>
          ) : (
            // 底部留白（--chat-bottom = 输入栏卡片实测高度 + 24px，chat-page.scss）：Composer 以
            // 悬浮卡片 fixed 在底部，滚动到底时最新内容不被遮挡；卡片长高留白跟着长。
            // 左右留白用对话区容器上的变量（chat-page.scss），和输入卡片在一起维护。
            <div ref={contentRef} className="mx-auto flex w-full max-w-250 flex-col gap-3 pb-(--chat-bottom) pl-(--chat-inset-left) pr-(--chat-inset-right)">
              {/* 还有更早的记录：露出来就自动取一页，也可以点。取回来接在最前面，视口不动。 */}
              {hasEarlier && (
                <div ref={earlierRef} className="flex justify-center">
                  <Button
                    variant="ghost"
                    size="sm"
                    data-testid="load-earlier"
                    disabled={loadingEarlier}
                    onClick={loadEarlierAnchored}
                  >
                    {loadingEarlier ? '加载中…' : '加载更早'}
                  </Button>
                </div>
              )}
              {virtualEntryCount > 0 && (
                <VirtualConversation
                  key={sessionId}
                  sessionId={sessionId}
                  displayEntries={displayEntries}
                  count={virtualEntryCount}
                  scroller={scrollEl}
                  pinned={pinnedRef}
                  revealPair={revealPair}
                  renderEntry={renderEntry}
                />
              )}
              {displayEntries.slice(virtualEntryCount).map((displayEntry, i) => renderEntry(displayEntry, i + virtualEntryCount))}
              {streamingItems.map((item, i, arr) =>
                item.role === 'assistant' ? (
                  <AssistantRow
                    key={`s-${item.id}`}
                    item={item}
                    streaming
                    showActions={i === arr.length - 1 && (tailItems[0]?.role ?? unreadSignalItems[0]?.role) !== 'assistant'}
                    pinnedActions={item.id === lastAssistantId}
                    pairs={pairs}
                  />
                ) : null,
              )}
              {/* 空闲路径的乐观正文（issue #158）：正常不透明度；「发送中」延迟 150ms，失败/结果未知及时展示。 */}
              {tailItems.map((item) => (
                <div key={`local-${item.id}`} data-testid="local-pending-item">
                  {renderRow(item, false, { pairs })}
                  {item.state === 'sending' && showSending && (
                    <div data-testid="sending-indicator" className="px-1 pb-1 text-xs text-muted-foreground">发送中…</div>
                  )}
                  {item.state === 'failed' && (
                    <div data-testid="send-failed" className="px-1 pb-1 text-xs text-destructive">
                      {item.error}
                    </div>
                  )}
                </div>
              ))}
              {/* 进行中指示属于当前这一轮，排在待处理段之上（同 TUI：spinner 在分界线上方）。
                  只跳动圆点，不带文案。 */}
              {/* 压缩生命周期行：等待压缩 / 压缩中，紧跟流式行——标记行落位也在这个位置，由它接管。 */}
              {compaction && <CompactionLifecycleRow lifecycle={compaction} />}
              {showBusy && (
                <div data-testid="busy-indicator">
                  <LoadingDots />
                </div>
              )}
              {/* 待处理段：controller 还没消费的 signal——worker 的，也有它在忙时用户发出的
                  消息（Enter 照常可发）。分界线之下整体置灰，消费后移到线上恢复（同 TUI）。 */}
              {unreadSignalItems.length > 0 && (
                <>
                  <PendingDivider count={unreadSignalItems.length} />
                  {unreadSignalItems.map((item) => (
                    <div key={item.id} data-testid="pending-item" className="opacity-60">
                      {renderRow(item, false, { pairs })}
                    </div>
                  ))}
                </>
              )}
              <div ref={bottomRef} />
            </div>
          )}
        </div>

        {/* 回底按钮已移入 Composer 悬浮卡（parts/composer.tsx）：CSS 相对
            锚定（absolute bottom-full），浮层伸缩自动跟随，无需测量。 */}

        <TurnNav items={turnDots} scrollContainer={scrollEl} />
      </div>
      </StopFollowingProvider>
      </NavigationProvider>
    </WorkspaceRootContext.Provider>
  );
}
