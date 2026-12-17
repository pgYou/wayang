/**
 * 按键的去向（issue 128）：Enter、Esc 在「面板开没开、忙碌不忙碌」各种组合下该做什么。
 * 纯函数，编辑器插件照它的结果执行，测试直接钉规则。
 */

export type EnterDecision = 'select' | 'newline' | 'submit' | 'ignore';

export interface EnterInput {
  panelOpen: boolean;
  shiftKey: boolean;
  /** 输入法组合中。 */
  isComposing: boolean;
  /** 文本非空且可编辑。 */
  canSubmit: boolean;
  busy: boolean;
  /** 忙碌时仍允许 Enter 发送（消息排进待处理区）。 */
  submitWhileLoading: boolean;
}

/**
 * 面板开着：Enter 是选中，不是发送。Shift+Enter 换行。组合中、没有可发的文本时不动作。
 * 忙碌时默认不发，开了 `submitWhileLoading` 才发——与迁移前的输入框一致。
 */
export function decideEnter(input: EnterInput): EnterDecision {
  if (input.panelOpen) return 'select';
  if (input.shiftKey) return 'newline';
  if (input.isComposing) return 'ignore';
  if (!input.canSubmit) return 'ignore';
  if (input.busy && !input.submitWhileLoading) return 'ignore';
  return 'submit';
}

export type EscapeDecision = 'close-panel' | 'cancel' | 'ignore';

/** 面板开着只关面板，忙碌时也不停止；面板关着且忙碌才停止。 */
export function decideEscape(input: { panelOpen: boolean; busy: boolean }): EscapeDecision {
  if (input.panelOpen) return 'close-panel';
  if (input.busy) return 'cancel';
  return 'ignore';
}
