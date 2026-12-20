import { useEffect, useState, type ReactNode } from 'react';
import { Maximize2Icon } from 'lucide-react';
import { utf8ByteLength } from '@wayang-ai/protocol';
import { IconButton } from '@/renderer/shared/components/ui/icon-button';
import { Textarea } from '@/renderer/shared/components/ui/textarea';
import { cn } from '@/renderer/shared/lib/cn';
import { FormDialog } from './form-dialog';
import { PROMPT_MAX_BYTES, promptBytesProblem } from './prompt-text';

/**
 * 「提示词」控件（issue #120）：一个四行高的文本域，加右上角一个「放大编辑」
 * 按钮。Controller、Puppet、第三方 worker 三处共用。
 *
 * - 文本域固定四行高，内容多了在框内滚动；右下角是字节数（上限 8KB）。
 * - 「放大编辑」打开一个大弹窗编辑同一段文字。弹窗编辑的是同一份草稿：
 *   「取消」把文字恢复成打开弹窗时的样子，「保存」提交并关窗（见 `onSave`）。
 *
 * 受控组件，不关心持久化：谁摆它，谁决定保存怎么走。
 */

/**
 * 四行高：20px 行高 × 4 + 上内边距 4px + 上下 1px 边框。不留底部内边距——文本域
 * 的内边距在滚动区之内，留了就会在下边框处露出下一行的上沿。
 */
const FOUR_ROWS_HEIGHT = 'h-[86px]';
const PLACEHOLDER = '可选。追加在内置提示词之后。清空即恢复默认。';

export interface PromptFieldProps {
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  /** 关联标签用的 id（FormField 的渲染函数给的）。 */
  id?: string;
  /** 放大弹窗的标题与说明。 */
  dialogTitle: string;
  dialogDescription?: ReactNode;
  /**
   * 提交这份草稿。给了它，弹窗的主按钮就是「保存」：保存成功（草稿与已提交值
   * 一致，`dirty` 回到 false）后弹窗自己关，失败时错误留在弹窗里、草稿不丢。
   * 不给：弹窗只管编辑，主按钮是「完成」，提交交给外层（worker 卡片的保存条）。
   */
  onSave?: () => void;
  /** 草稿与已提交值是否不一致。只在给了 `onSave` 时有意义。 */
  dirty?: boolean;
  saving?: boolean;
  /** 保存失败等原因，弹窗里显示。 */
  error?: string | null;
  testId?: string;
}

export function PromptField({
  value,
  onChange,
  disabled = false,
  id,
  dialogTitle,
  dialogDescription,
  onSave,
  dirty = false,
  saving = false,
  error = null,
  testId = 'prompt-field',
}: PromptFieldProps) {
  const [zoomed, setZoomed] = useState(false);
  // 打开弹窗时的文字：弹窗里「取消」恢复成它。
  const [snapshot, setSnapshot] = useState(value);
  // 点过弹窗里的「保存」：之后草稿一旦与已提交值一致，就关窗。
  const [saveRequested, setSaveRequested] = useState(false);
  const bytes = utf8ByteLength(value);
  const overLimit = bytes > PROMPT_MAX_BYTES;

  // 保存成功 → 已提交值追上草稿 → dirty 回到 false → 关窗。失败时 error 有值、
  // dirty 仍是 true，窗留着。没点过保存不关（刚打开时 dirty 本来就可能是 false）。
  useEffect(() => {
    if (zoomed && saveRequested && !dirty && !saving) setZoomed(false);
  }, [zoomed, saveRequested, dirty, saving]);

  const openZoom = (): void => {
    setSnapshot(value);
    setSaveRequested(false);
    setZoomed(true);
  };
  const closeZoom = (): void => {
    // 「取消」、右上角 ×、Esc、点遮罩：放弃打开弹窗之后做的改动。
    if (value !== snapshot) onChange(snapshot);
    setZoomed(false);
  };
  const submitZoom = (): void => {
    // 没有可提交的：当「完成」用。
    if (onSave === undefined || !dirty) {
      setZoomed(false);
      return;
    }
    setSaveRequested(true);
    onSave();
  };

  return (
    <>
      <div className="relative">
        <Textarea
          id={id}
          data-testid={testId}
          rows={4}
          value={value}
          disabled={disabled}
          placeholder={PLACEHOLDER}
          aria-invalid={overLimit || undefined}
          onChange={(e) => onChange(e.target.value)}
          className={cn('field-sizing-fixed max-h-none resize-none pt-1 pb-0 pr-10', FOUR_ROWS_HEIGHT)}
        />
        <IconButton
          data-testid={`${testId}-zoom`}
          label="放大编辑"
          disabled={disabled}
          onClick={openZoom}
          className="absolute top-1 right-1"
        >
          <Maximize2Icon />
        </IconButton>
      </div>
      <div className="flex justify-end">
        <span data-testid={`${testId}-bytes`} className={cn('text-xs tabular-nums', overLimit ? 'text-destructive' : 'text-muted-foreground')}>
          {bytes} / {PROMPT_MAX_BYTES} 字节
        </span>
      </div>
      <FormDialog
        testId={`${testId}-dialog`}
        open={zoomed}
        onClose={closeZoom}
        title={dialogTitle}
        description={dialogDescription}
        submitLabel={onSave === undefined ? '完成' : '保存'}
        onSubmit={submitZoom}
        submitDisabled={disabled || saving || overLimit}
        problem={saveRequested ? error : overLimit ? promptBytesProblem(value) : null}
        saving={saving}
        className="max-w-4xl"
      >
        <Textarea
          data-testid={`${testId}-zoom-text`}
          value={value}
          disabled={disabled}
          aria-invalid={overLimit || undefined}
          onChange={(e) => onChange(e.target.value)}
          className="field-sizing-fixed h-[60vh] max-h-none resize-none"
        />
      </FormDialog>
    </>
  );
}
