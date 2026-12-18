import { action, makeObservable, observable } from 'mobx';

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
 *
 * MobX 约定（`apps/desktop/AGENTS.md`「UI store（MobX）」）：observable 与 action 只在
 * `stores/` 里定义，组件里不出现 `makeObservable`、`runInAction`。
 */
export class SessionViewStore {
  /**
   * composer 草稿分两份存（issue 128）：发送文本（提交时才 trim），和编辑器状态的 JSON——
   * 引用块靠后者在重挂载时原样恢复；没有内容时为 `null`。两个都是字符串，整份替换。
   */
  composerText = '';
  composerState: string | null = null;

  /** 上一次进入的会话身份；`undefined` = 还没进入过任何会话。只用于判重，不参与渲染。 */
  private sessionId: string | undefined;

  constructor() {
    makeObservable(this, {
      composerText: observable,
      composerState: observable,
      setComposerDraft: action,
      clearComposerDraft: action,
      enterSession: action,
      reset: action,
    });
  }

  setComposerDraft(next: { text: string; state: string | null }): void {
    this.composerText = next.text;
    this.composerState = next.state;
  }

  clearComposerDraft(): void {
    this.composerText = '';
    this.composerState = null;
  }

  /**
   * 进入一个会话：身份与上次不同才整组重置。相同 id 直接返回（同一会话的重连 / 重启、
   * StrictMode 下 effect 双调用带来的重复通知都落在这里）；`undefined` 不是身份，
   * 既不重置也不改写上次记录。
   */
  enterSession(sessionId: string | undefined): void {
    if (sessionId === undefined || sessionId === this.sessionId) return;
    this.sessionId = sessionId;
    this.reset();
  }

  /** 整组视图状态回到初始值。 */
  reset(): void {
    this.composerText = '';
    this.composerState = null;
  }
}
