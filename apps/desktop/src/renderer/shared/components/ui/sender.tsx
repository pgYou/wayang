import { useState, type ReactNode } from 'react';
import { ArrowUpIcon, SquareIcon } from 'lucide-react';
import { cn } from '@/renderer/shared/lib/cn';
import { Button } from './button';

export interface SenderProps {
  /**
   * 输入区当前能发送的文本（composer 里是编辑器的发送文本）。Sender 只用它判断「发送」
   * 按钮亮不亮；输入本身由 `input` 自己管。
   */
  value: string;
  /**
   * 输入区。composer 放的是编辑器（prompt-editor/PromptEditor）：Enter、Esc、输入法都由它
   * 处理，再调 `onSubmit` / `onCancel`；点「发送」按钮走这里的 `onSubmit`。
   */
  input: ReactNode;
  /** 点击外壳的空白处时把焦点交回输入区。 */
  onRequestInputFocus?: () => void;
  /** 是否禁用 */
  disabled?: boolean;
  /** 加载状态（发送中，显示取消按钮） */
  loading?: boolean;
  /**
   * 加载中仍可提交：「发送」按钮保持可见。用于排队发送——上一条还在处理时，新消息先排进
   * 待处理区，不必等它结束。Enter 的行为由输入区按同一个开关决定。
   */
  submitWhileLoading?: boolean;
  /** 头部区域 */
  header?: ReactNode;
  /** 底部区域 */
  footer?: ReactNode;
  /** 前缀内容（输入框左侧） */
  prefix?: ReactNode;
  /** 后缀内容（输入框右侧，默认为发送按钮前） */
  suffix?: ReactNode;
  /** 提交回调 */
  onSubmit?: (message: string) => void;
  /** 取消回调 */
  onCancel?: () => void;
  /** 自定义类名 */
  className?: string;
}

/**
 * Sender — 输入区（外壳 + 底部工具栏 + 发送/停止按钮）。输入区由 `input` 给，本组件只管外壳：
 * 焦点样式、禁用态、操作条、按钮。
 */
export function Sender({
  value,
  input,
  onRequestInputFocus,
  disabled = false,
  loading = false,
  submitWhileLoading = false,
  header,
  footer,
  prefix,
  suffix,
  onSubmit,
  onCancel,
  className,
}: SenderProps) {
  const canSubmit = value.trim().length > 0 && !disabled;
  // 焦点光环只跟输入区：外壳里的按钮拿到焦点不算。
  const [focused, setFocused] = useState(false);
  const inInput = (target: EventTarget): boolean => target instanceof HTMLElement && target.closest('[contenteditable]') !== null;

  return (
    <div
      className={cn(
        'wayang-sender',
        // 渐变曲率圆角（squircle）：radius 取实测定档 32px。
        'flex flex-col overflow-hidden rounded-squircle-lg bg-chat-sender outline outline-1 outline-chat-sender-border transition-shadow',
        focused && 'wayang-sender-focused shadow-chat-sender-focus',
        disabled && 'wayang-sender-disabled cursor-not-allowed opacity-50',
        className,
      )}
      onFocus={(e) => {
        if (inInput(e.target)) setFocused(true);
      }}
      onBlur={(e) => {
        if (inInput(e.target)) setFocused(false);
      }}
    >
      {/* Header */}
      {header && (
        <div className="wayang-sender-header border-b border-border px-3 py-2">{header}</div>
      )}

      {/* Input area */}
      <div
        className="wayang-sender-input-area flex flex-col gap-2 px-3 py-2"
        onClick={(e) => {
          // 点在输入区自己身上不抢焦点；点在外壳的空白处才把焦点交回输入区。
          if (!(e.target as HTMLElement).closest('[contenteditable], .dont-focus')) {
            onRequestInputFocus?.();
          }
        }}
      >
        {input}

        {/* Prefix + Suffix / Action Button。点这一行同样把焦点交回输入区：
            事件冒泡到上面输入区的处理器，按钮自己标了 dont-focus。 */}
        <div className="wayang-sender-actions flex items-center justify-between">
          {/* Prefix */}
          <div className="wayang-sender-prefix flex shrink-0 items-center gap-2">
            {prefix}
          </div>

          {/* Suffix / Action Button */}
          <div className="wayang-sender-suffix flex shrink-0 items-center gap-2">
            {suffix}
            {loading && (
              <Button
                variant="destructive"
                size="icon-xs"
                className="wayang-sender-cancel-btn dont-focus cursor-pointer rounded-full"
                data-testid="sender-cancel"
                onClick={onCancel}
                aria-label="停止"
              >
                <SquareIcon className="size-3 fill-current" />
              </Button>
            )}
            {/* 加载中默认只有「停止」；允许排队提交时，写了内容就再给出「发送」。 */}
            {(!loading || (submitWhileLoading && canSubmit)) && (
              <Button
                variant="default"
                size="icon-xs"
                className="wayang-sender-submit-btn dont-focus cursor-pointer rounded-full"
                data-testid="sender-submit"
                disabled={!canSubmit}
                onClick={() => {
                  if (canSubmit) onSubmit?.(value.trim());
                }}
                aria-label="发送"
              >
                <ArrowUpIcon className="size-3.5" />
              </Button>
            )}
          </div>
        </div>
      </div>

      {/* Footer */}
      {footer && (
        <div className="wayang-sender-footer border-t border-border px-3 py-2">{footer}</div>
      )}
    </div>
  );
}
