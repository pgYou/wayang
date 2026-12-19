/**
 * AgentState — controller 和 worker 的 state 共出的基类（issue #124）。
 *
 * state 是 agent 的运行时状态，跟着 agent 走：busy、当前是哪一轮、contextUsage 这些。
 * 对话的记录不在 state 里，在它拿着的那份 AppendOnlyList 上——列表跟会话走。
 * 这一层放的是对话的「上层方法」：agent 经 state 写对话，写完由 state 发订阅事件。
 * 各处重复的写法（追加前盖轮次信息、一步的开始 / 更新 / 转正）在这里收成方法。
 *
 * 订阅 `conversation`：先同步给尾部一页加待转正的那条，之后只推增量
 * （`{ appended }` / `{ pending }` / `{ committed }`）。列表自己不发事件。
 */

import type { AssistantEntry, ConversationEntry, ContextUsage, ListChange, ListPage } from '@wayang-ai/protocol';
import type { SubscribeOptions } from '@wayang-ai/protocol/types/subscribable';
import type { AppendOnlyList, PendingEntry } from '../../infra/persistence/append-only-list';
import type { MutableObject } from '../../infra/persistence/mutable-object';
import { BaseWayangState, type StateEvent, type StatePersistence } from '../../infra/state/base-state';
import { applyAppendEnvelope } from '../../infra/state/conversation-envelope';
import { resolveContextStart } from '../conversation/resolve-context-start';
import type { TurnEnvelope } from './utils/entry-envelope';

/** 对话在 state 上的路径：订阅它，不读它。 */
export const CONVERSATION_PATH = 'conversation';

/**
 * 正在生成的那一步的句柄。这一步结束（转正或作废）后句柄作废：
 * 迟到的 `patch` 返回 null，`commit` / `drop` 返回 false——写不进对话。
 */
export interface StepHandle {
  /** 这一条的 uuid。 */
  readonly uuid: string | undefined;
  /** 原位更新这一步（每来一块文本一次），返回更新后的快照。 */
  patch(mutate: (draft: AssistantEntry) => void): AssistantEntry | null;
  /** 这一步结束：落盘，变成正式的一条，位置不变。可以带上最终内容（uuid 不变）。 */
  commit(final?: ConversationEntry): boolean;
  /** 这一步作废，什么都不留。 */
  drop(): boolean;
}

export interface AgentDynamicState {
  /** Whether the agent LLM is currently processing — ephemeral, never persisted. */
  busy?: boolean;
  /**
   * Turn lineage of the run in flight — set at the start of each run, read by
   * the add_task tool (via getTurnContext) to stamp tasks. Ephemeral, never persisted.
   */
  currentTurn: TurnEnvelope | null;
  compacting?: boolean;
  contextUsage: ContextUsage | null;
  /**
   * 兼容出口（issue #124 第 5 步删）：老的 `dynamicState.streamingEntries` 切片还从
   * 这里拿正在输出的那一行。真正的来源是列表上待转正的那条。
   */
  streamingEntries?: ConversationEntry[];
}

export interface AgentStateData {
  runtimeState: { session: { id: string; startedAt: number } };
  dynamicState: AgentDynamicState;
}

export interface AgentStateOptions {
  /** 这份对话。 */
  conversation: AppendOnlyList<ConversationEntry>;
  /** runtime-state 落在哪个对象上。 */
  runtime: MutableObject;
}

export abstract class AgentState<Data extends AgentStateData = AgentStateData> extends BaseWayangState<Data> {
  /** 这份 agent 的对话。读它不需要经过 state。 */
  readonly conversation: AppendOnlyList<ConversationEntry>;
  /** LLM 上下文的起点：从第几条到最后一条是给模型的。只有 restore 和 ContextManager 挪它。 */
  contextStart = 1;
  private openStep: PendingEntry<ConversationEntry> | null = null;
  /** 待转正的那条对外可见了没有：第一步更新之后才可见。 */
  private openStepVisible = false;

  constructor(initialData: Data, options: AgentStateOptions) {
    super(initialData, { objects: { runtimeState: options.runtime } } as StatePersistence<Data>);
    this.conversation = options.conversation;
    this.declareListField(CONVERSATION_PATH);
  }

  get sessionId(): string {
    return this.data.runtimeState?.session?.id ?? '';
  }

  /** 全部正式记录，旧到新。 */
  readConversation(): ConversationEntry[] {
    return this.conversation.readAll();
  }

  // --- 当前是哪一轮 ---

  /** 记下当前这一轮。之后的追加自动盖上 turnId、actor 这些轮次信息。 */
  beginTurn(env: TurnEnvelope): void {
    this.set('dynamicState.currentTurn', env);
  }

  currentTurn(): TurnEnvelope | null {
    return this.data.dynamicState.currentTurn ?? null;
  }

  // --- 写：正式记录 ---

  /** 追加一条：盖上 `v`、`parentId` 和轮次信息，交给列表追加。返回落盘后的那一条。 */
  appendEntry(entry: ConversationEntry): ConversationEntry {
    return this.appendEntries([entry])[0];
  }

  /** 追加多条，一次写完、只发一条变更。 */
  appendEntries(entries: readonly ConversationEntry[]): ConversationEntry[] {
    if (entries.length === 0) return [];
    let last = this.conversation.last();
    const stamped = entries.map((entry) => {
      this.stampTurn(entry);
      const stampedEntry = applyAppendEnvelope(entry, last);
      last = stampedEntry;
      return stampedEntry;
    });
    const stored = this.conversation.appendAll(stamped);
    this.emitList(CONVERSATION_PATH, { appended: stored } satisfies ListChange);
    return stored;
  }

  // --- 写：待转正的一条 ---

  /**
   * 开始一步：在尾部占一条待转正的，返回它的句柄。占了位还不够，页面要等第一次 `patch`
   * 才看得到它——没有输出就结束的那一步，页面上从头到尾不出现。
   */
  beginStep(entry: AssistantEntry): StepHandle {
    if (this.openStep !== null) {
      throw new Error('AgentState.beginStep: a step is already open — commit or drop it first');
    }
    const pending = this.conversation.beginPending(entry);
    this.openStep = pending;
    this.openStepVisible = false;
    const isLive = (): boolean => this.openStep === pending;
    const settle = (): boolean => {
      const wasVisible = this.openStepVisible;
      this.openStep = null;
      this.openStepVisible = false;
      return wasVisible;
    };

    return {
      uuid: entry.uuid,
      patch: (mutate) => {
        if (!isLive()) return null;
        const snapshot = pending.patch((draft) => mutate(draft as AssistantEntry));
        if (snapshot === null) return null;
        this.openStepVisible = true;
        this.emitList(CONVERSATION_PATH, { pending: snapshot } satisfies ListChange);
        this.mirrorStreaming(snapshot as AssistantEntry);
        return snapshot as AssistantEntry;
      },
      commit: (final) => {
        if (!isLive()) return false;
        const draft = final ?? this.conversation.pending();
        if (draft === null) return false;
        this.stampTurn(draft);
        const stored = pending.commit(applyAppendEnvelope(draft, this.conversation.last()));
        if (stored === null) return false;
        // 页面见过这一条待转正，就是「转正」；没见过，就是普通的一条新增。
        const wasVisible = settle();
        this.emitList(CONVERSATION_PATH, wasVisible ? { committed: stored } : { appended: [stored] } satisfies ListChange);
        this.mirrorStreaming(null);
        return true;
      },
      drop: () => {
        if (!isLive()) return false;
        pending.drop();
        if (settle()) this.emitList(CONVERSATION_PATH, { pending: null } satisfies ListChange);
        this.mirrorStreaming(null);
        return true;
      },
    };
  }

  /** 页面上看得到的那条待转正的；没有就 null。 */
  pendingEntry(): AssistantEntry | null {
    return this.openStepVisible ? (this.conversation.pending() as AssistantEntry) : null;
  }

  /** 尾部一页加待转正的那条——订阅 `conversation` 时先给的东西。 */
  conversationTail(limit?: number): ListPage {
    const page = this.conversation.readPage(limit !== undefined ? { limit } : {});
    return { entries: page.entries, pending: this.pendingEntry(), before: page.before, after: page.after, found: true };
  }

  /** 兼容出口（issue #124 第 5 步删）：老的 worker_conversation / 工具还整份拿数组。 */
  getConversation(): ConversationEntry[] {
    return this.readConversation();
  }

  // --- 订阅 ---

  protected override onList(path: string, callback: (event: StateEvent) => void, options: SubscribeOptions): void {
    if (path !== CONVERSATION_PATH) return;
    callback({ type: 'set', path, data: this.conversationTail(options.limit), prev: undefined });
  }

  // --- 恢复 ---

  /**
   * 恢复对话这一半：整读一遍，算一次 LLM 上下文的起点。
   * 旧格式的会话（摘要只在标记里）把摘要交还给上层。
   */
  protected resolveContext(windowTokens?: number): { legacySummary: string | null } {
    const { start, legacySummary } = resolveContextStart(this.conversation.readAll(), windowTokens);
    this.contextStart = start;
    return { legacySummary };
  }

  // --- 内部 ---

  /** 盖上轮次信息。记录自己已经带了的字段不覆盖（比如信号记录带着它来源 worker 的轮次）。 */
  private stampTurn(entry: ConversationEntry): void {
    const env = this.currentTurn();
    if (!env) return;
    if (entry.turnId === undefined) entry.turnId = env.turnId;
    if (entry.rootTurnId === undefined && env.rootTurnId !== undefined) entry.rootTurnId = env.rootTurnId;
    if (entry.causationId === undefined && env.causationId !== undefined) entry.causationId = env.causationId;
    if (entry.actor === undefined && env.actor !== undefined) entry.actor = env.actor;
    if (entry.workspaceSlug === undefined && env.workspaceSlug !== undefined) entry.workspaceSlug = env.workspaceSlug;
  }

  /** 兼容出口（issue #124 第 5 步删）：老的 `dynamicState.streamingEntries` 切片。 */
  private mirrorStreaming(snapshot: AssistantEntry | null): void {
    this.data.dynamicState.streamingEntries = snapshot === null ? [] : [snapshot];
    this.notify('dynamicState.streamingEntries', 'set', undefined);
  }
}
