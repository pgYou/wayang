import { SideTabs } from './side-pages';
import { action, makeObservable, observable, observableRef, reaction } from 'mobx';
import { browserStorage, createDebouncedWrite } from '@/renderer/shared/lib/local-storage';

/**
 * SessionViewStore — 「当前正在看的会话」的视图状态（主窗口 UI store 的会话层）。
 *
 * - 单槽：每个状态只有一份，不按 sessionId 建 Map。换会话时整组重置，所以草稿不跨会话
 *   保留（worker 面板与 tab 现在就是换会话即重置，同一生命周期）；之后要跨会话保留，
 *   把对应子状态换成 Map。
 * - 身份信号是 `connection.sessionId`（`shared/ipc-contract.ts` 的 ConnectionStatus，可选字段）：
 *   `undefined` 表示切换中或还没连上，不算身份、不触发重置；同一会话内的重连或重启 id 不变，
 *   也不重置。
 * - 懒新会话不触发重置：`beginNewSession()` 走 `resetSlices()`，只清 slice、不动连接状态，
 *   `sessionId` 保持旧值直到首条消息把 server 会话建起来——所以点「新会话」后输入框里的内容
 *   保留，首条消息发出时草稿已随提交清空。
 * - 重置由 `App.tsx` 订阅连接状态后调 `enterSession`，不放 ChatPage（ChatPage 自己会被卸载）。
 * - 草稿落盘（issue 158 审查追加，维护者简化设计；这里不写 issue 井号，ui-discipline 把它当色值）：renderer localStorage `wayang.composerDraft.v1`，
 *   启动时 `restoreComposerDraft()` 回来。打字是逐键热路径——防抖 200ms + 退出 flush；
 *   提交清空 / 失败回填 / 换会话重置是低频的确定性动作，直接写。
 *
 * MobX 约定（`apps/desktop/AGENTS.md`「UI store（MobX）」）：observable 与 action 只在
 * `stores/` 里定义，组件里不出现 `makeObservable`、`runInAction`。
 */
const STORAGE_KEY = 'wayang.composerDraft.v1';

export class SessionViewStore {
  readonly sideTabs = new SideTabs();
  /**
   * composer 草稿分两份存（issue 128）：发送文本（提交时才 trim），和编辑器状态的 JSON——
   * 引用块靠后者在重挂载时原样恢复；没有内容时为 `null`。两个都是字符串，整份替换。
   */
  composerText = '';
  composerState: string | null = null;

  /** 上一次进入的会话身份；`undefined` = 还没进入过任何会话。只用于判重，不参与渲染。 */
  private sessionId: string | undefined;

  // 只保留展开项，不落盘。按键订阅，开合一张卡不会通知其他消息行。
  private readonly expandedRows = observable.map<string, boolean>();

  expandedGroups: ReadonlySet<string> = new Set();

  setGroupExpanded(id: string, open: boolean): void {
    if (this.expandedGroups.has(id) === open) return;
    const next = new Set(this.expandedGroups);
    if (open) next.add(id);
    else next.delete(id);
    this.expandedGroups = next;
  }

  subscribeGroups(notify: () => void): () => void {
    return reaction(() => this.expandedGroups, notify);
  }

  isRowExpanded(key: string): boolean {
    return this.expandedRows.has(key);
  }

  setRowExpanded(key: string, open: boolean): void {
    if (open) this.expandedRows.set(key, true);
    else this.expandedRows.delete(key);
  }

  subscribeRowExpansion(key: string, notify: () => void): () => void {
    return reaction(() => this.isRowExpanded(key), () => notify());
  }

  private readonly draftWrite = createDebouncedWrite(() => this.writeDraft());

  constructor() {
    makeObservable(this, {
      composerText: observable,
      composerState: observable,
      setComposerDraft: action,
      appendComposerText: action,
      restoreComposerDraft: action,
      clearComposerDraft: action,
      expandedGroups: observableRef,
      setGroupExpanded: action,
      setRowExpanded: action,
      enterSession: action,
      reset: action,
    });
  }

  setComposerDraft(next: { text: string; state: string | null }): void {
    this.composerText = next.text;
    this.composerState = next.state;
    this.draftWrite.schedule();
  }

  /**
   * 发送失败回填（维护者：「发失败能不能把原文回填回 composer」）：草稿为空则置为 text，
   * 否则以空行分隔追加——用户正在写的内容不动。编辑器状态作废，整份按纯文本重建
   * （PromptEditor：state 为 null 时按 text 放回）。
   */
  appendComposerText(text: string): void {
    this.composerText = this.composerText === '' ? text : `${this.composerText}\n\n${text}`;
    this.composerState = null;
    this.writeDraft();
  }

  clearComposerDraft(): void {
    this.composerText = '';
    this.composerState = null;
    this.writeDraft();
  }

  /** 启动恢复：盘上的草稿回到 composer。没有、坏了、读不了都按空处理。幂等。 */
  restoreComposerDraft(): void {
    const storage = browserStorage();
    if (storage === undefined) return;
    let raw: string | null;
    try {
      raw = storage.getItem(STORAGE_KEY);
    } catch {
      return;
    }
    if (raw === null) return;
    try {
      const saved = JSON.parse(raw) as { text?: unknown; state?: unknown };
      if (typeof saved.text !== 'string' || saved.text === '') return;
      this.composerText = saved.text;
      this.composerState = typeof saved.state === 'string' ? saved.state : null;
    } catch {
      // 坏了按空处理。
    }
  }

  /**
   * 进入一个会话：身份与上次不同才整组重置。相同 id 直接返回（同一会话的重连 / 重启、
   * StrictMode 下 effect 双调用带来的重复通知都落在这里）；`undefined` 不是身份，
   * 既不重置也不改写上次记录。首次进入不重置——启动恢复的草稿和回填的正文归开场会话，
   * 没有「上一场」可清。
   */
  enterSession(sessionId: string | undefined, preserveTabs = false): void {
    if (sessionId === undefined || sessionId === this.sessionId) return;
    const first = this.sessionId === undefined;
    this.sessionId = sessionId;
    if (!first) this.reset(preserveTabs);
  }

  /** 整组视图状态回到初始值。 */
  reset(preserveTabs = false): void {
    if (!preserveTabs) this.sideTabs.reset();
    this.expandedRows.clear();
    this.expandedGroups = new Set();
    this.composerText = '';
    this.composerState = null;
    this.writeDraft();
  }

  /** 落盘：空草稿删键。写不进去不抛错——内存里那份照常生效，只是重启后不恢复。 */
  private writeDraft(): void {
    const storage = browserStorage();
    if (storage === undefined) return;
    try {
      if (this.composerText === '') storage.removeItem(STORAGE_KEY);
      else storage.setItem(STORAGE_KEY, JSON.stringify({ text: this.composerText, state: this.composerState }));
    } catch {
      // 配额满、隐私模式之类。
    }
  }
}
